const MAX_GLOSSARY_PAIRS = 50

export function parseGlossaryText(input) {
  const pairs = []
  for (const line of String(input).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^(.+?)\s*(?:=>|->|→|=)\s*(.+)$/.exec(trimmed)
    if (!match) continue
    const from = match[1].trim()
    const to = match[2].trim()
    if (!from || !to || from === to) continue
    if (pairs.some((pair) => pair.from === from)) continue
    pairs.push({ from, to })
    if (pairs.length >= MAX_GLOSSARY_PAIRS) break
  }
  return pairs
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isAsciiWordChar(char) {
  return Boolean(char) && /[A-Za-z0-9]/.test(char)
}

export function countTermOccurrences(text, from) {
  if (!from) return 0
  const regex = new RegExp(escapeRegExp(from), 'g')
  let count = 0
  let match
  while ((match = regex.exec(text)) !== null) {
    const before = match.index > 0 ? text[match.index - 1] : ''
    const after = text[match.index + match[0].length] ?? ''
    const leftBlocked = isAsciiWordChar(from[0]) && isAsciiWordChar(before)
    const rightBlocked = isAsciiWordChar(from[from.length - 1]) && isAsciiWordChar(after)
    if (!leftBlocked && !rightBlocked) count += 1
    if (match[0].length === 0) regex.lastIndex += 1
  }
  return count
}

export function replaceTerm(text, from, to) {
  if (!from) return text
  const regex = new RegExp(escapeRegExp(from), 'g')
  return text.replace(regex, (match, offset) => {
    const before = offset > 0 ? text[offset - 1] : ''
    const after = text[offset + match.length] ?? ''
    const leftBlocked = isAsciiWordChar(from[0]) && isAsciiWordChar(before)
    const rightBlocked = isAsciiWordChar(from[from.length - 1]) && isAsciiWordChar(after)
    return leftBlocked || rightBlocked ? match : to
  })
}

export function applyGlossaryToText(text, pairs) {
  let result = text
  for (const pair of pairs) result = replaceTerm(result, pair.from, pair.to)
  return result
}

export function parseSrt(input) {
  const normalized = String(input).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
  if (!normalized) throw new Error('SRT 内容是空的。')
  const blocks = normalized.split(/\n{2,}/)
  const cues = []
  for (const block of blocks) {
    const lines = block.split('\n')
    if (!lines.length) continue
    let index = 0
    if (/^\d+$/.test(lines[0].trim())) index = 1
    const timing = lines[index]?.trim() ?? ''
    const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(timing)
    if (!match) throw new Error(`SRT 第 ${cues.length + 1} 个字幕块的时间行格式不正确。`)
    const startMs =
      Number(match[1]) * 3_600_000 + Number(match[2]) * 60_000 + Number(match[3]) * 1000 + Number(match[4])
    const endMs =
      Number(match[5]) * 3_600_000 + Number(match[6]) * 60_000 + Number(match[7]) * 1000 + Number(match[8])
    const text = lines.slice(index + 1).join('\n').trim()
    if (!text) throw new Error(`SRT 第 ${cues.length + 1} 个字幕块没有正文。`)
    cues.push({ id: cues.length + 1, startMs, endMs, text })
  }
  if (!cues.length) throw new Error('没有解析到字幕条目。')
  return cues
}

export function findQcIssues(cues, settings, unit = '段') {
  const maxDuration = Number(settings.maxDuration) || 8
  const minGap = Number(settings.minGap) || 0
  const maxCps = Number(settings.maxCps) || 9
  const issues = []
  cues.forEach((cue, index) => {
    const duration = Math.max(0.001, (cue.endMs - cue.startMs) / 1000)
    if (duration > maxDuration) {
      issues.push({
        kind: 'duration',
        ms: cue.startMs,
        segmentId: cue.id,
        text: `第 ${cue.id} ${unit}时长 ${duration.toFixed(1)} 秒，超过 ${maxDuration} 秒`,
      })
    }
    const characters = cue.text.replace(/\s/g, '').length
    const cps = characters / duration
    if (cps > maxCps) {
      issues.push({
        kind: 'cps',
        ms: cue.startMs,
        segmentId: cue.id,
        text: `第 ${cue.id} ${unit}阅读速度 ${cps.toFixed(1)} 字/秒，超过 ${maxCps} 字/秒`,
      })
    }
    const next = cues[index + 1]
    if (!next) return
    const gap = next.startMs - cue.endMs
    if (gap < minGap) {
      issues.push({
        kind: gap < 0 ? 'overlap' : 'gap',
        ms: cue.startMs,
        segmentId: cue.id,
        text:
          gap < 0
            ? `第 ${cue.id} ${unit}与第 ${next.id} ${unit}时间重叠 ${Math.abs(gap)} 毫秒`
            : `第 ${cue.id} ${unit}与第 ${next.id} ${unit}间隔 ${gap} 毫秒，小于 ${minGap} 毫秒`,
      })
    }
  })
  return issues
}

export const QC_SAMPLE_SRT = `1
00:00:00,000 --> 00:00:03,000
The harbor bell rang at noon.

2
00:00:02,400 --> 00:00:06,000
A second line starts before the first line ends.

3
00:00:09,000 --> 00:00:10,000
The last line is short.
`
