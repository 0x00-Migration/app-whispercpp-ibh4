import { expect, test } from 'acdev/test'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'

const enSample = fileURLToPath(new URL('../samples/en.m4a', import.meta.url))
const zhSample = fileURLToPath(new URL('../samples/zh.m4a', import.meta.url))
const brokenSample = fileURLToPath(new URL('../samples/broken.mp3', import.meta.url))

test('transcribes an English recording, copies the text and exports SRT', { timeout: 180_000 }, async ({ app, acde, home }) => {
  await expect(app!.getByText('本地引擎就绪')).toBeVisible({ timeout: 60_000 })

  await acde.chooseFiles([enSample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await expect(app!.locator('#file-name')).toHaveText('en.m4a')

  await app!.getByRole('radio', { name: /English/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()

  await expect(app!.getByRole('progressbar', { name: '转写进度' })).toBeVisible()
  await expect(app!.getByRole('heading', { name: '转写结果' })).toBeVisible({ timeout: 150_000 })
  await expect(app!.getByText(/quick brown fox/i)).toBeVisible({ timeout: 150_000 })
  await expect(app!.locator('.segment')).toHaveCount(2)
  await expect(app!.getByRole('button', { name: '播放音频' })).toBeVisible()
  await expect(app!.getByRole('slider', { name: '播放进度' })).toBeVisible()

  await app!.getByRole('button', { name: '复制全文' }).click()
  await expect.poll(() => acde.clipboard(), { timeout: 10_000 }).toContain('quick brown fox')
  const clip = await acde.clipboard()
  expect(clip).toContain('written text')

  const srtPath = `${home}/en.srt`
  await acde.chooseSaveFile(srtPath)
  await app!.getByRole('button', { name: '导出 SRT' }).click()
  await expect
    .poll(async () => {
      try {
        return await readFile(srtPath, 'utf8')
      } catch {
        return ''
      }
    }, { timeout: 20_000 })
    .toContain('quick brown fox')
  const srt = await readFile(srtPath, 'utf8')
  expect(srt).toMatch(/^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\n/)
  expect(srt).toContain('Speech recognition turns spoken words into written text.')
})

test('transcribes a Mandarin recording as Chinese, not a translation', { timeout: 180_000 }, async ({ app, acde }) => {
  await expect(app!.getByText('本地引擎就绪')).toBeVisible({ timeout: 60_000 })

  await acde.chooseFiles([zhSample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await expect(app!.locator('#file-name')).toHaveText('zh.m4a')
  const zhRadio = app!.getByRole('radio', { name: /中文/ })
  await zhRadio.focus()
  await app!.keyboard.press('Space')
  await expect(zhRadio).toBeChecked()

  const start = app!.getByRole('button', { name: '开始转写' })
  await start.focus()
  await app!.keyboard.press('Enter')
  await expect(app!.getByRole('heading', { name: '转写结果' })).toBeVisible({ timeout: 150_000 })
  await expect(app!.getByText(/今天天气/)).toBeVisible({ timeout: 150_000 })
  const text = await app!.locator('#segments').textContent()
  expect(text).toContain('语音转写')
  expect(text?.toLowerCase()).not.toContain('speech recognition')
  expect(text?.toLowerCase()).not.toContain('the quick brown fox')
})

test('runs the English flow with the keyboard only', { timeout: 180_000 }, async ({ app, acde }) => {
  await expect(app!.getByText('本地引擎就绪')).toBeVisible({ timeout: 60_000 })

  await acde.chooseFiles([enSample])
  const choose = app!.getByRole('button', { name: '选择音频文件' })
  await choose.focus()
  await app!.keyboard.press('Enter')
  await expect(app!.locator('#file-name')).toHaveText('en.m4a')

  const enRadio = app!.getByRole('radio', { name: /English/ })
  await enRadio.focus()
  await app!.keyboard.press('Space')
  await expect(enRadio).toBeChecked()

  const start = app!.getByRole('button', { name: '开始转写' })
  await start.focus()
  await app!.keyboard.press('Enter')
  await expect(app!.getByText(/quick brown fox/i)).toBeVisible({ timeout: 150_000 })

  const copy = app!.getByRole('button', { name: '复制全文' })
  await copy.focus()
  await app!.keyboard.press('Enter')
  await expect.poll(() => acde.clipboard(), { timeout: 10_000 }).toContain('quick brown fox')
})

test('shows a readable error for a damaged file', { timeout: 120_000 }, async ({ app, acde }) => {
  await expect(app!.getByText('本地引擎就绪')).toBeVisible({ timeout: 60_000 })

  await acde.chooseFiles([brokenSample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await app!.getByRole('radio', { name: /English/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()

  const alert = app!.getByRole('alert')
  await expect(alert).toBeVisible({ timeout: 90_000 })
  await expect(alert).toContainText('音频转换失败')
  await expect(app!.getByText('失败', { exact: true })).toBeVisible()
})
