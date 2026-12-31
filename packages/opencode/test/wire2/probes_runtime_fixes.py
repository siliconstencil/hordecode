#!/usr/bin/env python3
"""Live probes.

Each probe boots the installed binary against a scratch HORDECODE_HOME and the
local mock provider. Run one at a time through run_probes.py so the module only
supplies the probe functions and their PROBES registry.
"""
import json
import os
import queue
import subprocess
import threading
import time

import urllib.parse

from wire2lib import (
    BIN,
    LOGS,
    Mock,
    Serve,
    compose_home,
    db_ro,
    db_rw,
    env_for,
    evidence,
    free_ports,
    project,
    run_cli,
    send_prompt,
    session_id_from_serve,
    wait_until,
)

RESULTS = {}


def rec(row, verdict, ev, root_cause=None, fix=None, note=None, **measured):
    data = {
        "wire1_row": row,
        "verdict": verdict,
        "evidence": ev,
        "root_cause": root_cause,
        "smallest_fix": fix,
        "note": note,
        "measured": measured,
    }
    RESULTS[row] = data
    return data


def _tool_text(bodies):
    return "\n".join(
        str(m.get("content", ""))
        for body in bodies
        for m in body.get("messages", [])
        if m.get("role") == "tool"
    )


def _sessions(home):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT id, parent_id, project_id, directory, cost, tokens_input, tokens_output FROM session ORDER BY time_created ASC"
        ).fetchall()
    finally:
        con.close()


# ---------------------------------------------------------------------------
# H7 SHELLEXIT
# ---------------------------------------------------------------------------

def probe_h7_shellexit():
    row = "H7 SHELLEXIT"
    label = "h7shellexit"
    port = free_ports(1)[0]
    started = time.time()
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "shellexit")
    try:
        rc = run_cli(label, home, proj, "run the failing command")
    finally:
        mock.stop()
    bodies = mock.bodies()
    text = _tool_text(bodies)
    ev = evidence("h7_shellexit", {
        "rc": rc,
        "requests": len(bodies),
        "tool_result_has_output": "out" in text,
        "tool_result_has_exit_3": "Exit code: 3" in text,
        "shell_metadata": "<shell_metadata>" in text,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
        "duration_s": round(time.time() - started, 1),
    })
    if "Exit code: 3" in text and "out" in text:
        return rec(row, "LIVE", ev, note="the bash tool result sent back to the model stated exit code 3")
    return rec(row, "DEAD", ev,
               root_cause="packages/opencode/src/tool/shell.ts did not append the non-zero exit code",
               fix="append `Exit code: ${code}` to the shell metadata for a non-zero exit")


# ---------------------------------------------------------------------------
# H8 WFSTATUS
# ---------------------------------------------------------------------------

WF_SCRIPT = (
    "export const meta = { name: 'wireprobe', description: 'wire2 status probe' }\n"
    "return { ok: true }\n"
)


