#!/usr/bin/env python3
"""WIRE2 live probes for the WIRE1 UNPROVEN/PARTIAL rows.

Every probe boots the installed hordecode (WIRE2_BIN, default
~/.hordecode/bin/hordecode; the version is read at run time) or the live HTTP
server it starts, against a scratch HORDECODE_HOME and a local mock provider.
No real model call is made and nothing is written to /tmp.

Usage: python3 run_probes.py [name|all]
"""
import hashlib
import http.server
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wire2lib import (  # noqa: E402
    BIN, EVIDENCE, LOGS, MCP, PY, ROOT, Serve, Mock, all_text, cli, compose_home, db_path,
    db_ro, db_rw, evidence, free_ports, main_bodies, project, run_cli, session_id_from_serve,
    send_prompt, system_text, tool_by_name, tool_names, wait_until,
)


def post_status(srv, path, body):
    try:
        return {"status": 200, "body": srv.post(path, body)}
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            data = json.loads(raw or b"{}")
        except Exception:
            data = raw.decode("utf-8", "replace")
        return {"status": exc.code, "body": data}

RESULTS = {}


def rec(row, verdict, ev, root_cause=None, fix=None, note=None, **extra):
    data = {
        "wire1_row": row,
        "verdict": verdict,
        "evidence": ev,
        "root_cause": root_cause,
        "mimo_ref": extra.pop("mimo_ref", None),
        "smallest_fix": fix,
        "note": note,
        "measured": extra,
    }
    RESULTS[row] = data
    return data


def count_table(home, table):
    con = db_ro(home)
    try:
        return con.execute("SELECT count(*) FROM %s" % table).fetchone()[0]
    finally:
        con.close()


# ---------------------------------------------------------------------------
# Boot services
# ---------------------------------------------------------------------------

def probe_memory_migration():
    row = "Project memory legacy-file migration (memory.md -> MEMORY.md)"
    label = "mig3"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    key = "dir-" + hashlib.sha256(proj.encode()).hexdigest()[:12]
    d = os.path.join(home, "data", "memory", "projects", key)
    os.makedirs(d, exist_ok=True)
    lower = os.path.join(d, "memory.md")
    upper = os.path.join(d, "MEMORY.md")
    with open(lower, "w", encoding="utf-8") as fh:
        fh.write("# legacy project memory\nLEGACY-MIGRATION-MARKER\n")
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello migration probe")
    finally:
        mock.stop()
    up = os.path.exists(upper)
    lo = os.path.exists(lower)
    text = open(upper, encoding="utf-8").read() if up else ""
    ev = evidence("row03_memory_migration", {
        "rc": rc, "project": proj, "project_key": key,
        "lower_before": True, "lower_after": lo, "upper_after": up,
        "upper_has_marker": "LEGACY-MIGRATION-MARKER" in text,
        "requests": len(mock.bodies()),
    })
    if up and not lo and "LEGACY-MIGRATION-MARKER" in text:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/llm.ts:357-369", note="memory.md renamed to MEMORY.md by the live main-agent prompt")
    return rec(row, "DEAD", ev, root_cause="packages/core/src/session/checkpoint-paths.ts:65 migrateProjectMemory not reached", fix="call migrateProjectMemory before the first project-memory read/write")


def probe_history_backfill():
    row = "History backfill"
    label = "hist19"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "alpha history backfill marker")
    finally:
        mock.stop()
    con = db_rw(home)
    before = con.execute("SELECT count(*) FROM history_fts").fetchone()[0]
    parts = con.execute("SELECT count(*) FROM part").fetchone()[0]
    con.execute("DELETE FROM history_fts")
    con.execute("DELETE FROM history_index_migration")
    con.commit()
    con.close()
    srv = Serve(label + "b", home, proj, serve_port)
    try:
        after = wait_until(lambda: count_table(home, "history_fts"), timeout=40)
    finally:
        srv.stop()
    ev = evidence("row19_history_backfill", {
        "rc": rc, "parts": parts, "history_rows_after_first_run": before,
        "history_rows_after_boot_without_prompts": after,
        "serve_log": os.path.join(LOGS, label + "b", "serve.log"),
    })
    if after and after >= min(before, parts):
        return rec(row, "LIVE", ev, mimo_ref="Hordecode-only history/backfill.ts", note="boot backfill repopulated history_fts with no prompt after boot")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/project/bootstrap.ts:128 backfill.init not producing rows", fix="fork backfillAll at boot")


def probe_history_index_migration():
    row = "History index migration (resumable CJK body_idx rebuild)"
    label = "hist20"
    port, serve_seed, serve_fill, serve_b, serve_done = free_ports(5)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv0 = Serve(label + "seed", home, proj, serve_seed)
    try:
        sid = session_id_from_serve(srv0, proj)
        send_prompt(srv0, sid, proj, "npm打包脚本2")
        time.sleep(4)
    finally:
        srv0.stop()
    # A second boot runs the history backfill; the writer does not persist a
    # prompt on its own in this scratch setup.
    srv1 = Serve(label + "fill", home, proj, serve_fill)
    try:
        wait_until(lambda: count_table(home, "history_fts"), timeout=30)
    finally:
        srv1.stop()
        mock.stop()
    con = db_rw(home)
    row0 = con.execute("SELECT body, body_idx FROM history_fts WHERE body LIKE '%打包%' LIMIT 1").fetchone()
    rows = con.execute("SELECT count(*) FROM history_fts").fetchone()[0]
    if row0:
        con.execute("UPDATE history_fts SET body_idx='' WHERE body LIKE '%打包%'")
    con.execute("DELETE FROM history_index_migration")
    con.commit()
    forced = con.execute("SELECT body, body_idx FROM history_fts WHERE body LIKE '%打包%' LIMIT 1").fetchone()
    con.close()
    seed_rc = 0
    srv = Serve(label + "b", home, proj, serve_b)
    try:
        def repaired():
            try:
                con = db_ro(home)
                st = con.execute("SELECT phase FROM history_index_migration WHERE version=1").fetchone()
                idx = con.execute("SELECT body_idx FROM history_fts WHERE body LIKE '%打包%' LIMIT 1").fetchone()
                con.close()
            except Exception:
                return None
            if idx and idx[0]:
                return {"phase": st[0] if st else None, "body_idx": idx[0]}
            return None
        state = wait_until(repaired, timeout=40)
    finally:
        srv.stop()
    srv2 = Serve(label + "done", home, proj, serve_done)
    try:
        def phase_done():
            try:
                con = db_ro(home)
                st = con.execute("SELECT phase FROM history_index_migration WHERE version=1").fetchone()
                con.close()
            except Exception:
                return None
            return "done" if st and st[0] == "done" else None
        final_phase = wait_until(phase_done, timeout=20)
    finally:
        srv2.stop()
    con = db_ro(home)
    final_idx = con.execute("SELECT body_idx FROM history_fts WHERE body LIKE '%打包%' LIMIT 1").fetchone()
    con.close()
    ev = evidence("row20_history_index_migration", {
        "seed_rc": seed_rc, "history_rows": rows, "body_before": row0[0] if row0 else None,
        "body_idx_original": row0[1] if row0 else None,
        "body_idx_forced_empty": forced[1] if forced else None, "repair_state": state,
        "final_phase": final_phase, "final_body_idx": final_idx[0] if final_idx else None,
        "serve_log": os.path.join(LOGS, label + "b", "serve.log"),
    })
    if forced and forced[1] == "" and final_idx and final_idx[0] and final_phase == "done":
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 history/migration.ts:17-69", note="boot migration reached phase=done and repaired the forced-empty body_idx of the existing CJK row")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/project/bootstrap.ts:131 startIndexMigration not reaching done", fix="schedule startIndexMigration at boot")


