#!/usr/bin/env python3
"""E2E probe for the session-tree spend limit. Not product code.

S1: a configured `limits.max_cost_usd` is checked against the session tree
    before each model call. The soft reminder enters the captured request once,
    a headless run stops before the call that would pass the cap, and a
    background child reports `Budget exhausted` to its parent.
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
    db_ro,
    evidence,
    free_ports,
    main_bodies,
    project,
    run_cli,
    send_prompt,
    wait_until,
)

_main = sys.modules.get("__main__")
rec = _main.rec

LIMIT = 1.5
CALL_COST = 0.6
SOFT_MARKER = "Spend: this session tree has used"
STOP_MARKER = "Budget exhausted"
DAILY_LIMIT = 1.5
DAILY_STOP_MARKER = "daily limit"


def _query(home, sql, args=()):
    con = db_ro(home)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def _price(home, input_per_million=60000):
    path = os.path.join(home, "config", "hordecode.json")
    with open(path, encoding="utf-8") as fh:
        cfg = json.load(fh)
    model = cfg["model"].split("/", 1)[1]
    cfg["provider"]["mock"]["models"][model]["cost"] = {"input": input_per_million, "output": 0}
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
        fh.write("\n")


def _limits_home(label, port):
    home = compose_home(label, port, extra={"limits": {"max_cost_usd": LIMIT, "soft_ratio": 0.8}})
    _price(home)
    return home


def _daily_home(label, port):
    home = compose_home(label, port, extra={"limits": {"daily_max_cost_usd": DAILY_LIMIT, "soft_ratio": 0.8}})
    _price(home)
    return home


def _session(srv, proj, permission=None):
    body = {"title": "spend"}
    if permission is not None:
        body["permission"] = permission
    return srv.post("/session?directory=" + urllib.parse.quote(proj), body)["id"]


def _session_cost(home, sid):
    rows = _query(home, "SELECT cost FROM session WHERE id=?", (sid,))
    return float(rows[0][0] or 0) if rows else 0.0


def _children(home, parent):
    return [r[0] for r in _query(home, "SELECT id FROM session WHERE parent_id=? ORDER BY time_created ASC", (parent,))]


def _message_text(home, sid, role):
    rows = _query(
        home,
        "SELECT data FROM message WHERE session_id=? AND json_extract(data,'$.role')=? ORDER BY time_created ASC, id ASC",
        (sid, role),
    )
    return "\n".join(str(r[0]) for r in rows)


def _inbox(home, receiver):
    rows = _query(
        home,
        "SELECT type, state, substr(content,1,600) FROM inbox WHERE receiver_session_id=? ORDER BY rowid ASC",
        (receiver,),
    )
    return [list(r) for r in rows]


def _registry(home, sid):
    rows = _query(home, "SELECT mode, status, last_outcome, last_error FROM supervisor_registry WHERE session_id=?", (sid,))
    return [list(r) for r in rows]


def _log_text(label, name):
    path = os.path.join(LOGS, label, name)
    if not os.path.exists(path):
        return ""
    with open(path, encoding="utf-8", errors="replace") as fh:
        return fh.read()


def _soft_scenario():
    label = "s1soft"
    port, serve_port = free_ports(2)
    home = _limits_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "spend_steps", tools=2)
    srv = Serve(label, home, proj, serve_port)
    sid = None
    try:
        sid = _session(srv, proj)
        send_prompt(srv, sid, proj, "S1-SOFT run two tool steps")
        wait_until(
            lambda: any(SOFT_MARKER in all_text(b) for b in main_bodies(mock.bodies())),
            timeout=120,
        )
        time.sleep(1)
        bodies = main_bodies(mock.bodies())
        hits = [i for i, b in enumerate(bodies) if SOFT_MARKER in all_text(b)]
        cost = _session_cost(home, sid)
    finally:
        srv.stop()
        mock.stop()
    ok = len(bodies) == 3 and hits == [2] and abs(cost - 3 * CALL_COST) < 0.01
    return ok, {
        "session": sid,
        "main_calls": len(bodies),
        "reminder_hits": hits,
        "session_cost": cost,
        "expected_cost": round(3 * CALL_COST, 4),
        "reminder_text": all_text(bodies[2])[-300:] if len(bodies) > 2 else None,
    }


def _headless_scenario():
    label = "s1head"
    port = free_ports(1)[0]
    home = _limits_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "spend_steps", tools=3)
    try:
        rc = run_cli(label, home, proj, "S1-HEADLESS run three tool steps", timeout=240)
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    rows = _query(home, "SELECT id FROM session WHERE parent_id IS NULL ORDER BY time_created DESC LIMIT 1")
    sid = rows[0][0] if rows else None
    errors = _message_text(home, sid, "assistant") if sid else ""
    out = _log_text(label, "run.out") + "\n" + _log_text(label, "run.err")
    stopped = STOP_MARKER in errors or STOP_MARKER in out
    ok = len(bodies) == 3 and stopped and rc != 0
    return ok, {
        "session": sid,
        "returncode": rc,
        "main_calls": len(bodies),
        "stop_marker_in_messages": STOP_MARKER in errors,
        "stop_marker_in_output": STOP_MARKER in out,
        "output_tail": out[-400:],
    }


def _child_scenario():
    label = "s1child"
    port, serve_port = free_ports(2)
    home = _limits_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "spend_spawn")
    srv = Serve(label, home, proj, serve_port)
    sid = None
    child = None
    inbox = []
    try:
        sid = _session(
            srv,
            proj,
            permission=[
                {"permission": "question", "action": "deny", "pattern": "*"},
                {"permission": "plan_enter", "action": "deny", "pattern": "*"},
                {"permission": "plan_exit", "action": "deny", "pattern": "*"},
            ],
        )
        send_prompt(srv, sid, proj, "S1-CHILD spawn a subagent")
        child = wait_until(lambda: (_children(home, sid) or [None])[0], timeout=90)
        if child:
            wait_until(
                lambda: any("supervisor_notification" in (row[0] or "") and STOP_MARKER in (row[2] or "") for row in _inbox(home, sid)),
                timeout=150,
            )
        inbox = _inbox(home, sid)
    finally:
        srv.stop()
        mock.stop()
    reported = [row for row in inbox if "supervisor_notification" in (row[0] or "") and STOP_MARKER in (row[2] or "")]
    registry = _registry(home, child) if child else []
    failed = any(row[2] == "failure" or row[2] == "failed" for row in registry)
    ok = bool(child) and bool(reported) and failed
    return ok, {
        "parent": sid,
        "child": child,
        "child_registry": registry,
        "parent_inbox": inbox,
        "reported_budget_exhausted": bool(reported),
    }


def probe_s1_spend_limit():
    row = "S1 a limits.max_cost_usd cap reminds once, stops headless before the over-cap call and reports budget exhausted from a child"
    soft_ok, soft = _soft_scenario()
    head_ok, head = _headless_scenario()
    child_ok, child = _child_scenario()
    ev = evidence(
        "s1_spend_limit",
        {
            "soft_reminder": soft,
            "headless_stop": head,
            "child_report": child,
            "limit": LIMIT,
            "call_cost": CALL_COST,
            "dump": os.path.join(LOGS, "s1soft", "dump.jsonl"),
        },
    )
    if soft_ok and head_ok and child_ok:
        return rec(
            row,
            "LIVE",
            ev,
            note="reminder entered exactly one request after 80%%, headless stopped with %d of 4 calls, child notification carried the budget error" % head["main_calls"],
        )
    reasons = []
    if not soft_ok:
        reasons.append("soft reminder calls=%s hits=%s cost=%s" % (soft["main_calls"], soft["reminder_hits"], soft["session_cost"]))
    if not head_ok:
        reasons.append("headless calls=%s rc=%s stop=%s" % (head["main_calls"], head["returncode"], head["stop_marker_in_output"]))
    if not child_ok:
        reasons.append("child report missing (child=%s)" % child["child"])
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the pre-call spend check, soft reminder, headless stop or child budget report did not reach the captured requests",
        fix="verify Budget.treeBudget/effectiveLimit in packages/opencode/src/session/prompt.ts and the inbox report-back path",
        note="; ".join(reasons),
    )


def _daily_scenario():
    label = "s5daily"
    port = free_ports(1)[0]
    home = _daily_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "spend_steps", tools=3)
    first_rc = None
    second_rc = None
    first_bodies = 0
    second_bodies = 0
    first_cost = 0.0
    daily = 0.0
    day_before = time.strftime("%Y-%m-%d", time.localtime())
    try:
        first_rc = run_cli(
            label + "1", home, proj, "S5-DAILY first session spends past the daily cap", timeout=240
        )
        first_bodies = len(main_bodies(mock.bodies()))
        rows = _query(home, "SELECT id FROM session WHERE parent_id IS NULL ORDER BY time_created DESC LIMIT 1")
        first_sid = rows[0][0] if rows else None
        first_cost = _session_cost(home, first_sid) if first_sid else 0.0
        daily = _query(
            home,
            "SELECT coalesce(sum(json_extract(data,'$.cost')),0) FROM message WHERE json_extract(data,'$.role')='assistant'",
        )[0][0]
        second_rc = run_cli(
            label + "2", home, proj, "S5-DAILY second session must stop before any model call", timeout=240
        )
        second_bodies = len(main_bodies(mock.bodies()))
        rows = _query(home, "SELECT id FROM session WHERE parent_id IS NULL ORDER BY time_created DESC LIMIT 1")
        second_sid = rows[0][0] if rows else None
        errors = _message_text(home, second_sid, "assistant") if second_sid else ""
        out = _log_text(label + "2", "run.out") + "\n" + _log_text(label + "2", "run.err")
    finally:
        mock.stop()
    day_after = time.strftime("%Y-%m-%d", time.localtime())
    blocked = DAILY_STOP_MARKER in errors or DAILY_STOP_MARKER in out
    ok = (
        first_rc != 0
        and first_bodies == 3
        and float(daily) >= DAILY_LIMIT
        and second_rc != 0
        and second_bodies == first_bodies
        and blocked
        and day_before == day_after
    )
    return ok, {
        "first_session": first_sid,
        "first_returncode": first_rc,
        "first_cost": first_cost,
        "daily_cost": float(daily),
        "first_main_calls": first_bodies,
        "second_session": second_sid,
        "second_returncode": second_rc,
        "second_main_calls": second_bodies,
        "daily_stop_in_messages": DAILY_STOP_MARKER in errors,
        "daily_stop_in_output": DAILY_STOP_MARKER in out,
        "day": day_before,
        "output_tail": out[-400:],
    }


def probe_s5_daily_cap():
    row = "S5 a limits.daily_max_cost_usd cap reached by one session blocks a second session before its provider call"
    ok, daily = _daily_scenario()
    ev = evidence(
        "s5_daily_cap",
        {
            "daily": daily,
            "daily_limit": DAILY_LIMIT,
            "call_cost": CALL_COST,
            "dump": os.path.join(LOGS, "s5daily", "dump.jsonl"),
        },
    )
    if ok:
        return rec(
            row,
            "LIVE",
            ev,
            note="first session spent $%.2f of the $%.2f daily cap in %d calls, second session made %d provider calls and stopped with the daily error"
            % (daily["daily_cost"], DAILY_LIMIT, daily["first_main_calls"], daily["second_main_calls"]),
        )
    reasons = []
    if daily["first_returncode"] == 0:
        reasons.append("first session did not stop (rc=0)")
    if daily["first_main_calls"] != 3:
        reasons.append("first session made %d calls" % daily["first_main_calls"])
    if daily["daily_cost"] < DAILY_LIMIT:
        reasons.append("daily cost %.4f below cap %.2f" % (daily["daily_cost"], DAILY_LIMIT))
    if daily["second_main_calls"] != daily["first_main_calls"]:
        reasons.append("second session reached the provider (%d -> %d calls)" % (daily["first_main_calls"], daily["second_main_calls"]))
    if not (daily["daily_stop_in_messages"] or daily["daily_stop_in_output"]):
        reasons.append("daily stop marker missing from second session")
    if daily["day"] != time.strftime("%Y-%m-%d", time.localtime()):
        reasons.append("scenario crossed local midnight")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the daily spend query or the second-session pre-call gate did not see the cost recorded by the first session",
        fix="verify Budget.dailyCost/localDayStart in packages/opencode/src/session/budget.ts and the daily branch of the pre-call gate in packages/opencode/src/session/prompt.ts",
        note="; ".join(reasons),
    )


SPEND_PROBES = {"s1_spend_limit": probe_s1_spend_limit, "s5_daily_cap": probe_s5_daily_cap}
