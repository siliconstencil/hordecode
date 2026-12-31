#!/usr/bin/env python3
"""wire probe: first-request bytes for context none/state/fork.

Boots the installed binary against a scratch home and the local mock
provider. Runs four cases: none, state, fork, and an over-budget fork that
must downgrade to state. Each case measures the child's first provider
request and records the result under evidence/.
"""
import json
import sqlite3
import sys

from wire2lib import (
    Mock,
    Serve,
    all_text,
    compose_home,
    db_path,
    evidence,
    free_ports,
    project,
    send_prompt,
    session_id_from_serve,
    system_text,
    tool_names,
    wait_until,
)


def _rows(home, sql, args=()):
    con = sqlite3.connect("file:%s?mode=ro" % db_path(home), uri=True)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def _children(home, parent):
    return [r[0] for r in _rows(home, "SELECT id FROM session WHERE parent_id=? ORDER BY time_created ASC", (parent,))]


def _registry(home, parent):
    return _rows(
        home,
        "SELECT supervisor_id, mode, status, last_outcome, turn_count FROM supervisor_registry WHERE session_id=? ORDER BY mode",
        (parent,),
    )


def _text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(p.get("text", "") for p in content if isinstance(p, dict))
    return ""


def _last_user(body):
    for m in reversed(body.get("messages", [])):
        if m.get("role") == "user":
            return _text(m.get("content"))
    return ""


def _tool_text(bodies):
    out = []
    for b in bodies:
        for m in b.get("messages", []):
            if m.get("role") == "tool":
                out.append(_text(m.get("content")))
    return "\n".join(out)


def _body_bytes(body):
    return len(json.dumps(body, separators=(",", ":")).encode("utf-8"))


def _run_case(label, mode_token, context, filler=""):
    port, serve_port = free_ports(2)
    home = compose_home(label, port, context=context)
    proj = project(label)
    mock = Mock(label, port, "subfork1", ctx=mode_token)
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        prompt = "SUBFORK1-PARENT %s %s" % (mode_token, filler)
        send_prompt(srv, sid, proj, prompt)
        child = wait_until(lambda: (_children(home, sid) or [None])[0], timeout=120)
        got_child = wait_until(
            lambda: True if any("SUBFORK1-CHILD" in _last_user(b) for b in mock.bodies()) else None,
            timeout=120,
        )
        bodies = mock.bodies()
        parent = [b for b in bodies if "SUBFORK1-PARENT" in _last_user(b)]
        kid = [b for b in bodies if "SUBFORK1-CHILD" in _last_user(b)]
        cb = kid[0] if kid else None
        tool_text = _tool_text(parent)
        result = {
            "label": label,
            "mode_token": mode_token,
            "context_window": context,
            "child_session": child,
            "saw_child_turn": bool(got_child),
            "parent_requests": len(parent),
            "child_requests": len(kid),
            "registry": _registry(home, sid) if child else [],
        }
        if cb is not None:
            pmsgs = parent[0]["messages"] if parent else []
            cmsgs = cb.get("messages", [])
            result["child_first_request_bytes"] = _body_bytes(cb)
            result["child_system_bytes"] = len(system_text(cb).encode("utf-8"))
            result["child_tool_count"] = len(tool_names(cb))
            result["child_message_count"] = len(cmsgs)
            result["child_has_parent_marker"] = "SUBFORK1-PARENT" in all_text(cb)
            result["child_task_framed"] = "FORKED SUBAGENT" in _last_user(cb)
            result["prefix_equals_parent"] = bool(pmsgs) and cmsgs[: len(pmsgs)] == pmsgs
            result["downgrade_note"] = 'downgraded to "state"' in tool_text
            if parent:
                result["parent_first_request_bytes"] = _body_bytes(parent[0])
                result["system_equals_parent"] = system_text(cb) == system_text(parent[0])
        evidence("subfork1_%s" % label, result)
        return result
    finally:
        srv.stop()
        mock.stop()


CASES = [
    ("none", "none", 128000, ""),
    ("state", "state", 128000, ""),
    ("fork", "fork", 128000, ""),
    ("forkbig", "fork", 40000, ""),
]


def probe_subfork1():
    """Registered wire2 row: fork keeps the parent prefix and system prompt; over budget downgrades."""
    rec = sys.modules["__main__"].rec
    row = "SUBFORK1 supervisor spawn context fork keeps the parent prefix; over-budget fork downgrades to state"
    by = {label: _run_case(label, token, context, pad) for label, token, context, pad in CASES}
    ev = evidence("subfork1_probe", by)
    plain = all(by[k].get("child_session") and by[k].get("child_requests") for k in ("none", "state"))
    fork = (
        by["fork"].get("prefix_equals_parent") is True
        and by["fork"].get("system_equals_parent") is True
        and by["fork"].get("child_task_framed") is True
    )
    unframed = all(by[k].get("child_task_framed") is False for k in ("none", "state", "forkbig"))
    big = by["forkbig"].get("downgrade_note") is True and by["forkbig"].get("prefix_equals_parent") is False
    note = "plain=%s unframed=%s fork_framed=%s fork_prefix=%s fork_system=%s forkbig_downgrade=%s forkbig_prefix=%s" % (
        plain,
        unframed,
        by["fork"].get("child_task_framed"),
        by["fork"].get("prefix_equals_parent"),
        by["fork"].get("system_equals_parent"),
        by["forkbig"].get("downgrade_note"),
        by["forkbig"].get("prefix_equals_parent"),
    )
    if plain and unframed and fork and big:
        return rec(row, "LIVE", ev, note=note)
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="packages/supervisor spawn fork path did not keep the parent prefix or did not downgrade over budget",
        fix="restore the parent prefix on fork and the over-budget downgrade to state",
        note=note,
    )


def main():
    results = []
    for label, token, context, pad in CASES:
        results.append(_run_case(label, token, context, pad))
    print(json.dumps(results, indent=2))
    evidence("subfork1_all", results)


if __name__ == "__main__":
    sys.exit(main())