def probe_h8_wfstatus():
    row = "H8 WFSTATUS"
    label = "h8wfstatus"
    port = free_ports(1)[0]
    started = time.time()
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "wfstatus", script=WF_SCRIPT)
    try:
        rc = run_cli(label, home, proj, "run and then inspect the workflow")
    finally:
        mock.stop()
    bodies = mock.bodies()
    text = _tool_text(bodies)
    status_json = None
    for body in bodies:
        for m in body.get("messages", []):
            if m.get("role") != "tool":
                continue
            content = str(m.get("content", ""))
            if '"agentCount"' in content:
                try:
                    status_json = json.loads(content)
                except Exception:
                    status_json = None
    workflow_status = (status_json or {}).get("status")

    # Supervisor notification part for a finished child with no status header.
    label2 = "h8notify"
    port2, serve_port2 = free_ports(2)
    home2 = compose_home(label2, port2)
    proj2 = project(label2)
    mock2 = Mock(label2, port2, "notify_noheader")
    srv = Serve(label2, home2, proj2, serve_port2)
    sid = notify_text = None
    try:
        sid = session_id_from_serve(srv, proj2)
        send_prompt(srv, sid, proj2, "spawn a child that finishes quietly")
        wait_until(lambda: "without a status header" in mock2.raw(), timeout=45)
        time.sleep(2)
        send_prompt(srv, sid, proj2, "drain the notification")
        time.sleep(4)
        con = db_ro(home2)
        try:
            r = con.execute(
                "SELECT json_extract(data,'$.text') FROM part WHERE session_id=? "
                "AND json_extract(data,'$.text') LIKE '%<supervisor-notification>%' "
                "ORDER BY time_created DESC LIMIT 1",
                (sid,),
            ).fetchone()
        finally:
            con.close()
        notify_text = r[0] if r else None
    finally:
        srv.stop()
        mock2.stop()

    ev = evidence("h8_wfstatus", {
        "rc": rc,
        "workflow_status": workflow_status,
        "workflow_status_raw": (status_json or None),
        "notification_found": bool(notify_text),
        "notification_has_unknown": "Status: unknown" in (notify_text or ""),
        "notification_head": (notify_text or "")[:500],
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
        "notification_dump": os.path.join(LOGS, label2, "dump.jsonl"),
        "duration_s": round(time.time() - started, 1),
    })
    workflow_ok = workflow_status == "completed"
    notify_ok = bool(notify_text) and "Status: unknown" not in notify_text
    if workflow_ok and notify_ok:
        return rec(row, "LIVE", ev,
                   note="the finished workflow's status tool result reported completed; the finished child's notification carried no `Status: unknown`")
    return rec(row, "DEAD", ev,
               root_cause="packages/workflow/src/runtime.ts:1551 status or packages/inbox/src/render.ts:27 fabricated an unknown status",
               fix="report the run's real status and omit the Status line when the child reported none")


# ---------------------------------------------------------------------------
# H9 D7 cost
# ---------------------------------------------------------------------------

def _set_model_cost(home):
    cfgpath = os.path.join(home, "config", "hordecode.json")
    with open(cfgpath, encoding="utf-8") as fh:
        cfg = json.load(fh)
    model = cfg["provider"]["mock"]["models"]["mock-model"]
    model["cost"] = {"input": 100000.0, "output": 200000.0}
    with open(cfgpath, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)


def probe_h9_cost():
    row = "H9 D7 cost"
    label = "h9cost"
    port, serve_port = free_ports(2)
    started = time.time()
    home = compose_home(label, port)
    _set_model_cost(home)
    proj = project(label)
    mock = Mock(label, port, "d7cost")
    srv = Serve(label, home, proj, serve_port)
    parent = child_row = None
    parent_body = sessions_body = None
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "spawn a child that spends")
        wait_until(lambda: any(r[1] == sid and (r[4] or 0) > 0 for r in _sessions(home)), timeout=60)
        time.sleep(2)
        parent_body = srv.get("/session/%s?directory=%s" % (sid, urllib.parse.quote(proj)))
        sessions_body = srv.get("/session?directory=" + urllib.parse.quote(proj))
        rows = _sessions(home)
        parent = next((r for r in rows if r[0] == sid), None)
        child_row = next((r for r in rows if r[1] == sid), None)
    finally:
        srv.stop()
        mock.stop()
    listed_child = None
    if isinstance(sessions_body, list):
        listed_child = next((s for s in sessions_body if s.get("id") == (child_row[0] if child_row else None)), None)
    parent_cost = (parent_body or {}).get("cost") if isinstance(parent_body, dict) else None
    child_cost = (child_row[4] if child_row else None)
    tree_cost = (parent_cost or 0) + (child_cost or 0)
    with open(BIN, "rb") as fh:
        binary = fh.read()
    ev = evidence("h9_cost", {
        "session": sid,
        "parent_cost": parent_cost,
        "child_id": child_row[0] if child_row else None,
        "child_parent_id": child_row[1] if child_row else None,
        "child_cost": child_cost,
        "tree_cost": tree_cost,
        "child_listed_with_parent": bool(listed_child and listed_child.get("parentID") == sid),
        "child_listed_cost": (listed_child or {}).get("cost"),
        "session_list_len": len(sessions_body) if isinstance(sessions_body, list) else None,
        "binary_tree_spend_marker": binary.count(b"subagents)`"),
        "binary_writer_only_marker": binary.count(b"subagents)"),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
        "duration_s": round(time.time() - started, 1),
    })
    if parent_cost and parent_cost > 0 and child_cost and child_cost > 0 and listed_child and listed_child.get("parentID") == sid:
        return rec(row, "LIVE", ev,
                   note="the parent session route reported cost %.1f and the child session is listed under parentID with cost %.1f; the sidebar/footer sum is %.1f (packages/tui/src/util/session-spend.ts subagentSpend)" % (parent_cost, child_cost, tree_cost))
    return rec(row, "DEAD", ev,
               root_cause="the child session row was absent from GET /session or carried no parentID/cost, so the TUI cannot add it",
               fix="expose the child session with parentID and its cost, then sum descendants in session-spend")


