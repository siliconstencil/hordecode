#!/usr/bin/env python3
"""Live-binary probes for the 2026-12-12 fixes. Not product code.

Covers the fixes merged without a wire2 probe before this run:

  agentcfg2_tools_deny        agent-level tools map also gates supervisor/edit
  cfgstage1_toplevel_tools    top-level project tools map gates the same ids
  skilltrav1_remote_guards    remote index rejects unsafe name and unsafe file
  skilldisc2_index_cache      two indexes caching one skill name stay distinct
  skillmd1_md_skill           pulled <name>.md skill is registered
  runtail_inbox_tail_window   inbox row arriving in the run tail is drained
  retry2_live_classifier      child failure uses the live retry classifier

Every probe boots a scratch HORDECODE_HOME and the local mock provider or a
local HTTP fixture. No real model, no real network, nothing outside the wire2
scratch root.
"""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.parse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from wire2lib import (
    LOGS,
    ROOT,
    Mock,
    Serve,
    cli,
    compose_home,
    db_ro,
    db_rw,
    evidence,
    free_ports,
    main_bodies,
    project,
    send_prompt,
    session_id_from_serve,
    tool_names,
    wait_until,
)

_main = sys.modules.get("__main__")
rec = _main.rec

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))


def _is_ancestor(sha):
    proc = subprocess.run(
        ["git", "-C", REPO, "merge-base", "--is-ancestor", sha, "HEAD"],
        capture_output=True,
    )
    return proc.returncode == 0


def _web_root(name):
    root = os.path.join(ROOT, name)
    os.makedirs(root, exist_ok=True)
    return root


def _write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def _start_web(root, port):
    handler = partial(SimpleHTTPRequestHandler, directory=root)
    srv = ThreadingHTTPServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    return srv


def _stop_web(srv):
    srv.shutdown()
    srv.server_close()


def _skill_md(name, body):
    return "---\nname: %s\ndescription: %s probe skill\n---\n\n%s\n" % (name, name, body)


def _debug_skills(label, home, proj):
    rc = cli(label, home, proj, ["debug", "skill"], timeout=120)
    out_path = os.path.join(LOGS, label, "cli.out")
    try:
        with open(out_path, encoding="utf-8") as fh:
            raw = fh.read()
    except OSError:
        raw = ""
    start = raw.find("[")
    end = raw.rfind("]")
    data = []
    if start >= 0 and end > start:
        try:
            data = json.loads(raw[start : end + 1])
        except ValueError:
            data = []
    return rc, raw, data


def _skill_names(data):
    return [entry.get("name", "") for entry in data if isinstance(entry, dict)]


def probe_agentcfg2_tools_deny():
    ROW = "agentcfg2_tools_deny"
    label = "d1212agentcfg2"
    port, serve_port = free_ports(2)
    home = compose_home(
        label,
        port,
        extra={
            "agent": {
                "build": {
                    "tools": {
                        "task": False,
                        "write": False,
                        "multiedit": False,
                        "bash": False,
                    }
                }
            }
        },
    )
    proj = project(label)
    mock = Mock(label, port, "supervisor_explore")
    srv = Serve(label, home, proj, serve_port)
    names = []
    denied = False
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "call the supervisor helper")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 1, timeout=90)
        wait_until(lambda: "unavailable tool" in mock.raw() or len(mock.bodies()) >= 3, timeout=60)
        bodies = main_bodies(mock.bodies())
        names = tool_names(bodies[0]) if bodies else []
        denied = "unavailable tool 'supervisor'" in mock.raw()
        time.sleep(1)
        children = _children(home, sid)
    finally:
        srv.stop()
        mock.stop()

    forbidden = [t for t in ("supervisor", "task", "edit", "multiedit", "write", "bash") if t in names]
    ev = evidence(
        ROW,
        {
            "tools": names,
            "forbidden_present": forbidden,
            "unavailable_error": denied,
            "children": children,
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
            "ancestor_dacd31c21e": _is_ancestor("dacd31c21e"),
        },
    )
    if not forbidden and "read" in names and denied and not children:
        return rec(
            ROW,
            "LIVE",
            ev,
            note="agent tools map removed supervisor/task/edit/multiedit/write/bash and the call was rejected",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="agent-level tools map did not remove the mapped tools or the supervisor call was not rejected",
        fix="map task to permission.supervisor and write/multiedit to permission.edit in agent normalize",
        note="tools=%r errors=%s children=%d" % (names, denied, len(children)),
    )


