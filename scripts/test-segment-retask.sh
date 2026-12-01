#!/usr/bin/env bash
# Exercise per-segment retranscription on the packaged backend over its unix socket.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PKG="$ROOT/.acde"
SOCK=/tmp/whispercpp-retask-sock
DATA=/tmp/whispercpp-retask-data
OUT=/tmp/whispercpp-retask
rm -rf "$SOCK" "$DATA" "$OUT"
mkdir -p "$OUT"

start_server() {
  rm -rf "$SOCK"
  pushd "$PKG/backend" >/dev/null
  ACDE_APP_SOCKETS="$SOCK" ACDE_APP_DATA="$DATA" bun --preload ./acde-listen.js server.js >>"$OUT/server.log" 2>&1 &
  SERVER_PID=$!
  popd >/dev/null
  for _ in $(seq 1 80); do
    if [ -S "$SOCK/3000.sock" ] && curl -sS --unix-socket "$SOCK/3000.sock" "http://localhost/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
  done
  echo "server did not become ready"; cat "$OUT/server.log"; exit 1
}
stop_server() {
  if [ -n "${SERVER_PID:-}" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    for _ in $(seq 1 30); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 0.1; done
    kill -9 "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$SOCK"
}
api() { curl -sS --unix-socket "$SOCK/3000.sock" "http://localhost$1" "${@:2}"; }
api_status() { curl -sS --unix-socket "$SOCK/3000.sock" -o "$OUT/resp.json" -w '%{http_code}' "http://localhost$1" "${@:2}"; }
field() { python3 -c "import sys,json; d=json.load(sys.stdin); print(d$1)"; }
seg_pair() {
  python3 -c "import sys,json; d=json.load(sys.stdin); s=d['segments'][$1]; print(str(s['startMs'])+','+str(s['endMs']))"
}
trap stop_server EXIT

start_server
echo "== import en3 and transcribe whole =="
IMPORT=$(api /api/actions/import_audio -F "file=@$ROOT/samples/en3.m4a;type=audio/mp4")
AUDIO=$(printf '%s' "$IMPORT" | field "['audioId']")
JOB=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$AUDIO\",\"language\":\"en\"}" | field "['id']")
echo "job=$JOB"
for _ in $(seq 1 200); do
  JOB_JSON=$(api "/api/jobs/$JOB")
  STATUS=$(printf '%s' "$JOB_JSON" | field "['status']")
  [ "$STATUS" = completed ] && break
  [ "$STATUS" = failed ] && { echo "$JOB_JSON"; exit 1; }
  sleep 0.2
done
printf '%s' "$JOB_JSON" >"$OUT/job.json"
python3 - "$OUT/job.json" <<'PY'
import json,sys
j=json.load(open(sys.argv[1],encoding='utf-8'))
print('whole: status',j['status'],'segments',len(j['segments']),'durationMs',j['durationMs'],'processingMs',j['processingMs'])
assert j['status']=='completed'
assert len(j['segments'])==4, len(j['segments'])
assert j['segments'][0]['text'].lower().startswith('the harbor lights')
assert j['segments'][2]['text'].lower().startswith('the engineer tested')
assert j['segments'][3]['text'].lower().startswith('by sunset')
PY
WHOLE_MS=$(printf '%s' "$JOB_JSON" | field "['durationMs']")
BEFORE_FIRST=$(printf '%s' "$JOB_JSON" | seg_pair 0)
BEFORE_LAST=$(printf '%s' "$JOB_JSON" | seg_pair 3)
BEFORE_MID=$(printf '%s' "$JOB_JSON" | seg_pair 1)
ORIGINAL_MID=$(printf '%s' "$JOB_JSON" | field "['segments'][1]['text']")
WRONG_MID='Placeholder middle sentence for the adoption test.'
api "/api/jobs/$JOB/segments" -X PATCH -H 'Content-Type: application/json' \
  -d "{\"texts\":{\"2\":\"$WRONG_MID\"}}" >/dev/null
echo "whole durationMs=$WHOLE_MS mid=$BEFORE_MID (middle text replaced with a placeholder)"

