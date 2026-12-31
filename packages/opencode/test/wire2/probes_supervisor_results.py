#!/usr/bin/env python3
"""E2E probes for the result fixes. Not product code.

CANCEL: `supervisor cancel` on a child that already finished returns the child's
        terminal success, not `idle` and not a contradictory `cancelled`.
WAIT:   `supervisor wait` on a finished child reports a terminal status
        (`success`) with lastOutcome and result, not `idle`.
SENDTXT: `session send` to a supervisor child refuses with text that says it
        targets peers and points at `supervisor send`.
"""
import json
import os
import sys

from wire2lib import (
    Mock,
    Serve,
    compose_home,
    db_ro,
    evidence,
    free_ports,
    project,
    send_prompt,
    session_id_from_serve,
    wait_until,
)

_main = sys.modules.get("__main__")
rec = _main.rec


def _query(home, sql, args=()):
    con = db_ro(home)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def _children(home, parent):
    return [r[0] for r in _query(home, "SELECT id FROM session WHERE parent_id=? ORDER BY time_created ASC", (parent,))]


def _registry(home, sid):
    rows = _query(
        home,
        "SELECT supervisor_id, mode, status, last_outcome, turn_count FROM supervisor_registry WHERE session_id=? ORDER BY mode",
        (sid,),
    )
    return [list(r) for r in rows]


def _subagent_id(home, sid):
    rows = _query(home, "SELECT supervisor_id FROM supervisor_registry WHERE session_id=? AND mode='subagent'", (sid,))
    return rows[0][0] if rows else None


def _tool_messages(mock):
    for body in mock.bodies():
        for message in body.get("messages", []):
            if message.get("role") != "tool":
                continue
            content = message.get("content")
            yield content if isinstance(content, str) else json.dumps(content)


def _tool_objects(mock):
    out = []
    for text in _tool_messages(mock):
        try:
            data = json.loads(text)
        except Exception:
            continue
        if isinstance(data, dict):
            out.append(data)
    return out


def _spawn_child(srv, home, proj, sid, marker):
    send_prompt(srv, sid, proj, "%s spawn a child" % marker)
    return wait_until(lambda: (_children(home, sid) or [None])[0], timeout=90)


def probe_sys2_cancel():
    row = "SYS2-CANCEL cancel on a finished child returns its terminal success, not idle or cancelled"
    label = "sys2cancel"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "sys2")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child = None
    sup = None
    cancel = None
    try:
        child = _spawn_child(srv, home, proj, sid, "SYS2-PARENT-SPAWN")
        if child:
            sup = _subagent_id(home, child)
            wait_until(lambda: any(r[3] == "success" for r in _registry(home, child)), timeout=90)
            send_prompt(srv, sid, proj, "SYS2-PARENT-CANCEL %s" % sup)
            wait_until(
                lambda: any(o.get("supervisor_id") == sup and "lastOutcome" in o for o in _tool_objects(mock)),
                timeout=60,
            )
            for obj in _tool_objects(mock):
                if obj.get("supervisor_id") == sup and "lastOutcome" in obj:
                    cancel = obj
        reg = _registry(home, child) if child else []
    finally:
        srv.stop()
        mock.stop()
    ev = evidence(
        "sys2_cancel_result",
        {
            "parent": sid,
            "child": child,
            "supervisor_id": sup,
            "registry": reg,
            "cancel_result": cancel,
            "dump": os.path.join(str(os.path.dirname(mock.dump)), "dump.jsonl"),
        },
    )
    if cancel and cancel.get("status") == "success" and cancel.get("lastOutcome") == "success":
        return rec(row, "LIVE", ev, note="cancel on the finished child returned status success with lastOutcome success")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the cancel tool returned idle/cancelled instead of the child's already-recorded terminal state",
        note="cancel_result=%s" % json.dumps(cancel),
    )


def probe_sys2_waitidle():
    row = "SYS2-WAITIDLE wait on a finished child reports terminal success with lastOutcome and result"
    label = "sys2wait"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "sys2")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child = None
    sup = None
    wait_result = None
    try:
        child = _spawn_child(srv, home, proj, sid, "SYS2-PARENT-SPAWN")
        if child:
            sup = _subagent_id(home, child)
            wait_until(lambda: any(r[3] == "success" for r in _registry(home, child)), timeout=90)
            send_prompt(srv, sid, proj, "SYS2-PARENT-WAIT %s" % sup)
            wait_until(
                lambda: any(
                    o.get("supervisor_id") == sup and o.get("status") in ("success", "failure", "cancelled", "idle")
                    for o in _tool_objects(mock)
                ),
                timeout=60,
            )
            for obj in _tool_objects(mock):
                if obj.get("supervisor_id") == sup and "status" in obj:
                    wait_result = obj
        reg = _registry(home, child) if child else []
    finally:
        srv.stop()
        mock.stop()
    ev = evidence(
        "sys2_wait_result",
        {
            "parent": sid,
            "child": child,
            "supervisor_id": sup,
            "registry": reg,
            "wait_result": wait_result,
            "dump": os.path.join(str(os.path.dirname(mock.dump)), "dump.jsonl"),
        },
    )
    ok = (
        wait_result
        and wait_result.get("status") == "success"
        and wait_result.get("lastOutcome") == "success"
        and "SYS2-CHILD-ANSWER" in str(wait_result.get("result"))
    )
    if ok:
        return rec(row, "LIVE", ev, note="wait returned status success, lastOutcome success and the child's result")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="wait reported idle for a finished child instead of its terminal outcome",
        note="wait_result=%s" % json.dumps(wait_result),
    )


def probe_sys2_sendtxt():
    row = "SENDTXT session send to a supervisor child refuses and points at supervisor send"
    label = "sys2send"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "sys2")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child = None
    refusal = None
    try:
        child = _spawn_child(srv, home, proj, sid, "SYS2-PARENT-SPAWN")
        if child:
            send_prompt(srv, sid, proj, "SYS2-PARENT-SEND %s" % child)
            wait_until(
                lambda: any("targets peers" in text for text in _tool_messages(mock)),
                timeout=60,
            )
            for text in _tool_messages(mock):
                if "targets peers" in text:
                    refusal = text
    finally:
        srv.stop()
        mock.stop()
    ev = evidence(
        "sys2_send_refusal",
        {
            "parent": sid,
            "child": child,
            "refusal": refusal,
            "dump": os.path.join(str(os.path.dirname(mock.dump)), "dump.jsonl"),
        },
    )
    if refusal and "supervisor send" in refusal:
        return rec(row, "LIVE", ev, note="session send refused a supervisor child and named supervisor send")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="session send enqueued nowhere for a supervisor child without an explanation",
        note="refusal=%s" % refusal,
    )


SUPERVISOR_RESULT_PROBES = {
    "sys2_cancel": probe_sys2_cancel,
    "sys2_waitidle": probe_sys2_waitidle,
    "sys2_sendtxt": probe_sys2_sendtxt,
}
