#!/usr/bin/env python3
"""probes: compaction abort cleanup and measured auto-compaction trigger.

k1 drives a forced compaction through the summarize endpoint, aborts it while
the provider is still streaming, and checks that the boundary is gone and the
summary is marked aborted. k2 compares a provider usage report that crosses the
usable window against a huge request that only a character estimate would flag.

Not product code, never reaches a real model, never writes /tmp.
"""
import json
import sys
import threading
import urllib.parse

import wire2lib
from wire2lib import Mock, Serve, compose_home, db_ro, evidence, free_ports, project, send_prompt, wait_until

_main = sys.modules.get("__main__")
rec = _main.rec

SUMMARY_MARKER = "Create a new anchored summary"
CONTEXT = 128000
USABLE = 119808  # context 128000 - reserved 8192 (buffer 4096 + output 4096)
USAGE_CROSS = {"prompt_tokens": 130000, "completion_tokens": 10, "total_tokens": 130010}
USAGE_LOW = {"prompt_tokens": 100, "completion_tokens": 5, "total_tokens": 105}
K1_TEXT = "cmp k1 keep this user turn"
K2_SMALL = "cmp k2 small request"
K2_HUGE = "cmp k2 huge request " + ("x" * 600000)


def _dir(value):
    return urllib.parse.quote(value)


def _boundary_parts(home, sid):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT count(*) FROM part WHERE session_id=? AND json_extract(data,'$.type')='compaction'",
            (sid,),
        ).fetchone()[0]
    finally:
        con.close()


def _messages(home, sid):
    con = db_ro(home)
    try:
        rows = con.execute("SELECT id, data FROM message WHERE session_id=?", (sid,)).fetchall()
    finally:
        con.close()
    out = []
    for rid, raw in rows:
        try:
            out.append((rid, json.loads(raw)))
        except Exception:
            pass
    return out


def _summaries(home, sid):
    return [(rid, msg) for rid, msg in _messages(home, sid) if msg.get("role") == "assistant" and msg.get("summary") is True]


def _finished_count(home, sid):
    return sum(
        1
        for _, msg in _messages(home, sid)
        if msg.get("role") == "assistant" and msg.get("summary") is not True and msg.get("finish") and not msg.get("error")
    )


def _text_present(home, sid, needle):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT count(*) FROM part WHERE session_id=? AND json_extract(data,'$.type')='text' "
            "AND json_extract(data,'$.text') LIKE ?",
            (sid, "%" + needle + "%"),
        ).fetchone()[0]
    finally:
        con.close()


def _compaction_requests(bodies):
    return [body for body in bodies if SUMMARY_MARKER in json.dumps(body)]


def _request_with(bodies, needle):
    for body in bodies:
        if needle in json.dumps(body):
            return body
    return None


def probe_k1_compaction_abort_clean():
    row = "CMP row 7 (wire2 k1_compaction_abort_clean)"
    label = "cmpk1"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    sid = None
    summarize_result = {}
    abort_result = None
    boundary_during = 0
    try:
        sid = srv.post("/session?directory=" + _dir(proj), {"title": "cmpk1"})["id"]
        send_prompt(srv, sid, proj, K1_TEXT)
        wait_until(lambda: _finished_count(home, sid) >= 1, timeout=60)
        # Runner.ensureRunning discards a new loop's work while the session is
        # Running, so summarize must land on an idle session or its compaction
        # run is dropped and only the next prompt picks it up.
        idle = wait_until(
            lambda: sid not in srv.get("/session/status?directory=" + _dir(proj)) or None,
            timeout=60,
        )
        mock.set("text", delay=8)

        def run_summarize():
            try:
                summarize_result["body"] = srv.post(
                    "/session/%s/summarize?directory=%s" % (sid, _dir(proj)),
                    {"providerID": "mock", "modelID": "mock-model"},
                )
            except Exception as exc:
                summarize_result["error"] = type(exc).__name__ + ": " + str(exc)[:200]

        worker = threading.Thread(target=run_summarize, daemon=True)
        worker.start()
        seen = wait_until(lambda: _compaction_requests(mock.bodies()) or None, timeout=45)
        boundary_during = wait_until(lambda: _boundary_parts(home, sid) or None, timeout=10) or 0
        abort_result = srv.post("/session/%s/abort?directory=%s" % (sid, _dir(proj)), {})
        worker.join(timeout=60)
        wait_until(lambda: _boundary_parts(home, sid) == 0, timeout=20)

        summaries = _summaries(home, sid)
        summary_errors = [json.dumps(msg.get("error")) for _, msg in summaries if msg.get("error")]
        boundary_after = _boundary_parts(home, sid)
        first_text = _text_present(home, sid, K1_TEXT)
        finished_before = _finished_count(home, sid)
        before = len(mock.bodies())
        mock.set("text")
        send_prompt(srv, sid, proj, "cmp k1 after abort")
        wait_until(lambda: len(mock.bodies()) > before, timeout=60)
        wait_until(lambda: _finished_count(home, sid) > finished_before, timeout=60)
        after_boundary = _boundary_parts(home, sid)
        after_finished = _finished_count(home, sid)
    finally:
        srv.stop()
        mock.stop()

    ev = evidence("k1_compaction_abort_clean", {
        "home": home,
        "session": sid,
        "compaction_request_seen": bool(seen),
        "summarize_result": summarize_result,
        "abort_result": abort_result,
        "summary_errors": summary_errors,
        "messages": [{"id": rid, "role": msg.get("role"), "summary": msg.get("summary"), "finish": msg.get("finish"), "error": msg.get("error")} for rid, msg in _messages(home, sid)],
    })
    measured = {
        "compaction_request_seen": bool(seen),
        "session_idle_before_summarize": bool(idle),
        "boundary_during": boundary_during,
        "boundary_after_abort": boundary_after,
        "boundary_after_next_turn": after_boundary,
        "summary_count": len(summaries),
        "summary_errors": summary_errors,
        "first_turn_text_present": first_text,
        "abort_result": abort_result,
        "next_turn_finished": after_finished > finished_before,
    }
    aborted_error = any("interrupt" in e.lower() or "abort" in e.lower() for e in summary_errors)
    if seen and boundary_after == 0 and aborted_error and first_text and after_finished > finished_before:
        return rec(
            row, "LIVE", ev,
            mimo_ref="MiMo Code e743bbe4 packages/cli/src/session/compaction.ts:652-673",
            note="abort mid-compaction removed the boundary part, stamped the summary error with the abort, kept the earlier user text, and the next turn completed without a boundary",
            **measured,
        )
    return rec(
        row, "DEAD", ev,
        root_cause="packages/opencode/src/session/compaction.ts processCompaction left the boundary and summary behind on a non-success exit",
        fix="abandon on the process exit cause: mark the summary failed/aborted and remove the boundary user message",
        mimo_ref="MiMo Code e743bbe4 packages/cli/src/session/compaction.ts:652-673",
        note="the abort cleanup measurement did not hold",
        **measured,
    )