# ---------------------------------------------------------------------------
# H10 MEMX2F
# ---------------------------------------------------------------------------

def _marker(prefix):
    return prefix + "-" + os.urandom(4).hex().upper()


def _run_mode_port(label, port, home, proj, prompt, mode, **extra):
    mock = Mock(label, port, mode, **extra)
    try:
        rc = run_cli(label, home, proj, prompt)
    finally:
        mock.stop()
    return rc, mock


def _memory_rows(home, marker):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT id, scope, scope_id, body FROM memory_fts WHERE body LIKE ? ORDER BY id ASC",
            ("%" + marker + "%",),
        ).fetchall()
    finally:
        con.close()


def probe_h10_memx2f():
    row = "H10 MEMX2F"
    label = "h10memx2f"
    port = free_ports(1)[0]
    started = time.time()
    home = compose_home(label, port)
    proj_a = project(label + "a", git=True, files={"a-only.txt": "project a\n"})
    proj_b = project(label + "b", git=True, files={"b-only.txt": "project b distinct\n"})
    proj_c = project(label + "c", git=False)
    common = _marker("MEMX2FQ")
    suffix = os.urandom(3).hex().upper()
    tail = lambda c: "ZETA%s%s" % (suffix, c)
    marker_a, marker_b, marker_c = "%s %s" % (common, tail("A")), "%s %s" % (common, tail("B")), "%s %s" % (common, tail("C"))

    _run_mode_port(label + "aa", port, home, proj_a, "remember a", "mem_add", marker=marker_a)
    _run_mode_port(label + "ba", port, home, proj_b, "remember b", "mem_add", marker=marker_b)
    _run_mode_port(label + "ca", port, home, proj_c, "remember c", "mem_add", marker=marker_c)

    rows_before = _sessions(home)
    b_session = next((r[0] for r in reversed(rows_before) if r[3] == proj_b), None)
    c_session = next((r[0] for r in reversed(rows_before) if r[3] == proj_c), None)

    # A non-git session directory stored with a trailing slash must still match.
    con = db_rw(home)
    con.execute("UPDATE session SET directory = directory || '/' WHERE id = ?", (c_session,))
    con.commit()
    con.close()

    _, mock_a = _run_mode_port(label + "as", port, home, proj_a, "search a sessions", "mem_search",
                               query=common, scope="sessions")
    a_text = _tool_text(mock_a.bodies())
    _, mock_b = _run_mode_port(label + "bs", port, home, proj_a, "search b sessions", "mem_search",
                               query=common, scope="sessions", scope_id=b_session)
    b_text = _tool_text(mock_b.bodies())
    _, mock_c = _run_mode_port(label + "cs", port, home, proj_c, "search c sessions", "mem_search",
                               query=common, scope="sessions")
    c_text = _tool_text(mock_c.bodies())

    rows = _memory_rows(home, common)
    ev = evidence("h10_memx2f", {
        "a_projid_only": tail("A") in a_text and tail("B") not in a_text and tail("C") not in a_text,
        "b_by_scope_id": tail("B") in b_text,
        "c_trailing_slash_match": tail("C") in c_text,
        "b_session": b_session,
        "c_session": c_session,
        "memory_rows": [[r[0], r[1], r[2]] for r in rows],
        "a_search_head": a_text[:300],
        "c_search_head": c_text[:300],
        "duration_s": round(time.time() - started, 1),
    })
    if tail("A") in a_text and tail("B") not in a_text and tail("B") in b_text and tail("C") in c_text:
        return rec(row, "LIVE", ev,
                   note="scope=sessions without scope_id returned only project A's row; an explicit B scope_id returned B's row; the trailing-slash non-git session matched")
    return rec(row, "DEAD", ev,
               root_cause="packages/memory/src/service.ts:427 session-project EXISTS compared raw directory strings",
               fix="resolve the requested directory and rtrim both sides before comparing")


