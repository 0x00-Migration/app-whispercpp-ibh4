import { expect, test } from 'acdev/test'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile } from 'node:fs/promises'

const enSample = fileURLToPath(new URL('../samples/en.m4a', import.meta.url))
const zhSample = fileURLToPath(new URL('../samples/zh.m4a', import.meta.url))
const brokenSample = fileURLToPath(new URL('../samples/broken.mp3', import.meta.url))
const longSample = fileURLToPath(new URL('../samples/long-en.m4a', import.meta.url))
const en3Sample = fileURLToPath(new URL('../samples/en3.m4a', import.meta.url))
const harborA = fileURLToPath(new URL('../samples/harbor-a.m4a', import.meta.url))
const harborB = fileURLToPath(new URL('../samples/harbor-b.m4a', import.meta.url))

function jobIdFromTitle(title: string | null): string {
  const match = /任务 ID：([0-9a-f-]{36})/.exec(title ?? '')
  if (!match) throw new Error(`no job id in ${title}`)
  return match[1]
}

async function waitForEngine(app: any) {
  await expect(app.getByText('本地引擎就绪')).toBeVisible({ timeout: 60_000 })
}

async function getJob(app: any, id: string): Promise<any> {
  const text = await app.evaluate<string>(`fetch('/api/jobs/${id}').then(r => r.text())`)
  return JSON.parse(text)
}

