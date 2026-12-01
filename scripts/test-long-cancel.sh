#!/usr/bin/env bash
# Long-audio progress, cancellation, cleanup, queue release, then Chinese + SRT.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PKG="$ROOT/.acde"
SOCK=/tmp/whispercpp-long-sock
DATA=/tmp/whispercpp-long-data
OUT=/tmp/whispercpp-long
rm -rf "$SOCK" "$DATA" "$OUT"
mkdir -p "$OUT"

start_server() {
  rm -rf "$SOCK"
  pushd "$PKG/backend" >/dev/null
  ACDE_APP_SOCKETS="$SOCK" ACDE_APP_DATA="$DATA" bun --preload ./acde-listen.js server.js >>"$OUT/server.log" 2>&1 &
  SERVER_PID=$!
  popd >/dev/null
  for _ in $(seq 1 100); do
    if [ -S "$SOCK/3000.sock" ] && curl -sS --unix-socket "$SOCK/3000.sock" "http://localhost/api/health" >/dev/null 2>&1; then return 0; fi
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
field() { python3 -c "import sys,json; d=json.load(sys.stdin); print(d$1)"; }
trap stop_server EXIT

start_server
echo "== import long English sample =="
IMPORT=$(api /api/actions/import_audio -F "file=@$ROOT/samples/long-en.m4a;type=audio/mp4")
AUDIO=$(printf '%s' "$IMPORT" | field "['audioId']")
JOB=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$AUDIO\",\"language\":\"en\"}" | field "['id']")
echo "job=$JOB"

echo "== observe real progress, cancel after at least two intermediate values =="
SEEN=""
COUNT=0
CANCELED=0
START_TS=$(date +%s.%N)
for _ in $(seq 1 400); do
  JOB_JSON=$(api "/api/jobs/$JOB")
  STATUS=$(printf '%s' "$JOB_JSON" | field "['status']")
  PROGRESS=$(printf '%s' "$JOB_JSON" | field "['progress']")
  TS=$(date +%s.%N)
  python3 - "$OUT/page-state.jsonl" "$TS" "$STATUS" "$PROGRESS" <<'PY'
import json,sys
path,ts,status,progress=sys.argv[1:5]
with open(path,'a',encoding='utf-8') as f:
    f.write(json.dumps({'at':float(ts),'status':status,'progress':None if progress=='None' else int(progress)},ensure_ascii=False)+'\n')
PY
  if [ "$STATUS" = "transcribing" ] && [ "$PROGRESS" != "None" ] && [ "$PROGRESS" -gt 0 ]; then
    case " $SEEN " in *" $PROGRESS "*) ;; *) SEEN="$SEEN $PROGRESS"; COUNT=$((COUNT+1)); echo "progress $PROGRESS% at $(date +%H:%M:%S.%3N)" ;; esac
    if [ "$COUNT" -ge 2 ]; then
      echo "== cancel during inference =="
      api "/api/actions/cancel" -H 'Content-Type: application/json' -d "{\"jobId\":\"$JOB\"}" >"$OUT/cancel.json"
      CANCELED=1
      break
    fi
  fi
  case "$STATUS" in completed|failed|canceled) echo "unexpected terminal state before cancel: $STATUS"; break ;; esac
  sleep 0.2
done
[ "$CANCELED" = 1 ] || { echo "did not cancel mid-inference"; cat "$OUT/page-state.jsonl"; exit 1; }

for _ in $(seq 1 100); do
  JOB_JSON=$(api "/api/jobs/$JOB")
  STATUS=$(printf '%s' "$JOB_JSON" | field "['status']")
  [ "$STATUS" = canceled ] && break
  sleep 0.1
done
for _ in $(seq 1 100); do
  JOB_JSON=$(api "/api/jobs/$JOB")
  if printf '%s' "$JOB_JSON" | grep -q '"type": "cleanup"'; then break; fi
  sleep 0.1
done
printf '%s' "$JOB_JSON" >"$OUT/canceled-job.json"
END_TS=$(date +%s.%N)
python3 - "$OUT/canceled-job.json" "$OUT/page-state.jsonl" "$DATA/jobs/$JOB" "$START_TS" "$END_TS" "$JOB" <<'PY'
import json,os,sys
job=json.load(open(sys.argv[1],encoding='utf-8'))
states=[json.loads(line) for line in open(sys.argv[2],encoding='utf-8')]
events=job['events']
types=[e['type'] for e in events]
progress=[e['detail'] for e in events if e['type']=='progress']
print('status:',job['status'])
print('progress events:',progress)
print('event types:',sorted(set(types)))
print('cancel elapsed: %.2f s' % (float(sys.argv[5])-float(sys.argv[4])))
assert job['status']=='canceled', job['status']
assert len(set(progress))>=2, progress
assert 'cancel_requested' in types, types
assert 'process_exit' in types, types
assert 'cleanup' in types, types
assert 'completed' not in types, types
assert not any(e['type']=='completed' for e in events)
assert not os.path.exists(os.path.join(sys.argv[3],'audio-16k.wav'))
assert not os.path.exists(os.path.join(sys.argv[3],'transcript.json'))
assert not any(s['status']=='completed' for s in states)
print('intermediate page states:',len([s for s in states if s['progress'] is not None]))
PY
echo "== CPU child processes after cancel =="
if ps -eo pid,args | grep -F "$DATA/bin/whisper-cli" | grep -v grep; then echo "whisper-cli still running"; exit 1; fi
if ps -eo pid,args | grep -F "$DATA/bin/ffmpeg" | grep -v grep; then echo "ffmpeg still running"; exit 1; fi
echo "no whisper-cli/ffmpeg process remains"

