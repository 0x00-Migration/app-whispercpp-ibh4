#!/usr/bin/env bash
# Verify the bundled engine directly: m4a -> ffmpeg (16 kHz mono PCM) -> whisper-cli -> JSON timestamps.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
FF="$ROOT/public/whisper/bin/ffmpeg"
CLI="$ROOT/public/whisper/bin/whisper-cli"
MODEL="$ROOT/public/whisper/models/ggml-base.bin"
OUT=/tmp/whispercpp-engine
rm -rf "$OUT" && mkdir -p "$OUT"

run() {
  local src=$1 lang=$2 name=$3
  echo "=== $name: convert to 16 kHz mono ==="
  "$FF" -hide_banner -loglevel error -y -i "$src" -vn -ar 16000 -ac 1 -c:a pcm_s16le "$OUT/$name.wav"
  echo "=== $name: whisper ($lang) ==="
  local start end
  start=$(date +%s.%N)
  if [ "$lang" = "zh" ]; then
    "$CLI" -m "$MODEL" -f "$OUT/$name.wav" -l zh --prompt "以下是普通话的句子。" -oj -of "$OUT/$name" -np --print-progress >/dev/null 2>"$OUT/$name.log"
  else
    "$CLI" -m "$MODEL" -f "$OUT/$name.wav" -l en -oj -of "$OUT/$name" -np --print-progress >/dev/null 2>"$OUT/$name.log"
  fi
  end=$(date +%s.%N)
  python3 - "$OUT/$name.json" "$lang" "$start" "$end" <<'PY'
import json, sys
path, lang, start, end = sys.argv[1:5]
data = json.load(open(path, encoding='utf-8'))
segments = data.get('transcription', [])
text = ' '.join(s.get('text', '').strip() for s in segments)
print('elapsed: %.2f s' % (float(end) - float(start)))
for s in segments:
    t = s.get('timestamps', {})
    print(f"[{t.get('from')} --> {t.get('to')}] {s.get('text', '').strip()}")
assert segments, 'no segments'
if lang == 'en':
    assert 'quick brown fox' in text.lower(), text
else:
    assert any('\u4e00' <= ch <= '\u9fff' for ch in text), text
print('OK')
PY
}

run "$ROOT/samples/en.m4a" en en
run "$ROOT/samples/zh.m4a" zh zh
