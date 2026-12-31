#!/usr/bin/env python3
"""Phase 0 probe: does the skill catalog shrink between request 1 and request 2?

Boots the binary under test (WIRE2_BIN) against a scratch HORDECODE_HOME and the
local mock provider, sends three build-agent turns, and compares the system text
of the captured provider requests. Not product code, never reaches a real model,
never writes outside the wire2 scratch root.
"""
import json
import os
import re
import sys
import time
import urllib.parse

from wire2lib import LOGS, Mock, Serve, compose_home, evidence, free_ports, main_bodies, project, send_prompt, session_id_from_serve, system_text, wait_until

_main = sys.modules.get("__main__")
rec = _main.rec

TURNS = ["skc turn one", "skc turn two", "skc turn three"]
NAME = re.compile(r"<name>(.*?)</name>")
ROW = "SKC CACHE1 skill catalog stable across requests"


def _names(text):
    return NAME.findall(text or "")


def _first_user_bytes(body):
    for message in body.get("messages", []):
        if message.get("role") == "user":
            return len(json.dumps(message.get("content", message)))
    return 0


def _shape(body):
    system = system_text(body) or ""
    names = _names(system)
    return {
        "system_bytes": len(system.encode("utf-8")),
        "skill_count": len(names),
        "skills": sorted(names),
        "first_user_bytes": _first_user_bytes(body),
        "total_bytes": len(json.dumps(body, separators=(",", ":")).encode("utf-8")),
    }


def probe_skc_cache1():
    label = "skcphase0"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "alpha line\n"})
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    try:
        sid = session_id_from_serve(srv, proj)
        for text in TURNS:
            seen = len(mock.bodies())
            send_prompt(srv, sid, proj, text, agent="build")
            wait_until(lambda: len(mock.bodies()) > seen, timeout=90)
            time.sleep(1)
        bodies = main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()

    shapes = [_shape(body) for body in bodies]
    removed_12 = sorted(set(shapes[0]["skills"]) - set(shapes[1]["skills"])) if len(shapes) > 1 else []
    added_12 = sorted(set(shapes[1]["skills"]) - set(shapes[0]["skills"])) if len(shapes) > 1 else []
    removed_23 = sorted(set(shapes[1]["skills"]) - set(shapes[2]["skills"])) if len(shapes) > 2 else []
    added_23 = sorted(set(shapes[2]["skills"]) - set(shapes[1]["skills"])) if len(shapes) > 2 else []

    ev = evidence(
        "skc_cache1",
        {
            "requests": len(bodies),
            "per_request": shapes,
            "removed_1_to_2": removed_12,
            "added_1_to_2": added_12,
            "removed_2_to_3": removed_23,
            "added_2_to_3": added_23,
            "dump": os.path.join(LOGS, label, "dump.jsonl"),
        },
    )
    stable = len({shape["system_bytes"] for shape in shapes}) == 1
    catalog_free = all(shape["skill_count"] == 0 for shape in shapes)
    if len(shapes) >= 2 and stable and catalog_free:
        return rec(
            ROW,
            "LIVE",
            ev,
            root_cause="the system prompt carries no skill catalog and its bytes are identical on every request",
            note="system bytes=%d, skill entries in system=0" % shapes[0]["system_bytes"],
        )
    return rec(
        ROW,
        "DEAD",
        ev,
        root_cause="the system prompt still carries a skill catalog or its bytes changed between requests",
        fix="keep the catalog out of the system prompt and announce it in the user turn",
        note="requests=%d system_bytes=%s counts=%s"
        % (len(bodies), [shape["system_bytes"] for shape in shapes], [shape["skill_count"] for shape in shapes]),
    )


# Phase 2: the catalog moves from the system prompt to a persisted user-turn
# reminder. The probes below run against the rebuilt binary and measure the
# stable prefix plus the entry/delta/re-announce behavior.

ENTRY_MARKER = "Skill catalog for this conversation."
DELTA_MARKER = "Skill catalog update."
REMOVED_MARKER = "Removed skills (no longer available"


def _raw(body):
    return json.dumps(body, sort_keys=True, separators=(",", ":"))


def _tools_bytes(body):
    return len(json.dumps(body.get("tools"), sort_keys=True, separators=(",", ":")).encode("utf-8"))


