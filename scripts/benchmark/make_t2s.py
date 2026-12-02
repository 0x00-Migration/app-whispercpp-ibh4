#!/usr/bin/env python3
"""Generate server/t2s.json from OpenCC t2s dictionaries.

The mapping is committed so the Bun backend can normalize Traditional Chinese
output without a Python/OpenCC runtime. Run this only when updating OpenCC.

Requires: pip install opencc
"""
import json
from pathlib import Path

import opencc

ROOT = Path(__file__).resolve().parents[2]
DICTIONARY = Path(opencc.__file__).parent / "dictionary"
CONVERTER = opencc.OpenCC("t2s")

keys = set()
for name in ("TSPhrases.txt", "TSCharacters.txt"):
    for line in (DICTIONARY / name).read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        key = line.split("\t")[0].strip()
        if key:
            keys.add(key)

mapping = {}
for key in keys:
    value = CONVERTER.convert(key)
    if value != key:
        mapping[key] = value

output = ROOT / "server" / "t2s.json"
output.write_text(
    json.dumps(mapping, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
    encoding="utf-8",
)
print(f"wrote {output} ({len(mapping)} entries, {output.stat().st_size} bytes)")
