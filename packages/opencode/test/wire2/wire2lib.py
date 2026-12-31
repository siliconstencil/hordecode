#!/usr/bin/env python3
"""WIRE2 scratch probe harness. Not product code.

Boots the installed hordecode against a scratch HORDECODE_HOME and a local mock
provider. Never reaches a real model, never writes to /tmp.
"""
import json
import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

TMPDIR_ROOT = os.environ.get("TMPDIR") or tempfile.gettempdir()
ROOT = os.environ.get("WIRE2_ROOT", os.path.join(TMPDIR_ROOT, "wire2"))
BIN = os.environ.get("WIRE2_BIN") or os.environ.get("HORDECODE_BIN") or os.path.expanduser("~/.hordecode/bin/hordecode")
LIB = os.path.join(ROOT, "lib")
MOCK = os.path.join(LIB, "mock_provider.py")
MCP = os.path.join(LIB, "mcp_stdio.py")
LOGS = os.path.join(ROOT, "logs")
HOMES = os.path.join(ROOT, "homes")
PROJECTS = os.path.join(ROOT, "projects")
EVIDENCE = os.path.join(ROOT, "evidence")
PY = "/usr/bin/python3"

os.makedirs(EVIDENCE, exist_ok=True)


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def log(label, message):
    os.makedirs(os.path.join(LOGS, label), exist_ok=True)
    with open(os.path.join(LOGS, label, "harness.log"), "a", encoding="utf-8") as fh:
        fh.write(message + "\n")


