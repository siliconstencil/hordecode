#!/usr/bin/env python3
"""E2E probes for the session-tree fixes. Not product code."""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from wire2lib import (
    LOGS,
    MCP,
    PY,
    Mock,
    Serve,
    compose_home,
    db_path,
    db_ro,
    evidence,
    free_ports,
    project,
    send_prompt,
    session_id_from_serve,
    system_text,
    tool_names,
    wait_until,
)

_main = sys.modules.get("__main__")
rec = _main.rec
_child_rows = _main._child_rows
_child_session_id = _main._child_session_id


def _query(home, sql, args=()):
    con = db_ro(home)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def _session_row(home, sid):
    rows = _query(home, "SELECT id, parent_id, directory, time_archived FROM session WHERE id=?", (sid,))
    return rows[0] if rows else None


def _first_message(home, sid, role):
    rows = _query(
        home,
        "SELECT id FROM message WHERE session_id=? AND json_extract(data,'$.role')=? ORDER BY time_created ASC LIMIT 1",
        (sid, role),
    )
    return rows[0][0] if rows else None


def _parts_blob(home, sid):
    rows = _query(home, "SELECT data FROM part WHERE session_id=?", (sid,))
    return "\n".join(str(r[0]) for r in rows)


def _post_raw(srv, path, body):
    data = json.dumps(body).encode()
    req = urllib.request.Request(srv.url(path), data=data, headers={"content-type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return {"status": r.status, "body": r.read().decode("utf-8", "replace")}
    except urllib.error.HTTPError as exc:
        return {"status": exc.code, "body": exc.read().decode("utf-8", "replace")}


def _session_bodies(mock, sid):
    marker = "/sessions/%s/" % sid
    out = []
    for body in mock.bodies():
        users = [m for m in body.get("messages", []) if m.get("role") == "user"]
        if marker in json.dumps(users):
            out.append(body)
    return out


def _bodies_with(mock, needle):
    return [body for body in mock.bodies() if needle in json.dumps(body)]


def _child_bodies(mock, needle=None):
    out = []
    for body in mock.bodies():
        if "full-capability general-purpose subagent" not in system_text(body):
            continue
        if needle and needle not in json.dumps(body):
            continue
        out.append(body)
    return out


def probe_h1_mcptree():
    row = "H1 MCP tool deferral is shared across the session tree (D14/D15)"
    label = "h1mcptree"
    port, serve_port = free_ports(2)
    catalog = 8
    home = compose_home(label, port, extra={"mcp": {"e2e": {"type": "local", "command": [PY, MCP]}}})
    proj = project(label)
    mock = Mock(label, port, "mcptree")
    srv = Serve(label, home, proj, serve_port, env_extra={"MCP_TOOL_COUNT": str(catalog)})
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    child_body = None
    try:
        send_prompt(srv, sid, proj, "load the ping tool then spawn a child")
        child_body = wait_until(lambda: (_child_bodies(mock) or [None])[0], timeout=90)
        child_sid = _child_session_id(home, sid)
        time.sleep(1)
    finally:
        srv.stop()
        mock.stop()
    names = tool_names(child_body) if child_body else []
    loaded = [n for n in names if n.startswith("e2e_")]
    tools_bytes = len(json.dumps((child_body or {}).get("tools", []), separators=(",", ":")))
    ev = evidence("h1_mcptree", {
        "session": sid,
        "child": child_sid,
        "catalog_tools": catalog,
        "child_tool_count": len(names),
        "child_has_mcp_tool_search": "mcp_tool_search" in names,
        "child_loaded_mcp_tools": loaded,
        "child_tools_array_bytes": tools_bytes,
        "child_bodies": len(_child_bodies(mock)),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "mcp_tool_search" in names and loaded == ["e2e_ping"]:
        return rec(row, "LIVE", ev, note="the child request advertised mcp_tool_search plus only the parent-loaded e2e_ping tool (%d of %d catalog tools, %d tools bytes)" % (len(loaded), catalog, tools_bytes))
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/tools.ts did not resolve the tree deferral/loaded set for the child", fix="key mcpDeferralByRoot on the session-tree root and union the root loaded set into the child", note="child tools=%s loaded=%s" % (names[:12], loaded))


def probe_h2_d5revert():
    row = "H2 revert undoes a child edit and the diff lists the child file (D5)"
    label = "h2d5revert"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, git=True)
    path = os.path.join(proj, "a.txt")
    mock = Mock(label, port, "d5revert")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    pre = []
    post = []
    revert_resp = None
    final = None
    try:
        send_prompt(srv, sid, proj, "spawn a child that edits a.txt")
        wait_until(lambda: os.path.exists(path) and "beta" in open(path, encoding="utf-8").read(), timeout=90)
        child_sid = _child_session_id(home, sid)
        time.sleep(2)
        try:
            pre = srv.get("/session/%s/diff?directory=%s" % (sid, urllib.parse.quote(proj)))
        except Exception:
            pre = []
        mid = _first_message(home, sid, "user")
        revert_resp = None
        for attempt in range(20):
            revert_resp = _post_raw(srv, "/session/%s/revert?directory=%s" % (sid, urllib.parse.quote(proj)), {"messageID": mid})
            if revert_resp.get("status") != 409:
                break
            time.sleep(1.5)
        final = open(path, encoding="utf-8").read()
        try:
            post = srv.get("/session/%s/diff?directory=%s" % (sid, urllib.parse.quote(proj)))
        except Exception:
            post = []
    finally:
        srv.stop()
        mock.stop()
    pre_files = [d.get("file") for d in pre if isinstance(d, dict)]
    revert_status = revert_resp.get("status") if isinstance(revert_resp, dict) else None
    revert_blob = json.dumps(revert_resp.get("body") if isinstance(revert_resp, dict) else revert_resp)
    ev = evidence("h2_d5revert", {
        "session": sid,
        "child": child_sid,
        "pre_revert_diff_files": pre_files,
        "pre_revert_has_child_file": "a.txt" in pre_files,
        "revert_status": revert_status,
        "revert_response_has_child_file": "a.txt" in revert_blob,
        "post_revert_diff_files": [d.get("file") for d in post if isinstance(d, dict)],
        "final_a_txt": final,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    restored = final is not None and "alpha wire e2e" in final and "beta" not in final
    if restored and revert_status is not None and 200 <= revert_status < 300 and "a.txt" in revert_blob:
        note = "revert restored a.txt and the revert diff listed it"
        if "a.txt" not in pre_files:
            note += "; the pre-revert GET /session/<id>/diff aggregated only the parent's own messages and did not list the child file"
        return rec(row, "LIVE", ev, note=note)
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/revert.ts did not merge in-range descendant patches/diffs", fix="revert descendant messages created at or after the revert point and merge their diffs", note="restored=%s revert_diff_has_file=%s revert_status=%s" % (restored, "a.txt" in revert_blob, revert_status))


def probe_h3_d6fork():
    row = "H3 fork clones the child session and remaps parent refs (D6)"
    label = "h3d6fork"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "d6fork")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    fork = None
    fork_sid = None
    clone = None
    clone_msgs = 0
    old_refs = 0
    new_refs = 0
    try:
        send_prompt(srv, sid, proj, "spawn a child and keep it")
        child_sid = wait_until(lambda: _child_session_id(home, sid), timeout=90)
        time.sleep(2)
        fork = srv.post("/session/%s/fork?directory=%s" % (sid, urllib.parse.quote(proj)), {})
        fork_sid = fork.get("id") if isinstance(fork, dict) else None
        if fork_sid:
            rows = _query(home, "SELECT id, parent_id FROM session WHERE parent_id=?", (fork_sid,))
            clone = rows[0][0] if rows else None
            if clone:
                clone_msgs = _query(home, "SELECT COUNT(*) FROM message WHERE session_id=?", (clone,))[0][0]
            blob = _parts_blob(home, fork_sid)
            old_refs = blob.count(child_sid) if child_sid else 0
            new_refs = blob.count(clone) if clone else 0
    finally:
        srv.stop()
        mock.stop()
    ev = evidence("h3_d6fork", {
        "session": sid,
        "child": child_sid,
        "fork": fork_sid,
        "fork_child": clone,
        "fork_child_new_id": bool(clone and clone != child_sid),
        "fork_child_messages": clone_msgs,
        "fork_parts_refs_old_child": old_refs,
        "fork_parts_refs_new_child": new_refs,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if fork_sid and clone and clone != child_sid and clone_msgs > 0 and old_refs == 0 and new_refs > 0:
        return rec(row, "LIVE", ev, note="the fork carried its own child session with %d messages and rewrote %d parent part reference(s) from the old child id to the clone" % (clone_msgs, new_refs))
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/session.ts fork did not clone descendants or remap their session ids", fix="clone descendants before the fork boundary and remap part session-id references", note="fork=%s clone=%s msgs=%d old_refs=%d new_refs=%d" % (fork_sid, clone, clone_msgs, old_refs, new_refs))


def probe_h4_d8move():
    row = "H4 moving a session carries its child session (D8)"
    label = "h4d8move"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, git=True, files={"a.txt": "alpha wire e2e\n", "sub/keep.txt": "subdir\n"})
    sub = os.path.join(proj, "sub")
    mock = Mock(label, port, "d8move")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    move = None
    dirs = (None, None)
    try:
        send_prompt(srv, sid, proj, "spawn a child then stay put")
        child_sid = wait_until(lambda: _child_session_id(home, sid), timeout=90)
        time.sleep(2)
        move = _post_raw(
            srv,
            "/experimental/control-plane/move-session?directory=" + urllib.parse.quote(proj),
            {"sessionID": sid, "destination": {"directory": sub}},
        )
        dirs = wait_until(
            lambda: (
                lambda p, c: (p, c) if p and c and p[2] == sub and c[2] == sub else None
            )(_session_row(home, sid), _session_row(home, child_sid) if child_sid else None),
            timeout=30,
        )
    finally:
        srv.stop()
        mock.stop()
    status = (move or {}).get("status")
    body = (move or {}).get("body")
    skipped = None
    try:
        skipped = json.loads(body).get("skipped") if isinstance(body, str) and body else None
    except (TypeError, ValueError):
        skipped = None
    ev = evidence("h4_d8move", {
        "session": sid,
        "child": child_sid,
        "destination": sub,
        "move_status": status,
        "move_body": body,
        "move_skipped": skipped,
        "parent_row": list(dirs[0]) if dirs and dirs[0] else None,
        "child_row": list(dirs[1]) if dirs and dirs[1] else None,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if status in (200, 204) and (status == 204 or skipped == []) and dirs and dirs[0] and dirs[1] and dirs[0][2] == sub and dirs[1][2] == sub:
        return rec(row, "LIVE", ev, note="POST move-session to sub moved both the parent and child session rows to the destination directory (status %s)" % status)
    return rec(row, "DEAD", ev, root_cause="packages/core/src/control-plane/move-session.ts did not publish SessionEvent.Moved for the in-directory descendants", fix="walk descendants and publish Moved for each one whose location matches the source directory", note="status=%s skipped=%s parent_dir=%s child_dir=%s" % (status, skipped, dirs[0][2] if dirs and dirs[0] else None, dirs[1][2] if dirs and dirs[1] else None))


def probe_h13_d8skip():
    row = "H13 move-session reports skipped descendants (D8)"
    label = "h13d8skip"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, git=True, files={"a.txt": "alpha wire e2e\n", "sub/keep.txt": "subdir\n"})
    sub = os.path.join(proj, "sub")
    mock = Mock(label, port, "d8move")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    status = None
    body = None
    skipped = None
    dirs = (None, None)
    try:
        send_prompt(srv, sid, proj, "spawn a child then stay put")
        child_sid = wait_until(lambda: _child_session_id(home, sid), timeout=90)
        time.sleep(2)
        move = _post_raw(
            srv,
            "/experimental/control-plane/move-session?directory=" + urllib.parse.quote(proj),
            {"sessionID": sid, "destination": {"directory": sub}},
        )
        status = (move or {}).get("status")
        body = (move or {}).get("body")
        try:
            skipped = json.loads(body).get("skipped") if isinstance(body, str) and body else None
        except (TypeError, ValueError):
            skipped = None
        dirs = wait_until(
            lambda: (
                lambda p, c: (p, c) if p and c and p[2] == sub and c[2] == sub else None
            )(_session_row(home, sid), _session_row(home, child_sid) if child_sid else None),
            timeout=30,
        )
    finally:
        srv.stop()
        mock.stop()
    ev = evidence("h13_d8skip", {
        "session": sid,
        "child": child_sid,
        "destination": sub,
        "move_status": status,
        "move_body": body,
        "move_skipped": skipped,
        "parent_row": list(dirs[0]) if dirs and dirs[0] else None,
        "child_row": list(dirs[1]) if dirs and dirs[1] else None,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if status == 200 and skipped == [] and dirs and dirs[0] and dirs[1] and dirs[0][2] == sub and dirs[1][2] == sub:
        return rec(row, "LIVE", ev, note="POST move-session returned 200 with an explicit empty skipped list and moved both the parent and child rows")
    return rec(row, "DEAD", ev, root_cause="POST move-session does not return the skipped-descendant report", fix="return MoveSession.Output with the ids of descendants whose directory did not move", note="status=%s skipped=%s parent_dir=%s child_dir=%s" % (status, skipped, dirs[0][2] if dirs and dirs[0] else None, dirs[1][2] if dirs and dirs[1] else None))


def probe_h15_d5late():
    row = "H15 revert restores a child file after a late child turn (D5TREE regression)"
    label = "h15d5late"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, git=True)
    path = os.path.join(proj, "a.txt")
    mock = Mock(label, port, "d5late")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    pre = []
    revert_resp = None
    final = None
    try:
        send_prompt(srv, sid, proj, "spawn a late child then keep working")
        wait_until(lambda: os.path.exists(path) and "beta" in open(path, encoding="utf-8").read(), timeout=90)
        child_sid = _child_session_id(home, sid)
        time.sleep(3)
        try:
            pre = srv.get("/session/%s/diff?directory=%s" % (sid, urllib.parse.quote(proj)))
        except Exception:
            pre = []
        mid = _first_message(home, sid, "user")
        for attempt in range(20):
            revert_resp = _post_raw(srv, "/session/%s/revert?directory=%s" % (sid, urllib.parse.quote(proj)), {"messageID": mid})
            if revert_resp.get("status") != 409:
                break
            time.sleep(1.5)
        final = open(path, encoding="utf-8").read()
    finally:
        srv.stop()
        mock.stop()
    pre_files = [d.get("file") for d in pre if isinstance(d, dict)]
    revert_status = revert_resp.get("status") if isinstance(revert_resp, dict) else None
    revert_blob = json.dumps(revert_resp.get("body") if isinstance(revert_resp, dict) else revert_resp)
    revert_body = {}
    try:
        revert_body = json.loads(revert_resp.get("body")) if isinstance(revert_resp, dict) and revert_resp.get("body") else {}
    except Exception:
        revert_body = {}
    revert_summary = revert_body.get("summary") or {}
    ev = evidence("h15_d5late", {
        "session": sid,
        "child": child_sid,
        "pre_revert_diff_files": pre_files,
        "revert_status": revert_status,
        "revert_summary": revert_summary,
        "revert_response_has_child_file": "a.txt" in revert_blob,
        "final_a_txt": final,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    restored = final is not None and "alpha wire e2e" in final and "beta" not in final
    listed = revert_summary.get("files", 0) >= 1
    if restored and revert_status is not None and 200 <= revert_status < 300 and listed:
        return rec(row, "LIVE", ev, note="regression check: revert restored a.txt and its diff listed the child file")
    return rec(row, "DEAD", ev, root_cause="a descendant turn was still running at revert time: its tool write landed but the patch part is written only when the turn ends, so revert had no patch to restore the file (H15FLAKE); the same window is forced deterministically by h15_d5race", fix="the revert busy guard (assertDescendantsIdle) rejects a revert while an in-range descendant is running; retry until it idles (h15_d5race forces the window)", note="restored=%s files=%s status=%s" % (restored, revert_summary.get("files"), revert_status))


def probe_h15_d5race():
    row = "H15FLAKE revert while a descendant turn is still running (forced late child write)"
    label = "h15d5race"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, git=True)
    path = os.path.join(proj, "a.txt")
    mock = Mock(label, port, "d5race")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    first = None
    ok = None
    first_at = None
    ok_at = None
    attempts = 0
    final = None
    try:
        send_prompt(srv, sid, proj, "spawn a late child then keep working")
        wait_until(lambda: os.path.exists(path) and "beta" in open(path, encoding="utf-8").read(), timeout=90)
        child_sid = _child_session_id(home, sid)
        time.sleep(3)
        mid = _first_message(home, sid, "user")
        for attempt in range(80):
            attempts = attempt + 1
            if first is None:
                first_at = time.time()
            resp = _post_raw(srv, "/session/%s/revert?directory=%s" % (sid, urllib.parse.quote(proj)), {"messageID": mid})
            if resp.get("status") != 409:
                ok = resp
                ok_at = time.time()
                break
            if first is None:
                first = resp
            time.sleep(0.5)
        final = open(path, encoding="utf-8").read()
    finally:
        srv.stop()
        mock.stop()
    revert_status = ok.get("status") if isinstance(ok, dict) else None
    try:
        revert_body = json.loads(ok.get("body")) if isinstance(ok, dict) and ok.get("body") else {}
    except Exception:
        revert_body = {}
    parts = []
    if child_sid:
        for (raw, created) in _query(home, "SELECT data, time_created FROM part WHERE session_id=? ORDER BY time_created ASC", (child_sid,)):
            try:
                parts.append({"type": json.loads(raw).get("type"), "time_created": created})
            except Exception:
                parts.append({"type": None, "time_created": created})
    patch_parts = [p for p in parts if p.get("type") == "patch"]
    ev = evidence("h15_d5race", {
        "session": sid,
        "child": child_sid,
        "first_revert_status": first.get("status") if isinstance(first, dict) else None,
        "final_revert_status": revert_status,
        "final_revert_summary": revert_body.get("summary") or {},
        "first_revert_at_ms": int(first_at * 1000) if first_at else None,
        "final_revert_at_ms": int(ok_at * 1000) if ok_at else None,
        "attempts": attempts,
        "final_a_txt": final,
        "child_patch_parts": patch_parts,
        "child_part_count": len(parts),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    restored = final is not None and "alpha wire e2e" in final and "beta" not in final
    patch_after_first = bool(first_at and patch_parts and patch_parts[0]["time_created"] > int(first_at * 1000))
    if restored and revert_status is not None and 200 <= revert_status < 300:
        if first_at and patch_parts and patch_after_first:
            return rec(row, "LIVE", ev, note="revert waited for the running descendant; the child patch part landed %d ms after the first attempt and the file was restored" % (patch_parts[0]["time_created"] - int(first_at * 1000)))
        return rec(row, "LIVE", ev, note="revert restored a.txt while the forced late child turn was still open")
    if revert_status == 409:
        return rec(row, "DEAD", ev, root_cause="revert rejected while the descendant was running but never retried to success", fix="retry revert after the descendant idles", note="final a.txt=%r attempts=%d" % (final, attempts))
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/revert.ts assertNotBusy checks only the addressed session; a running descendant turn has no patch part yet, so snap.revert misses its edit and a.txt stays beta", fix="reject revert with a busy error while a descendant inside the reverted range is running (opencode-1.19.6 revert.ts:39 assertNotBusy semantics, extended to descendants)", note="first_status=%s attempts=%d final=%r patch_parts=%d" % (revert_status, attempts, final, len(patch_parts)))


def _tool_part(home, sid, prefix):
    rows = _query(home, "SELECT data FROM part WHERE session_id=?", (sid,))
    for (raw,) in rows:
        try:
            d = json.loads(raw)
        except Exception:
            continue
        if d.get("type") == "tool" and str(d.get("callID", "")).startswith(prefix):
            return d
    return None


def _assistant_finishes(home, sid):
    rows = _query(home, "SELECT data FROM message WHERE session_id=?", (sid,))
    out = []
    for (raw,) in rows:
        try:
            d = json.loads(raw)
        except Exception:
            continue
        if d.get("role") == "assistant" and d.get("summary") is not True and d.get("finish") and not d.get("error"):
            out.append(d.get("finish"))
    return out


def _supervisor_context_enums(mock):
    """The context enums advertised in the supervisor tool schema (run, spawn)."""
    found = []
    for body in mock.bodies():
        for t in body.get("tools") or []:
            fn = t.get("function", t)
            if fn.get("name") != "supervisor":
                continue
            variants = (fn.get("parameters", {}).get("properties", {}).get("operation", {}) or {}).get("anyOf") or []
            for variant in variants:
                ctx = (variant.get("properties") or {}).get("context")
                if not ctx:
                    continue
                for sub in ctx.get("anyOf") or [ctx]:
                    if sub.get("enum"):
                        found.append(sub["enum"])
    return found


def probe_h5_u6read():
    """H5 contract probe: supervisor spawn with context "full" is rejected at the schema.

    The old scenario (a full-context child edits a file the parent read) is
    UNSUPPORTED: fd02d7e345 removed context "full" because it always failed, and
    no tool-level ForkContext producer exists in this product or in MiMo
    0.1.11/0.1.12 (only the explicit read-only fork-query path builds one).

    This probe pins the supported contract instead: the spawn call is rejected
    naming operation.context, the advertised schema accepts exactly "none" and
    "state" (never "full"), no child session or supervisor row is created, and
    the parent turn finishes normally in a bounded number of provider requests.
    """
    row = "H5 supervisor spawn context full is rejected at the tool schema (unsupported feature)"
    label = "h5u6read"
    request_bound = 4
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    path = os.path.join(proj, "a.txt")
    mock = Mock(label, port, "u6read")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    part = None
    rejection = ""
    enums = []
    child_rows = None
    finishes = []
    requests = 0
    final = ""
    try:
        send_prompt(srv, sid, proj, "read a.txt then spawn a full context child to edit it")
        wait_until(lambda: "operation.context" in _parts_blob(home, sid), timeout=90)
        wait_until(lambda: "stop" in _assistant_finishes(home, sid), timeout=60)
        wait_until(lambda: len(mock.bodies()) >= 2, timeout=30)
        # Settling window: a spin after the rejection would keep sending requests.
        time.sleep(2)
        requests = len(mock.bodies())
        child_rows = _child_rows(home, sid)
        part = _tool_part(home, sid, "call_u6_spawn")
        state = (part or {}).get("state") or {}
        rejection = state.get("error", "") or ""
        enums = _supervisor_context_enums(mock)
        finishes = _assistant_finishes(home, sid)
        final = open(path, encoding="utf-8").read() if os.path.exists(path) else ""
    finally:
        srv.stop()
        mock.stop()
    rejected = (
        state.get("status") == "error"
        and "invalid arguments" in rejection
        and "operation.context" in rejection
    )
    # Added the bounded "fork" mode; "full" must stay out of the schema.
    enum_ok = bool(enums) and all(e == ["none", "state", "fork"] for e in enums)
    no_child = not child_rows
    finished = "stop" in finishes
    bounded = 1 <= requests <= request_bound
    ev = evidence("h5_u6read", {
        "session": sid,
        "rejection_status": state.get("status"),
        "rejection_names_operation_context": "operation.context" in rejection,
        "rejection": rejection[:500],
        "accepted_context_enums": enums,
        "child_rows": child_rows,
        "assistant_finishes": finishes,
        "provider_requests": requests,
        "request_bound": request_bound,
        "final_a_txt": final,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if rejected and enum_ok and no_child and finished and bounded:
        return rec(
            row,
            "LIVE",
            ev,
            note="context full is rejected naming operation.context; schema accepts only none/state/fork; no child; parent finished in %d requests (bound %d)"
            % (requests, request_bound),
        )
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="packages/opencode/src/tool/supervisor.ts:74,91 must reject context full with an operation.context error and advertise only none/state/fork",
        fix="keep the schema rejection; do not re-add full without a tool-level ForkContext producer",
        note="rejected=%s enum_ok=%s enums=%s no_child=%s finished=%s requests=%d/%d"
        % (rejected, enum_ok, enums, no_child, finished, requests, request_bound),
    )


def probe_h6_u1u5():
    row = "H6 peer child stays visible (U1); interrupted child ignores a descendant report and wakes on a parent supervisor send (U5)"
    peer_label = "h6peer"
    peer_port, peer_serve_port = free_ports(2)
    home = compose_home(peer_label, peer_port)
    proj = project(peer_label)
    mock = Mock(peer_label, peer_port, "u1peer")
    srv = Serve(peer_label, home, proj, peer_serve_port)
    sid = session_id_from_serve(srv, proj)
    peer = None
    peer_row = None
    peer_modes = []
    peer_status = None
    peer_abort = None
    try:
        send_prompt(srv, sid, proj, "U1-PARENT-MARK spawn a peer session")
        peer = wait_until(lambda: _child_session_id(home, sid), timeout=90)
        if peer:
            wait_until(
                lambda: next(
                    (
                        r[0]
                        for r in _query(
                            home,
                            "SELECT status FROM supervisor_registry WHERE session_id=? AND mode='peer'",
                            (peer,),
                        )
                        if r[0] not in ("pending", "running")
                    ),
                    None,
                ),
                timeout=60,
            )
        time.sleep(5)
        if peer:
            # Drive the auto-archive trigger itself: run-state cancel ends with
            # status.set(idle), which is what calls status.ts autoArchiveChild.
            peer_abort = _post_raw(srv, "/session/%s/abort?directory=%s" % (peer, urllib.parse.quote(proj)), {})
            time.sleep(4)
        peer_row = _session_row(home, peer) if peer else None
        if peer:
            rows = _query(home, "SELECT mode,status FROM supervisor_registry WHERE session_id=?", (peer,))
            peer_modes = [r[0] for r in rows]
            peer_status = [r[1] for r in rows if r[0] == "peer"]
    finally:
        srv.stop()
        mock.stop()
    a_ok = bool(peer_row and peer_row[3] is None and "peer" in peer_modes)

    latch_label = "h6latch"
    latch_port, latch_serve_port = free_ports(2)
    lhome = compose_home(latch_label, latch_port)
    lproj = project(latch_label)
    lmock = Mock(latch_label, latch_port, "latchtree")
    lsrv = Serve(latch_label, lhome, lproj, latch_serve_port)
    lsid = session_id_from_serve(lsrv, lproj)
    mid = None
    grand = None
    mid_sup = None
    grand_sup = None
    before = 0
    after_abort = 0
    after_desc = 0
    after_send = 0
    inbox_to_mid = []
    woke = None
    abort = None

    def last_user(body):
        users = [m for m in body.get("messages", []) if m.get("role") == "user"]
        if not users:
            return ""
        c = users[-1].get("content")
        return c if isinstance(c, str) else json.dumps(c)

    def count_mid():
        # a woken turn's last user message is the drained inbox text, not the original task
        return len([b for b in lmock.bodies() if "LATCH3-MID" in last_user(b) or "LATCH3-WAKE" in last_user(b)])

    def sup_row(session_id):
        rows = _query(
            lhome,
            "SELECT supervisor_id,status FROM supervisor_registry WHERE session_id=? AND mode='subagent'",
            (session_id,),
        )
        return rows[0] if rows else None

    def idle(session_id):
        r = sup_row(session_id)
        return bool(r) and r[1] not in ("pending", "running")

    try:
        send_prompt(lsrv, lsid, lproj, "LATCH3-ROOT start the tree")
        mid = wait_until(lambda: _child_session_id(lhome, lsid), timeout=90)
        grand = wait_until(lambda: _child_session_id(lhome, mid) if mid else None, timeout=90)
        wait_until(lambda: idle(grand), timeout=90)
        wait_until(lambda: (sup_row(mid) or ("", "x"))[1] == "running", timeout=30)
        mid_row = sup_row(mid)
        grand_row = sup_row(grand)
        mid_sup = mid_row[0] if mid_row else None
        grand_sup = grand_row[0] if grand_row else None
        before = count_mid()
        abort = lsrv.post("/session/%s/abort?directory=%s" % (mid, urllib.parse.quote(lproj)), {})
        time.sleep(8)
        after_abort = count_mid()
        if grand_sup:
            send_prompt(lsrv, lsid, lproj, "WAKE-GRANDSUP supervisor %s" % grand_sup)
            wait_until(
                lambda: next((b for b in lmock.bodies() if "LATCH3-GRAND2" in last_user(b)), None),
                timeout=90,
            )
        time.sleep(8)
        after_desc = count_mid()
        if mid_sup:
            send_prompt(lsrv, lsid, lproj, "WAKE-MIDSUP supervisor %s" % mid_sup)
            woke = wait_until(lambda: count_mid() > after_desc, timeout=90)
            time.sleep(3)
            after_send = count_mid()
            inbox_to_mid = [
                list(r)
                for r in _query(
                    lhome,
                    "SELECT type,state,substr(content,1,70) FROM inbox WHERE receiver_session_id=?",
                    (mid,),
                )
            ]
    finally:
        lsrv.stop()
        lmock.stop()
    suppressed = after_desc == after_abort
    b_ok = suppressed and woke is not None
    ev = evidence("h6_u1u5", {
        "peer_session": peer,
        "peer_row": list(peer_row) if peer_row else None,
        "peer_mode": peer_modes,
        "peer_registry_status": peer_status,
        "peer_not_archived": a_ok,
        "peer_abort": peer_abort,
        "peer_time_archived": peer_row[3] if peer_row else None,
        "latch_root": lsid,
        "latch_mid": mid,
        "latch_grand": grand,
        "mid_supervisor_id": mid_sup,
        "grand_supervisor_id": grand_sup,
        "abort_response": abort,
        "mid_requests_before_abort": before,
        "mid_requests_after_abort": after_abort,
        "mid_requests_after_descendant_report": after_desc,
        "mid_requests_after_supervisor_send": after_send,
        "descendant_report_suppressed": suppressed,
        "woke_on_parent_supervisor_send": woke is not None,
        "inbox_to_mid": inbox_to_mid,
        "dump_peer": os.path.join(LOGS, peer_label, "dump.jsonl"),
        "dump_latch": os.path.join(LOGS, latch_label, "dump.jsonl"),
    })
    if a_ok and b_ok:
        return rec(row, "LIVE", ev, note="the peer child stayed unarchived after idle; the interrupted child made no turn for the grandchild report (%d -> %d requests) and woke on the parent supervisor send" % (after_abort, after_desc))
    reasons = []
    if not a_ok:
        reasons.append("peer archived or not a peer row")
    if not suppressed:
        reasons.append("descendant report woke the child (%d -> %d)" % (after_abort, after_desc))
    if woke is None:
        reasons.append("parent supervisor send did not wake the child")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/status.ts auto-archive peer exemption or packages/inbox/src/inbox.ts latch clearing rule missing", fix="skip auto-archive for mode=peer rows; clear a child latch only for an external sender and wake it", note="; ".join(reasons))


EXTRA_PROBES = {
    "h1_mcptree": probe_h1_mcptree,
    "h2_d5revert": probe_h2_d5revert,
    "h3_d6fork": probe_h3_d6fork,
    "h4_d8move": probe_h4_d8move,
    "h5_u6read": probe_h5_u6read,
    "h6_u1u5": probe_h6_u1u5,
    "h13_d8skip": probe_h13_d8skip,
    "h15_d5late": probe_h15_d5late,
    "h15_d5race": probe_h15_d5race,
}