def probe_checkpoint_retry():
    row = "Checkpoint validator retry and splitover plugin"
    label = "ck13"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, context=128000)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        d = os.path.join(home, "data", "memory", "sessions", sid)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "checkpoint.md"), "w", encoding="utf-8") as fh:
            fh.write("Topic: invalid probe\n")
        send_prompt(srv, sid, proj, "hello checkpoint retry")
        time.sleep(4)
        try:
            srv.post("/session/%s/command?directory=%s" % (sid, urllib.parse.quote(proj)), {"command": "rebuild", "arguments": ""}, timeout=180)
        except Exception as exc:
            evidence("row13_rebuild_error", {"error": str(exc)})
        time.sleep(5)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    marker = "The previous attempt at this checkpoint had validation errors"
    hits = raw.count(marker)
    writer_reqs = raw.count("checkpoint-writer mode")
    ev = evidence("row13_checkpoint_retry", {
        "session": sid, "writer_requests": writer_reqs,
        "reflection_requests": hits, "marker": marker,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if writer_reqs >= 1 and hits >= 1:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 plugin/checkpoint-splitover.ts:15-50", note="writer preStop validator produced a reflection retry request")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/plugin/checkpoint-splitover.ts:13 hook not producing a retry", fix="register the preStop hook and propagate output.continue", mimo_ref="MiMo v0.1.16 plugin/checkpoint-splitover.ts:15-50")


def text_of_message(message):
    content = message.get("content")
    if isinstance(content, list):
        return " ".join(str(i.get("text", "")) for i in content if isinstance(i, dict))
    return content if isinstance(content, str) else ""


def probe_mem_read_budget():
    row = "Project memory read stays within the rebuild budget on line boundaries"
    label = "mem1"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, extra={"checkpoint": {"push_caps": {"memory": 500}}})
    proj = project(label)
    key = "dir-" + hashlib.sha256(proj.encode()).hexdigest()[:12]
    d = os.path.join(home, "data", "memory", "projects", key)
    os.makedirs(d, exist_ok=True)
    memory_file = os.path.join(d, "MEMORY.md")
    lines = ["BRD1-PROBE-START " + "p" * 56]
    lines += ["BRD1 line %04d %s" % (i, "x" * 60) for i in range(4000)]
    lines.append("BRD1-PROBE-END")
    with open(memory_file, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    checkpoint_seen = False
    rebuild_status = None
    boundary = None
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "hello memory budget probe")
        time.sleep(3)
        try:
            data = srv.get("/session/%s/message?directory=%s" % (sid, urllib.parse.quote(proj)))
            messages = data if isinstance(data, list) else []
            boundary = messages[-1]["info"]["id"] if messages else None
        except Exception as exc:
            evidence("mem_read_messages_error", {"error": str(exc)})
        checkpoint_file = os.path.join(home, "data", "memory", "sessions", sid, "checkpoint.md")
        os.makedirs(os.path.dirname(checkpoint_file), exist_ok=True)
        with open(checkpoint_file, "w", encoding="utf-8") as fh:
            fh.write("# Checkpoint\n\nTopic: BRD1 budget probe\n\n## Execution context\nprobe seed\n")
        checkpoint_seen = True
        db = os.path.join(home, "data", "hordecode.db")
        with sqlite3.connect(db, timeout=30) as conn:
            conn.execute("UPDATE session SET last_checkpoint_message_id = ? WHERE id = ?", (boundary, sid))
        try:
            rebuild_status = srv.post("/session/%s/command?directory=%s" % (sid, urllib.parse.quote(proj)), {"command": "rebuild", "arguments": ""}, timeout=180)
        except Exception as exc:
            evidence("mem_read_rebuild_error", {"error": str(exc)})
        time.sleep(8)
        send_prompt(srv, sid, proj, "after rebuild")
        time.sleep(8)
    finally:
        srv.stop()
        mock.stop()
    block = None
    hint_seen_text = False
    for body in mock.bodies():
        for message in body.get("messages", []):
            text = text_of_message(message)
            start = text.find("BRD1-PROBE-START")
            if start < 0:
                continue
            hint_seen_text = "\u26a0" in text[start:] and 'Read("' in text[start:]
            end = text.find("\u26a0", start)
            block = text[start:end if end > start else len(text)]
    complete = 0
    partial = 0
    if block is not None:
        for line in block.split("\n"):
            if not line.startswith("BRD1 line"):
                continue
            matched = re.match(r"^BRD1 line \d{4} x{60}$", line)
            if matched:
                complete += 1
            else:
                partial += 1
    hint_seen = block is not None and hint_seen_text
    ev = evidence("mem_read_budget", {
        "project": proj, "project_key": key, "session": sid, "boundary": boundary,
        "checkpoint_seen": checkpoint_seen,
        "rebuild_status": rebuild_status,
        "rebuild_ok": isinstance(rebuild_status, dict),
        "source_lines": len(lines), "source_bytes": os.path.getsize(memory_file),
        "block_bytes": len(block) if block is not None else None,
        "complete_lines": complete, "partial_lines": partial,
        "start_seen": block is not None,
        "end_seen": block is not None and "BRD1-PROBE-END" in block,
        "hint_seen": hint_seen,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    bounded = block is not None and len(block) <= 2020
    if bounded and partial == 0 and complete > 0 and "BRD1-PROBE-END" not in block and hint_seen:
        return rec(row, "LIVE", ev, note="the rebuild request carried a line-bounded memory prefix inside the 500-token probe budget with the truncation hint")
    return rec(row, "DEAD", ev, root_cause="packages/core/src/session/budgeted-read.ts:readBudgetedSectionAware returned the whole file or cut mid-line", fix="return a line-bounded prefix plus the truncation hint when the budget is exceeded")


def probe_empty_step_bound():
    row = "Checkpoint-writer empty-step bound (CHECKPOINT_COMPLETE)"
    label = "ck15"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, context=128000)
    proj = project(label)
    mock = Mock(label, port, "writer_empty")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "hello empty writer")
        time.sleep(4)
        try:
            srv.post("/session/%s/command?directory=%s" % (sid, urllib.parse.quote(proj)), {"command": "rebuild", "arguments": ""}, timeout=180)
        except Exception as exc:
            evidence("row15_rebuild_error", {"error": str(exc)})
        time.sleep(6)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    marker = "reply exactly CHECKPOINT_COMPLETE"
    hits = raw.count(marker)
    writer_reqs = raw.count("checkpoint-writer mode")
    ev = evidence("row15_empty_step_bound", {
        "session": sid, "writer_requests": writer_reqs,
        "checkpoint_complete_reminders": hits,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if writer_reqs >= 2 and hits >= 1:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/prompt.ts generic retry", note="checkpoint-writer empty step was retried with the CHECKPOINT_COMPLETE instruction")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts:2035 empty-step checkpoint branch not reached", fix="route invalid checkpoint-writer output to the CHECKPOINT_COMPLETE reminder", mimo_ref="MiMo v0.1.16 session/prompt.ts")


def probe_upkeep():
    row = "Database upkeep scheduler"
    label = "upk27"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, extra={"db": {"upkeep": True, "idle_minutes": 0, "min_size_mb": 0}})
    proj = project(label)
    srv = Serve(label, home, proj, serve_port)
    started = time.time()
    found = None
    try:
        while time.time() - started < 145:
            try:
                con = db_ro(home)
                found = con.execute("SELECT last_run_at, last_status FROM db_upkeep WHERE id=1").fetchone()
                con.close()
            except Exception:
                found = None
            if found and found[0]:
                break
            time.sleep(5)
    finally:
        srv.stop()
    ev = evidence("row27_database_upkeep", {
        "elapsed_s": round(time.time() - started, 1),
        "db_upkeep_row": found,
        "config": {"upkeep": True, "idle_minutes": 0, "min_size_mb": 0},
        "serve_log": os.path.join(LOGS, label, "serve.log"),
    })
    if found and found[0]:
        return rec(row, "LIVE", ev, mimo_ref="Hordecode-only database/upkeep.ts", note="idle upkeep cycle ran after the startup grace and wrote db_upkeep.last_run_at")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/project/bootstrap.ts:143 UpkeepScheduler.start produced no cycle", fix="run a cycle after the grace and idle gate", mimo_ref="Hordecode-only")


# ---------------------------------------------------------------------------
# Tool exposure / guards
# ---------------------------------------------------------------------------

def probe_read_state():
    row = "Read-state read-before-edit gate"
    label = "state22"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "edit_unread")
    try:
        rc = run_cli(label, home, proj, "edit a.txt without reading")
    finally:
        mock.stop()
    raw = mock.raw()
    blocked = "has not been read in this conversation" in raw
    final = open(os.path.join(proj, "a.txt"), encoding="utf-8").read()
    ev = evidence("row22_read_state", {
        "rc": rc, "blocked_unread_edit": blocked, "final_a_txt": final,
        "requests": len(mock.bodies()), "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if blocked and "beta" in final:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.11 tool/read-state.ts:1-72", note="live edit of an unread file was refused, then succeeded after a read")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/edit.ts:94 assertFileRead not refusing", fix="call assertFileRead for oldString!=\"\" edits", mimo_ref="MiMo v0.1.11 tool/read-state.ts")


def probe_external_directory():
    row = "External-directory permission guard"
    label = "ext23"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    outside = os.path.join(ROOT, "projects", "ext23_outside.txt")
    os.makedirs(os.path.dirname(outside), exist_ok=True)
    with open(outside, "w", encoding="utf-8") as fh:
        fh.write("OUTSIDE-MARKER\n")
    mock = Mock(label, port, "outside_read", path=outside)
    srv = Serve(label, home, proj, serve_port)
    pending = None
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "read a file outside the worktree")
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                lst = srv.get("/permission?directory=" + urllib.parse.quote(proj))
            except Exception:
                lst = []
            if lst:
                pending = lst
                break
            time.sleep(0.5)
        if pending:
            try:
                srv.post("/permission/%s/reply?directory=%s" % (pending[0]["id"], urllib.parse.quote(proj)), {"reply": "reject"})
            except Exception:
                pass
        time.sleep(1)
    finally:
        srv.stop()
        mock.stop()
    perm = [p.get("permission") for p in pending] if pending else []
    ev = evidence("row23_external_directory", {
        "pending": pending, "permissions": perm, "outside": outside,
        "serve_log": os.path.join(LOGS, label, "serve.log"),
    })
    if pending and "external_directory" in perm:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 tool/external-directory.ts:145", note="live read outside the worktree surfaced an external_directory permission request")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/read.ts:319 assertExternalDirectoryEffect no ask", fix="ask external_directory before reads outside the worktree", mimo_ref="MiMo v0.1.16 tool/external-directory.ts:145")


