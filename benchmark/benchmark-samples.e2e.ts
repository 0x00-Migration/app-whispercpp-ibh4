import { expect, test } from 'acdev/test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// These two public-dataset samples live in the gitignored benchmark cache.
// Run scripts/benchmark/download_assets.sh first; CI skips when they are absent.
const enSample = fileURLToPath(new URL('./cache/audio/LS-1272-135031-0001.flac', import.meta.url))
const zhSample = fileURLToPath(new URL('./cache/audio/FLEURS-1521.wav', import.meta.url))
const cacheReady = existsSync(enSample) && existsSync(zhSample)
if (!cacheReady) {
  throw new Error('benchmark cache missing; run scripts/benchmark/download_assets.sh first')
}

function squeeze(text: string): string {
  return text.replace(/\s+/g, '').toLowerCase()
}

function jobIdOf(title: string): string {
  const match = /任务 ID：([0-9a-f-]{36})/.exec(title)
  if (!match) throw new Error(`no job id in ${title}`)
  return match[1]
}

function srtBody(srt: string): string {
  return srt
    .replace(/\r\n/g, '\n')
    .split('\n\n')
    .flatMap((block) => {
      const lines = block.split('\n').filter((line) => line.trim())
      return lines.length >= 3 && lines[1].includes('-->') ? [lines.slice(2).join(' ')] : []
    })
    .join(' ')
}

async function runSample(app: any, acde: any, home: string, sample: string, name: string, language: RegExp, tag: string) {
  await expect(app.getByText('本地引擎就绪')).toBeVisible({ timeout: 60_000 })
  await acde.chooseFiles([sample])
  await app.getByRole('button', { name: '选择音频文件' }).click()
  await expect(app.locator('#file-name')).toHaveText(name.split('/').pop())
  await app.getByRole('radio', { name: language }).click()
  await app.getByRole('button', { name: '开始转写' }).click()
  await expect(app.getByRole('heading', { name: '转写结果' })).toBeVisible({ timeout: 150_000 })
  await expect(app.locator('.segment').first()).toBeVisible({ timeout: 150_000 })

  await app.getByRole('button', { name: '复制全文' }).click()
  const clip = await acde.clipboard()
  expect(clip.trim().length).toBeGreaterThan(0)

  const title = await app.evaluate<string>('document.querySelector("#job-ids") ? document.querySelector("#job-ids").title : ""')
  const jobId = jobIdOf(title)
  const raw = await app.evaluate<string>(`fetch('/api/jobs/${jobId}').then(r => r.text())`)
  const job = JSON.parse(raw)
  const backendText = (job.segments ?? []).map((segment: any) => String(segment.text ?? '').trim()).join(' ')
  expect(squeeze(clip)).toBe(squeeze(backendText))

  const srtPath = `${home}/benchmark-${tag}.srt`
  await acde.chooseSaveFile(srtPath)
  await app.getByRole('button', { name: '导出 SRT' }).click()
  let srt = ''
  for (let attempt = 0; attempt < 100 && !srt; attempt += 1) {
    try {
      srt = await readFile(srtPath, 'utf8')
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  expect(srt.length).toBeGreaterThan(0)
  expect(squeeze(srtBody(srt))).toBe(squeeze(backendText))
}

test('benchmark English sample: clipboard and SRT equal backend segments', { timeout: 180_000 }, async ({ app, acde, home }) => {
  await runSample(app, acde, home, enSample, 'LS-1272-135031-0001.flac', /English/, 'en')
})

test('benchmark Mandarin sample: clipboard and SRT equal backend segments', { timeout: 180_000 }, async ({ app, acde, home }) => {
  await runSample(app, acde, home, zhSample, 'FLEURS-1521.wav', /中文/, 'zh')
})
