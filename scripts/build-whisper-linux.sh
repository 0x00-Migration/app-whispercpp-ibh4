#!/usr/bin/env bash
# Build a portable Linux x86_64 whisper-cli from a pinned whisper.cpp tag.
# Usage: scripts/build-whisper-linux.sh [tag]
# Environment: WHISPER_WORK (source/build cache dir, default under /tmp)
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TAG=${1:-v1.9.6}
WHISPER_WORK=${WHISPER_WORK:-/tmp/whispercpp-build}
SRC_DIR="$WHISPER_WORK/whisper.cpp-$TAG"
OUT_BIN="$ROOT/public/whisper/bin/whisper-cli"

if [ ! -d "$SRC_DIR/.git" ]; then
  mkdir -p "$WHISPER_WORK"
  git clone --depth 1 --branch "$TAG" https://github.com/ggml-org/whisper.cpp.git "$SRC_DIR" \
    || git clone --depth 1 --branch "$TAG" https://ghfast.top/https://github.com/ggml-org/whisper.cpp.git "$SRC_DIR"
fi

cmake -S "$SRC_DIR" -B "$SRC_DIR/build-linux" \
  -DCMAKE_BUILD_TYPE=Release \
  -DGGML_NATIVE=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_CUDA=OFF \
  -DGGML_VULKAN=OFF \
  -DGGML_METAL=OFF \
  -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF \
  -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc"

cmake --build "$SRC_DIR/build-linux" --target whisper-cli -j"$(nproc)"

mkdir -p "$(dirname "$OUT_BIN")"
strip -s "$SRC_DIR/build-linux/bin/whisper-cli" -o "$OUT_BIN"
chmod +x "$OUT_BIN"

echo "=== built: $OUT_BIN ==="
"$OUT_BIN" --version 2>&1 | head -5 || true
echo "=== ldd ==="
ldd "$OUT_BIN"
echo "=== max glibc symbol ==="
objdump -T "$OUT_BIN" | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -3
sha256sum "$OUT_BIN"
