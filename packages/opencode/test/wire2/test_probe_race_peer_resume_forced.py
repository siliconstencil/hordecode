#!/usr/bin/env python3
"""Forced tool-last ordering guards for the w1_peer and w2_resume probes.

Both mocks used a bare `elif lt is not None:` tool-result short-circuit placed
before the parent marker branch. When the parent's follow-up turn carries a new
user marker (W1-PARENT-SEND2 / W2-PARENT-SEND) and a tool result is the last
message, the short-circuit won and the send was never emitted. The fix checks the
user markers before the short-circuit, each guarded by its own call id.

latchtree keeps its intended tool-turn sleep semantics: a spawn tool result as
the last message is the slow mid turn H6 measures, so the sleep branch stays
first there. This module proves that intended behavior is unchanged.

Verdict for a specific mock file (DEAD-before/LIVE-after pair):

    TMPDIR=<scratch> PROBE_MOCK_SRC=<mock_provider.py> \
      python3 test_probe_race_peer_resume_forced.py

Run the in-tree regression assertions:

    TMPDIR=<scratch> python3 test_probe_race_peer_resume_forced.py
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
    sys.exit("set TMPDIR (project scratch) before running test_probe_race_peer_resume_forced.py")

import wire2lib


def tool_result(call_id, content):
    return {"role": "tool", "tool_call_id": call_id, "content": content}


def w1_body():
    return {
        "model": "mock/mock-model",
        "stream": True,
        "tools": [
            {"type": "function", "function": {"name": "supervisor"}},
            {"type": "function", "function": {"name": "session"}},
        ],
        "messages": [
            {"role": "system", "content": "You are Hordecode, an interactive CLI tool."},
            {"role": "user", "content": "W1-PARENT-MARK spawn a peer session"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {"id": "call_w1_create_1", "type": "function", "function": {"name": "session", "arguments": "{}"}}
                ],
            },
            tool_result("call_w1_create_1", "session created: ses_forcetest1 title w1 peer"),
            {"role": "assistant", "content": "W1-PARENT-TOOL-DONE"},
            {"role": "user", "content": "W1-PARENT-SEND2 ses_forcetest1 deliver the second task"},
            tool_result("call_w1_create_1", "session created: ses_forcetest1 title w1 peer"),
        ],
    }


def w2_body():
    return {
        "model": "mock/mock-model",
        "stream": True,
        "tools": [
            {"type": "function", "function": {"name": "supervisor"}},
            {"type": "function", "function": {"name": "session"}},
        ],
        "messages": [
            {"role": "system", "content": "You are Hordecode, an interactive CLI tool."},
            {"role": "user", "content": "W2-PARENT-MARK spawn a slow child"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {"id": "call_w2_spawn_1", "type": "function", "function": {"name": "supervisor", "arguments": "{}"}}
                ],
            },
            tool_result("call_w2_spawn_1", "Background supervisor started. supervisor_id: general-1"),
            {"role": "assistant", "content": "W2-PARENT-TOOL-DONE"},
            {"role": "user", "content": "W2-PARENT-SEND general-1 resume it"},
            tool_result("call_w2_spawn_1", "Background supervisor started. supervisor_id: general-1"),
        ],
    }


def latch_body():
    return {
        "model": "mock/mock-model",
        "stream": True,
        "tools": [
            {"type": "function", "function": {"name": "supervisor"}},
            {"type": "function", "function": {"name": "session"}},
        ],
        "messages": [
            {"role": "system", "content": "You are Hordecode, an interactive CLI tool."},
            {"role": "user", "content": "LATCH3-MID spawn a grandchild then sleep"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {"id": "call_l3_mid_spawn_1", "type": "function", "function": {"name": "supervisor", "arguments": "{}"}}
                ],
            },
            tool_result("call_l3_mid_spawn_1", "Background supervisor started. supervisor_id: general-2"),
        ],
    }


BODIES = {"w1_peer": w1_body, "w2_resume": w2_body, "latchtree": latch_body}
DEAD_TEXT = {"w1_peer": "w1 tool result done", "w2_resume": "W2-PARENT-TOOL-DONE"}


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


def action_calls(calls, name, action):
    out = []
    for c in calls:
        if c["name"] != name:
            continue
        try:
            got = (json.loads(c["arguments"]).get("operation") or {}).get("action")
        except ValueError:
            got = None
        if got == action:
            out.append(c)
    return out


def probe(mock_src, mode):
    outdir = os.path.join(
        wire2lib.ROOT, "probe-race-peer-resume-forced", mode + "-" + time.strftime("%H%M%S") + "-" + str(os.getpid())
    )
    libdir = os.path.join(outdir, "lib")
    os.makedirs(libdir, exist_ok=True)
    dst = os.path.join(libdir, "mock_provider.py")
    shutil.copyfile(mock_src, dst)
    original = wire2lib.MOCK
    wire2lib.MOCK = dst
    port = wire2lib.free_ports(1)[0]
    extra = {"mid_delay": 0.5} if mode == "latchtree" else {}
    mock = wire2lib.Mock("probe-race-peer-resume-forced-" + mode + "-" + time.strftime("%H%M%S") + "-" + str(os.getpid()), port, mode, **extra)
    try:
        req = urllib.request.Request(
            "http://127.0.0.1:%d/v1/chat/completions" % port,
            data=json.dumps(BODIES[mode]()).encode(),
            headers={"content-type": "application/json"},
            method="POST",
        )
        started = time.time()
        with urllib.request.urlopen(req, timeout=30) as resp:
            result = resp.read()
        elapsed = time.time() - started
    finally:
        mock.stop()
        wire2lib.MOCK = original
    with open(os.path.join(outdir, "sse.txt"), "wb") as fh:
        fh.write(result)
    parsed = parse(result)
    calls = [v for _, v in sorted(parsed["calls"].items())]
    names = [c["name"] for c in calls]
    if mode == "w1_peer":
        live = bool(action_calls(calls, "session", "send"))
    elif mode == "w2_resume":
        live = bool(action_calls(calls, "supervisor", "send"))
    else:
        live = False
    dead = bool(DEAD_TEXT.get(mode)) and (not live) and parsed["finish"] == "stop" and DEAD_TEXT[mode] in parsed["text"]
    intended_sleep = mode == "latchtree" and parsed["finish"] == "stop" and "mid slow" in parsed["text"] and elapsed >= 0.4
    return {
        "mode": mode,
        "mock_src": mock_src,
        "outdir": outdir,
        "live": live,
        "dead": dead,
        "intended_sleep": intended_sleep,
        "calls": names,
        "finish": parsed["finish"],
        "text": parsed["text"],
        "elapsed": round(elapsed, 3),
    }


class ForcedOrdering(unittest.TestCase):
    def test_w1_send_marker_wins_when_tool_result_last(self):
        verdict = probe(os.path.join(HERE, "mock_provider.py"), "w1_peer")
        self.assertTrue(verdict["live"], verdict)
        self.assertFalse(verdict["dead"], verdict)

    def test_w2_send_marker_wins_when_tool_result_last(self):
        verdict = probe(os.path.join(HERE, "mock_provider.py"), "w2_resume")
        self.assertTrue(verdict["live"], verdict)
        self.assertFalse(verdict["dead"], verdict)

    def test_latchtree_tool_turn_sleep_preserved(self):
        verdict = probe(os.path.join(HERE, "mock_provider.py"), "latchtree")
        self.assertTrue(verdict["intended_sleep"], verdict)


if __name__ == "__main__":
    source = os.environ.get("PROBE_MOCK_SRC")
    if source:
        print(json.dumps([probe(source, mode) for mode in BODIES], indent=2))
    else:
        unittest.main()