# ---------------------------------------------------------------------------
# H11
# ---------------------------------------------------------------------------

def _episode_thread(home, marker):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT id, thread_id, summary FROM memory_episodes WHERE summary LIKE ? ORDER BY id DESC LIMIT 1",
            ("%" + marker + "%",),
        ).fetchone()
    finally:
        con.close()


def _has_tool_text(bodies, needle):
    return any(needle in str(m.get("content", ""))
               for b in bodies for m in b.get("messages", []) if m.get("role") == "tool")


def probe_h11_memx3():
    row = "H11 MEMX3"
    label = "h11memx3"
    port, serve_port, serve_port2 = free_ports(3)
    started = time.time()
    home = compose_home(label, port)
    proj_a = project(label + "a", git=True, files={"a-only.txt": "project a\n"})
    proj_b = project(label + "b", git=True, files={"b-only.txt": "project b distinct\n"})
    common = _marker("MEMX3Q")
    suffix = os.urandom(3).hex().upper()
    tail = lambda c: "OMEGA%s%s" % (suffix, c)
    marker_a = "%s %s" % (common, tail("A"))
    marker_b = "%s %s" % (common, tail("B"))
    forget = _marker("MEMX3F")

    # Part 1: a child's memory_session with no thread_id roots at the caller's root.
    mock_a = Mock(label + "ea", port, "mem_episode", marker=marker_a)
    srv_a = Serve(label + "ea", home, proj_a, serve_port)
    root_a = None
    try:
        root_a = session_id_from_serve(srv_a, proj_a)
        send_prompt(srv_a, root_a, proj_a, "have the child record an episode")
        wait_until(lambda: _episode_thread(home, marker_a), timeout=45)
        time.sleep(1)
    finally:
        srv_a.stop()
        mock_a.stop()
    episode_a = _episode_thread(home, marker_a)
    root_scope_ok = bool(episode_a and episode_a[1] == root_a)

    # Part 2: a second project's episodic row must not leak into A's episodic search.
    mock_b = Mock(label + "eb", port, "mem_episode", marker=marker_b)
    srv_b = Serve(label + "eb", home, proj_b, serve_port)
    try:
        root_b = session_id_from_serve(srv_b, proj_b)
        send_prompt(srv_b, root_b, proj_b, "have the child record an episode")
        wait_until(lambda: _episode_thread(home, marker_b), timeout=45)
    finally:
        srv_b.stop()
        mock_b.stop()
    _, mock_as = _run_mode_port(label + "as", port, home, proj_a, "search episodic", "mem_search",
                                query=common, scope="episodic")
    episodic_text = _tool_text(mock_as.bodies())
    _, mock_au = _run_mode_port(label + "au", port, home, proj_a, "search unscoped", "mem_search",
                                query=common)
    unscoped_text = _tool_text(mock_au.bodies())
    episode_leak_ok = tail("A") in episodic_text and tail("B") not in episodic_text and tail("B") not in unscoped_text

    # Part 3: a child can reach a sessions-scope row owned by its root session.
    mock_p = Mock(label + "fp", port, "mem_add", marker=forget)
    srv_p = Serve(label + "fp", home, proj_a, serve_port2)
    root_p = forget_id = None
    forget_bodies = []
    try:
        root_p = session_id_from_serve(srv_p, proj_a)
        send_prompt(srv_p, root_p, proj_a, "remember this session fact")
        wait_until(lambda: _memory_rows(home, forget), timeout=45)
        forget_id = _memory_rows(home, forget)[0][0]
        mock_p.set("mem_forget_child", seed_id=forget_id)
        send_prompt(srv_p, root_p, proj_a, "have the child forget that record")
        wait_until(lambda: _has_tool_text(mock_p.bodies(), '"dry_run": true'), timeout=60)
        time.sleep(1)
        forget_bodies = mock_p.bodies()
    finally:
        srv_p.stop()
        mock_p.stop()
    forget_ok = bool(_has_tool_text(forget_bodies, '"dry_run": true')
                     and _has_tool_text(forget_bodies, '"scope": "sessions"')
                     and _has_tool_text(forget_bodies, root_p or "\x00none"))

    ev = evidence("h11_memx3", {
        "root_a": root_a,
        "episode_thread": episode_a[1] if episode_a else None,
        "episode_roots_at_session": root_scope_ok,
        "episodic_search_leak_free": tail("A") in episodic_text and tail("B") not in episodic_text,
        "unscoped_episodic_absent": tail("B") not in unscoped_text,
        "forget_id": forget_id,
        "forget_root": root_p,
        "child_forget_reached_root": forget_ok,
        "episodic_search_head": episodic_text[:300],
        "duration_s": round(time.time() - started, 1),
    })
    if root_scope_ok and episode_leak_ok and forget_ok:
        return rec(row, "LIVE", ev,
                   note="the child's memory_session recorded the root session id; an episodic search from A did not return B's row; the child's memory_forget reached the root-scoped sessions row")
    return rec(row, "DEAD", ev,
               root_cause="packages/opencode/src/tool/memory-session.ts:38 did not default thread_id to the root, or packages/memory/src/service.ts:439 returned every project's episodic rows",
               fix="default thread_id to the root session and filter episodic rows by the current session project")


