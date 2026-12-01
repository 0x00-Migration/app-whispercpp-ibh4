#!/usr/bin/env bash
# Run the end-to-end tests in the Dopame runtime (Linux, Vulkan; WSL2 with lavapipe works).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
export PATH="$HOME/.acdev/bin:/usr/local/bin:$PATH"
echo "=== e2e ==="
acdev test e2e/transcribe.e2e.ts --timeout 200000 "$@" 2>&1
