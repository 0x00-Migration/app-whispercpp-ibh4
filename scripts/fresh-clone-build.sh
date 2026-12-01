#!/usr/bin/env bash
# Build from a fresh clone, including the asset step, as CI does.
# Usage: scripts/fresh-clone-build.sh [git-remote] [target-dir]
set -u
export PATH="$HOME/.acdev/bin:/usr/local/bin:$PATH"
REMOTE=${1:-$(git remote get-url origin)}
CLEAN=${2:-/tmp/whispercpp-clean}
rm -rf "$CLEAN"
echo "=== clone $REMOTE ==="
git clone "$REMOTE" "$CLEAN" 2>&1 | tail -3
cd "$CLEAN" || exit 1
echo "=== fetch assets (not stored in git) ==="
bash scripts/fetch-assets.sh 2>&1 | tail -12
echo "=== frozen install ==="
bun install --frozen-lockfile 2>&1 | tail -5
echo "=== unit tests ==="
bun test server 2>&1 | tail -6
echo "=== check ==="
acdev check --platform linux 2>&1
echo "=== build ==="
acdev build 2>&1
echo "=== package size ==="
du -sb .acde
