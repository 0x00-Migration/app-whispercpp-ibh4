#!/usr/bin/env bash
# Download the public evaluation data into benchmark/cache (gitignored).
# Manual step: this is intentionally NOT part of the competition CI.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CACHE="$ROOT/benchmark/cache"
mkdir -p "$CACHE/librispeech" "$CACHE/fleurs"

fetch() {
  local url=$1 out=$2
  if [ -s "$out" ]; then echo "exists $out"; return 0; fi
  echo "download $url"
  # aria2c uses multiple connections and is much faster for OpenSLR on a single
  # stream; fall back to curl when aria2c is unavailable.
  if command -v aria2c >/dev/null 2>&1; then
    aria2c -x 8 -s 8 -k 1M --retry-wait=3 --max-tries=5 --connect-timeout=30 \
      -d "$(dirname "$out")" -o "$(basename "$out").part" "$url" \
      && mv "$out.part" "$out" && return 0
    rm -f "$out.part"
  fi
  curl -fL --retry 3 --connect-timeout 30 -o "$out.part" "$url" && mv "$out.part" "$out"
}

LS_TAR="$CACHE/librispeech/dev-clean-2.tar.gz"
fetch "https://www.openslr.org/resources/31/dev-clean-2.tar.gz" "$LS_TAR" \
  || fetch "https://openslr.magicdatatech.com/resources/31/dev-clean-2.tar.gz" "$LS_TAR"

# OpenSLR publishes md5sum.txt next to the corpus; fail loudly on mismatches.
LS_MD5="$CACHE/librispeech/md5sum.txt"
fetch "https://www.openslr.org/resources/31/md5sum.txt" "$LS_MD5"
(
  cd "$CACHE/librispeech"
  md5sum -c <(grep ' dev-clean-2.tar.gz$' md5sum.txt)
)

# FLEURS: the HF config is cmn_hans; the repository path is cmn_hans_cn.
# hf-mirror.com is used because huggingface.co times out from this machine.
FLEURS_BASE="https://hf-mirror.com/datasets/google/fleurs/resolve/main"
fetch "$FLEURS_BASE/data/cmn_hans_cn/dev.tsv" "$CACHE/fleurs/dev.tsv"
fetch "$FLEURS_BASE/data/cmn_hans_cn/test.tsv" "$CACHE/fleurs/test.tsv"
fetch "$FLEURS_BASE/parquet-data/cmn_hans_cn/validation-00000-of-00001.parquet" "$CACHE/fleurs/validation.parquet"
fetch "$FLEURS_BASE/parquet-data/cmn_hans_cn/test-00000-of-00001.parquet" "$CACHE/fleurs/test.parquet"

echo "sha256:"
sha256sum "$LS_TAR" "$CACHE/fleurs/"*.parquet "$CACHE/fleurs/"*.tsv

echo "next: python3 scripts/benchmark/prepare.py --force"
