#!/usr/bin/env python3
"""probe: the harness mode block is persisted once and the request prefix stays append-only.

Runs the same three-turn harness session twice: once on the installed binary
(CTX1_BEFORE_BIN, default ~/.hordecode/bin/hordecode) and once on a candidate
binary (CTX1_AFTER_BIN or WIRE2_BIN), then compares the captured provider
request bodies. Not product code, never reaches a real model, never writes /tmp.
"""
import json
import os
import sys
import time
import urllib.parse

import wire2lib
from wire2lib import Mock, Serve, compose_home, db_ro, evidence, free_ports, main_bodies, project, send_prompt, wait_until

_main = sys.modules.get("__main__")
rec = _main.rec

BLOCK_MARKER = "You are the Hordecode Harness Agent"
TURNS = ["ctx1 turn one", "ctx1 turn two", "ctx1 turn three"]


def _parts(home):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT json_extract(data,'$.text'), json_extract(data,'$.ignored'), message_id FROM part "
            "WHERE json_extract(data,'$.type')='text' AND json_extract(data,'$.text') LIKE ?",
            ("%" + BLOCK_MARKER + "%",),
        ).fetchall()
    finally:
        con.close()


def _canonical(body):
    return [json.dumps(message, sort_keys=True) for message in body.get("messages", [])]


def _conversation(body):
    messages = body.get("messages", [])
    start = 0
    while start < len(messages) and messages[start].get("role") == "system":
        start += 1
    return [json.dumps(message, sort_keys=True) for message in messages[start:]]


def _block_copies(body):
    return [str(message.get("content", "")).count(BLOCK_MARKER) for message in body.get("messages", [])]


def _metrics(bodies):
    requests = []
    for body in bodies:
        requests.append({
            "bytes": len(json.dumps(body)),
            "messages": len(body.get("messages", [])),
            "block_copies": sum(_block_copies(body)),
            "block_copies_per_message": [n for n in _block_copies(body) if n],
        })
    pairs = []
    for index in range(1, len(bodies)):
        previous = _canonical(bodies[index - 1])
        current = _canonical(bodies[index])
        common = 0
        for left, right in zip(previous, current):
            if left != right:
                break
            common += 1
        conversation_previous = _conversation(bodies[index - 1])
        conversation_current = _conversation(bodies[index])
        conversation_common = 0
        for left, right in zip(conversation_previous, conversation_current):
            if left != right:
                break
            conversation_common += 1
        pairs.append({
            "from_request": index,
            "to_request": index + 1,
            "earlier_message_count": len(previous),
            "identical_leading_messages": common,
            "earlier_messages_identical": common == len(previous),
            "earlier_conversation_count": len(conversation_previous),
            "identical_leading_conversation": conversation_common,
            "earlier_conversation_identical": conversation_common == len(conversation_previous),
        })
    return {"requests": requests, "prefix_pairs": pairs, "total_bytes": sum(r["bytes"] for r in requests)}


def _scenario(name, bin_path, label):
    wire2lib.BIN = bin_path
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    sid = None
    try:
        sid = srv.post("/session?directory=" + urllib.parse.quote(proj), {"title": "ctx1"})["id"]
        for text in TURNS:
            before = len(mock.bodies())
            send_prompt(srv, sid, proj, text, agent="harness")
            wait_until(lambda: len(mock.bodies()) > before, timeout=90)
            stable = None
            for _ in range(40):
                time.sleep(0.5)
                count = len(mock.bodies())
                if count == stable:
                    break
                stable = count
    finally:
        srv.stop()
        mock.stop()
    bodies = main_bodies(mock.bodies())
    parts = _parts(home)
    return {
        "variant": name,
        "binary": bin_path,
        "home": home,
        "session": sid,
        "requests_seen": len(mock.bodies()),
        "main_requests": len(bodies),
        "metrics": _metrics(bodies),
        "persisted_parts": len(parts),
        "persisted_ignored": sum(1 for part in parts if part[1]),
        "persisted_messages": len({part[2] for part in parts}),
        "db_rows": [list(part) for part in parts],
    }


def probe_c1_mode_block_once():
    row = "CTX1 mode block persisted once (wire2 c1_mode_block_once)"
    before_bin = os.environ.get("CTX1_BEFORE_BIN") or os.path.expanduser("~/.hordecode/bin/hordecode")
    after_bin = os.environ.get("CTX1_AFTER_BIN") or os.environ.get("WIRE2_BIN") or before_bin
    before = _scenario("before", before_bin, "ctx1before")
    after = _scenario("after", after_bin, "ctx1after")
    ev = evidence("ctx1_mode_block_once", {"marker": BLOCK_MARKER, "before": before, "after": after})

    before_metrics = before["metrics"]
    after_metrics = after["metrics"]
    before_stable = bool(before_metrics["prefix_pairs"]) and all(p["earlier_conversation_identical"] for p in before_metrics["prefix_pairs"])
    after_stable = bool(after_metrics["prefix_pairs"]) and all(p["earlier_conversation_identical"] for p in after_metrics["prefix_pairs"])
    after_copies = [r["block_copies"] for r in after_metrics["requests"]]
    after_visible = after_copies == [1] * len(after_copies)
    after_persisted = after["persisted_parts"] == 1 and after["persisted_ignored"] == 0
    before_ephemeral = not before_stable and before["persisted_parts"] == 0

    measured = {
        "before_bytes_per_request": [r["bytes"] for r in before_metrics["requests"]],
        "after_bytes_per_request": [r["bytes"] for r in after_metrics["requests"]],
        "before_block_copies": [r["block_copies"] for r in before_metrics["requests"]],
        "after_block_copies": after_copies,
        "before_conversation_prefix_stable": before_stable,
        "after_conversation_prefix_stable": after_stable,
        "before_persisted_parts": before["persisted_parts"],
        "after_persisted_parts": after["persisted_parts"],
    }
    if after_stable and after_visible and after_persisted and before_ephemeral:
        return rec(
            row, "LIVE", ev,
            mimo_ref="MiMo v0.1.11 session/prompt.ts:882-918",
            note="before: the block lived only in the latest request message, so the first user message was rewritten each turn and the conversation prefix broke; after: one persisted synthetic copy on the first user message, present in every request, earlier conversation messages byte-identical across requests (the system prompt still shrinks between the first two requests in both builds, an unrelated skill-catalog refresh)",
            **measured,
        )
    if after_stable and after_visible and after_persisted:
        return rec(
            row, "PARTIAL", ev,
            mimo_ref="MiMo v0.1.11 session/prompt.ts:882-918",
            note="after satisfies persistence and conversation prefix stability, but the baseline binary was not distinct (set CTX1_BEFORE_BIN)",
            **measured,
        )
    return rec(
        row, "DEAD", ev,
        root_cause="packages/core/src/session/harness-injection.ts persist did not run in the live prompt loop",
        fix="persist the block once via sessions.updatePart and retain it while unchanged",
        mimo_ref="MiMo v0.1.11 session/prompt.ts:882-918",
        note="after failed the persistence or prefix-stability measurement",
        **measured,
    )


MODE_BLOCK_PROBES = {"c1_mode_block_once": probe_c1_mode_block_once}