echo "== retranscribe middle segment (id 2) with default range =="
RETASK=$(api "/api/jobs/$JOB/segments/2/retranscribe" -H 'Content-Type: application/json' -d '{}')
printf '%s' "$RETASK" >"$OUT/retask-start.json"
RID=$(printf '%s' "$RETASK" | field "['id']")
for _ in $(seq 1 300); do
  RJSON=$(api "/api/retasks/$RID")
  RSTATUS=$(printf '%s' "$RJSON" | field "['status']")
  case "$RSTATUS" in completed|failed|canceled) break ;; esac
  sleep 0.2
done
printf '%s' "$RJSON" >"$OUT/retask.json"
python3 - "$OUT/retask.json" "$WHOLE_MS" <<'PY'
import json,sys
r=json.load(open(sys.argv[1],encoding='utf-8'))
whole=int(sys.argv[2])
print('retask:',r['status'],'inputMs',r['inputDurationMs'],'processingMs',r['processingMs'],'candidate',r['candidate'])
assert r['status']=='completed', r
assert r['inputDurationMs'] and r['inputDurationMs'] < whole*0.5, (r['inputDurationMs'],whole)
assert r['candidate'], r
PY
CANDIDATE=$(printf '%s' "$RJSON" | field "['candidate']")
RETASK_MS=$(printf '%s' "$RJSON" | field "['processingMs']")
INPUT_MS=$(printf '%s' "$RJSON" | field "['inputDurationMs']")

echo "== timestamps must not change after retranscription =="
JOB_AFTER=$(api "/api/jobs/$JOB")
printf '%s' "$JOB_AFTER" >"$OUT/job-after-retask.json"
python3 - "$OUT/job-after-retask.json" "$BEFORE_FIRST" "$BEFORE_LAST" "$BEFORE_MID" <<'PY'
import json,sys
j=json.load(open(sys.argv[1],encoding='utf-8'))
def pair(value): return tuple(int(part) for part in value.split(','))
assert (j['segments'][0]['startMs'],j['segments'][0]['endMs'])==pair(sys.argv[2])
assert (j['segments'][3]['startMs'],j['segments'][3]['endMs'])==pair(sys.argv[3])
assert (j['segments'][1]['startMs'],j['segments'][1]['endMs'])==pair(sys.argv[4])
print('first/middle/last timestamps unchanged')
PY

echo "== adopt =="
STATUS_CODE=$(api_status "/api/retasks/$RID/adopt" -H 'Content-Type: application/json' -d "{\"expectedText\":\"$WRONG_MID\"}")
[ "$STATUS_CODE" = 200 ] || { cat "$OUT/resp.json"; exit 1; }
cat "$OUT/resp.json" >"$OUT/adopt.json"
python3 - "$OUT/adopt.json" "$CANDIDATE" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
cand=sys.argv[2]
assert d['status']=='adopted', d
seg=d['job']['segments'][1]
assert seg['text']==cand, seg
assert len(seg.get('revisions',[]))>=1, seg
assert all(r['text'] for r in seg['revisions'])
print('adopted; revisions',len(seg['revisions']))
PY

echo "== copy/SRT/history read the same adopted text =="
SRT=$(api "/api/jobs/$JOB/srt")
printf '%s' "$SRT" >"$OUT/adopted.srt"
grep -qF "$CANDIDATE" "$OUT/adopted.srt" || { echo "SRT missing candidate"; cat "$OUT/adopted.srt"; exit 1; }
HIST=$(api "/api/history?q=harbor")
printf '%s' "$HIST" >"$OUT/history.json"
python3 - "$OUT/history.json" "$JOB" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
job=sys.argv[2]
items=[i for i in d['items'] if i['id']==job]
assert items, 'job missing from history search'
assert items[0]['matchMs'] is not None, items[0]
print('history matched at',items[0]['matchMs'],'ms')
PY

echo "== second retranscription should be the same candidate =="
R2=$(api "/api/jobs/$JOB/segments/2/retranscribe" -H 'Content-Type: application/json' -d '{}')
R2ID=$(printf '%s' "$R2" | field "['id']")
for _ in $(seq 1 300); do
  R2JSON=$(api "/api/retasks/$R2ID")
  R2STATUS=$(printf '%s' "$R2JSON" | field "['status']")
  case "$R2STATUS" in completed|failed|canceled) break ;; esac
  sleep 0.2
