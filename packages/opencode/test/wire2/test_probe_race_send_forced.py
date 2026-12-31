#!/usr/bin/env python3
"""Forced ordering guard for the sys2 probe. Not product code.

The live probe can miss the SEND marker when the parent's follow-up turn is
composed such that the spawn tool result is the last message (the old
`last_tool` short-circuit) or when a synthetic assistant/Continue turn hides the
marker from `latest_turn_text`. This module sends one hand-built request with
the SEND prompt present and the spawn tool result placed LAST, then asserts the
mock still emits the `session send` tool call.

Run the regression assertion:

    TMPDIR=<scratch> python3 test_probe_race_send_forced.py

Show a verdict for a specific mock file (for the DEAD-before/LIVE-after pair):

    TMPDIR=<scratch> PROBE_MOCK_SRC=<mock_provider.py> \
      python3 test_probe_race_send_forced.py
"""
import json
import os
import shutil
import sys
import time
import unittest
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

if not os.environ.get("TMPDIR") and not os.environ.get("WIRE2_ROOT"):
    sys.exit("set TMPDIR (project scratch) before running test_probe_race_send_forced.py")

import wire2lib


def forced_body():
    return {
        "model": "mock/mock-model",
        "stream": True,
        "tools": [
            {"type": "function", "function": {"name": "supervisor"}},
            {"type": "function", "function": {"name": "session"}},
        ],
        "messages": [
            {"role": "system", "content": "You are Hordecode, an interactive CLI tool."},
            {"role": "user", "content": "SYS2-PARENT-SPAWN spawn a child"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {"id": "call_sys2_spawn_1", "type": "function", "function": {"name": "supervisor", "arguments": "{}"}}
                ],
            },
            {"role": "tool", "tool_call_id": "call_sys2_spawn_1", "content": "Background supervisor started. supervisor_id: general-1"},
            {"role": "assistant", "content": "SYS2-PARENT-TOOL-DONE"},
            {"role": "user", "content": "<supervisor-notification> general-1 completed. Result: SYS2-CHILD-ANSWER </supervisor-notification>"},
            {"role": "user", "content": "SYS2-PARENT-SEND ses_forcetest123"},
            {"role": "tool", "tool_call_id": "call_sys2_spawn_1", "content": "Background supervisor started. supervisor_id: general-2"},
        ],
    }


def parse(result):
    calls = {}
    text = ""
    finish = None
    for line in result.decode("utf-8", "replace").splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if payload == "[DONE]":
            continue
        try:
            obj = json.loads(payload)
        except ValueError:
            continue
        choice = (obj.get("choices") or [{}])[0]
        delta = choice.get("delta") or {}
        if delta.get("content"):
            text += delta["content"]
        for tc in delta.get("tool_calls") or []:
            slot = calls.setdefault(tc.get("index", 0), {"name": "", "arguments": ""})
            fn = tc.get("function") or {}
            if fn.get("name"):
                slot["name"] += fn["name"]
            if fn.get("arguments"):
                slot["arguments"] += fn["arguments"]
        if choice.get("finish_reason"):
            finish = choice["finish_reason"]
    return {"calls": calls, "text": text, "finish": finish}


def probe(mock_src):
    outdir = os.path.join(wire2lib.ROOT, "probe-race-send-forced", time.strftime("%H%M%S") + "-" + str(os.getpid()))
    libdir = os.path.join(outdir, "lib")
    os.makedirs(libdir, exist_ok=True)
    dst = os.path.join(libdir, "mock_provider.py")
    shutil.copyfile(mock_src, dst)
    original = wire2lib.MOCK
    wire2lib.MOCK = dst
    port = wire2lib.free_ports(1)[0]
    mock = wire2lib.Mock("probe-race-send-forced-" + time.strftime("%H%M%S") + "-" + str(os.getpid()), port, "sys2")
    try:
        req = urllib.request.Request(
            "http://127.0.0.1:%d/v1/chat/completions" % port,
            data=json.dumps(forced_body()).encode(),
            headers={"content-type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            result = resp.read()
    finally:
        mock.stop()
        wire2lib.MOCK = original
    with open(os.path.join(outdir, "sse.txt"), "wb") as fh:
        fh.write(result)
    parsed = parse(result)
    calls = [v for _, v in sorted(parsed["calls"].items())]
    session_call = []
    for c in calls:
        if c["name"] != "session":
            continue
        try:
            action = (json.loads(c["arguments"]).get("operation") or {}).get("action")
        except ValueError:
            action = None
        if action == "send":
            session_call.append(c)
    live = bool(session_call)
    dead = (not live) and parsed["finish"] == "stop" and "SYS2-PARENT-TOOL-DONE" in parsed["text"]
    return {
        "mock_src": mock_src,
        "outdir": outdir,
        "live": live,
        "dead": dead,
        "session_call": bool(session_call),
        "calls": [c["name"] for c in calls],
        "finish": parsed["finish"],
        "text": parsed["text"],
    }


class ForcedOrdering(unittest.TestCase):
    def test_send_marker_wins_when_tool_result_last(self):
        verdict = probe(os.path.join(HERE, "mock_provider.py"))
        self.assertTrue(verdict["live"], verdict)
        self.assertFalse(verdict["dead"], verdict)


if __name__ == "__main__":
    source = os.environ.get("PROBE_MOCK_SRC")
    if source:
        print(json.dumps(probe(source), indent=2))
    else:
        unittest.main()