test('transcribes an English recording, copies the text and exports SRT', { timeout: 180_000 }, async ({ app, acde, home }) => {
  await waitForEngine(app!)

  await acde.chooseFiles(null)
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await expect(app!.locator('#file-chip')).toBeHidden()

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
  await expect(app!.getByRole('heading', { name: '转写结果' })).toBeFocused()
  await expect(app!.getByRole('button', { name: '复制全文' })).toHaveCount(1)
  await expect(app!.getByRole('button', { name: '导出 SRT' })).toHaveCount(1)
  await expect(app!.getByRole('button', { name: '开始转写' })).toHaveCount(1)

  await app!.getByRole('button', { name: '复制全文' }).click()
  await expect.poll(() => acde.clipboard(), { timeout: 10_000 }).toContain('quick brown fox')
  const clip = await acde.clipboard()
  expect(clip).toContain('written text')

  const srtPath = `${home}/Downloads/en.srt`
  await app!.getByRole('button', { name: '导出 SRT' }).click()
  await expect(app!.locator('#toast')).toContainText('已导出到')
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
  await waitForEngine(app!)

  await acde.chooseFiles([brokenSample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await app!.getByRole('radio', { name: /English/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()

  const alert = app!.getByRole('alert')
  await expect(alert).toBeVisible({ timeout: 90_000 })
  await expect(alert).toContainText('音频转换失败')
  await expect(app!.getByText('失败', { exact: true })).toBeVisible()
})

test('long recording shows intermediate progress, cancels, then transcribes Chinese and exports SRT', { timeout: 240_000 }, async ({ app, acde, home }) => {
  await waitForEngine(app!)

  await acde.chooseFiles([longSample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await app!.getByRole('radio', { name: /English/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()
  await expect(app!.getByRole('progressbar', { name: '转写进度' })).toBeVisible()

  let title = ''
  for (let i = 0; i < 60; i++) {
    title = await app!.evaluate<string>('document.querySelector("#job-ids") ? document.querySelector("#job-ids").title : ""')
    if (title.includes('任务 ID：')) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const jobId = jobIdFromTitle(title)

  const samples: Array<{ at: number; status: string; now: string | null; text: string | null; detail: string }> = []
  const values = new Set<number>()
  let canceled = false
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const raw = await app!.evaluate<string>(`(() => {
      const bar = document.querySelector('#progress-track')
      const status = document.querySelector('#status-pill')
      return JSON.stringify({
        status: status ? status.textContent || '' : '',
        now: bar ? bar.getAttribute('aria-valuenow') : null,
        text: bar ? bar.getAttribute('aria-valuetext') : null,
        detail: (document.querySelector('#progress-detail') || {}).textContent || ''
      })
    })()`)
    const current = JSON.parse(raw) as { status: string; now: string | null; text: string | null; detail: string }
    samples.push({ at: Date.now(), ...current })
    if (current.status === '识别中' && current.now !== null && Number(current.now) > 0) {
      values.add(Number(current.now))
    }
    if (values.size >= 2) {
      await app!.getByRole('button', { name: '取消转写' }).click()
      canceled = true
      break
    }
    if (['完成', '失败', '已取消'].includes(current.status)) break
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  expect(canceled).toBe(true)
  await expect(app!.getByText('已取消', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(app!.getByRole('alert')).toContainText('已取消这次转写')

  let job: any = null
  for (let i = 0; i < 60; i++) {
    job = await getJob(app!, jobId)
    if (job.events.some((event: any) => event.type === 'cleanup')) break
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  expect(job.status).toBe('canceled')
  const progressEvents = job.events
    .filter((event: any) => event.type === 'progress')
    .map((event: any) => event.detail)
  expect(progressEvents.length).toBeGreaterThanOrEqual(2)
  const types = job.events.map((event: any) => event.type)
  expect(types).toContain('cancel_requested')
  expect(types).toContain('process_exit')
  expect(types).toContain('cleanup')
  expect(types).not.toContain('completed')
  await writeFile(
    '/tmp/whispercpp-e2e-long.json',
    JSON.stringify({ jobId, samples, progressEvents, eventTypes: types }, null, 2),
    'utf8',
  )

  await acde.chooseFiles([zhSample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await app!.getByRole('radio', { name: /中文/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()
  await expect(app!.getByText(/今天天气/)).toBeVisible({ timeout: 150_000 })
  await expect(app!.getByRole('heading', { name: '转写结果' })).toBeVisible()

  const srtPath = `${home}/Downloads/zh.srt`
  await app!.getByRole('button', { name: '导出 SRT' }).click()
  await expect(app!.locator('#toast')).toContainText('已导出到')
  await expect
    .poll(async () => {
      try {
        return await readFile(srtPath, 'utf8')
      } catch {
        return ''
      }
    }, { timeout: 20_000 })
    .toContain('语音转写')
  const srt = await readFile(srtPath, 'utf8')
  expect(srt).toContain('今天天气')
  expect(srt).not.toContain('speech recognition')
})

test('retranscribes only the middle segment, adopts, undoes and reopens', { timeout: 240_000 }, async ({ app, acde, home }) => {
  await waitForEngine(app!)

  await acde.chooseFiles([en3Sample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await app!.getByRole('radio', { name: /English/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()
  await expect(app!.getByRole('heading', { name: '转写结果' })).toBeVisible({ timeout: 150_000 })
  await expect(app!.locator('.segment')).toHaveCount(4)
  const title = await app!.evaluate<string>('document.querySelector("#job-ids") ? document.querySelector("#job-ids").title : ""')
  const jobId = jobIdFromTitle(title)
  const before = await getJob(app!, jobId)
  const firstBefore = before.segments[0]
  const lastBefore = before.segments[3]

  const placeholder = 'Placeholder middle sentence for adoption test.'
  await app!.getByRole('button', { name: '编辑第 2 段文字' }).click()
  await app!.getByRole('textbox', { name: '编辑第 2 段文字' }).fill(placeholder)
  await app!.getByRole('button', { name: '保存', exact: true }).click()
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(placeholder)

  await app!.getByRole('button', { name: '重新识别第 2 段' }).click()
  const startInput = app!.getByRole('textbox', { name: '第 2 段重转起点（秒）' })
  const endInput = app!.getByRole('textbox', { name: '第 2 段重转终点（秒）' })
  await expect(startInput).toHaveValue('3.1')
  await expect(endInput).toHaveValue('6.8')
  await endInput.fill('3.1')
  await app!.getByRole('button', { name: '开始重新识别第 2 段' }).click()
  await expect(app!.locator('.retask-status')).toContainText('终点必须晚于起点')
  await endInput.fill('6.8')
  await app!.getByRole('button', { name: '开始重新识别第 2 段' }).click()

  await expect
    .poll(async () => (await app!.locator('.retask-candidate').textContent()) || '', { timeout: 90_000 })
    .toContain('radio')
  const retaskStatus = await app!.locator('.retask-status').textContent()
  const timing = /实际输入 ([\d.]+) 秒 \/ 整段 ([\d.]+) 秒/.exec(retaskStatus || '')
  expect(timing).not.toBeNull()
  expect(Number(timing![1])).toBeLessThan(Number(timing![2]) * 0.5)
  await expect(app!.locator('.retask-original')).toHaveText(placeholder)
  const candidate = ((await app!.locator('.retask-candidate').textContent()) || '').trim()

  const afterRetask = await getJob(app!, jobId)
  expect(afterRetask.segments[0].startMs).toBe(firstBefore.startMs)
  expect(afterRetask.segments[0].endMs).toBe(firstBefore.endMs)
  expect(afterRetask.segments[0].text).toBe(firstBefore.text)
  expect(afterRetask.segments[3].startMs).toBe(lastBefore.startMs)
  expect(afterRetask.segments[3].endMs).toBe(lastBefore.endMs)
  expect(afterRetask.segments[1].startMs).toBe(before.segments[1].startMs)
  expect(afterRetask.segments[1].endMs).toBe(before.segments[1].endMs)

  await app!.getByRole('button', { name: '采纳第 2 段候选' }).click()
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(candidate)
  await expect(app!.getByText(/已修改 \d+ 次/)).toBeVisible()

  await app!.getByRole('button', { name: '复制全文' }).click()
  await expect.poll(() => acde.clipboard(), { timeout: 10_000 }).toContain(candidate)

  const srtPath = `${home}/Downloads/en3.srt`
  await app!.getByRole('button', { name: '导出 SRT' }).click()
  await expect(app!.locator('#toast')).toContainText('已导出到')
  await expect
    .poll(async () => {
      try {
        return await readFile(srtPath, 'utf8')
      } catch {
        return ''
      }
    }, { timeout: 20_000 })
    .toContain(candidate)

  await app!.locator('#history-search').fill('radio')
  const historyItem = app!.getByRole('button', { name: '打开历史转写 en3.m4a' })
  await expect(historyItem).toBeVisible()
  await historyItem.click()
  await expect(app!.locator('#result-meta')).toContainText('en3.m4a')
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(candidate)

  await app!.getByRole('button', { name: '重新识别第 2 段' }).click()
  await app!.getByRole('button', { name: '开始重新识别第 2 段' }).click()
  await expect
    .poll(async () => (await app!.locator('.retask-status').textContent()) || '', { timeout: 90_000 })
    .toContain('候选与原句相同')
  await expect(app!.getByRole('button', { name: '采纳第 2 段候选' })).toBeHidden()
  await app!.getByRole('button', { name: '关闭第 2 段重转面板' }).click()

  await app!.locator('[data-segment-id="2"] summary').click()
  await app!.getByRole('button', { name: '撤销第 2 段最近修改' }).click()
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(placeholder)

  await app!.reload()
  await waitForEngine(app!)
  await app!.locator('#history-search').fill('en3')
  await app!.getByRole('button', { name: '打开历史转写 en3.m4a' }).click()
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(placeholder)

  await app!.getByRole('button', { name: '重新识别第 2 段' }).click()
  await startInput.fill('0')
  await endInput.fill('13.5')
  await app!.getByRole('button', { name: '开始重新识别第 2 段' }).click()
  await expect
    .poll(async () => (await app!.locator('.retask-status').textContent()) || '', { timeout: 30_000 })
    .toContain('正在识别')
  await app!.getByRole('button', { name: '取消第 2 段重转' }).click()
  await expect
    .poll(async () => (await app!.locator('.retask-status').textContent()) || '', { timeout: 20_000 })
    .toContain('已取消')
  await app!.getByRole('button', { name: '关闭第 2 段重转面板' }).click()

  await app!.getByRole('button', { name: '重新识别第 2 段' }).click()
  await startInput.fill('3.1')
  await endInput.fill('6.8')
  await app!.getByRole('button', { name: '开始重新识别第 2 段' }).click()
  await expect
    .poll(async () => (await app!.locator('.retask-status').textContent()) || '', { timeout: 30_000 })
    .toContain('正在识别')
  const manualDuring = 'Manual edit while retranscribing.'
  await app!.getByRole('button', { name: '编辑第 2 段文字' }).click()
  await app!.getByRole('textbox', { name: '编辑第 2 段文字' }).fill(manualDuring)
  await app!.getByRole('button', { name: '保存', exact: true }).click()
  await expect
    .poll(async () => (await app!.locator('.retask-candidate').textContent()) || '', { timeout: 90_000 })
    .toContain('radio')
  await app!.getByRole('button', { name: '采纳第 2 段候选' }).click()
  await expect(app!.locator('.retask-status')).toContainText('原句已被修改')
  await expect(app!.locator('.retask-original')).toHaveText(manualDuring)
  await app!.getByRole('button', { name: '采纳第 2 段候选' }).click()
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(candidate)
  await app!.locator('[data-segment-id="2"] summary').click()
  await app!.getByRole('button', { name: '撤销第 2 段最近修改' }).click()
  await expect(app!.locator('[data-segment-id="2"] .segment-text')).toHaveText(manualDuring)

  await writeFile(
    '/tmp/whispercpp-e2e-retask.json',
    JSON.stringify({ jobId, wholeMs: before.durationMs, retaskStatus, candidate, manualDuring }, null, 2),
    'utf8',
  )
})

test('glossary keeps a similar model, QC finds a known overlap, history jumps to the right time', { timeout: 240_000 }, async ({ app, acde }) => {
  await waitForEngine(app!)

  await acde.chooseFiles([en3Sample])
  await app!.getByRole('button', { name: '选择音频文件' }).click()
  await app!.getByRole('radio', { name: /English/ }).click()
  await app!.getByRole('button', { name: '开始转写' }).click()
  await expect(app!.getByRole('heading', { name: '转写结果' })).toBeVisible({ timeout: 150_000 })
  const title = await app!.evaluate<string>('document.querySelector("#job-ids") ? document.querySelector("#job-ids").title : ""')
  const jobId = jobIdFromTitle(title)

  const patched = {
    texts: {
      '1': 'Model XR-100 is here.',
      '2': 'We tested XR-100 again before lunch.',
      '3': 'The older XR-1000 is a different model.',
      '4': 'By sunset, the harbor was quiet again.',
    },
  }
  await app!.evaluate(
    `fetch('/api/jobs/${jobId}/segments', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(
      JSON.stringify(patched),
    )} }).then(r => r.status)`,
  )
  await app!.reload()
  await waitForEngine(app!)
  await app!.locator('#history-search').fill('en3')
  await app!.getByRole('button', { name: '打开历史转写 en3.m4a' }).click()
  await expect(app!.getByText('Model XR-100 is here.')).toBeVisible()

  await app!.getByRole('button', { name: '术语表' }).click()
  await app!.getByRole('textbox', { name: '术语表规则' }).fill('XR-100=XR-200')
  await app!.getByRole('button', { name: '预览替换' }).click()
  await expect(app!.getByText(/共找到 2 处可替换内容/)).toBeVisible()
  await app!.getByRole('button', { name: '应用替换' }).click()
  const texts = await app!.evaluate<string[]>(
    'Array.from(document.querySelectorAll(".segment-text")).map(e => e.textContent || "")',
  )
  const joined = texts.join(' ')
  expect((joined.match(/XR-200/g) || []).length).toBe(2)
  expect(joined).toContain('XR-1000')
  expect(joined).not.toContain('XR-2000')

  await app!.getByRole('button', { name: '字幕质检' }).click()
  await app!.getByRole('button', { name: '载入重叠示例' }).click()
  await app!.getByRole('button', { name: '检查这段 SRT' }).click()
  await expect(app!.locator('#qc-srt-results')).toContainText('时间重叠 600 毫秒')

  async function transcribeHarbor(path: string, name: string) {
    await acde.chooseFiles([path])
    await app!.getByRole('button', { name: '选择音频文件' }).click()
    await expect(app!.locator('#file-name')).toHaveText(name)
    await app!.getByRole('button', { name: '开始转写' }).click()
    await expect(app!.locator('#result-meta')).toContainText(name, { timeout: 120_000 })
    await expect(app!.getByText(/harbor/i).first()).toBeVisible({ timeout: 120_000 })
  }

  await transcribeHarbor(harborA, 'harbor-a.m4a')
  await transcribeHarbor(harborB, 'harbor-b.m4a')
  await app!.locator('#history-search').fill('harbor')
  const itemA = app!.getByRole('button', { name: '打开历史转写 harbor-a.m4a' })
  const itemB = app!.getByRole('button', { name: '打开历史转写 harbor-b.m4a' })
  await expect(itemA).toBeVisible()
  await expect(itemB).toBeVisible()

  for (const item of [itemA, itemB]) {
    await item.click()
    await expect(app!.locator('#result-meta')).toContainText(item === itemA ? 'harbor-a.m4a' : 'harbor-b.m4a')
    await expect
      .poll(() => app!.evaluate<number>('document.querySelector("#audio-player").currentTime'), { timeout: 10_000 })
      .toBeGreaterThan(1)
    await app!.locator('#history-search').fill('harbor')
    await expect(itemA).toBeVisible()
  }
})
