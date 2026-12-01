#!/usr/bin/env python3
"""Aggregate and paired-compare benchmark CSV files."""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bench_lib import aggregate


def read_csv(path: Path) -> list[dict]:
    with path.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def numeric(row: dict, key: str, default=0.0) -> float:
    value = row.get(key)
    if value in (None, "", "None"):
        return default
    return float(value)


def summary_row(rows: list[dict]) -> dict:
    result = aggregate(rows)
    return {
        "samples": result["samples"],
        "ref_units": result["ref_units"],
        "errors": result["errors"],
        "wer_cer": result["wer_cer"],
        "rtf": result["rtf"],
        "median_latency": result["median_latency"],
        "p95_latency": result["p95_latency"],
        "failures": result["failures"],
        "empty_outputs": result["empty_outputs"],
        "audio_seconds": result["audio_seconds"],
        "wall_seconds": result["wall_seconds"],
        "raw_cer": result["raw_cer"],
    }


def paired(base: list[dict], candidate: list[dict]) -> dict:
    base_map = {row["id"]: row for row in base}
    cand_map = {row["id"]: row for row in candidate}
    shared = sorted(set(base_map) & set(cand_map))
    improved = worse = same = 0
    details = []
    for sample_id in shared:
        before = int(numeric(base_map[sample_id], "errors"))
        after = int(numeric(cand_map[sample_id], "errors"))
        if after < before:
            improved += 1
        elif after > before:
            worse += 1
        else:
            same += 1
        details.append(
            {
                "id": sample_id,
                "language": base_map[sample_id]["language"],
                "errors_before": before,
                "errors_after": after,
                "delta": after - before,
            }
        )
    return {"paired_samples": len(shared), "improved": improved, "worse": worse, "same": same, "details": details}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--out", default=None)
    args = parser.parse_args()
    base_path = Path(args.baseline)
    cand_path = Path(args.candidate)
    base = read_csv(base_path)
    cand = read_csv(cand_path)
    output = {
        "baseline_file": str(base_path),
        "candidate_file": str(cand_path),
        "baseline": {},
        "candidate": {},
        "paired": {},
    }
    for language in ("en", "zh"):
        b = [row for row in base if row["language"] == language]
        c = [row for row in cand if row["language"] == language]
        if b and c:
            output["baseline"][language] = summary_row(b)
            output["candidate"][language] = summary_row(c)
            output["paired"][language] = paired(b, c)
    output["baseline"]["all"] = summary_row(base)
    output["candidate"]["all"] = summary_row(cand)
    output["paired"]["all"] = paired(base, cand)
    payload = json.dumps(output, ensure_ascii=False, indent=2)
    print(payload)
    if args.out:
        Path(args.out).write_text(payload, encoding="utf-8")


if __name__ == "__main__":
    main()
