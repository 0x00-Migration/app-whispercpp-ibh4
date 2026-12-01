import { describe, expect, test } from 'bun:test'
import {
  QC_SAMPLE_SRT,
  applyGlossaryToText,
  countTermOccurrences,
  findQcIssues,
  parseGlossaryText,
  parseSrt,
  replaceTerm,
} from './text.js'

describe('glossary replacement', () => {
  test('replaces two exact models but not a similar longer model', () => {
    const text = 'We compared XR-100 with XR-100 again; the older XR-1000 stayed in the box.'
    expect(countTermOccurrences(text, 'XR-100')).toBe(2)
    expect(replaceTerm(text, 'XR-100', 'XR-200')).toBe(
      'We compared XR-200 with XR-200 again; the older XR-1000 stayed in the box.',
    )
  })

  test('does not replace inside an alphanumeric word', () => {
    expect(replaceTerm('AXR-100 and XR-100x and XR-100', 'XR-100', 'Z')).toBe('AXR-100 and XR-100x and Z')
  })

  test('replaces Chinese terms and parses lines', () => {
    const pairs = parseGlossaryText('微斯珀=Whisper\nOpen AI=OpenAI\ninvalid line\nOpen AI=OpenAI')
    expect(pairs).toEqual([
      { from: '微斯珀', to: 'Whisper' },
      { from: 'Open AI', to: 'OpenAI' },
    ])
    expect(applyGlossaryToText('微斯珀和微斯珀', pairs)).toBe('Whisper和Whisper')
  })
})

describe('SRT parsing and QC', () => {
  test('parses the sample and finds the known overlap', () => {
    const cues = parseSrt(QC_SAMPLE_SRT)
    expect(cues).toHaveLength(3)
    expect(cues[0].startMs).toBe(0)
    expect(cues[1].startMs).toBe(2400)
    const issues = findQcIssues(cues, { maxDuration: 8, minGap: 40, maxCps: 100 }, '条')
    expect(issues.some((issue) => issue.kind === 'overlap')).toBe(true)
    expect(issues.map((issue) => issue.text).join(' ')).toContain('时间重叠 600 毫秒')
  })

  test('reads BOM and CRLF', () => {
    const cues = parseSrt('\uFEFF1\r\n00:00:00,000 --> 00:00:01,000\r\n你好\r\n')
    expect(cues[0].text).toBe('你好')
  })

  test('reports duration and reading speed', () => {
    const issues = findQcIssues(
      [
        { id: 1, startMs: 0, endMs: 10000, text: '一二三四五六七八九十一二三四五六七八九十' },
        { id: 2, startMs: 10100, endMs: 11000, text: 'ok' },
      ],
      { maxDuration: 8, minGap: 0, maxCps: 1 },
    )
    expect(issues.some((issue) => issue.kind === 'duration')).toBe(true)
    expect(issues.some((issue) => issue.kind === 'cps')).toBe(true)
  })

  test('rejects a malformed block', () => {
    expect(() => parseSrt('1\nnot a time\nhello')).toThrow('时间行格式不正确')
  })
})
