import { describe, expect, test } from 'bun:test'
import { buildSrt, contentDispositionSrt, formatSrtTime, srtFileName } from './srt.ts'

describe('SRT formatting', () => {
  test('formats millisecond timestamps', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000')
    expect(formatSrtTime(1_234)).toBe('00:00:01,234')
    expect(formatSrtTime(3_661_001)).toBe('01:01:01,001')
  })

  test('builds numbered cues with a blank line between them', () => {
    const srt = buildSrt([
      { id: 1, startMs: 0, endMs: 1500, text: ' Hello ' },
      { id: 2, startMs: 1500, endMs: 3000, text: '你好' },
    ])
    expect(srt).toBe('1\n00:00:00,000 --> 00:00:01,500\nHello\n\n2\n00:00:01,500 --> 00:00:03,000\n你好\n')
  })

  test('never emits an end before the start', () => {
    const srt = buildSrt([{ id: 1, startMs: 500, endMs: 400, text: 'x' }])
    expect(srt).toContain('00:00:00,500 --> 00:00:00,501')
  })

  test('derives a safe file name', () => {
    expect(srtFileName('会议 录音.m4a')).toBe('会议 录音.srt')
    expect(srtFileName('a/b\\c:d.mp3')).toBe('a_b_c_d.srt')
    expect(srtFileName('noext')).toBe('noext.srt')
  })

  test('sets an ASCII fallback and an encoded UTF-8 name', () => {
    const header = contentDispositionSrt('中文 录音.m4a')
    expect(header).toContain('filename="__ __.srt"')
    expect(header).toContain(`filename*=UTF-8''${encodeURIComponent('中文 录音.srt')}`)
  })
})
