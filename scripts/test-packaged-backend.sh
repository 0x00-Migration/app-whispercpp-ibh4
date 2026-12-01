#!/usr/bin/env bash
# Exercise the built package's backend over its unix socket, without the GUI.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PKG="$ROOT/.acde"
SOCK=/tmp/whispercpp-sock
DATA=/tmp/whispercpp-data
OUT=/tmp/whispercpp-test
rm -rf "$SOCK" "$DATA" "$OUT"
mkdir -p "$OUT"

cd "$PKG/backend" || exit 1
ACDE_APP_SOCKETS="$SOCK" ACDE_APP_DATA="$DATA" bun --preload ./acde-listen.js server.js >"$OUT/server.log" 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null' EXIT

api() {
  curl -sS --unix-socket "$SOCK/3000.sock" "http://localhost$1" "${@:2}"
}
field() {
  python3 -c "import sys,json; d=json.load(sys.stdin); print(d$1)"
}

echo "== wait for socket =="
for _ in $(seq 1 80); do
  [ -S "$SOCK/3000.sock" ] && break
  sleep 0.2
done
[ -S "$SOCK/3000.sock" ] || { echo "socket did not appear"; cat "$OUT/server.log"; exit 1; }

echo "== health =="
api /api/health | tee "$OUT/health.json"
echo

import_file() {
  local path=$1 name=$2
  if [ -n "$name" ]; then
    api /api/actions/import_audio -F "file=@$path;filename=$name;type=audio/mp4"
  else
    api /api/actions/import_audio -F "file=@$path;type=audio/mp4"
  fi
}

wait_job() {
  local id=$1 label=$2
  local seen="" status progress
  for _ in $(seq 1 300); do
    local body
    body=$(api "/api/jobs/$id")
    status=$(printf '%s' "$body" | field "['status']")
    progress=$(printf '%s' "$body" | field "['progress']")
    case " $seen " in *" $status "*) ;; *) seen="$seen $status"; echo "   $label stage: $status progress=$progress" ;; esac
    case "$status" in
      completed|failed|canceled) printf '%s' "$body" >"$OUT/$label-job.json"; return 0 ;;
    esac
    sleep 0.3
  done
  echo "timeout waiting for $id"
  return 1
}

verify_srt() {
  local file=$1 label=$2
  echo "== SRT $label =="
  head -8 "$file"
  file "$file"
  if ffprobe -v error -show_entries stream=codec_name -of csv=p=0 "$file" 2>/dev/null | grep -q subrip; then
    echo "ffprobe recognized the SRT as a subrip subtitle stream"
  else
    echo "ffprobe did not recognize the SRT" >&2
    exit 1
  fi
  python3 - "$file" <<'PY'
import re, sys
text = open(sys.argv[1], encoding='utf-8').read()
blocks = [b for b in re.split(r'\n\s*\n', text.strip()) if b.strip()]
assert blocks, 'no cues'
last = -1
for block in blocks:
    lines = block.splitlines()
    assert len(lines) >= 3, f'bad block: {lines}'
    assert lines[0].isdigit(), f'bad index: {lines[0]}'
    m = re.match(r'^(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})$', lines[1])
    assert m, f'bad timing: {lines[1]}'
    start = int(m[1])*3600000 + int(m[2])*60000 + int(m[3])*1000 + int(m[4])
    end = int(m[5])*3600000 + int(m[6])*60000 + int(m[7])*1000 + int(m[8])
    assert end > start, 'end <= start'
    assert start >= last, 'cues not ordered'
    last = start
    assert ' '.join(lines[2:]).strip(), 'empty text'
print(f'SRT check passed: {len(blocks)} cues, UTF-8 readable')
PY
}