echo "== immediately transcribe Chinese and export SRT (queue released) =="
ZH_IMPORT=$(api /api/actions/import_audio -F "file=@$ROOT/samples/zh.m4a;type=audio/mp4")
ZH_AUDIO=$(printf '%s' "$ZH_IMPORT" | field "['audioId']")
ZH_JOB=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$ZH_AUDIO\",\"language\":\"zh\"}" | field "['id']")
for _ in $(seq 1 300); do
  ZH_JSON=$(api "/api/jobs/$ZH_JOB")
  ZH_STATUS=$(printf '%s' "$ZH_JSON" | field "['status']")
  [ "$ZH_STATUS" = completed ] && break
  [ "$ZH_STATUS" = failed ] && { echo "$ZH_JSON"; exit 1; }
  sleep 0.2
done
printf '%s' "$ZH_JSON" >"$OUT/zh-job.json"
python3 - "$OUT/zh-job.json" <<'PY'
import json,sys,re
j=json.load(open(sys.argv[1],encoding='utf-8'))
text=' '.join(s['text'] for s in j['segments'])
print('ZH:',text)
assert j['status']=='completed'
assert '语音转写' in text
assert re.search(r'[\u4e00-\u9fff]',text)
assert 'speech recognition' not in text.lower()
PY
api "/api/jobs/$ZH_JOB/srt" >"$OUT/zh.srt"
ffprobe -v error -show_entries stream=codec_name -of csv=p=0 "$OUT/zh.srt" | grep -q subrip
grep -q '语音转写' "$OUT/zh.srt"
echo "Chinese job started immediately after cancel and SRT exported"

echo "== full long job for timing comparison =="
FULL_JOB=$(api /api/actions/start_transcription -H 'Content-Type: application/json' -d "{\"audioId\":\"$AUDIO\",\"language\":\"en\"}" | field "['id']")
for _ in $(seq 1 600); do
  FULL_JSON=$(api "/api/jobs/$FULL_JOB")
  FULL_STATUS=$(printf '%s' "$FULL_JSON" | field "['status']")
  [ "$FULL_STATUS" = completed ] && break
  [ "$FULL_STATUS" = failed ] && { echo "$FULL_JSON"; exit 1; }
  sleep 0.2
done
printf '%s' "$FULL_JSON" >"$OUT/long-full-job.json"
WHOLE_PROCESSING=$(printf '%s' "$FULL_JSON" | field "['processingMs']")
WHOLE_DURATION=$(printf '%s' "$FULL_JSON" | field "['durationMs']")
SEG_COUNT=$(python3 -c "import json,sys; d=json.load(open(sys.argv[1],encoding='utf-8')); print(len(d['segments']))" "$OUT/long-full-job.json")
MID_ID=$((SEG_COUNT / 2))
echo "full long: segments=$SEG_COUNT durationMs=$WHOLE_DURATION processingMs=$WHOLE_PROCESSING; retask segment=$MID_ID"
RETASK=$(api "/api/jobs/$FULL_JOB/segments/$MID_ID/retranscribe" -H 'Content-Type: application/json' -d '{}')
RID=$(printf '%s' "$RETASK" | field "['id']")
for _ in $(seq 1 300); do
  RJSON=$(api "/api/retasks/$RID")
  RSTATUS=$(printf '%s' "$RJSON" | field "['status']")
  case "$RSTATUS" in completed|failed|canceled) break ;; esac
  sleep 0.1
done
printf '%s' "$RJSON" >"$OUT/long-retask.json"
python3 - "$OUT/long-retask.json" "$WHOLE_PROCESSING" "$WHOLE_DURATION" <<'PY'
import json,sys
r=json.load(open(sys.argv[1],encoding='utf-8'))
whole_proc=int(sys.argv[2]); whole_dur=int(sys.argv[3])
print('local retask: status',r['status'],'inputMs',r['inputDurationMs'],'processingMs',r['processingMs'])
assert r['status']=='completed', r
assert r['inputDurationMs'] < whole_dur*0.1, (r['inputDurationMs'],whole_dur)
assert r['processingMs'] < whole_proc*0.5, (r['processingMs'],whole_proc)
PY
python3 - "$FULL_JOB" "$OUT" <<'PY'
import json,sys
job=sys.argv[1]; out=sys.argv[2]
print('job',job,'artifacts in',out)
PY
echo "LONG_WHOLE_PROCESSING_MS=$WHOLE_PROCESSING"
echo "LONG_RETASK_INPUT_MS=$(printf '%s' "$RJSON" | field "['inputDurationMs']")"
echo "LONG_RETASK_PROCESSING_MS=$(printf '%s' "$RJSON" | field "['processingMs']")"
echo "ALL LONG/CANCEL CHECKS PASSED"
