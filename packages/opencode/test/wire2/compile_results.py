#!/usr/bin/env python3
"""Merge the per-probe WIRE2 evidence into probe-results.json.

Reads the WIRE1 matrix, selects the 25 UNPROVEN and 9 PARTIAL rows, and joins
them with the records each probe wrote under build-worktrees/tmp/wire2/evidence.
A row with no record is reported as NOT_PROBED, never guessed.
"""
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wire2lib import EVIDENCE, ROOT  # noqa: E402

# Path to the WIRE1 matrix (wire1.tsv); required for compile_results.
WIRE1_TSV = os.environ.get("WIRE1_TSV", "wire1.tsv")
TARGET = {"UNPROVEN", "PARTIAL"}

records = {}
for path in glob.glob(os.path.join(EVIDENCE, "results_*.json")):
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:
        continue
    if isinstance(data, dict):
        for row, record in data.items():
            if isinstance(record, dict) and record.get("verdict") in ("LIVE", "DEAD", "ERROR"):
                records[record.get("wire1_row", row)] = record

targets = []
with open(WIRE1_TSV, encoding="utf-8") as fh:
    for line in fh:
        parts = line.rstrip("\n").split("\t")
        if len(parts) < 8:
            continue
        name, verdict = parts[0], parts[7]
        if verdict in TARGET:
            targets.append((name, verdict, parts[5] if len(parts) > 5 else None))

rows = []
counts = {"LIVE": 0, "DEAD": 0, "NOT_PROBED": 0}
for name, wire1_verdict, mimo_ref in targets:
    record = records.get(name)
    if not record:
        rows.append({
            "wire1_row": name,
            "wire1_verdict": wire1_verdict,
            "verdict": "NOT_PROBED",
            "evidence": None,
            "root_cause": None,
            "mimo_ref": mimo_ref,
            "smallest_fix": None,
            "note": "no probe record",
        })
        counts["NOT_PROBED"] += 1
        continue
    verdict = record.get("verdict")
    if verdict not in counts:
        verdict = "NOT_PROBED"
    counts[verdict] += 1
    rows.append({
        "wire1_row": name,
        "wire1_verdict": wire1_verdict,
        "verdict": verdict,
        "evidence": record.get("evidence"),
        "root_cause": record.get("root_cause"),
        "mimo_ref": record.get("mimo_ref") or mimo_ref,
        "smallest_fix": record.get("smallest_fix"),
        "note": record.get("note"),
        "measured": record.get("measured"),
    })

out = os.path.join(ROOT, "probe-results.json")
with open(out, "w", encoding="utf-8") as fh:
    json.dump(rows, fh, indent=2, default=str)
    fh.write("\n")

summary = {
    "targets": len(targets),
    "counts": counts,
    "rows": [{"wire1_row": r["wire1_row"], "verdict": r["verdict"]} for r in rows],
}
with open(os.path.join(ROOT, "probe-summary.json"), "w", encoding="utf-8") as fh:
    json.dump(summary, fh, indent=2)
    fh.write("\n")

print(json.dumps(summary["counts"]))
for r in rows:
    if r["verdict"] != "LIVE":
        print("  %s: %s" % (r["verdict"], r["wire1_row"]))
print("wrote", out)