echo "== English flow =="
EN_IMPORT=$(import_file "$ROOT/samples/en.m4a" "")
echo "$EN_IMPORT"
EN_AUDIO=$(printf '%s' "$EN_IMPORT" | field "['audioId']")
EN_START=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$EN_AUDIO\",\"language\":\"en\"}")
EN_JOB=$(printf '%s' "$EN_START" | field "['id']")
echo "job $EN_JOB"
wait_job "$EN_JOB" en || exit 1
python3 - "$OUT/en-job.json" <<'PY'
import json, sys
job = json.load(open(sys.argv[1], encoding='utf-8'))
text = ' '.join(s['text'] for s in job['segments'])
print('EN text:', text)
assert job['status'] == 'completed', job['status']
assert 'quick brown fox' in text.lower(), text
assert 'written text' in text.lower(), text
assert len(job['segments']) >= 2, job['segments']
assert job['durationMs'] > 5000, job['durationMs']
print('EN keywords OK; segments:', len(job['segments']), 'durationMs:', job['durationMs'])
PY
api "/api/actions/export_srt?jobId=$EN_JOB" -o "$OUT/en.srt"
verify_srt "$OUT/en.srt" en

echo "== Chinese flow with a special file name =="
ZH_IMPORT=$(import_file "$ROOT/samples/zh.m4a" "会议 录音 #1.m4a")
echo "$ZH_IMPORT"
ZH_AUDIO=$(printf '%s' "$ZH_IMPORT" | field "['audioId']")
ZH_START=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$ZH_AUDIO\",\"language\":\"zh\"}")
ZH_JOB=$(printf '%s' "$ZH_START" | field "['id']")
wait_job "$ZH_JOB" zh || exit 1
python3 - "$OUT/zh-job.json" <<'PY'
import json, sys, re
job = json.load(open(sys.argv[1], encoding='utf-8'))
text = ' '.join(s['text'] for s in job['segments'])
print('ZH text:', text)
assert job['status'] == 'completed', job['status']
assert re.search(r'[\u4e00-\u9fff]', text), 'no Chinese characters'
assert '语音转写' in text, text
assert 'speech recognition' not in text.lower(), 'looks like translation'
print('ZH is Chinese transcription; segments:', len(job['segments']))
PY
api "/api/actions/export_srt?jobId=$ZH_JOB" -o "$OUT/zh.srt"
verify_srt "$OUT/zh.srt" zh

echo "== damaged audio =="
BAD_IMPORT=$(import_file "$ROOT/samples/broken.mp3" "")
BAD_AUDIO=$(printf '%s' "$BAD_IMPORT" | field "['audioId']")
BAD_START=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$BAD_AUDIO\",\"language\":\"en\"}")
BAD_JOB=$(printf '%s' "$BAD_START" | field "['id']")
wait_job "$BAD_JOB" bad || exit 1
python3 - "$OUT/bad-job.json" <<'PY'
import json, sys
job = json.load(open(sys.argv[1], encoding='utf-8'))
print('bad status:', job['status'])
print('bad error:', job['error'])
assert job['status'] == 'failed', job['status']
assert job['error'], 'no readable error'
PY

echo "== cancel =="
C_IMPORT=$(import_file "$ROOT/samples/en.m4a" "")
C_AUDIO=$(printf '%s' "$C_IMPORT" | field "['audioId']")
C_START=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$C_AUDIO\",\"language\":\"en\"}")
C_JOB=$(printf '%s' "$C_START" | field "['id']")
api /api/actions/cancel -H 'Content-Type: application/json' -d "{\"jobId\":\"$C_JOB\"}" >"$OUT/cancel.json"
sleep 1
api "/api/jobs/$C_JOB" >"$OUT/cancel-job.json"
python3 - "$OUT/cancel-job.json" <<'PY'
import json, sys
job = json.load(open(sys.argv[1], encoding='utf-8'))
print('cancel status:', job['status'])
assert job['status'] == 'canceled', job['status']
PY

echo "== history =="
api "/api/history" -o "$OUT/history.json"
python3 - "$OUT/history.json" <<'PY'
import json, sys
items = json.load(open(sys.argv[1], encoding='utf-8'))['items']
print('history items:', len(items))
for item in items:
    print(' -', item['fileName'], item['language'], item['segmentCount'])
assert any(i['language'] == 'zh' for i in items)
assert any(i['fileName'] == '会议 录音 #1.m4a' for i in items)
PY

echo "== backend log tail =="
tail -12 "$OUT/server.log"
echo "ALL PACKAGED BACKEND CHECKS PASSED"