def _k2_turn(usage, text, label):
    port, serve_port = free_ports(2)
    home = compose_home(label, port, context=CONTEXT, extra={"memory": {"disable_write": True}})
    proj = project(label)
    mock = Mock(label, port, "text", usage=usage)
    srv = Serve(label, home, proj, serve_port)
    sid = None
    boundary = 0
    try:
        sid = srv.post("/session?directory=" + _dir(proj), {"title": label})["id"]
        send_prompt(srv, sid, proj, text)
        wait_until(lambda: _finished_count(home, sid) >= 1, timeout=90)
        boundary = wait_until(lambda: _boundary_parts(home, sid) if _boundary_parts(home, sid) else None, timeout=30) or 0
        body = _request_with(mock.bodies(), text[:40])
        estimate = len(json.dumps(body)) // 4 if body else 0
        if boundary:
            try:
                srv.post("/session/%s/abort?directory=%s" % (sid, _dir(proj)), {})
            except Exception:
                pass
    finally:
        srv.stop()
        mock.stop()
    return {
        "usage": usage,
        "boundary_parts": boundary,
        "finished_assistants": _finished_count(home, sid) if sid else 0,
        "request_estimate_tokens": estimate,
        "messages": len(body.get("messages", [])) if body else 0,
    }


def probe_k2_trigger_uses_usage():
    row = "CMP row 5a (wire2 k2_trigger_uses_usage)"
    cross = _k2_turn(USAGE_CROSS, K2_SMALL, "cmpk2a")
    under = _k2_turn(USAGE_LOW, K2_HUGE, "cmpk2b")
    ev = evidence("k2_trigger_uses_usage", {"usable": USABLE, "usage_crosses": cross, "estimate_crosses": under})
    measured = {
        "usable_threshold": USABLE,
        "usage_over_limit_boundary_parts": cross["boundary_parts"],
        "usage_over_limit_request_estimate": cross["request_estimate_tokens"],
        "huge_estimate_boundary_parts": under["boundary_parts"],
        "huge_estimate_request_estimate": under["request_estimate_tokens"],
        "cross_usage_total": cross["usage"]["total_tokens"],
        "under_usage_total": under["usage"]["total_tokens"],
    }
    usage_fires = cross["boundary_parts"] > 0 and cross["request_estimate_tokens"] < USABLE
    estimate_ignored = under["boundary_parts"] == 0 and under["request_estimate_tokens"] >= USABLE
    if usage_fires and estimate_ignored:
        return rec(
            row, "LIVE", ev,
            note="provider usage over the usable window compacted while the request estimate stayed under it; a huge request with low usage did not compact, so the live trigger reads measured usage and the character estimate is only a fallback",
            **measured,
        )
    if usage_fires or estimate_ignored:
        return rec(
            row, "PARTIAL", ev,
            note="one direction of the usage-versus-estimate comparison held",
            **measured,
        )
    return rec(
        row, "DEAD", ev,
        root_cause="the auto-compaction trigger did not follow provider usage on the live prompt path",
        fix="count the last assistant message provider tokens plus an estimate for later parts",
        note="neither direction of the usage-versus-estimate comparison held",
        **measured,
    )


COMPACTION_PROBES = {
    "k1_compaction_abort_clean": probe_k1_compaction_abort_clean,
    "k2_trigger_uses_usage": probe_k2_trigger_uses_usage,
}
