#!/usr/bin/env bash
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
export PATH="$HOME/.acdev/bin:/usr/local/bin:$PATH"
echo "=== check ==="
acdev check --platform linux 2>&1
echo "=== build ==="
acdev build 2>&1
echo "=== package bytes ==="
du -sb .acde
