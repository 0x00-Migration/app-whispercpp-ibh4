#!/usr/bin/env python3
"""Shared normalization and scoring for the public benchmark.

Rules (frozen before inference):
- English: NFKC, lower-case, remove apostrophes and all non [a-z0-9] characters,
  tokenize on runs of letters/digits. Reference and hypothesis use the same rule.
- Chinese: NFKC, remove all characters that are not Han/letters/digits (whitespace
  and punctuation are removed), then optional Traditional-to-Simplified (OpenCC t2s).
  The raw (no t2s) CER is also recorded when t2s is available.
- Corpus WER/CER = sum(S+D+I) / sum(reference tokens), never the mean of per-sample
  percentages. Failures and empty hypotheses are kept in the denominator and count
  as deletions.
"""
from __future__ import annotations

import json
import os
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "benchmark" / "cache"
RESULTS = ROOT / "benchmark" / "results"

try:
    from opencc import OpenCC

    _T2S = OpenCC("t2s")
except Exception:  # pragma: no cover - optional dependency
    _T2S = None


def norm_en(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower()
    text = text.replace("'", "").replace("’", "")
    tokens = re.findall(r"[a-z0-9]+", text)
    return " ".join(tokens)


def _zh_chars(text: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFKC", text or "") if ch.isalnum())


def norm_zh(text: str, t2s: bool = True) -> str:
    value = text or ""
    if t2s and _T2S is not None:
        value = _T2S.convert(value)
    return _zh_chars(value)


def has_t2s() -> bool:
    return _T2S is not None


def edit_counts(ref: list[str], hyp: list[str]) -> tuple[int, int, int]:
    """Return (substitutions, deletions, insertions) with a deterministic traceback."""
    n, m = len(ref), len(hyp)
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        dp[i][0] = i
    for j in range(1, m + 1):
        dp[0][j] = j
    for i in range(1, n + 1):
        ri = ref[i - 1]
        row, prev = dp[i], dp[i - 1]
        for j in range(1, m + 1):
            if ri == hyp[j - 1]:
                row[j] = prev[j - 1]
            else:
                row[j] = min(prev[j - 1], prev[j], row[j - 1]) + 1
    subs = dels = ins = 0
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and ref[i - 1] == hyp[j - 1] and dp[i][j] == dp[i - 1][j - 1]:
            i -= 1
            j -= 1
        elif i > 0 and j > 0 and dp[i][j] == dp[i - 1][j - 1] + 1:
            subs += 1
            i -= 1
            j -= 1
        elif i > 0 and dp[i][j] == dp[i - 1][j] + 1:
            dels += 1
            i -= 1
        else:
            ins += 1
            j -= 1
    return subs, dels, ins


def score_pair(language: str, ref_text: str, hyp_text: str, raw_hyp_text: str | None = None) -> dict:
    if language == "en":
        ref_norm = norm_en(ref_text)
        hyp_norm = norm_en(hyp_text)
        ref_tokens = ref_norm.split()
        hyp_tokens = hyp_norm.split()
        unit = "word"
        raw_ref = raw_hyp = None
        raw_s = raw_d = raw_i = None
    else:
        ref_norm = norm_zh(ref_text, t2s=True)
        hyp_norm = norm_zh(hyp_text, t2s=True)
        ref_tokens = list(ref_norm)
        hyp_tokens = list(hyp_norm)
        unit = "char"
        if has_t2s():
            raw_ref = norm_zh(ref_text, t2s=False)
            raw_hyp = norm_zh(raw_hyp_text if raw_hyp_text is not None else hyp_text, t2s=False)
            raw_s, raw_d, raw_i = edit_counts(list(raw_ref), list(raw_hyp))
        else:
            raw_ref = raw_hyp = None
            raw_s = raw_d = raw_i = None
    subs, dels, ins = edit_counts(ref_tokens, hyp_tokens)
    ref_len = len(ref_tokens)
    errors = subs + dels + ins
    rate = errors / ref_len if ref_len else 0.0
    return {
        "ref_norm": ref_norm,
        "hyp_norm": hyp_norm,
        "ref_len": ref_len,
        "hyp_len": len(hyp_tokens),
        "substitutions": subs,
        "deletions": dels,
        "insertions": ins,
        "errors": errors,
        "rate": rate,
        "unit": unit,
        "raw_cer": (raw_s + raw_d + raw_i) / len(raw_ref) if raw_ref else None,
        "raw_substitutions": raw_s,
        "raw_deletions": raw_d,
        "raw_insertions": raw_i,
        "raw_ref_norm": raw_ref,
        "raw_hyp_norm": raw_hyp,
    }


def aggregate(rows: list[dict]) -> dict:
    total_ref = sum(int(row["ref_len"]) for row in rows)
    total_errors = sum(int(row["errors"]) for row in rows)
    total_s = sum(int(row["substitutions"]) for row in rows)
    total_d = sum(int(row["deletions"]) for row in rows)
    total_i = sum(int(row["insertions"]) for row in rows)
    total_audio = sum(float(row["audio_seconds"]) for row in rows)
    total_wall = sum(float(row["wall_seconds"]) for row in rows)
    total_backend = sum(float(row.get("backend_processing_seconds") or 0) for row in rows)
    latencies = sorted(float(row["wall_seconds"]) for row in rows)
    def percentile(p: float) -> float:
        if not latencies:
            return 0.0
        index = min(len(latencies) - 1, int(round((p / 100) * (len(latencies) - 1))))
        return latencies[index]
    failures = sum(1 for row in rows if str(row.get("failure", "")).lower() in ("1", "true", "yes"))
    empty = sum(1 for row in rows if not str(row.get("hyp_norm", "")).strip())
    return {
        "samples": len(rows),
        "ref_units": total_ref,
        "substitutions": total_s,
        "deletions": total_d,
        "insertions": total_i,
        "errors": total_errors,
        "wer_cer": total_errors / total_ref if total_ref else 0.0,
        "audio_seconds": total_audio,
        "wall_seconds": total_wall,
        "rtf": total_wall / total_audio if total_audio else 0.0,
        "backend_seconds": total_backend,
        "backend_rtf": total_backend / total_audio if total_audio else 0.0,
        "median_latency": latencies[len(latencies) // 2] if latencies else 0.0,
        "p95_latency": percentile(95),
        "failures": failures,
        "empty_outputs": empty,
        "raw_cer": (
            sum(int(row.get("raw_errors") or 0) for row in rows)
            / sum(int(row.get("raw_ref_len") or 0) for row in rows)
            if any(row.get("raw_ref_len") for row in rows)
            else None
        ),
    }


def load_manifest(path: Path | None = None) -> dict:
    manifest_path = path or (ROOT / "benchmark" / "manifest.json")
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def manifest_sha256(path: Path | None = None) -> str:
    import hashlib

    manifest_path = path or (ROOT / "benchmark" / "manifest.json")
    return hashlib.sha256(manifest_path.read_bytes()).hexdigest()


if __name__ == "__main__":
    # Small self-check used by the benchmark workflow.
    counts = edit_counts(list("abc"), list("axc"))
    assert counts == (1, 0, 0), counts
    assert norm_en("Hello, WORLD!") == "hello world"
    print(json.dumps({"edit_counts": counts, "en": norm_en("Hello, WORLD!"), "t2s": has_t2s()}, ensure_ascii=False))
