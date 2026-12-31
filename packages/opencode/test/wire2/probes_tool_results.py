#!/usr/bin/env python3
"""Live probes for the tool result fixes. Not product code.

Each probe boots the binary under test (WIRE2_BIN) against a scratch
HORDECODE_HOME and the local mock provider, then reads the tool result that the
real edit/bash tool wrote back into a captured request body.
"""
import json
import os
import sys
import time

from wire2lib import LOGS, Mock, all_text, compose_home, evidence, free_ports, project, run_cli, wait_until

_main = sys.modules.get("__main__")
rec = _main.rec


def _tool_blob(mock):
    return "\n".join(
        json.dumps(message)
        for body in mock.bodies()
        for message in body.get("messages", [])
        if message.get("role") == "tool"
    )


def _run(label, mode, files, prompt):
    port = free_ports(1)[0]
    home = compose_home(label, port)
    proj = project(label, files=files)
    mock = Mock(label, port, mode)
    try:
        rc = run_cli(label, home, proj, prompt, timeout=240)
        wait_until(lambda: len(mock.bodies()) >= 2, timeout=30)
        return rc, proj, mock, _tool_blob(mock)
    finally:
        mock.stop()


def probe_q1_edit_hint():
    row = "Q1 EDIT-HINT"
    label = "q1edithint"
    started = time.time()
    rc, proj, mock, blob = _run(
        label,
        "edit_hint",
        {"a.txt": "alpha line\nbeta line\ngamma line\n"},
        "change beta line spelling",
    )
    ok = "Could not find oldString" in blob and "The closest lines in the file:" in blob and "2: beta line" in blob
    ev = evidence(
        "q1_edit_hint",
        {
            "returncode": rc,
            "requests": len(mock.bodies()),
            "hint_named": "The closest lines in the file:" in blob,
            "snippet_named": "2: beta line" in blob,
            "seconds": round(time.time() - started, 1),
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if ok:
        return rec(row, "LIVE", ev, note="a missed oldString names the closest lines with line numbers")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the edit miss did not return the closest-lines hint with line numbers",
        fix="check missHint and the replace() not-found branch in packages/opencode/src/tool/edit.ts",
        note="returncode=%s requests=%s" % (rc, len(mock.bodies())),
    )


def probe_q2_edit_utf8():
    row = "Q2 EDIT-ENCODING"
    label = "q2editutf8"
    port = free_ports(1)[0]
    started = time.time()
    home = compose_home(label, port)
    proj = project(label, files={"bad.txt": "placeholder\n"})
    with open(os.path.join(proj, "bad.txt"), "wb") as fh:
        fh.write(b"abc \xff\xfe def\n")
    mock = Mock(label, port, "edit_utf8")
    try:
        rc = run_cli(label, home, proj, "replace abc with xyz", timeout=240)
        wait_until(lambda: len(mock.bodies()) >= 2, timeout=30)
        blob = _tool_blob(mock)
    finally:
        mock.stop()
    ok = "not valid UTF-8" in blob
    ev = evidence(
        "q2_edit_utf8",
        {
            "returncode": rc,
            "requests": len(mock.bodies()),
            "refusal_named": ok,
            "seconds": round(time.time() - started, 1),
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if ok:
        return rec(row, "LIVE", ev, note="an edit of a non-UTF-8 file returns the refusal message")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the edit tool rewrote or did not refuse a file that is not valid UTF-8",
        fix="check INVALID_UTF8_MESSAGE and the read path in packages/opencode/src/util/bom.ts",
        note="returncode=%s requests=%s" % (rc, len(mock.bodies())),
    )


def probe_q5_shell_truncation():
    row = "Q5 SHELL-OUTPUT"
    label = "q5shelltrunc"
    started = time.time()
    rc, proj, mock, blob = _run(
        label,
        "shell_truncate",
        {"a.txt": "alpha line\n"},
        "run the line counter",
    )
    ok = (
        "line-1" in blob
        and "line-20000" in blob
        and "...output truncated..." in blob
        and "Exit code: 7" in blob
    )
    ev = evidence(
        "q5_shell_truncation",
        {
            "returncode": rc,
            "requests": len(mock.bodies()),
            "head_named": "line-1" in blob,
            "tail_named": "line-20000" in blob,
            "cut_marker": "...output truncated..." in blob,
            "exit_named": "Exit code: 7" in blob,
            "seconds": round(time.time() - started, 1),
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    if ok:
        return rec(row, "LIVE", ev, note="a truncated shell result keeps head and tail and reports the exit code")
    return rec(
        row,
        "DEAD",
        ev,
        root_cause="the truncated shell result lost the head, the tail or the exit code",
        fix="check headTail, the truncation marker and the Exit code meta in packages/opencode/src/tool/shell.ts",
        note="returncode=%s" % rc,
    )


TOOL_RESULT_PROBES = {
    "q1_edit_hint": probe_q1_edit_hint,
    "q2_edit_utf8": probe_q2_edit_utf8,
    "q5_shell_truncation": probe_q5_shell_truncation,
}
