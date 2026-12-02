#!/usr/bin/env python3
"""Run the frozen manifest through the packaged application's real HTTP API."""
from __future__ import annotations

import argparse
import csv
import hashlib
import http.client
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bench_lib import ROOT, RESULTS, CACHE, aggregate, load_manifest, score_pair, manifest_sha256

PKG = ROOT / ".acde"
SOCKET_NAME = "3000.sock"


class UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str):
        super().__init__("localhost", timeout=180)
        self.socket_path = socket_path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(180)
        self.sock.connect(self.socket_path)


def multipart(path: Path) -> tuple[bytes, str]:
    boundary = "----whispercppbench" + hashlib.sha256(str(time.time()).encode()).hexdigest()[:16]
    data = path.read_bytes()
    suffix = path.suffix.lower()
    mime = "audio/flac" if suffix == ".flac" else "audio/wav" if suffix == ".wav" else "application/octet-stream"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
        f"Content-Type: {mime}\r\n\r\n"
    ).encode() + data + f"\r\n--{boundary}--\r\n".encode()
    return body, f"multipart/form-data; boundary={boundary}"


def wait_health(sock: str, timeout: float = 60) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            conn = UnixHTTPConnection(sock)
            conn.request("GET", "/api/health")
            response = conn.getresponse()
            if response.status == 200:
                return json.loads(response.read())
        except Exception:
            time.sleep(0.2)
    raise RuntimeError("backend did not become healthy")


def request_json(sock: str, method: str, path: str, body: bytes | None = None, headers: dict | None = None) -> dict:
    conn = UnixHTTPConnection(sock)
    conn.request(method, path, body=body, headers=headers or {})
    response = conn.getresponse()
    payload = response.read()
    if response.status >= 400:
        raise RuntimeError(f"{method} {path}: HTTP {response.status}: {payload[:300]!r}")
    return json.loads(payload)


def srt_text(srt: str) -> str:
    lines = []
    for block in srt.replace("\r\n", "\n").strip().split("\n\n"):
        block_lines = [line for line in block.split("\n") if line.strip()]
        if len(block_lines) >= 3 and "-->" in block_lines[1]:
            lines.append(" ".join(block_lines[2:]))
    return " ".join(lines)


