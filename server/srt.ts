export interface Segment {
  id: number
  startMs: number
  endMs: number
  text: string
  rawText?: string
  revisions?: { text: string; at: string }[]
}

export function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms))
  const hours = Math.floor(clamped / 3_600_000)
  const minutes = Math.floor((clamped % 3_600_000) / 60_000)
  const seconds = Math.floor((clamped % 60_000) / 1000)
  const millis = clamped % 1000
  const pad = (value: number, width: number) => String(value).padStart(width, '0')
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)},${pad(millis, 3)}`
}

export function buildSrt(segments: Segment[]): string {
  return segments
    .map((segment, index) => {
      const start = formatSrtTime(segment.startMs)
      const end = formatSrtTime(Math.max(segment.endMs, segment.startMs + 1))
      return `${index + 1}\n${start} --> ${end}\n${segment.text.trim()}\n`
    })
    .join('\n')
}

export function srtFileName(originalName: string): string {
  const base = originalName.replace(/\.[^./\\]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
  return `${base || 'transcript'}.srt`
}

export function contentDispositionSrt(originalName: string): string {
  const name = srtFileName(originalName)
  const ascii = name.replace(/[^\x20-\x7e]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}
