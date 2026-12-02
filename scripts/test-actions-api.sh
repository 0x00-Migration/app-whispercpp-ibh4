#!/usr/bin/env bash
# 验证总管 actions 的后端通路：按路径导入 -> 转写 -> 取结果 -> 导出 SRT -> 历史检索。
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PKG="$ROOT/.acde"
SOCK=/tmp/whispercpp-actions-sock
DATA=/tmp/whispercpp-actions-data
OUT=/tmp/whispercpp-actions-out
BUN=${BUN:-/usr/local/bin/bun}
rm -rf "$SOCK" "$DATA" "$OUT"
mkdir -p "$SOCK" "$OUT"

cd "$PKG/backend" || exit 1
ACDE_APP_SOCKETS="$SOCK" ACDE_APP_DATA="$DATA" "$BUN" --preload ./acde-listen.js server.js >"$OUT/server.log" 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null' EXIT

api() {
  curl -sS --unix-socket "$SOCK/3000.sock" "http://localhost$1" "${@:2}"
}
field() {
  python3 -c "import sys,json; d=json.load(sys.stdin); print(d$1)"
}
fail() {
  echo "FAIL: $1" >&2
  cat "$OUT/server.log" >&2
  exit 1
}

for _ in $(seq 1 100); do
  [ -S "$SOCK/3000.sock" ] && break
  sleep 0.2
done
[ -S "$SOCK/3000.sock" ] || fail "后端 socket 未出现"

echo "== health =="
api /api/health > "$OUT/health.json" || fail "health 失败"
python3 -c "import json; d=json.load(open('$OUT/health.json')); assert d['ok'], d" || fail "engine 不就绪"

echo "== import_audio_path =="
IMPORT=$(api /api/actions/import_audio_path -X POST -H 'Content-Type: application/json' \
  -d "{\"path\":\"$ROOT/samples/en3.m4a\"}") || fail "import_audio_path 请求失败"
echo "$IMPORT" > "$OUT/import.json"
AUDIO_ID=$(printf '%s' "$IMPORT" | field "['audioId']") || fail "没有 audioId"
[ -n "$AUDIO_ID" ] || fail "audioId 为空"
echo "audioId=$AUDIO_ID"

echo "== start_transcription =="
START=$(api /api/actions/start_transcription -X POST -H 'Content-Type: application/json' \
  -d "{\"audioId\":\"$AUDIO_ID\",\"language\":\"en\"}") || fail "start 请求失败"
JOB_ID=$(printf '%s' "$START" | field "['id']") || fail "没有 job id"
echo "jobId=$JOB_ID"

echo "== wait for completion =="
STATUS=""
for _ in $(seq 1 300); do
  BODY=$(api "/api/actions/get_transcript?jobId=$JOB_ID")
  STATUS=$(printf '%s' "$BODY" | field "['status']")
  [ "$STATUS" = "completed" ] && break
  [ "$STATUS" = "failed" ] && fail "转写失败：$BODY"
  [ "$STATUS" = "canceled" ] && fail "转写被取消"
  sleep 0.3
done
[ "$STATUS" = "completed" ] || fail "转写超时（$STATUS）"
printf '%s' "$BODY" > "$OUT/job.json"
SEGMENTS=$(printf '%s' "$BODY" | python3 -c "import sys,json; print(len(json.load(sys.stdin)['segments']))")
[ "$SEGMENTS" -ge 1 ] || fail "没有字幕分段"
echo "segments=$SEGMENTS"

echo "== export_srt (path) =="
SRT="$OUT/en3.srt"
api /api/actions/export_srt_path -X POST -H 'Content-Type: application/json' \
  -d "{\"jobId\":\"$JOB_ID\",\"path\":\"$SRT\"}" > "$OUT/export.json" || fail "export_srt_path 请求失败"
[ -s "$SRT" ] || fail "SRT 文件没有生成"
grep -q -- "-->" "$SRT" || fail "SRT 缺少时间轴"
python3 - "$SRT" <<'PY' || fail "SRT 结构不正确"
import re, sys
text = open(sys.argv[1], encoding='utf-8').read()
blocks = [b for b in re.split(r'\n\s*\n', text.strip()) if b.strip()]
assert blocks, 'no cues'
for i, block in enumerate(blocks, 1):
    lines = block.splitlines()
    assert lines[0].strip() == str(i), lines[0]
    assert re.match(r'^\d\d:\d\d:\d\d,\d\d\d --> \d\d:\d\d:\d\d,\d\d\d$', lines[1]), lines[1]
print('SRT ok, cues=%d' % len(blocks))
PY

echo "== search_history =="
HISTORY=$(api "/api/history?q=harbor") || fail "history 请求失败"
printf '%s' "$HISTORY" | python3 -c "import sys,json; d=json.load(sys.stdin); assert 'items' in d, d" || fail "history 返回结构不正确"

echo "ACTIONS_API_PASS"