def evidence(name, data):
    path = os.path.join(EVIDENCE, name + ".json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, default=str)
        fh.write("\n")
    return path


def scenario(label, mode, text="mock ok", **extra):
    path = os.path.join(LOGS, label, "scenario.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = {"mode": mode, "text": text}
    data.update(extra)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
        fh.write("\n")
    return path


def config(home, port, model="mock/mock-model", context=128000, extra=None):
    os.makedirs(os.path.join(home, "config"), exist_ok=True)
    cfg = {
        "$schema": "https://hordecode.com/config.json",
        "model": model,
        "provider": {
            "mock": {
                "name": "E2E Mock",
                "npm": "@ai-sdk/openai-compatible",
                "env": [],
                "models": {
                    model.split("/", 1)[1]: {
                        "name": "Mock Model",
                        "tool_call": True,
                        "limit": {"context": context, "output": 4096},
                    }
                },
                "options": {"apiKey": "test-key", "baseURL": "http://127.0.0.1:%d/v1" % port},
            }
        },
        "memory": {"disable_write": False},
    }
    if extra:
        for key, value in extra.items():
            cfg[key] = value
    path = os.path.join(home, "config", "hordecode.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
        fh.write("\n")
    for sub in ("home", "tmp", "data", "cache", "state"):
        os.makedirs(os.path.join(home, sub), exist_ok=True)


def env_for(home, extra=None):
    env = os.environ.copy()
    env["HORDECODE_HOME"] = home
    env["HOME"] = os.path.join(home, "home")
    # The binary also scans .claude/.agents directories upward from the project
    # to the filesystem root, so a scratch project under the operator's home
    # inherits real user skills even with HOME pinned. Duplicate names in
    # ~/.claude/skills and ~/.agents/skills then win in a varying order and the
    # catalog re-announces itself mid-session. Built-in and configured
    # skills.paths skills stay enabled.
    env["OPENCODE_TEST_HOME"] = os.path.join(home, "home")
    env["HORDECODE_DISABLE_EXTERNAL_SKILLS"] = "1"
    env["XDG_CONFIG_HOME"] = os.path.join(home, "config")
    env["XDG_DATA_HOME"] = os.path.join(home, "data")
    env["XDG_CACHE_HOME"] = os.path.join(home, "cache")
    env["XDG_STATE_HOME"] = os.path.join(home, "state")
    env["TMPDIR"] = TMPDIR_ROOT
    env["OPENCODE_DISABLE_FFF"] = "1"
    env.pop("HORDECODE_DISABLE_CLAUDE_CODE_SKILLS", None)
    if extra:
        env.update(extra)
    # A None value in extra removes the variable (for example
    # {"HORDECODE_DISABLE_EXTERNAL_SKILLS": None} re-enables external roots).
    for key in [k for k, v in env.items() if v is None]:
        env.pop(key)
    return env


def wait_port(port, free, timeout=15.0):
    """Wait until 127.0.0.1:port is free (free=True) or accepting connections (free=False)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.5)
        try:
            open_now = s.connect_ex(("127.0.0.1", port)) == 0
        finally:
            s.close()
        if open_now != free:
            return True
        time.sleep(0.2)
    return False


def free_ports(count):
    """Pick count loopback ports by binding ephemeral sockets, then release them."""
    sockets = []
    try:
        for _ in range(count):
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.bind(("127.0.0.1", 0))
            sockets.append(s)
        return [s.getsockname()[1] for s in sockets]
    finally:
        for s in sockets:
            s.close()


class MockStartupError(RuntimeError):
    def __init__(self, cause, message):
        super().__init__(message)
        self.cause = cause


class Mock:
    def __init__(self, label, port, mode, text="mock ok", **extra):
        self.dir = os.path.join(LOGS, label)
        os.makedirs(self.dir, exist_ok=True)
        self.scenario = scenario(label, mode, text, **extra)
        self.dump = os.path.join(self.dir, "dump.jsonl")
        self.log = os.path.join(self.dir, "mock.jsonl")
        for path in (self.dump, self.log):
            if os.path.exists(path):
                os.unlink(path)
        env = env_for(os.path.join(HOMES, label), {"MOCK_LOG": self.log, "MOCK_DUMP": self.dump, "MOCK_SCENARIO": self.scenario})
        # Probes use adjacent ports (mock P, serve P+1, next mock P+1); a previous
        # probe's server can still hold the port for a moment after stop(). A port
        # that is still busy here is foreign: fail before spawning instead of
        # letting the new mock die EADDRINUSE against the old listener.
        self.proc = None
        if not wait_port(port, free=True):
            self._startup_failure("harness_port_busy", "mock port %d is already in use before spawn (%s)" % (port, label))
        self.proc = subprocess.Popen([PY, MOCK, str(port)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.time() + 15.0
        while time.time() < deadline:
            if self.proc.poll() is not None:
                self._startup_failure(
                    "harness_mock_failed",
                    "mock exited before binding port %d (%s, rc=%s)" % (port, label, self.proc.returncode),
                )
            if wait_port(port, free=False, timeout=0.2):
                break
            time.sleep(0.2)
        else:
            self._startup_failure("harness_mock_failed", "mock did not bind port %d (%s)" % (port, label))

    def _startup_failure(self, cause, message):
        if self.proc is not None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        raise MockStartupError(cause, message)

    def set(self, mode, text="mock ok", **extra):
        with open(self.scenario, "w", encoding="utf-8") as fh:
            data = {"mode": mode, "text": text}
            data.update(extra)
            json.dump(data, fh)
            fh.write("\n")

    def stop(self):
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def bodies(self):
        out = []
        if not os.path.exists(self.dump):
            return out
        with open(self.dump, encoding="utf-8") as fh:
            for line in fh:
                try:
                    out.append(json.loads(line)["body"])
                except Exception:
                    pass
        return out

    def raw(self):
        if not os.path.exists(self.dump):
            return ""
        with open(self.dump, encoding="utf-8") as fh:
            return fh.read()


class Serve:
    def __init__(self, label, home, project, port, env_extra=None):
        self.dir = os.path.join(LOGS, label)
        os.makedirs(self.dir, exist_ok=True)
        self.log = os.path.join(self.dir, "serve.log")
        self.proc = subprocess.Popen(
            [BIN, "serve", "--port", str(port), "--hostname", "127.0.0.1"],
            cwd=project,
            env=env_for(home, env_extra),
            stdout=open(self.log, "w", encoding="utf-8"),
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.port = port
        self.project = project
        for _ in range(120):
            try:
                self.get("/session?directory=" + urllib.parse.quote(project))
                return
            except Exception:
                time.sleep(0.5)
        raise RuntimeError("serve did not start: " + self.log)

    def url(self, path):
        return "http://127.0.0.1:%d%s" % (self.port, path)

    def get(self, path, timeout=10):
        with urllib.request.urlopen(self.url(path), timeout=timeout) as r:
            raw = r.read()
            return json.loads(raw or b"{}")

    def get_status(self, path, timeout=10):
        try:
            with urllib.request.urlopen(self.url(path), timeout=timeout) as r:
                raw = r.read()
                return {"status": r.status, "body": json.loads(raw or b"{}")}
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                body = json.loads(raw or b"{}")
            except Exception:
                body = raw.decode("utf-8", "replace")
            return {"status": e.code, "body": body}

    def post(self, path, body, timeout=180):
        data = json.dumps(body).encode()
        req = urllib.request.Request(self.url(path), data=data, headers={"content-type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return json.loads(raw or b"{}")

    def stop(self):
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def run_cli(label, home, project, prompt, extra_env=None, timeout=240, agent="build", auto=True):
    outdir = os.path.join(LOGS, label)
    os.makedirs(outdir, exist_ok=True)
    cmd = [BIN, "run", "--dir", project, "--format", "json"]
    if agent:
        cmd += ["--agent", agent]
    if auto:
        cmd += ["--auto"]
    cmd += [prompt]
    with open(os.path.join(outdir, "run.out"), "w", encoding="utf-8") as out, open(
        os.path.join(outdir, "run.err"), "w", encoding="utf-8"
    ) as err:
        proc = subprocess.run(cmd, cwd=project, env=env_for(home, extra_env), stdout=out, stderr=err, timeout=timeout)
    return proc.returncode


def cli(label, home, project, args, timeout=120, extra_env=None, stdin=None):
    outdir = os.path.join(LOGS, label)
    os.makedirs(outdir, exist_ok=True)
    with open(os.path.join(outdir, "cli.out"), "w", encoding="utf-8") as out, open(
        os.path.join(outdir, "cli.err"), "w", encoding="utf-8"
    ) as err:
        proc = subprocess.run(
            [BIN] + args,
            cwd=project,
            env=env_for(home, extra_env),
            stdout=out,
            stderr=err,
            timeout=timeout,
            input=stdin,
            text=True,
        )
    return proc.returncode


def project(label, git=False, files=None):
    path = os.path.join(PROJECTS, label)
    shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path)
    data = files if files is not None else {"a.txt": "alpha wire e2e\n"}
    for name, content in data.items():
        full = os.path.join(path, name)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as fh:
            fh.write(content)
    if git:
        subprocess.run(["git", "init", "-q"], cwd=path, check=True)
        subprocess.run(["git", "add", "-A"], cwd=path, check=True)
        subprocess.run(
            ["git", "-c", "user.name=E2E", "-c", "user.email=e2e@example.invalid", "commit", "-qm", "init"],
            cwd=path,
            check=True,
        )
    return path


def compose_home(label, port, model="mock/mock-model", context=128000, extra=None):
    home = os.path.join(HOMES, label)
    shutil.rmtree(home, ignore_errors=True)
    os.makedirs(home)
    config(home, port, model, context, extra)
    return home


def system_text(body):
    return "\n".join(str(m.get("content", "")) for m in body.get("messages", []) if m.get("role") == "system")


def all_text(body):
    return "\n".join(str(m.get("content", "")) for m in body.get("messages", []))


def tool_names(body):
    return [t.get("function", {}).get("name", "") for t in body.get("tools", [])]


def tool_by_name(body, name):
    for t in body.get("tools", []):
        if t.get("function", {}).get("name") == name:
            return t
    return None


def is_title(body):
    return "You are a title generator" in system_text(body)


def main_bodies(bodies):
    return [b for b in bodies if not is_title(b) and "You are a senior reviewer watching a coding agent." not in system_text(b)]


def db_path(home):
    return os.path.join(home, "data", "hordecode.db")


def db_ro(home):
    return sqlite3.connect("file:%s?mode=ro" % db_path(home), uri=True)


def db_rw(home):
    return sqlite3.connect(db_path(home))


def wait_until(fn, timeout=30, interval=0.5):
    started = time.time()
    while time.time() - started < timeout:
        try:
            value = fn()
        except Exception:
            value = None
        if value:
            return value
        time.sleep(interval)
    return None


def session_id_from_serve(serve, directory):
    return serve.post("/session?directory=" + urllib.parse.quote(directory), {"title": "wire2"})["id"]


def send_prompt(serve, sid, directory, text, **extra):
    payload = {"parts": [{"type": "text", "text": text}]}
    payload.update(extra)
    return serve.post(
        "/session/%s/prompt_async?directory=%s" % (sid, urllib.parse.quote(directory)),
        payload,
    )


def dump_text(mock):
    return mock.raw()
