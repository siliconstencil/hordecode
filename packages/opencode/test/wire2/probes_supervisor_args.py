#!/usr/bin/env python3
"""E2E probe for the SUP-ARGS fix. Not product code.

STRNUM: `supervisor run` accepts timeout_ms sent as a plain integer string and
        runs the child instead of rejecting the call.
SUBDEF: `supervisor spawn` without subagent_type starts a general child and the
        tool result says the default was used.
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


def _registry(home, parent):
    return [
        list(r)
        for r in _query(
            home,
            "SELECT supervisor_id, mode, status, last_outcome, turn_count FROM supervisor_registry WHERE session_id=? ORDER BY mode",
            (parent,),
        )
    ]


def _tool_messages(mock):
    for body in mock.bodies():
        for message in body.get("messages", []):
            if message.get("role") != "tool":
                continue
            content = message.get("content")
            yield content if isinstance(content, str) else json.dumps(content)


def probe_supargs():
    row = "SUP-ARGS supervisor accepts a string timeout_ms and an omitted subagent_type"
    label = "supargs"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "supargs")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    after_timeout = []
    after_default = []
    note = None
    reg = []
    errors = []
    try:
        send_prompt(srv, sid, proj, "SUPARGS-STRING-TIMEOUT run a supervisor child with timeout_ms as a string")
        child = wait_until(lambda: (_children(home, sid) or [None])[0], timeout=120)
        if child:
            wait_until(
                lambda: any(r[2] in ("success", "failure", "cancelled") for r in _registry(home, child)),
                timeout=120,
            )
        else:
            wait_until(lambda: any("called with invalid arguments" in t for t in _tool_messages(mock)), timeout=30)
        after_timeout = _children(home, sid)

        send_prompt(srv, sid, proj, "SUPARGS-DEFAULT-AGENT spawn a supervisor child without subagent_type")
        wait_until(
            lambda: len(_children(home, sid)) > len(after_timeout)
            or any("subagent_type omitted" in t for t in _tool_messages(mock))
            or sum("called with invalid arguments" in t for t in _tool_messages(mock)) >= 2,
            timeout=120,
        )
        after_default = _children(home, sid)
        for text in _tool_messages(mock):
            if "subagent_type omitted" in text:
                note = text
        reg = _registry(home, sid)
        errors = [t for t in _tool_messages(mock) if "called with invalid arguments" in t]
    finally:
        srv.stop()
        mock.stop()
    ev = evidence(
        "supargs_result",
        {
            "parent": sid,
            "children_after_timeout": after_timeout,
            "children_after_default": after_default,
            "registry": reg,
            "default_note": note,
            "errors": errors,
            "dump": os.path.join(str(os.path.dirname(mock.dump)), "dump.jsonl"),
        },
    )
    if after_timeout and len(after_default) > len(after_timeout) and note and "general" in note and not errors:
        return rec(
            row,
            "LIVE",
            ev,
            note="string timeout ran a child; omitted subagent_type spawned with general and said so",
        )
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="a string timeout_ms or an omitted subagent_type still fails supervisor schema decode",
        note="children_after_timeout=%d children_after_default=%d errors=%d"
        % (len(after_timeout), len(after_default), len(errors)),
    )


SUPERVISOR_ARGS_PROBES = {"supargs": probe_supargs}