done
printf '%s' "$R2JSON" >"$OUT/retask2.json"
R2CAND=$(printf '%s' "$R2JSON" | field "['candidate']")
[ "$R2CAND" = "$CANDIDATE" ] || { echo "candidate changed unexpectedly: $R2CAND"; exit 1; }
STATUS_CODE=$(api_status "/api/retasks/$R2ID/adopt" -H 'Content-Type: application/json' -d "{\"expectedText\":\"$CANDIDATE\"}")
[ "$STATUS_CODE" = 200 ] || { cat "$OUT/resp.json"; exit 1; }
python3 - "$OUT/resp.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
assert d['status']=='same', d
print('same-candidate state reported without a new revision')
PY

echo "== edit during retranscription must not be overwritten =="
R3=$(api "/api/jobs/$JOB/segments/2/retranscribe" -H 'Content-Type: application/json' -d '{}')
R3ID=$(printf '%s' "$R3" | field "['id']")
MANUAL='Manual edit during retranscription.'
api "/api/jobs/$JOB/segments" -X PATCH -H 'Content-Type: application/json' -d "{\"texts\":{\"2\":\"$MANUAL\"}}" >/dev/null
for _ in $(seq 1 300); do
  R3JSON=$(api "/api/retasks/$R3ID")
  R3STATUS=$(printf '%s' "$R3JSON" | field "['status']")
  case "$R3STATUS" in completed|failed|canceled) break ;; esac
  sleep 0.2
done
printf '%s' "$R3JSON" >"$OUT/retask3.json"
STATUS_CODE=$(api_status "/api/retasks/$R3ID/adopt" -H 'Content-Type: application/json' -d "{\"expectedText\":\"$CANDIDATE\"}")
[ "$STATUS_CODE" = 409 ] || { echo "expected 409, got $STATUS_CODE"; cat "$OUT/resp.json"; exit 1; }
python3 - "$OUT/resp.json" "$MANUAL" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
assert d['currentText']==sys.argv[2], d
print('conflict reported; manual text preserved:',d['currentText'])
PY
JOB_CONFLICT=$(api "/api/jobs/$JOB")
[ "$(printf '%s' "$JOB_CONFLICT" | field "['segments'][1]['text']")" = "$MANUAL" ] || { echo "manual edit was lost"; exit 1; }
STATUS_CODE=$(api_status "/api/retasks/$R3ID/adopt" -H 'Content-Type: application/json' -d "{\"expectedText\":\"$MANUAL\"}")
[ "$STATUS_CODE" = 200 ] || { cat "$OUT/resp.json"; exit 1; }
python3 - "$OUT/resp.json" "$CANDIDATE" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
assert d['status']=='adopted', d
assert d['job']['segments'][1]['text']==sys.argv[2]
print('second explicit confirmation adopted; manual text kept in revisions')
PY

echo "== undo and restart persistence =="
api "/api/jobs/$JOB/segments/2/undo" -X POST >"$OUT/undo.json"
python3 - "$OUT/undo.json" "$MANUAL" <<'PY'
import json,sys
j=json.load(open(sys.argv[1],encoding='utf-8'))
assert j['segments'][1]['text']==sys.argv[2], j['segments'][1]
print('undo restored the previous text')
PY
api "/api/jobs/$JOB/srt" >"$OUT/undo.srt"
grep -qF "$MANUAL" "$OUT/undo.srt" || { echo "undo not reflected in SRT"; exit 1; }

stop_server
start_server
JOB_RELOADED=$(api "/api/jobs/$JOB")
printf '%s' "$JOB_RELOADED" >"$OUT/reloaded.json"
python3 - "$OUT/reloaded.json" "$MANUAL" <<'PY'
import json,sys
j=json.load(open(sys.argv[1],encoding='utf-8'))
assert j['segments'][1]['text']==sys.argv[2], j['segments'][1]
assert j.get('events'), 'events missing after reload'
print('reopened backend kept the undone text and events')
PY

