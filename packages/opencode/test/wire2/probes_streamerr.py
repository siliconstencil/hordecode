#!/usr/bin/env python3
"""SSE stream-end and provider-error probes.

Boots the binary under test against a scratch HORDECODE_HOME and the local mock
provider. Covers three behaviors:

  e1  a stream that ends with no finish frame is retried exactly once, and a
      user abort of such a stream is not retried.
  e2  a 413 payload rejection ends the turn with a fixable error and does not
      start a compaction request.
  e3  a context-overflow rejection still starts compaction.

Not product code. Never reaches a real model, never writes outside the wire2
scratch root.
"""
import json
import os
import sys
import time
import urllib.parse

from wire2lib import (
    LOGS,
    Mock,
    Serve,
    all_text,
    compose_home,
    evidence,
    free_ports,
    main_bodies,
    project,
    send_prompt,
    session_id_from_serve,
    wait_until,
)

_main = sys.modules.get("__main__")
rec = _main.rec

DIR = lambda value: urllib.parse.quote(value, safe="")


def _messages(srv, sid, proj):
    try:
        data = srv.get("/session/%s/message?directory=%s" % (sid, DIR(proj)))
    except Exception:
        return []
    return data if isinstance(data, list) else []


def _assistant_error(data):
    for item in data:
        info = item.get("info") or {}
        if info.get("role") != "assistant":
            continue
        err = info.get("error") or {}
        payload = err.get("data") or {}
        message = payload.get("message")
        if message:
            return message
    return ""


def probe_e1_stream_no_finish():
    ROW = "e1_stream_no_finish"
    label = "e1nofinish"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "alpha line\n"})
    mock = Mock(label, port, "no_finish")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        seen = len(mock.bodies())
        send_prompt(srv, sid, proj, "answer the question", agent="build")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 2, timeout=90)
        time.sleep(2)
        bodies = main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()

    retried = len(bodies) == 2 and "no usable answer" in json.dumps(bodies[1])
    ev = evidence(
        ROW,
        {
            "requests": len(bodies),
            "retry_body_has_reminder": len(bodies) > 1 and "no usable answer" in json.dumps(bodies[1]),
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if retried:
        return rec(
            ROW,
            "LIVE",
            ev,
            root_cause="a finish-less stream with no usable output is retried once under the degenerate budget",
            note="requests=%d, retry carried the usable-answer reminder" % len(bodies),
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="a finish-less stream was not retried exactly once with the usable-answer reminder",
        fix="route a finish-less or unknown finish with no usable output into the degenerate retry path",
        note="requests=%d" % len(bodies),
    )


def probe_e1b_abort_not_retried():
    ROW = "e1b_abort_not_retried"
    label = "e1abort"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "alpha line\n"})
    mock = Mock(label, port, "no_finish_hang")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        seen = len(mock.bodies())
        send_prompt(srv, sid, proj, "answer the question", agent="build")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 1, timeout=90)
        srv.post("/session/%s/abort?directory=%s" % (sid, DIR(proj)), {})
        time.sleep(4)
        bodies = main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()

    ev = evidence(ROW, {"requests": len(bodies), "dump": os.path.join(LOGS, label, "dump.jsonl")})
    if len(bodies) == 1:
        return rec(
            ROW,
            "LIVE",
            ev,
            root_cause="a user abort of a hang stream is not retried",
            note="requests=1",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="a user abort of a hang stream was retried",
        fix="never replay a turn the user aborted",
        note="requests=%d" % len(bodies),
    )


def probe_e2_payload_413():
    ROW = "e2_payload_413"
    label = "e2payload"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "alpha line\n"})
    mock = Mock(
        label,
        port,
        "text",
        http_status=413,
        http_body={"error": {"message": "payload too large", "type": "invalid_request_error"}},
    )
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        seen = len(mock.bodies())
        send_prompt(srv, sid, proj, "answer the question", agent="build")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 1, timeout=90)
        time.sleep(3)
        bodies = main_bodies(mock.bodies())
        message = _assistant_error(_messages(srv, sid, proj))
    finally:
        srv.stop()
        mock.stop()

    names_cause = "Reduce the request size" in message
    ev = evidence(
        ROW,
        {
            "requests": len(bodies),
            "assistant_error": message,
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if len(bodies) == 1 and names_cause:
        return rec(
            ROW,
            "LIVE",
            ev,
            root_cause="a payload rejection ends the turn with a fixable error and never compacts",
            note="requests=1, assistant error names the payload cause",
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="a payload rejection either triggered a compaction request or did not name its cause",
        fix="classify 413 payload rejections as payload_too_large and end the turn with the fix",
        note="requests=%d, error=%r" % (len(bodies), message),
    )


def probe_e3_overflow_still_compacts():
    ROW = "e3_overflow_still_compacts"
    label = "e3overflow"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "alpha line\n"})
    mock = Mock(
        label,
        port,
        "text",
        http_status=400,
        http_body={
            "error": {
                "message": "prompt is too long: 210000 tokens > 200000 maximum",
                "type": "invalid_request_error",
                "code": "context_length_exceeded",
            }
        },
    )
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        seen = len(mock.bodies())
        send_prompt(srv, sid, proj, "answer the question", agent="build")
        wait_until(lambda: len(main_bodies(mock.bodies())) >= 2, timeout=120)
        time.sleep(2)
        bodies = main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()

    compact = any("summar" in all_text(body).lower() or "compact" in all_text(body).lower() for body in bodies)
    ev = evidence(
        ROW,
        {
            "requests": len(bodies),
            "compaction_request": compact,
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if len(bodies) >= 2 and compact:
        return rec(
            ROW,
            "LIVE",
            ev,
            root_cause="a context-overflow rejection still starts compaction",
            note="requests=%d, compaction request seen" % len(bodies),
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="a context-overflow rejection no longer starts compaction",
        fix="keep context overflow on the compaction path",
        note="requests=%d, compaction_request=%s" % (len(bodies), compact),
    )


STREAMERR_PROBES = {
    "e1_stream_no_finish": probe_e1_stream_no_finish,
    "e1b_abort_not_retried": probe_e1b_abort_not_retried,
    "e2_payload_413": probe_e2_payload_413,
    "e3_overflow_still_compacts": probe_e3_overflow_still_compacts,
}