# ---------------------------------------------------------------------------
# H12 D3ACP
# ---------------------------------------------------------------------------

class _Acp:
    def __init__(self, label, home, proj):
        self.dir = os.path.join(LOGS, label)
        os.makedirs(self.dir, exist_ok=True)
        self.err = open(os.path.join(self.dir, "acp.err"), "w", encoding="utf-8")
        self.proc = subprocess.Popen(
            [BIN, "acp"],
            cwd=proj,
            env=env_for(home),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self.err,
            text=True,
            bufsize=1,
        )
        self.q = queue.Queue()
        self.next_id = 1
        self.permissions = []
        self.updates = []
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                self.q.put(json.loads(line))
            except Exception:
                continue
        self.q.put(None)

    def _send(self, obj):
        self.proc.stdin.write(json.dumps(obj) + "\n")
        self.proc.stdin.flush()

    def _handle(self, msg):
        if "method" in msg and "id" in msg:
            if msg["method"] == "session/request_permission":
                self.permissions.append(msg.get("params"))
                options = msg.get("params", {}).get("options", [])
                option = next((o for o in options if o.get("kind") == "allow_once"), options[0] if options else None)
                option_id = option.get("optionId") if option else "once"
                self._send({"jsonrpc": "2.0", "id": msg["id"],
                            "result": {"outcome": {"outcome": "selected", "optionId": option_id}}})
            else:
                self._send({"jsonrpc": "2.0", "id": msg["id"],
                            "error": {"code": -32601, "message": "unsupported client method"}})
            return
        if "method" in msg and msg["method"] == "session/update":
            self.updates.append(msg.get("params"))

    def request(self, method, params, timeout):
        rid = self.next_id
        self.next_id += 1
        self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                msg = self.q.get(timeout=max(0.1, deadline - time.time()))
            except queue.Empty:
                break
            if msg is None:
                break
            if msg.get("id") == rid and ("result" in msg or "error" in msg):
                return msg
            self._handle(msg)
        raise TimeoutError("no response to %s within %ss" % (method, timeout))

    def stop(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.err.close()


def probe_h12_acp():
    row = "H12 D3ACP"
    label = "h12acp"
    port = free_ports(1)[0]
    started = time.time()
    home = compose_home(label, port, extra={"permission": {"bash": "ask"}})
    proj = project(label)
    mock = Mock(label, port, "acp_perm")
    client = _Acp(label, home, proj)
    root = error = None
    prompt_response = None
    try:
        client.request("initialize", {"protocolVersion": 1, "clientCapabilities": {}}, 20)
        new = client.request("session/new", {"cwd": proj, "mcpServers": []}, 30)
        root = new.get("result", {}).get("sessionId")
        prompt_response = client.request(
            "session/prompt",
            {"sessionId": root, "prompt": [{"type": "text", "text": "spawn a child that needs bash"}]},
            90,
        )
    except Exception as exc:
        error = "%s: %s" % (type(exc).__name__, exc)
    finally:
        client.stop()
        bodies = mock.bodies()
        mock.stop()
    child_bash = any(
        "permprobe" in str(m.get("content", ""))
        for body in bodies
        for m in body.get("messages", [])
        if m.get("role") == "tool"
    )
    perms = [{"sessionId": p.get("sessionId"), "toolCallId": (p.get("toolCall") or {}).get("toolCallId")}
             for p in client.permissions]
    routed = any(p.get("sessionId") == root for p in client.permissions)
    ev = evidence("h12_acp", {
        "error": error,
        "root_session": root,
        "prompt_stop_reason": (prompt_response or {}).get("result", {}).get("stopReason"),
        "permission_requests": perms,
        "permission_routed_to_root": routed,
        "child_bash_ran": child_bash,
        "updates": len(client.updates),
        "acp_err": os.path.join(LOGS, label, "acp.err"),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
        "duration_s": round(time.time() - started, 1),
    })
    if not error and routed and child_bash:
        return rec(row, "LIVE", ev,
                   note="the ACP client received the child's permission request with the ACP root session id, and answering it let the child run")
    return rec(row, "DEAD", ev,
               root_cause="packages/opencode/src/acp/subagent.ts resolver was absent, so a child permission ask was dropped",
               fix="walk the child's parent_id chain to the ACP root session and forward the ask")


def probe_h16_acppart():
    row = "H16 ACP receives a subagent part update under the root session (D3EVT)"
    label = "h16acppart"
    port = free_ports(1)[0]
    started = time.time()
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "acp_part")
    client = _Acp(label, home, proj)
    root = error = None
    prompt_response = None
    try:
        client.request("initialize", {"protocolVersion": 1, "clientCapabilities": {}}, 20)
        new = client.request("session/new", {"cwd": proj, "mcpServers": []}, 30)
        root = new.get("result", {}).get("sessionId")
        prompt_response = client.request(
            "session/prompt",
            {"sessionId": root, "prompt": [{"type": "text", "text": "spawn a child that prints a marker"}]},
            90,
        )
    except Exception as exc:
        error = "%s: %s" % (type(exc).__name__, exc)
    finally:
        client.stop()
        mock.stop()
    root_updates = [u for u in client.updates if u.get("sessionId") == root]
    marker = [
        u
        for u in root_updates
        if u.get("update", {}).get("sessionUpdate") == "agent_message_chunk" and "PARTEVT" in json.dumps(u)
    ]
    child_ids = sorted({u.get("sessionId") for u in client.updates if u.get("sessionId") != root})
    kinds = [u.get("update", {}).get("sessionUpdate") for u in root_updates]
    ev = evidence("h16_acppart", {
        "error": error,
        "root_session": root,
        "prompt_stop_reason": (prompt_response or {}).get("result", {}).get("stopReason"),
        "root_update_count": len(root_updates),
        "root_update_kinds": kinds,
        "root_marker_updates": len(marker),
        "non_root_update_sessions": child_ids,
        "updates": len(client.updates),
        "acp_err": os.path.join(LOGS, label, "acp.err"),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
        "duration_s": round(time.time() - started, 1),
    })
    if not error and root and marker:
        return rec(row, "LIVE", ev,
                   note="the ACP client received the child's text part update under the ACP root session id")
    return rec(row, "DEAD", ev,
               root_cause="packages/opencode/src/acp/event.ts dropped message.part.updated/delta events whose session id was not an ACP root session",
               fix="resolve subagent session ids to the ACP root via the subagent resolver and forward the update under the root session id")


RUNTIME_FIXES_PROBES = {
    "h7_shellexit": probe_h7_shellexit,
    "h8_wfstatus": probe_h8_wfstatus,
    "h9_cost": probe_h9_cost,
    "h10_memx2f": probe_h10_memx2f,
    "h11_memx3": probe_h11_memx3,
    "h12_acp": probe_h12_acp,
    "h16_acppart": probe_h16_acppart,
}