def probe_session_cwd():
    row = "Session cwd map with caller fallback"
    label = "cwd24"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "root-marker\n", "sub/b.txt": "subdir-marker\n"})
    mock = Mock(label, port, "changedir", dir="sub", file="b.txt")
    try:
        rc = run_cli(label, home, proj, "change into sub and read b.txt")
    finally:
        mock.stop()
    raw = mock.raw()
    ev = evidence("row24_session_cwd", {
        "rc": rc, "read_subdir_marker": "subdir-marker" in raw,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "subdir-marker" in raw:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 tool/session-cwd.ts:17-18", note="change_directory set the session cwd; the later relative read resolved inside it")
    return rec(row, "DEAD", ev, root_cause="packages/core/src/tool/session-cwd.ts:30 get not consulted by read", fix="resolve relative paths against SessionCwd.get", mimo_ref="MiMo v0.1.16 tool/session-cwd.ts")


def probe_session_scope():
    row = "Session exact-directory scope and isolation"
    label = "scope25"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj_a = project(label + "a")
    proj_b = project(label + "b")
    srv = Serve(label, home, proj_a, serve_port)
    try:
        sid = session_id_from_serve(srv, proj_a)
        a = srv.get_status("/session/%s?directory=%s" % (sid, urllib.parse.quote(proj_a)))
        b = srv.get_status("/session/%s?directory=%s" % (sid, urllib.parse.quote(proj_b)))
        lst_b = srv.get_status("/session?directory=%s" % urllib.parse.quote(proj_b))
    finally:
        srv.stop()
    ids_b = [s.get("id") for s in lst_b.get("body", [])] if isinstance(lst_b.get("body"), list) else []
    ev = evidence("row25_session_scope", {
        "session": sid, "same_dir": {"status": a["status"], "id": a["body"].get("id")},
        "foreign_dir": {"status": b["status"], "body": b["body"]},
        "foreign_list_has_session": sid in ids_b,
    })
    if a["status"] == 200 and b["status"] == 404 and sid not in ids_b:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/session.ts:1105-1112", note="same-directory read returned 200; a foreign-directory read and list returned 404/no row")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/server/routes/instance/httpapi/handlers/session-access.ts:38 inScope not applied", fix="apply sessionInDirectory to by-id routes", mimo_ref="MiMo v0.1.16 session/session.ts:1105-1112")


def probe_applyable_diff():
    row = "applyable file-tool diffs (B7)"
    label = "diff30"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "edit_read")
    try:
        rc = run_cli(label, home, proj, "read then edit a.txt")
    finally:
        mock.stop()
    con = db_ro(home)
    rows = con.execute("SELECT data FROM part WHERE json_extract(data,'$.tool')='edit'").fetchall()
    con.close()
    diff = None
    for (data,) in rows:
        try:
            part = json.loads(data)
            diff = part.get("state", {}).get("metadata", {}).get("diff")
        except Exception:
            diff = None
        if diff:
            break
    applied = None
    patch_rc = None
    if diff:
        body = diff.split("\n")
        for i, line in enumerate(body):
            if line.startswith("--- "):
                body[i] = "--- a.txt"
            elif line.startswith("+++ "):
                body[i] = "+++ a.txt"
        clean = "\n".join(body)
        diff_path = os.path.join(LOGS, label, "edit.diff")
        os.makedirs(os.path.dirname(diff_path), exist_ok=True)
        with open(diff_path, "w", encoding="utf-8") as fh:
            fh.write(clean if clean.endswith("\n") else clean + "\n")
        with open(os.path.join(proj, "a.txt"), "w", encoding="utf-8") as fh:
            fh.write("alpha wire e2e\n")
        proc = subprocess.run(["patch", "-p0", "-i", diff_path], cwd=proj, capture_output=True, text=True, timeout=30)
        patch_rc = proc.returncode
        applied = open(os.path.join(proj, "a.txt"), encoding="utf-8").read()
    ev = evidence("row30_applyable_diff", {
        "rc": rc, "diff_found": bool(diff), "diff": diff, "patch_rc": patch_rc,
        "applied_a_txt": applied,
    })
    if diff and patch_rc == 0 and applied == "beta wire e2e\n":
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.17 tool/edit.ts:95,108,123,142", note="the live edit request's published diff applied cleanly to the before-content")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/edit.ts:113 diff trimmed or missing", fix="publish the untrimmed createTwoFilesPatch diff", mimo_ref="MiMo v0.1.17 tool/edit.ts:95,108,123,142")