def _common_prefix(a, b):
    limit = min(len(a), len(b))
    i = 0
    while i < limit and a[i] == b[i]:
        i += 1
    return i


def _parts(body):
    out = []
    for message in body.get("messages", []):
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, str):
            out.append(content)
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict):
                    out.append(part.get("text") or "")
                elif isinstance(part, str):
                    out.append(part)
    return out


def _catalog(texts):
    entry = sum(text.count(ENTRY_MARKER) for text in texts if ENTRY_MARKER in text)
    delta = sum(text.count(DELTA_MARKER) for text in texts if DELTA_MARKER in text)
    removed = sum(1 for text in texts if REMOVED_MARKER in text)
    return entry, delta, removed


def _run(label, turns, files=None, context=128000, between=None, env_extra=None):
    port, serve_port = free_ports(2)
    home = compose_home(label, port, context=context)
    proj = project(label, files=files or {"a.txt": "alpha line\n"})
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port, env_extra)
    try:
        sid = session_id_from_serve(srv, proj)
        for index, text in enumerate(turns):
            if between:
                between(index, proj)
            seen = len(mock.bodies())
            send_prompt(srv, sid, proj, text, agent="build")
            wait_until(lambda: len(mock.bodies()) > seen, timeout=120)
            time.sleep(1)
        return proj, main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()


def probe_s1_system_prefix_stable():
    label = "skcs1"
    proj, bodies = _run(label, TURNS)
    shapes = [
        {
            "system_bytes": len(system_text(body).encode("utf-8")),
            "tools_bytes": _tools_bytes(body),
            "first_user_bytes": _first_user_bytes(body),
            "total_bytes": len(_raw(body).encode("utf-8")),
        }
        for body in bodies
    ]
    raw = [_raw(body) for body in bodies]
    prefix = [
        {"from_request": i + 1, "to_request": i + 2, "identical_prefix": _common_prefix(raw[i], raw[i + 1])}
        for i in range(len(raw) - 1)
    ]
    stable = (
        len({shape["system_bytes"] for shape in shapes}) == 1
        and len({shape["tools_bytes"] for shape in shapes}) == 1
        and len(shapes) >= 2
    )
    ev = evidence(
        "skc_s1_system_prefix_stable",
        {"requests": len(bodies), "per_request": shapes, "prefix": prefix, "project": proj},
    )
    if stable:
        return rec(
            "SKC S1 system prefix stable across requests",
            "LIVE",
            ev,
            root_cause="system prompt and tool schema bytes are identical across all requests",
            note="system=%d tools=%d bytes" % (shapes[0]["system_bytes"], shapes[0]["tools_bytes"]),
        )
    return rec(
        "SKC S1 system prefix stable across requests",
        "DEAD",
        ev,
        root_cause="system prompt or tool schema bytes changed between requests",
        fix="keep the skill catalog out of the system prompt; announce it in the user turn",
        note="system bytes=%s" % [shape["system_bytes"] for shape in shapes],
    )


def probe_s2_skill_entry_once():
    label = "skcs2"
    proj, bodies = _run(label, TURNS)
    per_request = []
    for body in bodies:
        texts = _parts(body)
        entry, delta, removed = _catalog(texts)
        per_request.append({"entry": entry, "delta": delta, "removed": removed, "system_has_catalog": "<available_skills>" in system_text(body)})
    unique = [len({text for text in _parts(body) if ENTRY_MARKER in text}) for body in bodies]
    ok = (
        len(bodies) >= 3
        and all(row["entry"] == 1 for row in per_request)
        and all(row["delta"] == 0 for row in per_request)
        and all(not row["system_has_catalog"] for row in per_request)
        and all(count == 1 for count in unique)
    )
    ev = evidence("skc_s2_skill_entry_once", {"requests": len(bodies), "per_request": per_request, "unique_entry_parts": unique, "project": proj})
    if ok:
        return rec(
            "SKC S2 skill catalog entry once, no duplicates",
            "LIVE",
            ev,
            root_cause="one persisted catalog entry in the first user turn, never duplicated, never in the system prompt",
            note="entry counts per request=%s" % [row["entry"] for row in per_request],
        )
    return rec(
        "SKC S2 skill catalog entry once, no duplicates",
        "DEAD",
        ev,
        root_cause="catalog entry was missing, duplicated, or still present in the system prompt",
        fix="persist the entry once on the last user message and drop the system catalog",
        note="per request=%s" % per_request,
    )


