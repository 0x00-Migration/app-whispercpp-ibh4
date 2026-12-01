#!/usr/bin/env python3
"""Prepare the frozen 30+30 English and 30+30 Mandarin evaluation manifests.

Downloads are in benchmark/cache (gitignored); this script only reads them and
writes benchmark/manifest.json plus benchmark/manifest.sha256. Run it once before
the first inference; --force is required to replace a frozen manifest.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import random
import shutil
import sys
import tarfile
from datetime import datetime, timezone
from pathlib import Path

import soundfile as sf
from pyarrow import parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bench_lib import CACHE, ROOT, norm_en, norm_zh

SEED = 42
DEV_PER_LANGUAGE = 30
BLIND_PER_LANGUAGE = 30
FLEURS_POOL = 240


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def duration_of(path: Path) -> float:
    info = sf.info(str(path))
    return round(float(info.frames) / float(info.samplerate), 3)


def extract_librispeech() -> Path:
    archive = CACHE / "librispeech" / "dev-clean-2.tar.gz"
    target = CACHE / "librispeech" / "dev-clean-2"
    marker = target / ".extracted"
    if marker.exists() or any(target.rglob("*.trans.txt")):
        marker.write_text(datetime.now(timezone.utc).isoformat(), encoding="utf-8")
        return target
    if not archive.exists():
        raise SystemExit(f"missing {archive}; run scripts/benchmark/download_assets.sh")
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:gz") as tar:
        tar.extractall(target)
    marker.write_text(datetime.now(timezone.utc).isoformat(), encoding="utf-8")
    return target


def load_librispeech() -> list[dict]:
    root = extract_librispeech()
    items: dict[str, dict] = {}
    for trans in root.rglob("*.trans.txt"):
        for line in trans.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            utterance, text = line.split(" ", 1)
            flac = trans.parent / f"{utterance}.flac"
            if not flac.exists():
                continue
            items[utterance] = {
                "id": f"LS-{utterance}",
                "language": "en",
                "dataset": "librispeech_mini_dev_clean_2",
                "speaker": utterance.split("-")[0],
                "ref": text,
                "audio": flac,
                "source_filename": flac.relative_to(root).as_posix(),
                "duration_sec": duration_of(flac),
            }
    if not items:
        raise SystemExit(f"no LibriSpeech transcripts under {root}")
    return list(items.values())


def pick_group(candidates: list[dict], count: int, rng: random.Random) -> list[dict]:
    speakers = sorted({item["speaker"] for item in candidates})
    rng.shuffle(speakers)
    selected: list[dict] = []
    used = set()
    for speaker in speakers:
        pool = [item for item in candidates if item["speaker"] == speaker]
        if not pool:
            continue
        choice = rng.choice(pool)
        selected.append(choice)
        used.add(choice["id"])
        if len(selected) >= count:
            break
    remaining = [item for item in candidates if item["id"] not in used]
    remaining.sort(key=lambda item: item["duration_sec"])
    need = count - len(selected)
    for index in range(need):
        if not remaining:
            break
        pos = min(len(remaining) - 1, int((index + 0.5) / max(1, need) * len(remaining)))
        selected.append(remaining.pop(pos))
    if len(selected) < count:
        raise SystemExit(f"only {len(selected)} utterances available, need {count}")
    return selected


def prepare_english(rng: random.Random) -> tuple[list[dict], list[dict], dict]:
    items = load_librispeech()
    speakers = sorted({item["speaker"] for item in items})
    if len(speakers) < 2:
        raise SystemExit(f"need at least 2 speakers, got {speakers}")
    dev_speakers = set(speakers[0::2])
    blind_speakers = set(speakers[1::2])
    dev_pool = [item for item in items if item["speaker"] in dev_speakers]
    blind_pool = [item for item in items if item["speaker"] in blind_speakers]
    dev = pick_group(dev_pool, DEV_PER_LANGUAGE, rng)
    blind = pick_group(blind_pool, BLIND_PER_LANGUAGE, rng)
    for item in dev + blind:
        item["group"] = "dev" if item in dev else "blind"
        item["ref_sha256"] = sha256_bytes(norm_en(item["ref"]).encode("utf-8"))
        item["audio_sha256"] = sha256_file(item["audio"])
    meta = {
        "speakers": sorted(speakers),
        "dev_speakers": sorted(dev_speakers),
        "blind_speakers": sorted(blind_speakers),
        "speaker_disjoint": not bool(dev_speakers & blind_speakers),
    }
    return dev, blind, meta


def fleurs_row(row: dict) -> dict | None:
    audio = row.get("audio") or {}
    data = audio.get("bytes")
    if not data:
        return None
    name = audio.get("path") or ""
    suffix = Path(name).suffix.lower()
    if suffix not in (".wav", ".flac", ".mp3", ".ogg"):
        suffix = ".wav"
    try:
        info = sf.info(io.BytesIO(data))
    except Exception:
        return None
    ref = row.get("raw_transcription") or row.get("transcription") or ""
    if not ref:
        return None
    return {
        "id": f"FLEURS-{row.get('id', '')}",
        "language": "zh",
        "dataset": "fleurs_cmn_hans",
        "speaker": str(row.get("speaker_id", row.get("id", ""))),
        "ref": ref,
        "transcription": row.get("transcription") or "",
        "source_filename": name,
        "audio_bytes": data,
        "audio_suffix": suffix,
        "duration_sec": round(float(info.frames) / float(info.samplerate), 3),
        "gender": row.get("gender"),
        "fleurs_id": row.get("id"),
    }


def fleurs_pool(path: Path, rng: random.Random) -> list[dict]:
    if not path.exists():
        raise SystemExit(f"missing {path}; run scripts/benchmark/download_assets.sh")
    table = pq.ParquetFile(path)
    names = table.schema_arrow.names
    columns = [name for name in ("id", "audio", "transcription", "raw_transcription", "gender", "speaker_id") if name in names]
    reservoir: list[dict] = []
    seen = 0
    for batch in table.iter_batches(batch_size=32, columns=columns):
        for row in batch.to_pylist():
            item = fleurs_row(row)
            if not item:
                continue
            seen += 1
            if len(reservoir) < FLEURS_POOL:
                reservoir.append(item)
            else:
                index = rng.randrange(seen)
                if index < FLEURS_POOL:
                    reservoir[index] = item
    if len(reservoir) < DEV_PER_LANGUAGE:
        raise SystemExit(f"only {len(reservoir)} usable rows in {path}")
    rng.shuffle(reservoir)
    return reservoir


def take_fleurs(pool: list[dict], count: int, used_refs: set[str], used_audio: set[str]) -> list[dict]:
    chosen = []
    for item in pool:
        ref_hash = sha256_bytes(norm_zh(item["ref"], t2s=False).encode("utf-8"))
        audio_hash = sha256_bytes(item["audio_bytes"])
        if ref_hash in used_refs or audio_hash in used_audio:
            continue
        item["ref_sha256"] = ref_hash
        item["audio_sha256"] = audio_hash
        used_refs.add(ref_hash)
        used_audio.add(audio_hash)
        chosen.append(item)
        if len(chosen) >= count:
            return chosen
    raise SystemExit(f"only {len(chosen)} FLEURS rows after cross-group dedup, need {count}")


def prepare_fleurs(rng: random.Random) -> tuple[list[dict], list[dict], dict]:
    val_pool = fleurs_pool(CACHE / "fleurs" / "validation.parquet", rng)
    dev = take_fleurs(val_pool, DEV_PER_LANGUAGE, set(), set())
    test_pool = fleurs_pool(CACHE / "fleurs" / "test.parquet", rng)
    used_refs = {item["ref_sha256"] for item in dev}
    used_audio = {item["audio_sha256"] for item in dev}
    blind = take_fleurs(test_pool, BLIND_PER_LANGUAGE, used_refs, used_audio)
    for item in dev:
        item["group"] = "dev"
    for item in blind:
        item["group"] = "blind"
    meta = {
        "config": "cmn_hans",
        "repo_path": "cmn_hans_cn",
        "validation_split": "validation (dev)",
        "test_split": "test (blind)",
        "cross_group_duplicate_refs": 0,
        "cross_group_duplicate_audio": 0,
    }
    return dev, blind, meta


def check_groups(samples: list[dict]) -> dict:
    """Verify sample IDs, cross-group audio/reference/filename duplication and speaker isolation."""
    ids = [item["id"] for item in samples]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate sample ids in manifest")
    stats: dict[str, dict] = {}
    for language in ("en", "zh"):
        dev = [s for s in samples if s["language"] == language and s["group"] == "dev"]
        blind = [s for s in samples if s["language"] == language and s["group"] == "blind"]
        dev_audio, blind_audio = {s["audio_sha256"] for s in dev}, {s["audio_sha256"] for s in blind}
        dev_ref, blind_ref = {s["ref_sha256"] for s in dev}, {s["ref_sha256"] for s in blind}
        dev_files = {s["source_filename"] for s in dev}
        blind_files = {s["source_filename"] for s in blind}
        for group, items, audio in (("dev", dev, dev_audio), ("blind", blind, blind_audio)):
            if len(audio) != len(items):
                raise SystemExit(f"{language} {group}: duplicate audio within group")
        duplicates = {
            "cross_group_duplicate_audio": len(dev_audio & blind_audio),
            "cross_group_duplicate_refs": len(dev_ref & blind_ref),
            "cross_group_duplicate_filenames": len(dev_files & blind_files),
            "within_group_duplicate_refs": {
                "dev": len(dev) - len(dev_ref),
                "blind": len(blind) - len(blind_ref),
            },
        }
        if any(duplicates[key] for key in duplicates if key.startswith("cross_group")):
            raise SystemExit(f"{language}: cross-group duplicates {duplicates}")
        stats[language] = duplicates
    en_dev_spk = {s["speaker"] for s in samples if s["language"] == "en" and s["group"] == "dev"}
    en_blind_spk = {s["speaker"] for s in samples if s["language"] == "en" and s["group"] == "blind"}
    if en_dev_spk & en_blind_spk:
        raise SystemExit(f"English speaker overlap: {sorted(en_dev_spk & en_blind_spk)}")
    stats["en"]["speaker_disjoint"] = True
    return stats


def materialize(samples: list[dict], output_dir: Path) -> list[dict]:
    output_dir.mkdir(parents=True, exist_ok=True)
    result = []
    for item in samples:
        if "audio_bytes" in item:
            path = output_dir / f"{item['id']}{item['audio_suffix']}"
            path.write_bytes(item["audio_bytes"])
            item.pop("audio_bytes", None)
        else:
            source = item["audio"]
            path = output_dir / f"{item['id']}{source.suffix}"
            path.write_bytes(source.read_bytes())
        item["audio_path"] = str(path.relative_to(ROOT))
        item.pop("audio", None)
        result.append(item)
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="replace an existing frozen manifest")
    args = parser.parse_args()
    manifest_path = ROOT / "benchmark" / "manifest.json"
    if manifest_path.exists() and not args.force:
        raise SystemExit(f"{manifest_path} is frozen; use --force only before the first inference")
    rng = random.Random(SEED)
    dev_en, blind_en, en_meta = prepare_english(rng)
    dev_zh, blind_zh, zh_meta = prepare_fleurs(rng)
    samples = materialize(dev_en + blind_en + dev_zh + blind_zh, CACHE / "audio")
    checks = check_groups(samples)
    manifest = {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "seed": SEED,
        "frozen": True,
        "normalization": {
            "en": "NFKC, lowercase, remove apostrophes/punctuation, tokenize [a-z0-9]+",
            "zh": "NFKC, keep alnum/Han only, optional OpenCC t2s; raw no-t2s CER kept",
            "corpus_metric": "sum(S+D+I)/sum(reference units); failures/empty hypotheses count as deletions",
        },
        "datasets": {
            "librispeech": {
                "name": "OpenSLR Mini LibriSpeech dev-clean-2",
                "url": "https://www.openslr.org/resources/31/dev-clean-2.tar.gz",
                "mirror": "https://openslr.magicdatatech.com/resources/31/dev-clean-2.tar.gz",
                "page": "https://www.openslr.org/31/",
                "license": "CC BY 4.0",
                "sha256": sha256_file(CACHE / "librispeech" / "dev-clean-2.tar.gz"),
                **en_meta,
            },
            "fleurs": {
                "name": "Google FLEURS Mandarin Chinese (cmn_hans / cmn_hans_cn)",
                "repo": "https://huggingface.co/datasets/google/fleurs",
                "mirror": "https://hf-mirror.com/datasets/google/fleurs",
                "license": "CC BY 4.0",
                "validation_parquet": "parquet-data/cmn_hans_cn/validation-00000-of-00001.parquet",
                "test_parquet": "parquet-data/cmn_hans_cn/test-00000-of-00001.parquet",
                "validation_sha256": sha256_file(CACHE / "fleurs" / "validation.parquet"),
                "test_sha256": sha256_file(CACHE / "fleurs" / "test.parquet"),
                **zh_meta,
            },
        },
        "checks": checks,
        "samples": samples,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    digest = sha256_bytes(manifest_path.read_bytes())
    (ROOT / "benchmark" / "manifest.sha256").write_text(f"{digest}  manifest.json\n", encoding="utf-8")
    print(f"wrote {manifest_path} sha256={digest}")
    for language in ("en", "zh"):
        for group in ("dev", "blind"):
            selected = [item for item in samples if item["language"] == language and item["group"] == group]
            print(language, group, len(selected), "audio seconds", round(sum(item["duration_sec"] for item in selected), 2))


if __name__ == "__main__":
    main()