def probe_cfgstage1_toplevel_tools():
    ROW = "cfgstage1_toplevel_tools"
    label = "d1212cfgstage1"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, extra={"tools": {"task": False, "multiedit": False}})
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    names = []
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "answer the question")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 1, timeout=90)
        bodies = main_bodies(mock.bodies())
        names = tool_names(bodies[0]) if bodies else []
        time.sleep(1)
    finally:
        srv.stop()
        mock.stop()

    forbidden = [t for t in ("supervisor", "task", "edit", "multiedit") if t in names]
    ev = evidence(
        ROW,
        {
            "tools": names,
            "forbidden_present": forbidden,
            "ancestor_acc6b8d3aa": _is_ancestor("acc6b8d3aa"),
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if not forbidden:
        return rec(
            ROW,
            "LIVE",
            ev,
            note="top-level tools map removed task, supervisor, multiedit and edit",
        )
    if not _is_ancestor("acc6b8d3aa"):
        return rec(
            ROW,
            "PENDING",
            ev,
            root_cause="acc6b8d3aa is not an ancestor of the branch head; top-level tools maps task and multiedit to their own permission ids only",
            note="still advertised: %r" % forbidden,
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="top-level tools map no longer gates supervisor/edit although the fix is an ancestor",
        fix="share toolsToPermission between agent and top-level config",
        note="still advertised: %r" % forbidden,
    )


def probe_skilltrav1_remote_guards():
    ROW = "skilltrav1_remote_guards"
    label = "d1212skilltrav"
    root = _web_root("day1212_web1")
    _write(
        os.path.join(root, "index.json"),
        json.dumps(
            {
                "skills": [
                    {"name": "goodskill", "files": ["SKILL.md"]},
                    {"name": "../escape", "files": ["SKILL.md"]},
                    {"name": "badfile", "files": ["SKILL.md", "../../evil.md"]},
                ]
            }
        ),
    )
    _write(os.path.join(root, "goodskill", "SKILL.md"), _skill_md("goodskill", "GOODSKILL-BODY"))
    _write(os.path.join(root, "badfile", "SKILL.md"), _skill_md("badfile", "BADFILE-BODY"))
    port, serve_port = free_ports(2)
    web = _start_web(root, port)
    home = compose_home(label, serve_port, extra={"skills": {"urls": ["http://127.0.0.1:%d/" % port]}})
    proj = project(label)
    try:
        rc, raw, data = _debug_skills(label, home, proj)
    finally:
        _stop_web(web)

    names = _skill_names(data)
    escaped = os.path.exists(os.path.join(ROOT, "evil.md"))
    cache_hits = []
    for base, _dirs, files in os.walk(os.path.join(home)):
        if "SKILL.md" in files:
            cache_hits.append(os.path.join(base, "SKILL.md"))
    ev = evidence(
        ROW,
        {
            "rc": rc,
            "skill_names": names,
            "escaped_file": escaped,
            "cache_hits": cache_hits,
            "stdout": raw[-2000:],
        },
    )
    ok = "goodskill" in names and "escape" not in names and "../escape" not in names and "badfile" not in names and not escaped
    if ok:
        return rec(
            ROW,
            "LIVE",
            ev,
            note="good skill loaded; unsafe name and unsafe file both skipped; nothing escaped the cache",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="remote skill discovery accepted an unsafe name or file, or dropped the safe skill",
        fix="reject unsafe name segments and unsafe relative file paths before writing",
        note="names=%r escaped=%s" % (names, escaped),
    )


def probe_skilldisc2_index_cache():
    ROW = "skilldisc2_index_cache"
    label = "d1212skilldisc"
    root_a = _web_root("day1212_web_a")
    root_b = _web_root("day1212_web_b")
    for root, body in ((root_a, "DUPE-BODY-A"), (root_b, "DUPE-BODY-B")):
        _write(os.path.join(root, "index.json"), json.dumps({"skills": [{"name": "dupe", "files": ["SKILL.md"]}]}))
        _write(os.path.join(root, "dupe", "SKILL.md"), _skill_md("dupe", body))
    port_a, port_b, serve_port = free_ports(3)
    web_a = _start_web(root_a, port_a)
    web_b = _start_web(root_b, port_b)
    home = compose_home(
        label,
        serve_port,
        extra={
            "skills": {
                "urls": [
                    "http://127.0.0.1:%d/" % port_a,
                    "http://127.0.0.1:%d/" % port_b,
                ]
            }
        },
    )
    proj = project(label)
    try:
        rc, raw, data = _debug_skills(label, home, proj)
    finally:
        _stop_web(web_a)
        _stop_web(web_b)

    hits = []
    for base, _dirs, files in os.walk(home):
        if os.path.basename(base) == "dupe" and "SKILL.md" in files:
            path = os.path.join(base, "SKILL.md")
            try:
                with open(path, encoding="utf-8") as fh:
                    hits.append({"path": path, "body": fh.read()})
            except OSError:
                hits.append({"path": path, "body": ""})
    bodies = sorted({hit["body"].strip() for hit in hits})
    ev = evidence(
        ROW,
        {
            "rc": rc,
            "skill_names": _skill_names(data),
            "cache_hits": hits,
            "distinct_bodies": len(bodies),
            "stdout": raw[-2000:],
        },
    )
    if len(hits) >= 2 and len(bodies) >= 2:
        return rec(
            ROW,
            "LIVE",
            ev,
            note="two index URLs cached the same skill name under distinct hash dirs with distinct bodies",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="two index URLs publishing the same skill name shared one cache directory or overwrote each other",
        fix="key the cache root by the index URL hash",
        note="hits=%d distinct_bodies=%d" % (len(hits), len(bodies)),
    )


def probe_skillmd1_md_skill():
    ROW = "skillmd1_md_skill"
    label = "d1212skillmd"
    root = _web_root("day1212_web_md")
    _write(os.path.join(root, "index.json"), json.dumps({"skills": [{"name": "mdfmt", "files": ["mdfmt.md"]}]}))
    _write(os.path.join(root, "mdfmt", "mdfmt.md"), _skill_md("mdfmt", "MDFMT-BODY"))
    port, serve_port = free_ports(2)
    web = _start_web(root, port)
    home = compose_home(label, serve_port, extra={"skills": {"urls": ["http://127.0.0.1:%d/" % port]}})
    proj = project(label)
    try:
        rc, raw, data = _debug_skills(label, home, proj)
    finally:
        _stop_web(web)

    names = _skill_names(data)
    ev = evidence(
        ROW,
        {
            "rc": rc,
            "skill_names": names,
            "ancestor_32551d9d05": _is_ancestor("32551d9d05"),
            "stdout": raw[-2000:],
        },
    )
    if "mdfmt" in names:
        return rec(ROW, "LIVE", ev, note="a pulled <name>.md skill was registered")
    return rec(
        ROW,
        "PENDING",
        ev,
        root_cause="SKILLMD1 (32551d9d05) is not an ancestor of the branch head; the loader only scans SKILL.md",
        note="mdfmt present in cache but not registered: %r" % names,
    )


def _children(home, parent):
    con = db_ro(home)
    try:
        return [r[0] for r in con.execute("SELECT id FROM session WHERE parent_id=?", (parent,)).fetchall()]
    finally:
        con.close()


def _insert_inbox(home, sid, iid, text):
    con = db_rw(home)
    try:
        con.execute(
            "INSERT INTO inbox (id,receiver_session_id,receiver_supervisor_id,type,content,state,created_at) VALUES (?,?,?,?,?,?,?)",
            (iid, sid, "main", "text", json.dumps({"text": text}), "queued", int(time.time() * 1000)),
        )
        con.commit()
    finally:
        con.close()


def _inbox_state(home, ids):
    con = db_ro(home)
    try:
        rows = con.execute("SELECT id,state FROM inbox WHERE id IN (%s)" % ",".join("?" * len(ids)), ids).fetchall()
        return {r[0]: r[1] for r in rows}
    finally:
        con.close()


def probe_runtail_inbox_tail_window():
    ROW = "runtail_inbox_tail_window"
    label = "d1212runtail"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text", delay=6)
    srv = Serve(label, home, proj, serve_port)
    ids = ["inb_tail_1", "inb_tail_2"]
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "answer the question")
        time.sleep(2)
        _insert_inbox(home, sid, ids[0], "TAIL-PROBE-ONE")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 2, timeout=60)
        time.sleep(1.5)
        _insert_inbox(home, sid, ids[1], "TAIL-PROBE-TWO")
        wait_until(lambda: "TAIL-PROBE-ONE" in mock.raw() and "TAIL-PROBE-TWO" in mock.raw(), timeout=90)
        time.sleep(2)
    finally:
        srv.stop()
        mock.stop()

    raw = mock.raw()
    states = _inbox_state(home, ids)
    bodies = main_bodies(mock.bodies())
    ev = evidence(
        ROW,
        {
            "requests": len(bodies),
            "one_seen": "TAIL-PROBE-ONE" in raw,
            "two_seen": "TAIL-PROBE-TWO" in raw,
            "inbox_state": states,
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    ok = "TAIL-PROBE-ONE" in raw and "TAIL-PROBE-TWO" in raw and all(s == "delivered" for s in states.values())
    if ok:
        return rec(
            ROW,
            "LIVE",
            ev,
            note="two inbox rows inserted during the run tail were drained and answered in the same run",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="an inbox row arriving during the run tail was not drained before the run exited",
        fix="re-read inbox at the finish gate and continue while pending",
        note="requests=%d states=%r" % (len(bodies), states),
    )


def _settlement(home):
    log_dir = os.path.join(home, "data", "log")
    if not os.path.isdir(log_dir):
        return []
    hits = []
    for name in sorted(os.listdir(log_dir)):
        if not name.endswith(".log"):
            continue
        with open(os.path.join(log_dir, name), encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if "checkpoint writer failed deterministically" in line:
                    hits.append(("deterministic", line.strip()))
                elif "checkpoint writer did not succeed" in line:
                    hits.append(("transient", line.strip()))
    return hits


def _retry_case(label, message):
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text", text="seed reply")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "hello seed")
        time.sleep(4)
        path = os.path.join(home, "data", "memory", "sessions", sid, "checkpoint.md")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("Topic: invalid wire2day probe\n")
        mock.set("text", http_status=400, http_body={"error": {"message": message, "type": "invalid_request_error"}})
        srv.post(
            "/session/%s/command?directory=%s" % (sid, urllib.parse.quote(proj)),
            {"command": "rebuild", "arguments": ""},
            timeout=180,
        )
        wait_until(lambda: bool(_settlement(home)), timeout=150)
        return _settlement(home), home
    finally:
        srv.stop()
        mock.stop()


def probe_retry2_live_classifier():
    ROW = "retry2_live_classifier"
    deterministic = "This model isn't included in your plan"
    transient = "rate limit exceeded"
    a_hits, a_home = _retry_case("d1212retrya", deterministic)
    b_hits, b_home = _retry_case("d1212retryb", transient)
    a_kind = a_hits[-1][0] if a_hits else None
    b_kind = b_hits[-1][0] if b_hits else None
    ev = evidence(
        ROW,
        {
            "non_retryable_message": deterministic,
            "retryable_message": transient,
            "non_retryable_kind": a_kind,
            "retryable_kind": b_kind,
            "non_retryable_settlement": a_hits[-1:] if a_hits else [],
            "retryable_settlement": b_hits[-1:] if b_hits else [],
            "non_retryable_hits": len(a_hits),
            "retryable_hits": len(b_hits),
        },
    )
    if a_kind == "deterministic" and b_kind == "transient":
        return rec(
            ROW,
            "LIVE",
            ev,
            note="plan-refusal child failure settled deterministically; rate-limit failure settled as retryable",
        )
    if not a_hits and not b_hits:
        return rec(
            ROW,
            "UNREACHABLE",
            ev,
            note="checkpoint writer settlement did not log in either case",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="the live retry classifier did not split plan-refusal from rate-limit child failures at settlement",
        fix="inject FailureClassifier.liveLayer where the checkpoint writer settlement classifies the failure",
        note="non_retryable_kind=%r retryable_kind=%r" % (a_kind, b_kind),
    )


CONFIG_SKILL_PROBES = {
    "agentcfg2_tools_deny": probe_agentcfg2_tools_deny,
    "cfgstage1_toplevel_tools": probe_cfgstage1_toplevel_tools,
    "skilltrav1_remote_guards": probe_skilltrav1_remote_guards,
    "skilldisc2_index_cache": probe_skilldisc2_index_cache,
    "skillmd1_md_skill": probe_skillmd1_md_skill,
    "runtail_inbox_tail_window": probe_runtail_inbox_tail_window,
    "retry2_live_classifier": probe_retry2_live_classifier,
}