def start_backend(run_dir: Path, env_overrides: dict) -> tuple[subprocess.Popen, str, dict]:
    sock_dir = run_dir / "sock"
    data_dir = run_dir / "data"
    sock_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env.update(
        {
            "ACDE_APP_SOCKETS": str(sock_dir),
            "ACDE_APP_DATA": str(data_dir),
            **{key: str(value) for key, value in env_overrides.items() if value is not None},
        }
    )
    log = (run_dir / "server.log").open("w", encoding="utf-8")
    proc = subprocess.Popen(
        ["bun", "--preload", "./acde-listen.js", "server.js"],
        cwd=str(PKG / "backend"),
        env=env,
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    sock = str(sock_dir / SOCKET_NAME)
    health = wait_health(sock)
    return proc, sock, health


def run(args) -> Path:
    manifest_path = Path(args.manifest)
    expected_hash = manifest_sha256(manifest_path)
    hash_path = manifest_path.with_suffix(".sha256")
    if hash_path.exists():
        frozen = hash_path.read_text(encoding="utf-8").split()[0]
        if expected_hash != frozen:
            raise SystemExit(f"manifest hash mismatch: {expected_hash} != {frozen}")
    manifest = load_manifest(manifest_path)
    if manifest_path.name == "manifest.json" and (manifest.get("seed") != 42 or not manifest.get("frozen")):
        raise SystemExit("manifest is not the frozen seed-42 manifest")
    samples = [item for item in manifest["samples"] if item["group"] == args.split]
    if args.languages:
        wanted = set(args.languages.split(","))
        samples = [item for item in samples if item["language"] in wanted]
    samples.sort(key=lambda item: (item["language"], item["id"]))
    if args.limit:
        samples = samples[: args.limit]
    if not samples:
        raise SystemExit("no samples selected")

    RESULTS.mkdir(parents=True, exist_ok=True)
    stem = args.config if args.config.endswith(f"_{args.split}") else f"{args.config}_{args.split}"
    out = Path(args.out) if args.out else RESULTS / f"{stem}.csv"
    out.parent.mkdir(parents=True, exist_ok=True)
    raw_dir = CACHE / "raw" / stem
    raw_dir.mkdir(parents=True, exist_ok=True)
    run_dir = CACHE / "runs" / f"{args.config}_{args.split}"
    if run_dir.exists():
        import shutil

        shutil.rmtree(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    proc, sock, health = start_backend(
        run_dir,
        {
            "WHISPER_THREADS": args.threads,
            "WHISPER_BEAM_SIZE": args.beam,
            "WHISPER_BEST_OF": args.best,
            "WHISPER_NO_FALLBACK": "1" if args.no_fallback else None,
            "WHISPER_MAX_CONTEXT": args.max_context,
            "WHISPER_CARRY_PROMPT": "1" if args.carry_prompt else None,
            "WHISPER_ZH_PROMPT": args.zh_prompt,
        },
    )
    print("health:", json.dumps(health, ensure_ascii=False))
    rows = []
    cold = True
    srt_checked_by_language: dict[str, int] = {}
    try:
        for index, sample in enumerate(samples, 1):
            audio_path = ROOT / sample["audio_path"]
            t0 = time.perf_counter()
            body, content_type = multipart(audio_path)
            imported = request_json(sock, "POST", "/api/actions/import_audio", body, {"Content-Type": content_type})
            upload_seconds = time.perf_counter() - t0
            t1 = time.perf_counter()
            job = request_json(
                sock,
                "POST",
                "/api/actions/start_transcription",
                json.dumps({"audioId": imported["audioId"], "language": sample["language"]}).encode(),
                {"Content-Type": "application/json"},
            )
            job_id = job["id"]
            status = job["status"]
            deadline = time.time() + args.timeout
            failure = 0
            error = ""
            while status not in ("completed", "failed", "canceled"):
                if time.time() > deadline:
                    failure = 1
                    error = f"timeout after {args.timeout}s"
                    try:
                        request_json(
                            sock,
                            "POST",
                            "/api/actions/cancel",
                            json.dumps({"jobId": job_id}).encode(),
                            {"Content-Type": "application/json"},
                        )
                    except Exception:
                        pass
                    status = "timeout"
                    break
                time.sleep(0.1)
                try:
                    job = request_json(sock, "GET", f"/api/jobs/{job_id}")
                    status = job["status"]
                except Exception as exc:
                    failure = 1
                    error = f"poll error: {exc}"
                    status = "poll_error"
                    break
            wall_seconds = time.perf_counter() - t1
            (raw_dir / f"{sample['id']}.json").write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
            segments = job.get("segments") or []
            hyp = " ".join(str(segment.get("text") or "").strip() for segment in segments).strip()
            raw_hyp = " ".join(
                str(segment.get("rawText") or segment.get("text") or "").strip() for segment in segments
            ).strip()
            if status != "completed" or not hyp:
                failure = 1
                if not error:
                    error = job.get("error") or ("empty output" if not hyp else f"status {status}")
            scored = score_pair(sample["language"], sample["ref"], hyp, raw_hyp if raw_hyp != hyp else None)
            srt_checked = 0
            srt_matches = ""
            if status == "completed" and srt_checked_by_language.get(sample["language"], 0) < 3:
                srt_checked_by_language[sample["language"]] = srt_checked_by_language.get(sample["language"], 0) + 1
                conn = UnixHTTPConnection(sock)
                conn.request("GET", f"/api/jobs/{job_id}/srt")
                response = conn.getresponse()
                if response.status == 200:
                    srt_checked = 1
                    srt_raw = response.read().decode("utf-8")
                    (raw_dir / f"{sample['id']}.srt").write_text(srt_raw, encoding="utf-8")
                    srt_matches = "1" if srt_text(srt_raw).strip() == hyp.strip() else "0"
                    if srt_matches != "1":
                        failure = 1
                        error = error or "SRT text differs from segments"
            row = {
                "run": args.config,
                "config": args.config,
                "split": args.split,
                "language": sample["language"],
                "dataset": sample["dataset"],
                "id": sample["id"],
                "speaker": sample.get("speaker", ""),
                "audio_path": sample["audio_path"],
                "audio_seconds": sample["duration_sec"],
                "upload_seconds": round(upload_seconds, 4),
                "wall_seconds": round(upload_seconds + wall_seconds, 4),
                "backend_processing_seconds": round((job.get("processingMs") or 0) / 1000, 4),
                "status": status,
                "failure": failure,
                "cold": 1 if cold else 0,
                "segments": len(segments),
                "ref": sample["ref"],
                "hyp": hyp,
                "raw_hyp": raw_hyp,
                "error": error,
                "srt_checked": srt_checked,
                "srt_matches": srt_matches,
                **{key: scored[key] for key in (
                    "ref_norm", "hyp_norm", "ref_len", "hyp_len", "substitutions", "deletions",
                    "insertions", "errors", "rate", "unit", "raw_cer", "raw_ref_norm", "raw_hyp_norm",
                )},
                "raw_ref_len": len(scored["raw_ref_norm"]) if scored.get("raw_ref_norm") else None,
                "raw_hyp_len": len(scored["raw_hyp_norm"]) if scored.get("raw_hyp_norm") else None,
                "raw_errors": (
                    (scored["raw_substitutions"] or 0) + (scored["raw_deletions"] or 0) + (scored["raw_insertions"] or 0)
                    if scored.get("raw_ref_norm")
                    else None
                ),
            }
            rows.append(row)
            cold = False
            print(
                f"[{index}/{len(samples)}] {sample['language']} {sample['id']} {status} "
                f"{row['wall_seconds']:.2f}s err={row['errors']} rate={row['rate']:.3f}",
                flush=True,
            )
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()

    fieldnames = list(rows[0].keys())
    with out.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    summary = {}
    for language in ("en", "zh"):
        subset = [row for row in rows if row["language"] == language]
        if subset:
            summary[language] = aggregate(subset)
    summary["all"] = aggregate(rows)
    if any(row["cold"] == 1 for row in rows):
        summary["cold"] = aggregate([row for row in rows if row["cold"] == 1])
    if any(row["cold"] == 0 for row in rows):
        summary["warm"] = aggregate([row for row in rows if row["cold"] == 0])
    summary["srt_checks"] = {
        "checked": sum(int(row["srt_checked"]) for row in rows),
        "mismatches": sum(1 for row in rows if row["srt_checked"] == 1 and row["srt_matches"] != "1"),
        "by_language": srt_checked_by_language,
    }
    summary["config"] = {
        "name": args.config,
        "threads": args.threads,
        "beam": args.beam,
        "best": args.best,
        "no_fallback": args.no_fallback,
        "max_context": args.max_context,
        "carry_prompt": args.carry_prompt,
        "zh_prompt": args.zh_prompt,
        "health_decode": (health.get("engine") or {}).get("decode"),
        "manifest_sha256": expected_hash,
    }
    summary_path = out.with_suffix(".summary.json")
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print("wrote", out, "and", summary_path)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", default=str(ROOT / "benchmark" / "manifest.json"))
    parser.add_argument("--config", required=True)
    parser.add_argument("--split", default="dev")
    parser.add_argument("--languages", default="en,zh")
    parser.add_argument("--threads", type=int, default=None)
    parser.add_argument("--beam", type=int, default=None)
    parser.add_argument("--best", type=int, default=None)
    parser.add_argument("--no-fallback", action="store_true")
    parser.add_argument("--max-context", type=int, default=None)
    parser.add_argument("--carry-prompt", action="store_true")
    parser.add_argument("--zh-prompt", default=None)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--out", default=None)
    run(parser.parse_args())


if __name__ == "__main__":
    main()