_BLOCK = re.compile(r"<name>(.*?)</name>\s*<description>.*?</description>\s*<location>(.*?)</location>", re.S)


def _catalog_locations(body):
    winners = {}
    for text in _parts(body):
        for name, location in _BLOCK.findall(text):
            winners[name] = location
    return winners


def _root_of(location):
    if "/.agents/" in (location or ""):
        return ".agents"
    if "/.claude/" in (location or ""):
        return ".claude"
    return None


def probe_s2_dual_root_overlap():
    label = "skcs2dual"
    overlaps = ["cache2-dup-a", "cache2-dup-b", "cache2-dup-c"]
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    root = os.path.join(home, "home")
    for name in overlaps:
        for sub, origin in ((".claude", "Claude"), (".agents", "Agents")):
            path = os.path.join(root, sub, "skills", name, "SKILL.md")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("---\nname: %s\ndescription: %s copy of %s.\n---\n# %s\n" % (name, origin, name, name))
    proj = project(label, git=True, files={"a.txt": "alpha line\n"})
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port, {"HORDECODE_DISABLE_EXTERNAL_SKILLS": None})
    try:
        sid = session_id_from_serve(srv, proj)
        for text in TURNS:
            seen = len(mock.bodies())
            send_prompt(srv, sid, proj, text, agent="build")
            wait_until(lambda: len(mock.bodies()) > seen, timeout=120)
            time.sleep(1)
        bodies = main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()
    rows = []
    for body in bodies:
        texts = _parts(body)
        entry, delta, removed = _catalog(texts)
        locations = _catalog_locations(body)
        rows.append(
            {
                "entry": entry,
                "delta": delta,
                "removed": removed,
                "winners": {name: _root_of(locations.get(name)) for name in overlaps},
            }
        )
    stable = (
        len(rows) >= 3
        and all(row["entry"] == 1 for row in rows)
        and all(row["delta"] == 0 for row in rows)
        and all(row["winners"] == rows[0]["winners"] for row in rows)
        and all(winner == ".agents" for winner in rows[0]["winners"].values())
    )
    ev = evidence(
        "skc_s2_dual_root_overlap",
        {"requests": len(bodies), "per_request": rows, "project": proj, "home": home},
    )
    if stable:
        return rec(
            "CACHE2 duplicate skill roots keep one stable catalog across requests",
            "LIVE",
            ev,
            root_cause="both roots are scanned every turn and the deterministic discovery order makes .agents the winner every time; no catalog delta is emitted",
            note="entry/delta per request=%s winners=%s"
            % ([(row["entry"], row["delta"]) for row in rows], rows[0]["winners"]),
        )
    return rec(
        "CACHE2 duplicate skill roots keep one stable catalog across requests",
        "DEAD",
        ev,
        root_cause="the duplicate-name winner changed between requests, so the catalog announced a delta even though nothing changed on disk",
        fix="parse with bounded concurrency, then register matches in discovery order",
        note="per request=%s" % rows,
    )


