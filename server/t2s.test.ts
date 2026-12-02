import { expect, test } from 'bun:test'
import { toSimplified } from './t2s.ts'

test('converts common traditional characters', () => {
  expect(toSimplified('寬稅與為這來時說會後裡麼國學')).toBe('宽税与为这来时说会后里么国学')
  expect(toSimplified('東飛島魚位於非洲東海岸外的印度洋上')).toBe('东飞岛鱼位于非洲东海岸外的印度洋上')
  expect(toSimplified('繁體中文轉換')).toBe('繁体中文转换')
})

test('uses phrase-level mappings where a character alone is ambiguous', () => {
  expect(toSimplified('乾杯')).toBe('干杯')
  expect(toSimplified('頭髮')).toBe('头发')
  expect(toSimplified('發展')).toBe('发展')
  expect(toSimplified('著作')).toBe('著作')
})

test('leaves simplified text and Latin text unchanged', () => {
  expect(toSimplified('我们80%的商品在中美洲国家被征收关税。')).toBe('我们80%的商品在中美洲国家被征收关税。')
  expect(toSimplified('WiFi 和 USB')).toBe('WiFi 和 USB')
})
