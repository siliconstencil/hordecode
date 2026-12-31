#!/usr/bin/env python3
"""E2E probes for the wake fixes. Not product code.

W1: a peer session's second task, delivered by `session send`, must run a turn
    and the parent must see the answer.
W2: a background subagent cancelled mid-turn, then messaged by `supervisor
    send`, must run the message and report a result to the parent; its registry
    outcome must not stay 'cancelled'.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from wire2lib import (
    LOGS,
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


def _post_raw(srv, path, body):
    data = json.dumps(body).encode()
    req = urllib.request.Request(srv.url(path), data=data, headers={"content-type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return {"status": r.status, "body": r.read().decode("utf-8", "replace")}
    except urllib.error.HTTPError as exc:
        return {"status": exc.code, "body": exc.read().decode("utf-8", "replace")}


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


def _messages(home, sid):
    rows = _query(
        home,
        "SELECT id, agent_id, json_extract(data,'$.role') FROM message WHERE session_id=? ORDER BY time_created ASC, id ASC",
        (sid,),
    )
    return [list(r) for r in rows]


def _blob(home, sid):
    rows = _query(home, "SELECT data FROM part WHERE session_id=?", (sid,))
    return "\n".join(str(r[0]) for r in rows)


def _assistant_blob(home, sid):
    rows = _query(
        home,
        "SELECT p.data FROM part p JOIN message m ON p.message_id = m.id "
        "WHERE p.session_id=? AND json_extract(m.data,'$.role')='assistant'",
        (sid,),
    )
    return "\n".join(str(r[0]) for r in rows)


def _inbox(home, receiver):
    rows = _query(
        home,
        "SELECT type, state, substr(content,1,400) FROM inbox WHERE receiver_session_id=? ORDER BY rowid ASC",
        (receiver,),
    )
    return [list(r) for r in rows]


def _last_user_text(body):
    users = [m for m in body.get("messages", []) if m.get("role") == "user"]
    if not users:
        return ""
    content = users[-1].get("content")
    return content if isinstance(content, str) else json.dumps(content)


def _wait_marker(mock, marker, timeout=60):
    return wait_until(lambda: any(marker in _last_user_text(b) for b in mock.bodies()), timeout=timeout)


def _dump(home, sid):
    return {"agent_messages": _messages(home, sid), "registry": _registry(home, sid)}


def probe_w1_peer_second_turn():
    row = "W1 a peer's second task, woken by session send, runs and the parent sees the answer"
    label = "w1peer"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "w1_peer")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    peer = None
    send2 = None
    woken = False
    answer_parts = False
    before_children = []
    try:
        send_prompt(srv, sid, proj, "W1-PARENT-MARK spawn a peer session")
        peer = wait_until(lambda: (_children(home, sid) or [None])[0], timeout=90)
        if peer:
            time.sleep(3)
            before_children = _children(home, sid)
            send2 = _post_raw(
                srv,
                "/session/%s/prompt_async?directory=%s" % (sid, urllib.parse.quote(proj)),
                {"parts": [{"type": "text", "text": "W1-PARENT-SEND2 %s deliver the second task" % peer}]},
            )
            woken = _wait_marker(mock, "W1-PEER-TASK2", timeout=90) is not None
            time.sleep(3)
            answer_parts = "W1-PEER-ANSWER2" in _assistant_blob(home, peer)
        inbox = _inbox(home, sid) if peer else []
    finally:
        srv.stop()
        mock.stop()
    peer_sees = json.dumps(inbox).find("W1-PEER-ANSWER2") >= 0
    ev = evidence("w1_peer_second_turn", {
        "parent": sid,
        "peer": peer,
        "children_before_send": before_children,
        "send_second_task": send2,
        "wake_request_seen": woken,
        "peer_answer_part": answer_parts,
        "peer_agent_messages": _dump(home, peer) if peer else None,
        "parent_inbox": inbox,
        "parent_sees_answer": peer_sees,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if woken and answer_parts and peer_sees:
        return rec(row, "LIVE", ev, note="the woken second task reached the peer's turn, an assistant answer was stored and a notification reached the parent")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="packages/opencode/src/session/prompt.ts runLoop drains the synthetic wake into the receiver agent slice but reads messages from the default 'main' slice, so a woken peer turn sees no new user message and exits at the finish gate",
        fix="pass agentID to MessageV2.filterCompactedEffect/stream in the opencode runLoop so the woken turn reads its own slice",
        note="wake_request_seen=%s answer_part=%s parent_sees=%s" % (woken, answer_parts, peer_sees),
    )


def probe_w2_resume_after_cancel_reports():
    row = "W2 a cancelled subagent, woken by supervisor send, runs and reports a result; its outcome is not left cancelled"
    label = "w2resume"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "w2_resume")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child = None
    child_sup = None
    reg_running = None
    reg_cancelled = None
    reg_after_send = None
    woken = False
    answered = False
    cancel_resp = None
    try:
        send_prompt(srv, sid, proj, "W2-PARENT-MARK spawn a slow child")
        child = wait_until(lambda: (_children(home, sid) or [None])[0], timeout=90)
        if child:
            child_sup = wait_until(lambda: _subagent_id(home, child), timeout=60)
            wait_until(lambda: "call_w2_slow" in mock.raw() or "sleep 120" in mock.raw(), timeout=60)
            wait_until(lambda: any(r[2] == "running" for r in _registry(home, child)), timeout=30)
            reg_running = _registry(home, child)
            cancel_resp = _post_raw(
                srv,
                "/session/%s/prompt_async?directory=%s" % (sid, urllib.parse.quote(proj)),
                {"parts": [{"type": "text", "text": "W2-PARENT-CANCEL %s stop it" % child_sup}]},
            )
            wait_until(
                lambda: any(r[3] == "cancelled" for r in _registry(home, child)),
                timeout=90,
            )
            reg_cancelled = _registry(home, child)
            _post_raw(
                srv,
                "/session/%s/prompt_async?directory=%s" % (sid, urllib.parse.quote(proj)),
                {"parts": [{"type": "text", "text": "W2-PARENT-SEND %s resume it" % child_sup}]},
            )
            woken = _wait_marker(mock, "W2-CHILD-RESUME", timeout=90) is not None
            time.sleep(4)
            answered = "W2-CHILD-ANSWER2" in _assistant_blob(home, child)
            reg_after_send = _registry(home, child)
        inbox = _inbox(home, sid) if child else []
    finally:
        srv.stop()
        mock.stop()
    reported = json.dumps(inbox).find("W2-CHILD-ANSWER2") >= 0
    outcome_clean = bool(reg_after_send) and all(r[3] != "cancelled" for r in reg_after_send if r[1] == "subagent")
    ev = evidence("w2_resume_after_cancel_reports", {
        "parent": sid,
        "child": child,
        "child_supervisor": child_sup,
        "registry_running": reg_running,
        "cancel_response": cancel_resp,
        "registry_cancelled": reg_cancelled,
        "wake_request_seen": woken,
        "child_answer_part": answered,
        "registry_after_send": reg_after_send,
        "parent_inbox": inbox,
        "parent_reported": reported,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if woken and answered and reported and outcome_clean:
        return rec(row, "LIVE", ev, note="the woken subagent ran the message, stored an answer, reported it to the parent and cleared the stale cancelled outcome")
    reasons = []
    if not woken:
        reasons.append("wake turn never reached the model")
    if not answered:
        reasons.append("no assistant answer stored")
    if not reported:
        reasons.append("no supervisor_notification with the answer")
    if not outcome_clean:
        reasons.append("registry outcome stayed cancelled")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the opencode runLoop reads the default 'main' slice for a woken subagent turn, and an inbox-woken subagent turn bypasses the spawn runTurn path that clears the stale 'cancelled' outcome and notifies the parent",
        fix="read the actor slice in the woken runLoop and give the woken subagent turn a completion path that clears the outcome and notifies the parent",
        note="; ".join(reasons),
    )


WAKE_PROBES = {
    "w1_peer_second_turn": probe_w1_peer_second_turn,
    "w2_resume_after_cancel_reports": probe_w2_resume_after_cancel_reports,
}