def probe_apply_patch_gate():
    row = "apply_patch tool and GPT model gate"
    label = "gpt34"
    port = free_ports(1)[0]
    home = compose_home(label, port, model="mock/gpt-5.1")
    proj = project(label)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello gpt")
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    names = tool_names(bodies[0]) if bodies else []
    shell = tool_by_name(bodies[0], "bash") if bodies else None
    shell_desc = (shell or {}).get("function", {}).get("description", "")
    ev = evidence("row34_apply_patch_gate", {
        "rc": rc, "model": "mock/gpt-5.1", "tools": names,
        "apply_patch": "apply_patch" in names, "edit": "edit" in names,
        "write": "write" in names, "gpt_shell_marker": "In this GPT tool set" in shell_desc,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "apply_patch" in names and "edit" not in names and "write" not in names:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 tool/gpt.ts:12-39; tool/apply_patch.ts", note="a gpt-5 model request exposed apply_patch and dropped edit/write")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/registry.ts:436-439 usePatch gate not applied", fix="gate apply_patch and swap edit/write on the GPT toolset", mimo_ref="MiMo v0.1.16 tool/gpt.ts:12-39")


def probe_bash_gpt():
    row = "bash.gpt selector (A5)"
    label = "gpt38"
    port = free_ports(1)[0]
    home = compose_home(label, port, model="mock/gpt-5.1")
    proj = project(label)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello gpt shell")
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    shell = tool_by_name(bodies[0], "bash") if bodies else None
    desc = (shell or {}).get("function", {}).get("description", "")
    marker = "In this GPT tool set, the dedicated `write` and `edit` tools are unavailable."
    ev = evidence("row38_bash_gpt", {
        "rc": rc, "model": "mock/gpt-5.1", "bash_description_chars": len(desc),
        "gpt_marker": marker in desc, "description_head": desc[:200],
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if marker in desc:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 tool/bash.gpt.txt:1", note="the GPT-model request carried the Codex-style bash description")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/registry.ts:449 usesGPTToolset selector not applied", fix="select bash.gpt.txt for GPT models", mimo_ref="MiMo v0.1.16 tool/bash.gpt.txt:1")


def probe_lsp_tool():
    row = "lsp tool description with experimental gate"
    label = "lsp35"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello lsp", extra_env={"OPENCODE_EXPERIMENTAL_LSP_TOOL": "true"})
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    names = tool_names(bodies[0]) if bodies else []
    ev = evidence("row35_lsp_tool", {
        "rc": rc, "env": {"OPENCODE_EXPERIMENTAL_LSP_TOOL": "true"}, "tools": names,
        "lsp": "lsp" in names, "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "lsp" in names:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 tool/lsp.txt:1", note="with the experimental flag on, the live request exposed the lsp tool")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/registry.ts:383 experimentalLspTool gate not applied", fix="register lsp when the flag is set", mimo_ref="MiMo v0.1.16 tool/lsp.txt:1")


def probe_hashline_tool():
    row = "hashline read/edit tools"
    label = "hash36"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello hashline", extra_env={"HORDECODE_HASHLINE": "1"})
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    names = tool_names(bodies[0]) if bodies else []
    ev = evidence("row36_hashline", {
        "rc": rc, "env": {"HORDECODE_HASHLINE": "1"}, "tools": names,
        "hashline_read": "hashline_read" in names, "hashline_edit": "hashline_edit" in names,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "hashline_read" in names and "hashline_edit" in names:
        return rec(row, "LIVE", ev, mimo_ref="fork-only (HORDECODE_HASHLINE); provenance cites v0.1.17 absent", note="with HORDECODE_HASHLINE=1 the live request exposed hashline_read/hashline_edit")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/registry.ts:382 experimentalHashline gate not applied", fix="register hashline_read/hashline_edit when HORDECODE_HASHLINE is set", mimo_ref="fork-only")


# ---------------------------------------------------------------------------
# Prompt / loop / agents
# ---------------------------------------------------------------------------

def probe_agents_general_explore():
    row = "agent definitions general and explore"
    label = "ag45"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "supervisor_general_explore")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "delegate to general then explore")
        wait_until(lambda: ("full-capability general-purpose subagent" in mock.raw() and "file search specialist" in mock.raw()), timeout=45)
        time.sleep(2)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    general = "You are a full-capability general-purpose subagent for Hordecode" in raw
    explore = "You are a file search specialist working for a parent agent" in raw
    ev = evidence("row45_agents", {
        "general_prompt": general, "explore_prompt": explore,
        "requests": len(mock.bodies()), "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if general and explore:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 agent/prompt/general.txt:1; explore.txt:1", note="live supervisor children carried both the general and explore system prompts")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/agent/agent.ts:356,378 prompts not served", fix="serve the general and explore prompts on live child requests", mimo_ref="MiMo v0.1.16 agent/prompt")


def _skill_md(root, name, body, disable=False):
    d = os.path.join(root, name)
    os.makedirs(d, exist_ok=True)
    lines = ["---", "name: %s" % name, "description: WIRE2 probe skill %s." % name]
    if disable:
        lines.append("disable-model-invocation: true")
    lines += ["---", "", body, ""]
    with open(os.path.join(d, "SKILL.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


def probe_tl1_reminders():
    row = "TL1 reminder texts for skills and active plan"
    label = "rem47"
    port, serve_port = free_ports(2)
    skills = os.path.join(ROOT, "skills47")
    _skill_md(skills, "probeprobe", "PROBE-SKILL-BODY-MARKER")
    home = compose_home(label, port, extra={"skills": {"paths": [skills]}})
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "please use /probeprobe to help")
        time.sleep(4)
        psid = session_id_from_serve(srv, proj)
        send_prompt(srv, psid, proj, "make a plan for the change", agent="plan")
        time.sleep(8)
        send_prompt(srv, psid, proj, "continue the plan", agent="plan")
        time.sleep(8)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    skill = "skill_content" in raw and "probeprobe" in raw and "PROBE-SKILL-BODY-MARKER" in raw
    plan = "Plan mode is still active" in raw
    ev = evidence("row47_tl1_reminders", {
        "skill_reminder": skill, "plan_reminder": plan,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if skill and plan:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/prompt.ts:1588,1613-1628,1662", note="a live skill mention loaded the skill body and a live plan turn carried the active-plan reminder")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/reminders.ts:200,296 reminder not applied", fix="apply skill-content and active-plan reminders", mimo_ref="MiMo v0.1.16 session/prompt.ts")


def probe_degenerate_retry():
    row = "degenerate step retry"
    label = "deg50"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "degenerate_empty")
    try:
        rc = run_cli(label, home, proj, "answer the question")
    finally:
        mock.stop()
    raw = mock.raw()
    marker = "contained no usable answer"
    ev = evidence("row50_degenerate_retry", {
        "rc": rc, "reminder": marker in raw, "requests": len(mock.bodies()),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if marker in raw and rc == 0 and len(mock.bodies()) >= 3:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/classify.ts:8-16", note="an empty live step was dropped and retried with the degenerate reminder")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts:1968 degenerate branch not reached", fix="detect and retry a degenerate step", mimo_ref="MiMo v0.1.16 session/classify.ts")


def probe_model_value():
    row = "provider model-value resolution"
    label = "mv60"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    cfgpath = os.path.join(home, "config", "hordecode.json")
    cfg = json.load(open(cfgpath, encoding="utf-8"))
    base = dict(cfg["provider"]["mock"]["models"]["mock-model"])
    cfg["provider"]["mock"]["models"]["alt-model"] = base
    cfg["model_groups"] = {"fast": "mock/alt-model"}
    cfg["agent"] = {"build": {"model": "fast"}}
    with open(cfgpath, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello model group")
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    models = [b.get("model") for b in bodies]
    ev = evidence("row60_model_value", {
        "rc": rc, "model_groups": cfg["model_groups"], "agent_model": "fast",
        "request_models": models, "resolved_alt": "alt-model" in models,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "alt-model" in models:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 provider/provider.ts:1867 (model_groups is fork-only)", note="an agent model value naming a model_groups key resolved to the group's alternate model on the live request")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/model-value.ts:1 agentModel not resolving modelRef", fix="resolve agent.modelRef through resolveModelValue", mimo_ref="fork-only model_groups")


def probe_skill_refresh():
    row = "skill dynamic refresh (B2)"
    label = "sk62"
    port, serve_port = free_ports(2)
    skills = os.path.join(ROOT, "skills62")
    os.makedirs(skills, exist_ok=True)
    for existing in os.listdir(skills):
        shutil.rmtree(os.path.join(skills, existing), ignore_errors=True)
    home = compose_home(label, port, extra={"skills": {"paths": [skills]}})
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "first turn")
        time.sleep(3)
        _skill_md(skills, "freshprobe", "FRESH-SKILL-MARKER")
        send_prompt(srv, sid, proj, "now run /freshprobe please")
        time.sleep(4)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    loaded = "skill_content" in raw and "freshprobe" in raw and "FRESH-SKILL-MARKER" in raw
    ev = evidence("row62_skill_refresh", {
        "loaded_after_midsession_create": loaded, "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if loaded:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.18 session/prompt.ts:2403-2412; skill/index.ts:125", note="a SKILL.md created after the first turn was found by the second turn's refresh")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts:1528 skill.refresh not rescanned", fix="call skill.refresh at prompt entry", mimo_ref="MiMo v0.1.18 session/prompt.ts:2403-2412")


def probe_skill_reachability():
    row = "skill model reachability (disable_model_invocation)"
    label = "sk74"
    port = free_ports(1)[0]
    skills = os.path.join(ROOT, "skills74")
    _skill_md(skills, "pubprobe", "PUBLIC-SKILL-BODY")
    _skill_md(skills, "hidprobe", "HIDDEN-SKILL-BODY", disable=True)
    home = compose_home(label, port, extra={"skills": {"paths": [skills]}})
    proj = project(label)
    mock = Mock(label, port, "skill_hidden_search", query="hidprobe")
    try:
        rc = run_cli(label, home, proj, "search for the hidden skill")
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    catalog_text = all_text(bodies[0]) if bodies else ""
    catalog_public = "pubprobe" in catalog_text
    catalog_hidden = "hidprobe" in catalog_text
    raw = mock.raw()
    search_no_match = "no_match" in raw and "HIDDEN-SKILL-BODY" not in raw
    ev = evidence("row74_skill_reachability", {
        "rc": rc, "catalog_has_public": catalog_public, "catalog_has_hidden": catalog_hidden,
        "skill_search_no_match": search_no_match,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if catalog_public and not catalog_hidden and search_no_match:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 skill/index.ts:44-52", note="the hidden skill was absent from the live model catalog and skill_search while the public skill was listed")
    return rec(row, "DEAD", ev, root_cause="modelInvocable did not filter disable_model_invocation from the model-visible catalog (system prompt or user-turn reminder)", fix="filter modelInvocable by disable_model_invocation", mimo_ref="MiMo v0.1.16 skill/index.ts:44-52")


def probe_harness_docs():
    row = "harness (compose) docs-dir injection"
    label = "har75"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, extra={"harness": {"docs": "wire2docs"}})
    proj = project(label)
    mock = Mock(label, port, "workflow_harness")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "run the harness workflow")
        wait_until(lambda: "harness_docs_dir" in mock.raw(), timeout=60)
        time.sleep(2)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    injected = "<harness_docs_dir>" in raw and "wire2docs/specs" in raw
    ev = evidence("row75_harness_docs", {
        "injected": injected, "docs": "wire2docs",
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if injected:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.11 session/prompt.ts:936-944", note="the harness workflow child prompt carried the configured docs dir block")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/workflow.ts:146 resolveDocsDir not injected", fix="inject _harnessDocsDir into the harness workflow args", mimo_ref="MiMo v0.1.11 session/prompt.ts:936-944")


def probe_mcp_modes():
    row = "MCP tool-search modes never/auto/auto:N"
    out = {}
    for label, env in (("mcpauto", {"HORDECODE_MCP_TOOL_SEARCH": "auto"}),
                       ("mcpauto0", {"HORDECODE_MCP_TOOL_SEARCH": "auto:0"})):
        port = free_ports(1)[0]
        home = compose_home(label, port, extra={"mcp": {"e2e": {"type": "local", "command": [PY, MCP]}}})
        proj = project(label)
        mock = Mock(label, port, "mcp")
        try:
            rc = run_cli(label, home, proj, "use the ping tool", extra_env=env)
        finally:
            mock.stop()
        bodies = mock.bodies()

        def mcp_aware(body):
            names = tool_names(body)
            return "mcp_tool_search" in names or any(n.startswith("e2e_") for n in names)

        names = next((tool_names(b) for b in bodies if mcp_aware(b)), tool_names(bodies[0]) if bodies else [])
        out[label] = {
            "rc": rc, "search": "mcp_tool_search" in names,
            "e2e": [n for n in names if n.startswith("e2e_")],
            "requests": len(bodies),
        }
    ev = evidence("row55_mcp_modes", out)
    auto = out["mcpauto"]
    auto0 = out["mcpauto0"]
    if auto["e2e"] and not auto["search"] and auto0["search"] and not auto0["e2e"]:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/prompt.ts:1798-1820", note="auto left the small catalog undeferred; auto:0 deferred it behind mcp_tool_search")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/tools.ts:579-599 mode not applied", fix="honor never/auto/auto:N at resolve time", mimo_ref="MiMo v0.1.16 session/prompt.ts:1798-1820")


def probe_mcp_failure():
    row = "MCP stdio failure observation (B11)"
    label = "mcpfail"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    script = os.path.join(proj, "fail_mcp.py")
    with open(script, "w", encoding="utf-8") as fh:
        fh.write("import sys\nsys.stderr.write('WIRE2-STDERR-TAIL\\n')\nsys.stderr.flush()\nsys.exit(1)\n")
    cfg = os.path.join(home, "config", "hordecode.json")
    data = json.load(open(cfg, encoding="utf-8"))
    data["mcp"] = {"bad": {"type": "local", "command": [PY, script]}}
    with open(cfg, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    srv = Serve(label, home, proj, serve_port)
    status = None
    try:
        def failed():
            try:
                st = srv.get("/mcp?directory=" + urllib.parse.quote(proj))
            except Exception:
                return None
            bad = st.get("bad") if isinstance(st, dict) else None
            if bad and bad.get("status") == "failed" and bad.get("error"):
                return bad
            return None
        status = wait_until(failed, timeout=30)
    finally:
        srv.stop()
    ev = evidence("row57_mcp_failure", {"status": status, "script": script,
                                        "serve_log": os.path.join(LOGS, label, "serve.log")})
    err = (status or {}).get("error", "")
    if status and "exit code 1" in err and "WIRE2-STDERR-TAIL" in err:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 mcp/stdio-transport.ts:116-180", note="a failing stdio server's status carried its exit code and stderr tail")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/mcp/index.ts:384 failureDetail not appended", fix="append exit code and stderr tail to the failed status", mimo_ref="MiMo v0.1.16 mcp/stdio-transport.ts:116-180")


def probe_btw():
    row = "TUI /btw side question"
    label = "btw76"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "hello")
        time.sleep(3)
        con = db_ro(home)
        before = con.execute("SELECT count(*) FROM message WHERE session_id=?", (sid,)).fetchone()[0]
        con.close()
        asks_before = len(mock.bodies())
        answer = srv.post("/session/%s/ask?directory=%s" % (sid, urllib.parse.quote(proj)), {"question": "what is this project?"})
        bad = post_status(srv, "/session/%s/ask?directory=%s" % (sid, urllib.parse.quote(proj)), {"question": "/btw"})
        time.sleep(1)
        con = db_ro(home)
        after = con.execute("SELECT count(*) FROM message WHERE session_id=?", (sid,)).fetchone()[0]
        con.close()
    finally:
        srv.stop()
        mock.stop()
    bodies = mock.bodies()
    ask_models = [b.get("model") for b in bodies[asks_before:]]
    ans = answer.get("answer")
    ev = evidence("row76_btw", {
        "answer": ans, "bare_btw_status": bad["status"], "messages_before": before,
        "messages_after": after, "fork_requests": len(ask_models),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if ans and bad["status"] == 400 and after == before and len(ask_models) >= 1:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 cli/cmd/tui/routes/session/index.tsx:696-737", note="the live ask route returned a fork-query answer without adding a conversation message; bare /btw returned 400")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts:365 ask not wired", fix="wire /session/:id/ask to fork-query", mimo_ref="MiMo v0.1.16 session route")


def probe_skip_all():
    row = "permission skipAll route and TUI mirror"
    label = "skip79"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    srv = Serve(label, home, proj, serve_port)
    q = "?directory=" + urllib.parse.quote(proj)
    try:
        first = srv.get("/permission/skip-all" + q)
        on = srv.post("/permission/skip-all" + q, {"enabled": True})
        second = srv.get("/permission/skip-all" + q)
        off = srv.post("/permission/skip-all" + q, {"enabled": False})
        third = srv.get("/permission/skip-all" + q)
    finally:
        srv.stop()
    ev = evidence("row79_skip_all", {"initial": first, "after_on": second, "after_off": third,
                                     "on_response": on, "off_response": off})
    if first is False and second is True and third is False:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.11 server/routes/instance/permission.ts:72-124", note="GET/POST /permission/skip-all toggled the live instance-wide switch (TUI mirror calls the same route)")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/server/routes/instance/httpapi/groups/permission-runtime.ts:14 route not mounted", fix="mount the permission-runtime group", mimo_ref="MiMo v0.1.11 server/routes/instance/permission.ts")


def probe_stats_export():
    row = "CLI stats and export session reporting"
    label = "stat80"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "hello stats")
        time.sleep(4)
    finally:
        srv.stop()
        mock.stop()
    stats_rc = cli(label + "-stats", home, proj, ["stats"])
    export_rc = cli(label + "-export", home, proj, ["export", sid])
    sanitize_rc = cli(label + "-sanitize", home, proj, ["export", sid, "--sanitize"])
    stats_out = open(os.path.join(LOGS, label + "-stats", "cli.out"), encoding="utf-8").read()
    export_out = open(os.path.join(LOGS, label + "-export", "cli.out"), encoding="utf-8").read()
    sanitize_out = open(os.path.join(LOGS, label + "-sanitize", "cli.out"), encoding="utf-8").read()
    one_ok = False
    sanitize_ok = False
    try:
        one = json.loads(export_out)
        one_ok = isinstance(one, dict) and "info" in one and "messages" in one and len(one["messages"]) > 0
    except Exception:
        one = None
    try:
        san = json.loads(sanitize_out)
        sanitize_ok = isinstance(san, dict) and "info" in san and "messages" in san
    except Exception:
        san = None
    ev = evidence("row80_stats_export", {
        "session": sid, "stats_rc": stats_rc, "stats_has_sessions": "Sessions" in stats_out,
        "export_rc": export_rc, "export_one_ok": one_ok,
        "sanitize_rc": sanitize_rc, "sanitize_ok": sanitize_ok,
        "stats_head": stats_out[:300],
    })
    if stats_rc == 0 and ("Sessions" in stats_out or "Total" in stats_out) and one_ok and sanitize_ok:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.11 cli/cmd/stats.ts:312; cli/cmd/export.ts:225", note="the live CLI rendered text stats and exported one session to JSON, plain and sanitized (all sessions is an interactive picker)")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/cli/cmd/stats.ts / export.ts not producing output", fix="wire stats/export commands", mimo_ref="MiMo v0.1.11 cli/cmd/stats.ts")


def probe_session_admission():
    row = "CLI session admission"
    label = "adm82"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj_a = project(label + "a")
    proj_b = project(label + "b")
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj_a, serve_port)
    try:
        sid = session_id_from_serve(srv, proj_a)
        send_prompt(srv, sid, proj_a, "hello admission")
        time.sleep(3)
    finally:
        srv.stop()
        mock.stop()
    rc_b = cli(label + "-b", home, proj_b, ["session", "delete", sid])
    out_b = open(os.path.join(LOGS, label + "-b", "cli.err"), encoding="utf-8").read() + open(os.path.join(LOGS, label + "-b", "cli.out"), encoding="utf-8").read()
    rc_a = cli(label + "-a", home, proj_a, ["session", "delete", sid])
    out_a = open(os.path.join(LOGS, label + "-a", "cli.out"), encoding="utf-8").read() + open(os.path.join(LOGS, label + "-a", "cli.err"), encoding="utf-8").read()
    ev = evidence("row82_session_admission", {
        "session": sid, "foreign_rc": rc_b, "foreign_has_not_found": "Session not found" in out_b,
        "same_rc": rc_a, "same_deleted": "deleted" in out_a.lower(),
    })
    if rc_b != 0 and "Session not found" in out_b and rc_a == 0 and "deleted" in out_a.lower():
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.11 session/session.ts:868-871", note="the CLI refused a foreign-directory delete and removed the session in its own directory")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/cli/cmd/session.ts:75-82 removeInDirectory not applied", fix="admit the caller directory on CLI delete", mimo_ref="MiMo v0.1.11 session/session.ts:868-871")


def probe_mcp_cli():
    row = "CLI mcp add/list/auth"
    label = "mcpcli"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    add_rc = cli(label + "-add", home, proj, ["mcp", "add", "wireprobe", "--", "/bin/echo", "hi"])
    list_rc = cli(label + "-list", home, proj, ["mcp", "list"])
    auth_rc = cli(label + "-auth", home, proj, ["mcp", "auth"])
    list_out = open(os.path.join(LOGS, label + "-list", "cli.out"), encoding="utf-8").read() + open(os.path.join(LOGS, label + "-list", "cli.err"), encoding="utf-8").read()
    auth_out = open(os.path.join(LOGS, label + "-auth", "cli.out"), encoding="utf-8").read() + open(os.path.join(LOGS, label + "-auth", "cli.err"), encoding="utf-8").read()
    cfg = json.load(open(os.path.join(home, "config", "hordecode.json"), encoding="utf-8"))
    added = "wireprobe" in (cfg.get("mcp") or {})
    ev = evidence("row83_mcp_cli", {
        "add_rc": add_rc, "config_has_wireprobe": added, "list_rc": list_rc,
        "list_has_wireprobe": "wireprobe" in list_out, "auth_rc": auth_rc,
        "auth_output": auth_out[:300],
    })
    if added and "wireprobe" in list_out and auth_rc == 0:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 cli/cmd/mcp.ts:1-30", note="the live CLI added a server to config, listed it, and ran the auth command (no OAuth servers)")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/cli/cmd/mcp.ts:451,713 add/list/auth not wired", fix="wire mcp add/list/auth", mimo_ref="MiMo v0.1.16 cli/cmd/mcp.ts")


class _Registry(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = self.path.split("?")[0].rstrip("/")
        if path.endswith("/hordecode/latest"):
            version = _REGISTRY_VERSION
            body = json.dumps({
                "name": "hordecode",
                "version": version,
                "dist-tags": {"latest": version},
                "versions": {version: {"name": "hordecode", "version": version}},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()


_REGISTRY_VERSION = "0.1.7-rc13"


def probe_installation():
    row = "CLI installation detection and upgrade"
    label = "inst84"
    port, reg_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", reg_port), _Registry)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    registry = "http://127.0.0.1:%d" % reg_port
    user_npmrc = os.path.join(home, "home", ".npmrc")
    os.makedirs(os.path.dirname(user_npmrc), exist_ok=True)
    for path in (os.path.join(proj, ".npmrc"), user_npmrc):
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("registry=%s\n" % registry)
    env = {
        "npm_config_registry": registry,
        "NPM_CONFIG_USERCONFIG": user_npmrc,
        "npm_config_dry_run": "true",
    }
    ver_rc = cli(label + "-version", home, proj, ["--version"], extra_env=env)
    ver_out = open(os.path.join(LOGS, label + "-version", "cli.out"), encoding="utf-8").read()
    match = re.search(r"(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)", ver_out)
    installed = match.group(1) if match else "0.1.7-rc13"
    global _REGISTRY_VERSION
    _REGISTRY_VERSION = installed
    # Pin the target to the installed version: the live command exercises
    # detection + the version comparison and skips before any install. A bare
    # `upgrade` would fetch the real registry and attempt a global install.
    up_rc = cli(label + "-upgrade", home, proj, ["upgrade", installed, "--method", "npm"], timeout=120, extra_env=env)
    un_rc = cli(label + "-uninstall", home, proj, ["uninstall", "--dry-run", "--force", "--keep-config", "--keep-data"], extra_env=env)
    httpd.shutdown()
    up_out = open(os.path.join(LOGS, label + "-upgrade", "cli.out"), encoding="utf-8").read() + open(os.path.join(LOGS, label + "-upgrade", "cli.err"), encoding="utf-8").read()
    un_out = open(os.path.join(LOGS, label + "-uninstall", "cli.out"), encoding="utf-8").read() + open(os.path.join(LOGS, label + "-uninstall", "cli.err"), encoding="utf-8").read()
    upgrade_resolved = ("already installed" in up_out) or ("From " + installed in up_out)
    ev = evidence("row84_installation", {
        "version": ver_out.strip(), "version_rc": ver_rc,
        "upgrade_rc": up_rc, "upgrade_resolved_version": upgrade_resolved,
        "upgrade_skipped": "already installed" in up_out,
        "upgrade_failed_install_stage": "Upgrade failed for npm" in up_out,
        "uninstall_rc": un_rc, "install_method_line": "Installation method:" in un_out,
        "dry_run_line": "Dry run" in un_out, "registry_attempted": registry,
    })
    if installed in ver_out and up_rc == 0 and upgrade_resolved and un_rc == 0 and "Installation method:" in un_out and "Dry run" in un_out:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 installation/index.ts:18", note="version, method detection and uninstall dry-run ran live; the upgrade decision skipped the installed target and was pinned to avoid a global install in the sandbox, so the registry fetch itself is not exercised here")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/installation/index.ts:19,184,288 not wired", fix="wire installation detection/upgrade/uninstall", mimo_ref="MiMo v0.1.16 installation/index.ts:18")


def probe_permission_routing():
    row = "permission ask routing from supervisor row"
    out = {}
    for kind, label in (("run", "permrun"), ("spawn", "permspawn")):
        port, serve_port = free_ports(2)
        home = compose_home(label, port, extra={"permission": {"bash": "ask"}})
        proj = project(label)
        mock = Mock(label, port, "supervisor_permission_" + kind)
        srv = Serve(label, home, proj, serve_port)
        pending = []
        main_sid = None
        try:
            main_sid = session_id_from_serve(srv, proj)
            send_prompt(srv, main_sid, proj, "delegate a bash call")
            deadline = time.time() + 25
            while time.time() < deadline:
                try:
                    lst = srv.get("/permission?directory=" + urllib.parse.quote(proj))
                except Exception:
                    lst = []
                if lst:
                    pending = lst
                    break
                time.sleep(0.5)
            for p in pending:
                try:
                    srv.post("/permission/%s/reply?directory=%s" % (p["id"], urllib.parse.quote(proj)), {"reply": "once"})
                except Exception:
                    pass
            time.sleep(3)
        finally:
            srv.stop()
            mock.stop()
        raw = mock.raw()
        out[kind] = {
            "main_session": main_sid,
            "pending": [{"permission": p.get("permission"), "sessionID": p.get("sessionID")} for p in pending],
            "child_denied": ("only a human can grant" in raw) or ("no human attached to ask" in raw),
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        }
    ev = evidence("row58_permission_routing", out)
    run = out["run"]
    spawn = out["spawn"]
    run_interactive = any(p["permission"] == "bash" and p["sessionID"] != run["main_session"] for p in run["pending"])
    if run_interactive and not spawn["pending"] and spawn["child_denied"]:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 session/prompt.ts:1253-1270", note="a foreground run child surfaced a bash ask; a background spawn child inherited and failed closed with no pending ask")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts:2770 ask routing ignores the supervisor row", fix="route asks by the supervisor row", mimo_ref="MiMo v0.1.16 session/prompt.ts:1253-1270")


def probe_task_owner():
    row = "task registry, gate and owner binding"
    label = "task71"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "task_owner")
    srv = Serve(label, home, proj, serve_port)
    sid = None
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "create a task and delegate it")
        wait_until(lambda: "child start" in mock.raw(), timeout=40)
        time.sleep(3)
    finally:
        srv.stop()
        mock.stop()
    con = db_ro(home)
    rows = con.execute("SELECT id, status, owner FROM task WHERE session_id=?", (sid,)).fetchall()
    con.close()
    raw = mock.raw()
    ev = evidence("row71_task_owner", {
        "session": sid, "tasks": [{"id": r[0], "status": r[1], "owner": r[2]} for r in rows],
        "child_start_requested": "child start" in raw,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if rows and all(r[2] == "main" for r in rows) and any(r[1] == "in_progress" for r in rows) and "child start" in raw:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.11 tool/task.ts:343,395-396", note="a subagent started the parent task and the registry kept owner=main")
    return rec(row, "DEAD", ev, root_cause="packages/task/src/registry.ts:294-301 keepOwner guard not applied", fix="keep the existing owner when a subagent starts a foreign task", mimo_ref="MiMo v0.1.11 tool/task.ts:395-396")


def probe_inbox_drain():
    row = "inbox drain seed and refs"
    label = "inbox72"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    sid = None
    try:
        sid = session_id_from_serve(srv, proj)
        send_prompt(srv, sid, proj, "first turn to create a model-bearing message")
        time.sleep(4)
        con = db_rw(home)
        now = int(time.time() * 1000)
        con.execute(
            "INSERT INTO inbox (id, receiver_session_id, receiver_supervisor_id, type, content, state, created_at) VALUES (?,?,?,?,?,?,?)",
            ("inb_wire2_probe", sid, "main", "text", json.dumps({"text": "INBOX-PROBE-TEXT"}), "queued", now),
        )
        con.commit()
        con.close()
        send_prompt(srv, sid, proj, "second turn to drain the inbox")
        wait_until(lambda: "INBOX-PROBE-TEXT" in mock.raw(), timeout=30)
        time.sleep(2)
    finally:
        srv.stop()
        mock.stop()
    con = db_ro(home)
    inbox_row = con.execute("SELECT state, delivery_message_id FROM inbox WHERE id='inb_wire2_probe'").fetchone()
    msg = None
    if inbox_row and inbox_row[1]:
        msg = con.execute("SELECT data FROM message WHERE id=?", (inbox_row[1],)).fetchone()
    part = con.execute("SELECT data FROM part WHERE data LIKE '%INBOX-PROBE-TEXT%' LIMIT 1").fetchone()
    con.close()
    agent = model = None
    if msg:
        try:
            info = json.loads(msg[0])
            agent = info.get("agent")
            model = info.get("model")
        except Exception:
            pass
    ev = evidence("row72_inbox_drain", {
        "session": sid, "inbox_state": inbox_row[0] if inbox_row else None,
        "delivery_message_id": inbox_row[1] if inbox_row else None,
        "delivered_agent": agent, "delivered_model": model,
        "part_found": bool(part), "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if inbox_row and inbox_row[0] == "delivered" and agent and model and part:
        return rec(row, "LIVE", ev, mimo_ref="MiMo v0.1.16 inbox/inbox.ts:102", note="a queued inbox row was drained by the live loop into a user message seeded with the prior agent/model")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts:1836 inbox.drain not draining", fix="drain queued inbox rows with a resolved seed", mimo_ref="MiMo v0.1.16 inbox/inbox.ts:102")


# ---------------------------------------------------------------------------
# RC16 merged-change probes (G1-G8)
# ---------------------------------------------------------------------------

AUTO_WAIT_MARKER = "Automatic subagent wait timed out"


def _child_rows(home, parent_sid):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT r.session_id, r.supervisor_id, r.status, r.background, r.last_outcome "
            "FROM supervisor_registry r JOIN session s ON s.id=r.session_id "
            "WHERE s.parent_id=? ORDER BY r.time_created DESC",
            (parent_sid,),
        ).fetchall()
    finally:
        con.close()


def _running_child(home, parent_sid):
    for row in _child_rows(home, parent_sid):
        if row[2] == "running" and row[3] in (1, True):
            return row
    return None


def _part_with(home, sid, needle):
    con = db_ro(home)
    try:
        row = con.execute(
            "SELECT json_extract(data,'$.text') FROM part WHERE session_id=? "
            "AND json_extract(data,'$.text') LIKE ? ORDER BY time_created DESC LIMIT 1",
            (sid, "%" + needle + "%"),
        ).fetchone()
        return row[0] if row else None
    finally:
        con.close()


def _spawn_slow_child(label, mode="supwait", child_delay=25):
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, mode, child_delay=child_delay)
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    send_prompt(srv, sid, proj, "spawn a slow background helper")
    child = wait_until(lambda: _running_child(home, sid), timeout=45)
    return home, proj, mock, srv, sid, child


def probe_g1_checkpoint_active_supervisors():
    row = "G1 checkpoint Active Supervisors lists a running background child"
    label = "g1subwait"
    home, proj, mock, srv, sid, child = _spawn_slow_child(label)
    part_text = None
    rebuilt = None
    try:
        memdir = os.path.join(home, "data", "memory", "sessions", sid)
        os.makedirs(memdir, exist_ok=True)
        with open(os.path.join(memdir, "checkpoint.md"), "w", encoding="utf-8") as fh:
            fh.write("# G1 checkpoint\nG1-PROBE-CHECKPOINT\n")
        con = db_rw(home)
        boundary = con.execute(
            "SELECT id FROM message WHERE session_id=? AND json_extract(data,'$.role')='user' "
            "ORDER BY time_created ASC LIMIT 1",
            (sid,),
        ).fetchone()
        if boundary:
            con.execute(
                "UPDATE session SET last_checkpoint_message_id=? WHERE id=?",
                (boundary[0], sid),
            )
            con.commit()
        con.close()
        try:
            rebuilt = srv.post(
                "/session/%s/command?directory=%s" % (sid, urllib.parse.quote(proj)),
                {"command": "rebuild", "arguments": ""},
                timeout=180,
            )
        except Exception as exc:
            rebuilt = {"error": str(exc)}
        part_text = wait_until(lambda: _part_with(home, sid, "## Active Supervisors"), timeout=45)
    finally:
        srv.stop()
        mock.stop()
    ev = evidence("g1_checkpoint_active_supervisors", {
        "session": sid, "child": list(child[:2]) if child else None,
        "child_rows": [list(r) for r in _child_rows(home, sid)] if os.path.exists(db_path(home)) else [],
        "part_found": bool(part_text), "part_head": (part_text or "")[:400],
        "rebuild_response": str(rebuilt)[:300],
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child and part_text and child[1] in part_text and "background supervisor" in part_text:
        return rec(row, "LIVE", ev, note="a live /rebuild insert carried the child-keyed background supervisor row in its Active Supervisors block")
    return rec(row, "DEAD", ev, root_cause="packages/supervisor/src/registry.ts renderForAgent/listActiveChildren did not surface the child row", fix="join child rows through Session.parent_id in listActiveChildren")


def probe_g2_no_auto_wait_reminder():
    row = "G2 no automatic subagent-wait reminder part (auto-wait removed)"
    label = "g2autowait"
    home, proj, mock, srv, sid, child = _spawn_slow_child(label)
    marker_parts = None
    try:
        send_prompt(srv, sid, proj, "second turn while the helper runs")
        time.sleep(5)
        con = db_ro(home)
        marker_parts = con.execute(
            "SELECT count(*) FROM part WHERE json_extract(data,'$.text') LIKE ?",
            ("%" + AUTO_WAIT_MARKER + "%",),
        ).fetchone()[0]
        con.close()
    finally:
        srv.stop()
        mock.stop()
    grep = subprocess.run(["grep", "-aFc", AUTO_WAIT_MARKER, BIN], capture_output=True, text=True)
    binary_hits = int(grep.stdout.strip() or "0")
    src_file = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "session", "subagent-wait.ts"))
    src_present = os.path.exists(src_file)
    ev = evidence("g2_no_auto_wait_reminder", {
        "session": sid, "child": list(child[:2]) if child else None,
        "marker_parts": marker_parts, "binary_marker_hits": binary_hits,
        "src_file_present": src_present, "src_file": "packages/opencode/src/session/subagent-wait.ts",
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child and marker_parts == 0 and binary_hits == 0 and not src_present:
        return rec(row, "LIVE", ev, note="with a running background child and a second main turn, zero reminder parts were written and the binary carries no reminder string")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts still injects the automatic wait reminder", fix="remove subagentWaitAction/subagentWaitReminder from the loop")


def probe_g3_supervisor_spawn_default():
    row = "G3 supervisor tool description keeps spawn as the default"
    label = "g3supmap"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "text")
    try:
        rc = run_cli(label, home, proj, "hello supervisor text")
    finally:
        mock.stop()
    bodies = main_bodies(mock.bodies())
    tool = tool_by_name(bodies[0], "supervisor") if bodies else None
    desc = (tool or {}).get("function", {}).get("description", "")
    ev = evidence("g3_supervisor_spawn_default", {
        "rc": rc, "description_chars": len(desc),
        "spawn_default": "`spawn` is the DEFAULT" in desc,
        "run_is_exception": "BLOCKS the entire conversation" in desc and "rare" in desc.lower(),
        "spawn_example": '"action":"spawn"' in desc,
        "description_head": desc[:600],
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if "`spawn` is the DEFAULT" in desc and "BLOCKS the entire conversation" in desc and '"action":"spawn"' in desc:
        return rec(row, "LIVE", ev, note="the live supervisor tool description teaches spawn as the default and run as the blocking exception")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/supervisor.txt spawn-default guidance missing", fix="restore spawn-first wording from MiMo 0.1.12 actor.txt:5-33")


def probe_g4_parent_cancel_child():
    row = "G4 cancelling a parent cancels its running child subagent row"
    label = "g4supcancel"
    home, proj, mock, srv, sid, child = _spawn_slow_child(label)
    abort = None
    cancelled = None
    try:
        abort = srv.post("/session/%s/abort?directory=%s" % (sid, urllib.parse.quote(proj)), {})
        cancelled = wait_until(
            lambda: next((r for r in _child_rows(home, sid) if r[4] == "cancelled"), None),
            timeout=30,
        )
    finally:
        srv.stop()
        mock.stop()
    ev = evidence("g4_parent_cancel_child", {
        "session": sid, "child": list(child[:2]) if child else None,
        "abort_response": abort, "cancelled_row": list(cancelled) if cancelled else None,
        "all_child_rows": [list(r) for r in _child_rows(home, sid)] if os.path.exists(db_path(home)) else [],
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child and cancelled and cancelled[0] == child[0] and cancelled[4] == "cancelled":
        return rec(row, "LIVE", ev, note="POST /session/<parent>/abort cascaded to the running child supervisor row and recorded last_outcome=cancelled")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/session/prompt.ts cancelDescendants did not cancel the child-keyed row", fix="cancel every live child row found through Session.parent_id")


def probe_g5_supervisor_route_child():
    row = "G5 parent supervisor route returns the child row"
    label = "g5suproute"
    home, proj, mock, srv, sid, child = _spawn_slow_child(label)
    rows = []
    matched = None
    try:
        rows = srv.get("/session/%s/supervisor?directory=%s" % (sid, urllib.parse.quote(proj)))
        matched = next(
            (r for r in rows if r.get("session_id") == (child[0] if child else None)),
            None,
        )
    finally:
        srv.stop()
        mock.stop()
    ev = evidence("g5_supervisor_route_child", {
        "session": sid, "child": list(child[:2]) if child else None,
        "route_rows": [{"supervisor_id": r.get("supervisor_id"), "session_id": r.get("session_id"), "status": r.get("status")} for r in rows],
        "matched": matched,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child and matched and matched.get("supervisor_id") == child[1]:
        return rec(row, "LIVE", ev, note="GET /session/<parent>/supervisor listed the child-keyed supervisor row")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts supervisor handler omits child rows", fix="union own and child session registry rows")


def _task_row(home):
    con = db_ro(home)
    try:
        return con.execute(
            "SELECT session_id, status FROM task WHERE summary='child board probe' ORDER BY created_at DESC LIMIT 1"
        ).fetchone()
    finally:
        con.close()


def probe_g6_child_task_root_board():
    row = "G6 a child's bare task create lands on the root session board"
    label = "g6taskbox"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "taskbox")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    task_row = None
    try:
        send_prompt(srv, sid, proj, "have the child create a task")
        task_row = wait_until(lambda: _task_row(home), timeout=45)
    finally:
        srv.stop()
        mock.stop()
    child_ran = any(
        "full-capability general-purpose subagent" in system_text(b) for b in mock.bodies()
    )
    ev = evidence("g6_child_task_root_board", {
        "root_session": sid, "task_row": list(task_row) if task_row else None,
        "child_ran": child_ran, "requests": len(mock.bodies()),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if task_row and task_row[0] == sid and child_ran:
        return rec(row, "LIVE", ev, note="the child's task create with no session_id was rooted to the tree's main session board")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/task.ts resolveTaskSession did not walk to the tree root", fix="resolve bare child operations to the root session")


def probe_g7_workflow_validation():
    row = "G7 workflow rejects an operation-irrelevant key"
    label = "g7harnessmap"
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "workflow_validate")
    try:
        rc = run_cli(label, home, proj, "validate a workflow call")
    finally:
        mock.stop()
    raw = mock.raw()
    message = "workflow status: name only apply to run."
    ev = evidence("g7_workflow_validation", {
        "rc": rc, "message": message, "message_present": message in raw,
        "requests": len(mock.bodies()),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if rc == 0 and message in raw:
        return rec(row, "LIVE", ev, note="a status call carrying the run-only `name` key was rejected with the per-operation validation message")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/tool/workflow.ts validateWorkflowInput not reached", fix="validate per-operation keys before resolving the runtime")


def probe_g8_harness_skills_gate():
    row = "G8 HORDECODE_DISABLE_HARNESS_SKILLS=1 skips harness skill extraction"
    out = {}
    for label, env in (
        ("g8harnessdefault", None),
        ("g8harnessoff", {"HORDECODE_DISABLE_HARNESS_SKILLS": "1"}),
    ):
        port = free_ports(1)[0]
        home = compose_home(label, port)
        proj = project(label)
        mock = Mock(label, port, "text")
        try:
            rc = run_cli(label, home, proj, "hello harness gate", extra_env=env)
        finally:
            mock.stop()
        root = os.path.join(home, "data", "harness")
        count = 0
        if os.path.isdir(root):
            for _dirpath, _dirnames, filenames in os.walk(root):
                count += sum(1 for f in filenames if f == "SKILL.md")
        out[label] = {"rc": rc, "harness_dir": os.path.isdir(root), "skill_files": count}
    ev = evidence("g8_harness_skills_gate", out)
    default = out["g8harnessdefault"]
    off = out["g8harnessoff"]
    if default["harness_dir"] and default["skill_files"] > 0 and not off["harness_dir"] and off["skill_files"] == 0:
        return rec(row, "LIVE", ev, note="the default boot extracted the harness bundle; HORDECODE_DISABLE_HARNESS_SKILLS=1 created no harness skills tree")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/skill/index.ts disableHarnessSkills gate not applied", fix="skip extractHarnessBundle when the runtime flag is set")


def probe_g9_history_live_index():
    row = "G9 live history indexing in one running process (HISTLIVE)"
    label = "g9histlive"
    port, serve_port = free_ports(2)
    marker = "G9HIST" + hashlib.sha256(("%f" % time.time()).encode()).hexdigest()[:12].upper()
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "history_search", query=marker)
    srv = Serve(label, home, proj, serve_port)
    part_row = idx_row = None
    part_at = index_at = prompt_at = None
    hit = None
    serve_pid = None
    try:
        sid = session_id_from_serve(srv, proj)
        serve_pid = srv.proc.pid

        def user_part():
            con = db_ro(home)
            try:
                return con.execute(
                    "SELECT time_created FROM part WHERE json_extract(data,'$.type')='text' "
                    "AND json_extract(data,'$.text') LIKE ? LIMIT 1",
                    ("%" + marker + "%",),
                ).fetchone()
            finally:
                con.close()

        def indexed():
            con = db_ro(home)
            try:
                return con.execute(
                    "SELECT part_id, time_created FROM history_fts WHERE body LIKE ? LIMIT 1",
                    ("%" + marker + "%",),
                ).fetchone()
            finally:
                con.close()

        def tool_output():
            con = db_ro(home)
            try:
                row = con.execute(
                    "SELECT json_extract(data,'$.state.output') FROM part WHERE session_id=? "
                    "AND json_extract(data,'$.tool')='history' AND json_extract(data,'$.state.output') LIKE ? "
                    "ORDER BY time_created DESC LIMIT 1",
                    (sid, "%" + marker + "%"),
                ).fetchone()
                return row[0] if row else None
            finally:
                con.close()

        prompt_at = time.time()
        send_prompt(srv, sid, proj, "live history probe marker " + marker)
        part_row = wait_until(user_part, timeout=20, interval=0.01)
        part_at = time.time() if part_row else None
        idx_row = wait_until(indexed, timeout=20, interval=0.01)
        index_at = time.time() if idx_row else None
        hit = wait_until(tool_output, timeout=60)
        time.sleep(1)
    finally:
        srv.stop()
        mock.stop()
    requests = len(main_bodies(mock.bodies()))
    con = db_ro(home)
    try:
        session_rows = con.execute("SELECT count(*) FROM history_fts WHERE session_id=?", (sid,)).fetchone()[0]
    finally:
        con.close()
    part_to_index_ms = int((index_at - part_at) * 1000) if part_at and index_at else None
    prompt_to_index_ms = int((index_at - prompt_at) * 1000) if prompt_at and index_at else None
    part_ts_to_index_ms = int(index_at * 1000 - part_row[0]) if part_row and index_at else None
    ev = evidence("g9_history_live_index", {
        "session": sid, "marker": marker, "serve_pid": serve_pid, "requests": requests,
        "part_written": bool(part_row), "history_row": list(idx_row) if idx_row else None,
        "session_history_rows": session_rows,
        "part_to_index_ms": part_to_index_ms, "prompt_to_index_ms": prompt_to_index_ms,
        "part_ts_to_index_ms": part_ts_to_index_ms, "poll_resolution_ms": 10,
        "tool_output_head": (hit or "")[:400],
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
        "serve_log": os.path.join(LOGS, label, "serve.log"),
    })
    found = bool(hit and re.search(r"Found \d+ match", hit))
    if part_row and idx_row and found:
        return rec(
            row, "LIVE", ev,
            note="one serve process indexed the live user part and the history tool returned a hit with no restart; part time_created to index %d ms, prompt POST to index %d ms" % (part_ts_to_index_ms, prompt_to_index_ms),
            part_to_index_ms=part_to_index_ms, part_ts_to_index_ms=part_ts_to_index_ms,
            prompt_to_index_ms=prompt_to_index_ms,
        )
    return rec(row, "DEAD", ev, root_cause="packages/core/src/history/writer.ts EventV2 PartUpdated path did not index the live part", fix="subscribe the history writer to live EventV2 PartUpdated events")


def _child_session_id(home, parent_sid):
    con = db_ro(home)
    try:
        row = con.execute("SELECT id FROM session WHERE parent_id=? LIMIT 1", (parent_sid,)).fetchone()
        return row[0] if row else None
    finally:
        con.close()


def probe_g10_child_cwd_inherit():
    row = "G10 a spawned child inherits the parent's changed directory"
    label = "g10cwdchild"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "root-marker\n", "sub/b.txt": "subdir-marker\n"})
    mock = Mock(label, port, "cwdchild")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_sid = None
    try:
        send_prompt(srv, sid, proj, "change into sub then spawn a reader child")
        wait_until(lambda: "subdir-marker" in mock.raw(), timeout=60)
        child_sid = _child_session_id(home, sid)
        time.sleep(1)
    finally:
        srv.stop()
        mock.stop()
    raw = mock.raw()
    ev = evidence("g10_child_cwd_inherit", {
        "session": sid, "child": child_sid,
        "child_read_subdir_marker": "subdir-marker" in raw,
        "parent_changed_dir": "call_cdparent_" in raw,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child_sid and "subdir-marker" in raw:
        return rec(row, "LIVE", ev, note="the child read b.txt after the parent change_directory sub and resolved the subdir marker, so the child cwd was seeded from the parent")
    return rec(row, "DEAD", ev, root_cause="packages/supervisor/src/spawn.ts SessionCwd.set(child.id, ...) did not seed the parent's changed directory", fix="seed the child cwd from SessionCwd.get(parent) at create")


def probe_g11_tree_always_reply():
    row = "G11 a parent always reply resolves a pending child ask in the same tree"
    label = "g11treereply"
    port, serve_port = free_ports(2)
    home = compose_home(label, port, extra={"permission": {"bash": "ask"}})
    proj = project(label)
    mock = Mock(label, port, "supervisor_permission_run")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    child_ask = None
    left_before = []
    left_after = []
    try:
        send_prompt(srv, sid, proj, "run a child that asks for bash")
        deadline = time.time() + 40
        while time.time() < deadline:
            try:
                left_before = srv.get("/permission?directory=" + urllib.parse.quote(proj))
            except Exception:
                left_before = []
            child_ask = next((p for p in left_before if p.get("sessionID") != sid), None)
            if child_ask:
                break
            time.sleep(0.5)
        if child_ask:
            srv.post("/permission/%s/reply?directory=%s" % (child_ask["id"], urllib.parse.quote(proj)), {"reply": "always"})

        def child_executed():
            for b in mock.bodies():
                msgs = b.get("messages", [])
                if msgs and msgs[-1].get("role") == "tool" and "permprobe" in str(msgs[-1].get("content", "")):
                    return True
            return None

        wait_until(child_executed, timeout=30)
        time.sleep(1)
        try:
            left_after = srv.get("/permission?directory=" + urllib.parse.quote(proj))
        except Exception:
            left_after = []
    finally:
        srv.stop()
        mock.stop()
    child_resolved = child_ask is not None and not any(p.get("id") == child_ask["id"] for p in left_after)
    child_bash_ran = any(
        b.get("messages") and b["messages"][-1].get("role") == "tool" and "permprobe" in str(b["messages"][-1].get("content", ""))
        for b in mock.bodies()
    )
    ev = evidence("g11_tree_always_reply", {
        "session": sid,
        "child_ask": {"id": child_ask.get("id"), "permission": child_ask.get("permission"), "sessionID": child_ask.get("sessionID")} if child_ask else None,
        "child_ask_resolved": child_resolved,
        "child_bash_ran": child_bash_ran,
        "pending_before": len(left_before), "pending_after": len(left_after),
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child_ask and child_resolved and child_bash_ran:
        return rec(row, "LIVE", ev, note="an always reply on the child-keyed bash ask cleared it and the child executed; no ask stayed pending")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/permission/index.ts reply loop compared session ids instead of the session root", fix="resolve every pending ask whose sessionRoot matches the replied ask's root")


def probe_g12_child_task_route_root():
    row = "G12 GET /session/<child>/task returns the root session board"
    label = "g12taskroute"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label)
    mock = Mock(label, port, "taskbox")
    srv = Serve(label, home, proj, serve_port)
    sid = session_id_from_serve(srv, proj)
    task_row = None
    child_sid = None
    tasks = []
    try:
        send_prompt(srv, sid, proj, "have the child create a task")
        task_row = wait_until(lambda: _task_row(home), timeout=45)
        child_sid = _child_session_id(home, sid)
        if child_sid:
            tasks = srv.get("/session/%s/task?directory=%s" % (child_sid, urllib.parse.quote(proj)))
        time.sleep(1)
    finally:
        srv.stop()
        mock.stop()
    root_row = next((t for t in tasks if t.get("session_id") == sid and t.get("status") == (task_row[1] if task_row else None)), None)
    ev = evidence("g12_child_task_route_root", {
        "root_session": sid, "child": child_sid,
        "task_row": list(task_row) if task_row else None,
        "route_task_rows": [{"id": t.get("id"), "session_id": t.get("session_id"), "status": t.get("status")} for t in tasks],
        "route_has_root_task": root_row is not None and root_row.get("session_id") == sid,
        "dump": os.path.join(LOGS, label, "dump.jsonl"),
    })
    if child_sid and root_row and root_row.get("session_id") == sid:
        return rec(row, "LIVE", ev, note="the child-keyed task route returned the root session board row created by the child")
    return rec(row, "DEAD", ev, root_cause="packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts task handler did not resolve the root session", fix="resolve rootSessionOf before reg.list")


from probes_session_tree import EXTRA_PROBES  # noqa: E402
from probes_fork_context import probe_subfork1  # noqa: E402

PROBES = {
    "memory_migration": probe_memory_migration,
    "history_backfill": probe_history_backfill,
    "history_index_migration": probe_history_index_migration,
    "checkpoint_retry": probe_checkpoint_retry,
    "mem_read_budget": probe_mem_read_budget,
    "empty_step_bound": probe_empty_step_bound,
    "upkeep": probe_upkeep,
    "read_state": probe_read_state,
    "external_directory": probe_external_directory,
    "session_cwd": probe_session_cwd,
    "session_scope": probe_session_scope,
    "applyable_diff": probe_applyable_diff,
    "apply_patch_gate": probe_apply_patch_gate,
    "bash_gpt": probe_bash_gpt,
    "lsp_tool": probe_lsp_tool,
    "hashline_tool": probe_hashline_tool,
    "agents": probe_agents_general_explore,
    "tl1_reminders": probe_tl1_reminders,
    "degenerate_retry": probe_degenerate_retry,
    "model_value": probe_model_value,
    "skill_refresh": probe_skill_refresh,
    "skill_reachability": probe_skill_reachability,
    "harness_docs": probe_harness_docs,
    "mcp_modes": probe_mcp_modes,
    "mcp_failure": probe_mcp_failure,
    "btw": probe_btw,
    "skip_all": probe_skip_all,
    "stats_export": probe_stats_export,
    "session_admission": probe_session_admission,
    "mcp_cli": probe_mcp_cli,
    "installation": probe_installation,
    "permission_routing": probe_permission_routing,
    "task_owner": probe_task_owner,
    "inbox_drain": probe_inbox_drain,
    "g1_checkpoint_active_supervisors": probe_g1_checkpoint_active_supervisors,
    "g2_no_auto_wait_reminder": probe_g2_no_auto_wait_reminder,
    "g3_supervisor_spawn_default": probe_g3_supervisor_spawn_default,
    "g4_parent_cancel_child": probe_g4_parent_cancel_child,
    "g5_supervisor_route_child": probe_g5_supervisor_route_child,
    "g6_child_task_root_board": probe_g6_child_task_root_board,
    "g7_workflow_validation": probe_g7_workflow_validation,
    "g8_harness_skills_gate": probe_g8_harness_skills_gate,
    "g9_history_live_index": probe_g9_history_live_index,
    "g10_child_cwd_inherit": probe_g10_child_cwd_inherit,
    "g11_tree_always_reply": probe_g11_tree_always_reply,
    "g12_child_task_route_root": probe_g12_child_task_route_root,
}

PROBES.update(EXTRA_PROBES)
PROBES["subfork1"] = probe_subfork1
from probes_wake import WAKE_PROBES  # noqa: E402

PROBES.update(WAKE_PROBES)
from probes_runtime_fixes import RUNTIME_FIXES_PROBES  # noqa: E402

PROBES.update(RUNTIME_FIXES_PROBES)
from probes_spend_limit import SPEND_PROBES  # noqa: E402

PROBES.update(SPEND_PROBES)
from probes_mode_block import MODE_BLOCK_PROBES  # noqa: E402

PROBES.update(MODE_BLOCK_PROBES)
from probes_tool_results import TOOL_RESULT_PROBES  # noqa: E402

PROBES.update(TOOL_RESULT_PROBES)
from probes_skill_catalog import SKILL_CATALOG_PROBES  # noqa: E402

PROBES.update(SKILL_CATALOG_PROBES)
from probes_streamerr import STREAMERR_PROBES  # noqa: E402

PROBES.update(STREAMERR_PROBES)
from probes_compaction import COMPACTION_PROBES  # noqa: E402

PROBES.update(COMPACTION_PROBES)

from probes_supervisor_results import SUPERVISOR_RESULT_PROBES  # noqa: E402

PROBES.update(SUPERVISOR_RESULT_PROBES)

from probes_supervisor_args import SUPERVISOR_ARGS_PROBES  # noqa: E402

PROBES.update(SUPERVISOR_ARGS_PROBES)

from probes_config_skills import CONFIG_SKILL_PROBES  # noqa: E402

PROBES.update(CONFIG_SKILL_PROBES)


def bootstrap_scratch():
    """Install the committed mocks into the scratch root, then run."""
    suite = os.path.dirname(os.path.abspath(__file__))
    for sub in ("lib", "logs", "homes", "projects", "evidence", "tmp"):
        os.makedirs(os.path.join(ROOT, sub), exist_ok=True)
    for name in ("mock_provider.py", "mcp_stdio.py"):
        shutil.copyfile(os.path.join(suite, name), os.path.join(ROOT, "lib", name))


def main():
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    bootstrap_scratch()
    names = list(PROBES) if which == "all" else [which]
    out = {}
    for name in names:
        print("== probe", name, flush=True)
        try:
            res = PROBES[name]()
            out[res["wire1_row"]] = res
            print("   ->", res["verdict"], flush=True)
        except Exception as exc:
            import traceback
            traceback.print_exc()
            out[name] = {"wire1_row": name, "verdict": "ERROR", "cause": getattr(exc, "cause", "harness_error"), "error": str(exc)}
    path = os.path.join(EVIDENCE, "results_%s.json" % (which if which != "all" else "all"))
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=2, default=str)
        fh.write("\n")
    print("wrote", path)


if __name__ == "__main__":
    main()