echo "== boundaries: first, last, extremely short =="
FIRST=$(api "/api/jobs/$JOB/segments/1/retranscribe" -H 'Content-Type: application/json' -d '{}')
FIRST_ID=$(printf '%s' "$FIRST" | field "['id']")
wait_retask() {
  local id=$1
  for _ in $(seq 1 300); do
    local body status
    body=$(api "/api/retasks/$id")
    status=$(printf '%s' "$body" | field "['status']")
    case "$status" in completed|failed|canceled) printf '%s' "$body"; return 0 ;; esac
    sleep 0.2
  done
  return 1
}
FIRST_DONE=$(wait_retask "$FIRST_ID") || exit 1
printf '%s' "$FIRST_DONE" >"$OUT/first.json"
python3 - "$OUT/first.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1],encoding='utf-8'))
assert r['status']=='completed',r
assert r['inputStartMs']==0, r
print('first segment input',r['inputDurationMs'],'ms')
PY
LAST=$(api "/api/jobs/$JOB/segments/4/retranscribe" -H 'Content-Type: application/json' -d '{}')
LAST_ID=$(printf '%s' "$LAST" | field "['id']")
LAST_DONE=$(wait_retask "$LAST_ID") || exit 1
printf '%s' "$LAST_DONE" >"$OUT/last.json"
python3 - "$OUT/last.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1],encoding='utf-8'))
assert r['status']=='completed',r
print('last segment input',r['inputDurationMs'],'ms, range',r['inputStartMs'],r['inputEndMs'])
PY
SHORT=$(api "/api/jobs/$JOB/segments/2/retranscribe" -H 'Content-Type: application/json' -d '{"startMs":6500,"endMs":6650}')
SHORT_ID=$(printf '%s' "$SHORT" | field "['id']")
SHORT_DONE=$(wait_retask "$SHORT_ID") || exit 1
printf '%s' "$SHORT_DONE" >"$OUT/short.json"
python3 - "$OUT/short.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1],encoding='utf-8'))
assert r['adjusted'] is True, r
assert r['status'] in ('completed','failed'), r
assert r['inputDurationMs'] and r['inputDurationMs'] >= 380, r
print('short range expanded to',r['inputDurationMs'],'ms; status',r['status'])
PY

echo "== cancel a running retask =="
FULL=$(api "/api/jobs/$JOB/segments/2/retranscribe" -H 'Content-Type: application/json' -d '{"startMs":0,"endMs":14000}')
FULL_ID=$(printf '%s' "$FULL" | field "['id']")
sleep 0.15
api "/api/retasks/$FULL_ID/cancel" -X POST >"$OUT/cancel-retask.json"
for _ in $(seq 1 100); do
  CANCELED=$(api "/api/retasks/$FULL_ID" | field "['status']")
  [ "$CANCELED" = canceled ] && break
  sleep 0.1
done
python3 - "$OUT/cancel-retask.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
print('retask cancel status:',d['status'])
assert d['status']=='canceled', d
PY
sleep 0.5
[ ! -d "$DATA/jobs/$JOB/retasks/$FULL_ID" ] || { echo "retask temp dir was not cleaned"; exit 1; }

echo "== whole-job temp cleanup and events =="
python3 - "$DATA/jobs/$JOB" <<'PY'
import os,sys
d=sys.argv[1]
assert not os.path.exists(os.path.join(d,'audio-16k.wav')), 'whole wav not cleaned'
assert not os.path.exists(os.path.join(d,'transcript.json')), 'whole json not cleaned'
print('whole-job temporary files cleaned')
PY
EVENTS=$(api "/api/jobs/$JOB/events")
printf '%s' "$EVENTS" >"$OUT/events.json"
python3 - "$OUT/events.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1],encoding='utf-8'))
types=[e['type'] for e in d['events']]
print('event types:', ','.join(sorted(set(types))))
assert 'retask_completed' in types
assert 'retask_cleanup' in types
assert 'segment_adopted' in types
assert 'segment_undo' in types
print('events:',len(d['events']))
PY
echo "RETASK_WHOLE_MS=$WHOLE_MS RETASK_INPUT_MS=$INPUT_MS RETASK_PROCESSING_MS=$RETASK_MS"
echo "ALL RETASK CHECKS PASSED"
