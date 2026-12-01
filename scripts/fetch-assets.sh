#!/usr/bin/env bash
# Prepare every runtime asset that is not stored in git:
#   public/whisper/bin/whisper-cli   built from the pinned whisper.cpp tag
#   public/whisper/bin/ffmpeg        pinned static build (GPLv3)
#   public/whisper/models/ggml-base.bin  multilingual base model, SHA-256 checked
# Run from anywhere on Linux x86_64 (WSL2 is fine): bash scripts/fetch-assets.sh
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WHISPER_TAG=${WHISPER_TAG:-v1.9.6}
WHISPER_WORK=${WHISPER_WORK:-/tmp/whispercpp-build}

FFMPEG_VERSION=4.1.0
FFMPEG_URL="https://registry.npmjs.org/@ffmpeg-installer/linux-x64/-/linux-x64-${FFMPEG_VERSION}.tgz"
FFMPEG_SHA256=6d0c625dbd3f604ed2618981ba6fee7e29678855ab741d654cfc9effb0226624

MODEL_URL=${MODEL_URL:-https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin}
MODEL_SHA256=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe

BIN="$ROOT/public/whisper/bin"
MODELS="$ROOT/public/whisper/models"
LICENSES="$ROOT/public/whisper/licenses"
mkdir -p "$BIN" "$MODELS" "$LICENSES"

echo "== whisper.cpp $WHISPER_TAG =="
if [ ! -x "$BIN/whisper-cli" ] || [ "${FORCE_WHISPER:-0}" = "1" ]; then
  WHISPER_WORK="$WHISPER_WORK" bash "$ROOT/scripts/build-whisper-linux.sh" "$WHISPER_TAG"
fi
if [ -f "$WHISPER_WORK/whisper.cpp-$WHISPER_TAG/LICENSE" ]; then
  cp "$WHISPER_WORK/whisper.cpp-$WHISPER_TAG/LICENSE" "$LICENSES/whisper.cpp-LICENSE.txt"
fi

echo "== ffmpeg $FFMPEG_VERSION static =="
if [ ! -x "$BIN/ffmpeg" ]; then
  CACHE=${TMPDIR:-/tmp}/whispercpp-ffmpeg-${FFMPEG_VERSION}.tgz
  curl -fL --connect-timeout 30 --retry 3 -o "$CACHE" "$FFMPEG_URL"
  rm -rf /tmp/whispercpp-ffmpeg && mkdir -p /tmp/whispercpp-ffmpeg
  tar -xzf "$CACHE" -C /tmp/whispercpp-ffmpeg
  ACTUAL=$(sha256sum /tmp/whispercpp-ffmpeg/package/ffmpeg | cut -d' ' -f1)
  if [ "$ACTUAL" != "$FFMPEG_SHA256" ]; then
    echo "ffmpeg checksum mismatch: $ACTUAL" >&2
    exit 1
  fi
  cp /tmp/whispercpp-ffmpeg/package/ffmpeg "$BIN/ffmpeg"
  chmod +x "$BIN/ffmpeg"
else
  ACTUAL=$(sha256sum "$BIN/ffmpeg" | cut -d' ' -f1)
  if [ "$ACTUAL" != "$FFMPEG_SHA256" ]; then
    echo "ffmpeg checksum mismatch: $ACTUAL" >&2
    exit 1
  fi
fi

echo "== multilingual base model =="
if [ ! -f "$MODELS/ggml-base.bin" ]; then
  PART="$MODELS/ggml-base.bin.part"
  if [ -f "$PART" ]; then
    curl -fL --connect-timeout 30 --retry 3 -C - -o "$PART" "$MODEL_URL"
  else
    curl -fL --connect-timeout 30 --retry 3 -o "$PART" "$MODEL_URL"
  fi
  ACTUAL=$(sha256sum "$PART" | cut -d' ' -f1)
  if [ "$ACTUAL" != "$MODEL_SHA256" ]; then
    echo "model checksum mismatch: $ACTUAL" >&2
    exit 1
  fi
  mv "$PART" "$MODELS/ggml-base.bin"
else
  ACTUAL=$(sha256sum "$MODELS/ggml-base.bin" | cut -d' ' -f1)
  if [ "$ACTUAL" != "$MODEL_SHA256" ]; then
    echo "model checksum mismatch: $ACTUAL" >&2
    exit 1
  fi
fi

echo "== assets =="
ls -lh "$BIN" "$MODELS"
sha256sum "$BIN/whisper-cli" "$BIN/ffmpeg" "$MODELS/ggml-base.bin"
echo "all runtime assets are ready"