def probe_s3_skill_delta():
    label = "skcs3"
    rel = os.path.join(".opencode", "skill", "skc-delta", "SKILL.md")

    def content(desc):
        return "---\nname: skc-delta\ndescription: %s\n---\n# skc delta\n" % desc

    proj = None

    def between(index, directory):
        nonlocal proj
        proj = directory
        path = os.path.join(proj, rel)
        if index == 1:
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(content("Checks deltas: beta."))
        elif index == 2:
            os.remove(path)

    proj, bodies = _run(
        label,
        TURNS,
        files={rel.replace(os.sep, "/"): content("Checks deltas: alpha.")},
        between=between,
    )
    texts = [_parts(body) for body in bodies]
    entry = _catalog(texts[0])[0] if texts else 0
    delta2 = [text for text in texts[1] if DELTA_MARKER in text] if len(texts) > 1 else []
    delta3 = [text for text in texts[2] if REMOVED_MARKER in text] if len(texts) > 2 else []
    changed_only = bool(delta2) and "skc-delta" in delta2[0] and delta2[0].count("<name>") == 1
    removed_ok = bool(delta3) and "skc-delta" in delta3[0]
    ev = evidence(
        "skc_s3_skill_delta",
        {
            "requests": len(bodies),
            "entry_on_request_1": entry,
            "delta_on_request_2": delta2[:1],
            "removed_on_request_3": delta3[:1],
            "project": proj,
        },
    )
    if entry == 1 and changed_only and removed_ok:
        return rec(
            "SKC S3 catalog delta names only the changed skill",
            "LIVE",
            ev,
            root_cause="editing and removing a project skill emits one delta reminder naming only that skill",
            note="delta names skc-delta and no other skill; removal is listed",
        )
    return rec(
        "SKC S3 catalog delta names only the changed skill",
        "DEAD",
        ev,
        root_cause="the mid-session edit or removal did not produce the expected delta reminder",
        fix="compare the announced fingerprint map with the rescan at each turn boundary",
        note="entry=%d delta=%s removed=%s" % (entry, bool(delta2), bool(delta3)),
    )


def probe_s4_compaction_reannounce():
    label = "skcs4"
    port, serve_port = free_ports(2)
    home = compose_home(label, port)
    proj = project(label, files={"a.txt": "alpha line\n"})
    mock = Mock(label, port, "text")
    srv = Serve(label, home, proj, serve_port)
    error = None
    try:
        sid = session_id_from_serve(srv, proj)
        seen = len(mock.bodies())
        send_prompt(srv, sid, proj, "skc compaction turn one", agent="build")
        wait_until(lambda: len(mock.bodies()) > seen, timeout=120)
        time.sleep(1)
        before = main_bodies(mock.bodies())
        try:
            srv.post(
                "/session/%s/summarize?directory=%s" % (sid, urllib.parse.quote(proj)),
                {"providerID": "mock", "modelID": "mock-model", "auto": False},
            )
        except Exception as exc:  # the endpoint is what this probe measures
            error = str(exc)
        time.sleep(1)
        seen = len(mock.bodies())
        send_prompt(srv, sid, proj, "skc compaction turn two", agent="build")
        wait_until(lambda: len(mock.bodies()) > seen, timeout=120)
        time.sleep(1)
        bodies = main_bodies(mock.bodies())
    finally:
        srv.stop()
        mock.stop()
    rows = [
        {
            "entry": _catalog(_parts(body))[0],
            "summary": any("Here is the conversation so far" in text for text in _parts(body)),
            "first_user_bytes": _first_user_bytes(body),
        }
        for body in bodies
    ]
    before_entry = _catalog(_parts(before[-1]))[0] if before else 0
    reannounced = before_entry > 0 and any(
        rows[i]["entry"] == 0 and any(rows[j]["entry"] > 0 for j in range(i + 1, len(rows)))
        for i in range(len(rows))
    )
    ev = evidence(
        "skc_s4_compaction_reannounce",
        {"requests": len(bodies), "per_request": rows, "before_entry": before_entry, "reannounced": reannounced, "error": error, "project": proj},
    )
    if reannounced:
        return rec(
            "SKC S4 catalog re-announced after compaction",
            "LIVE",
            ev,
            root_cause="the summarize endpoint replaced the history and the next request carried a fresh full catalog entry",
            note="before_entry=%d per_request=%s" % (before_entry, rows),
        )
    return rec(
        "SKC S4 catalog re-announced after compaction",
        "DEAD",
        ev,
        root_cause="no request after compaction carried the catalog entry again",
        fix="re-announce the full entry when the announced state is outside the current window",
        note="error=%s before_entry=%d per_request=%s" % (error, before_entry, rows),
    )


SKILL_CATALOG_PROBES = {
    "skc_cache1": probe_skc_cache1,
    "skc_s1_system_prefix_stable": probe_s1_system_prefix_stable,
    "skc_s2_skill_entry_once": probe_s2_skill_entry_once,
    "skc_s2_dual_root_overlap": probe_s2_dual_root_overlap,
    "skc_s3_skill_delta": probe_s3_skill_delta,
    "skc_s4_compaction_reannounce": probe_s4_compaction_reannounce,
}
