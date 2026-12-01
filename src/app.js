const $ = (selector) => document.querySelector(selector)

const state = {
  file: null,
  job: null,
  pollTimer: null,
  pollFailures: 0,
  historyQuery: '',
  pendingSeekMs: null,
  glossaryPairs: [],
  activeSegment: null,
  engineReady: false,
}

const els = {
  badge: $('#engine-badge'),
  engineText: $('#engine-text'),
  dropzone: $('#dropzone'),
  fileInput: $('#file-input'),
  chooseFile: $('#choose-file'),
  fileChip: $('#file-chip'),
  fileName: $('#file-name'),
  fileSize: $('#file-size'),
  clearFile: $('#clear-file'),
  startButton: $('#start-button'),
  progressCard: $('#progress-card'),
  statusPill: $('#status-pill'),
  jobIds: $('#job-ids'),
  steps: $('#steps'),
  progressTrack: $('#progress-track'),
  progressFill: $('#progress-fill'),
  progressValue: $('#progress-value'),
  progressDetail: $('#progress-detail'),
  cancelButton: $('#cancel-button'),
  jobError: $('#job-error'),
  resultCard: $('#result-card'),
  resultMeta: $('#result-meta'),
  audio: $('#audio-player'),
  playToggle: $('#play-toggle'),
  seekBar: $('#seek-bar'),
  playerTime: $('#player-time'),
  segments: $('#segments'),
  emptyNote: $('#empty-note'),
  copyAll: $('#copy-all'),
  copyTimed: $('#copy-timed'),
  exportSrt: $('#export-srt'),
  toggleGlossary: $('#toggle-glossary'),
  glossaryPanel: $('#glossary-panel'),
  glossaryInput: $('#glossary-input'),
  glossaryPreview: $('#glossary-preview'),
  glossaryApply: $('#glossary-apply'),
  glossaryPreviewList: $('#glossary-preview-list'),
  toggleQc: $('#toggle-qc'),
  qcPanel: $('#qc-panel'),
  qcRun: $('#qc-run'),
  qcResults: $('#qc-results'),
  qcMaxDuration: $('#qc-max-duration'),
  qcMinGap: $('#qc-min-gap'),
  qcMaxCps: $('#qc-max-cps'),
  historyList: $('#history-list'),
  historyEmpty: $('#history-empty'),
  historySearch: $('#history-search'),
  toast: $('#toast'),
}

const STAGE_LABELS = {
  queued: '排队中',
  converting: '音频转换中',
  transcribing: '识别中',
  completed: '完成',
  failed: '失败',
  canceled: '已取消',
}

const TERMINAL = new Set(['completed', 'failed', 'canceled'])

init()

async function init() {
  bindEvents()
  restoreSettings()
  checkEngine()
  loadHistory('')
  updateStartState()
}

function bindEvents() {
  els.chooseFile.addEventListener('click', () => els.fileInput.click())
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files && els.fileInput.files[0]
    if (file) selectFile(file)
  })
  els.clearFile.addEventListener('click', clearFile)
  els.startButton.addEventListener('click', startTranscription)
  els.cancelButton.addEventListener('click', cancelJob)

  document.addEventListener('dragover', (event) => {
    event.preventDefault()
    els.dropzone.classList.add('dragging')
  })
  document.addEventListener('dragleave', () => els.dropzone.classList.remove('dragging'))
  document.addEventListener('drop', async (event) => {
    event.preventDefault()
    els.dropzone.classList.remove('dragging')
    const file = await fileFromDrop(event)
    if (file) selectFile(file)
    else toast('请拖入一个音频文件')
  })

  els.copyAll.addEventListener('click', () => copyAllText(false))
  els.copyTimed.addEventListener('click', () => copyAllText(true))
  els.exportSrt.addEventListener('click', exportSrt)
  els.toggleGlossary.addEventListener('click', toggleGlossary)
  els.toggleQc.addEventListener('click', toggleQc)
  els.glossaryPreview.addEventListener('click', previewGlossary)
  els.glossaryApply.addEventListener('click', applyGlossary)
  els.qcRun.addEventListener('click', runQc)
  els.audio.addEventListener('timeupdate', () => {
    highlightActiveSegment()
    updatePlayerTime()
  })
  els.audio.addEventListener('loadedmetadata', () => {
    applyPendingSeek()
    updatePlayerTime()
  })
  els.audio.addEventListener('play', () => setPlayLabel(true))
  els.audio.addEventListener('pause', () => setPlayLabel(false))
  els.audio.addEventListener('ended', () => setPlayLabel(false))
  els.playToggle.addEventListener('click', togglePlay)
  els.seekBar.addEventListener('input', () => {
    const duration = els.audio.duration
    if (!Number.isFinite(duration) || duration <= 0) return
    const value = Number(els.seekBar.value) / 1000
    els.audio.currentTime = value * duration
    updatePlayerTime()
  })

  let searchTimer = null
  els.historySearch.addEventListener('input', () => {
    state.historyQuery = els.historySearch.value.trim()
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => loadHistory(state.historyQuery), 250)
  })

  const languageField = document.querySelector('.language-field')
  languageField?.addEventListener('keydown', (event) => {
    const input = event.target
    if (!input || input.tagName !== 'INPUT' || input.type !== 'radio') return
    if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') {
      event.preventDefault()
      input.checked = true
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })
}

async function checkEngine() {
  try {
    const health = await api('/api/health')
    const ok = health.engine.whisperCli && health.engine.ffmpeg && health.engine.model
    state.engineReady = ok
    els.badge.classList.toggle('bad', !ok)
    els.engineText.textContent = ok ? '本地引擎就绪' : '本地引擎不完整'
  } catch {
    state.engineReady = false
    els.badge.classList.add('bad')
    els.engineText.textContent = '无法连接本地服务'
  }
  updateStartState()
}

function selectFile(file) {
  if (file.size > 100 * 1024 * 1024) {
    toast('音频超过 100MB，请选择更短的录音')
    return
  }
  state.file = file
  els.fileName.textContent = file.name
  els.fileSize.textContent = formatBytes(file.size)
  els.fileChip.hidden = false
  updateStartState()
}

function clearFile() {
  state.file = null
  els.fileInput.value = ''
  els.fileChip.hidden = true
  updateStartState()
}

async function fileFromDrop(event) {
  const items = Array.from(event.dataTransfer.items || [])
  for (const item of items) {
    if (item.kind !== 'file') continue
    try {
      if (item.getAsFileSystemHandle) {
        const handle = await item.getAsFileSystemHandle()
        if (handle && handle.kind === 'file') return await handle.getFile()
      }
      const file = item.getAsFile()
      if (file) return file
    } catch {
      // Try the next item.
    }
  }
  const files = event.dataTransfer.files
  return files && files.length ? files[0] : null
}

function updateStartState() {
  const busy = state.job && !TERMINAL.has(state.job.status)
  const ready = state.engineReady
  els.startButton.disabled = !state.file || Boolean(busy) || !ready
  if (!ready) els.startButton.textContent = '引擎不可用'
  else if (!busy) els.startButton.textContent = '开始转写'
}

function selectedLanguage() {
  const checked = document.querySelector('input[name="language"]:checked')
  return checked ? checked.value : 'zh'
}

async function startTranscription() {
  if (!state.file) {
    toast('请先选择音频文件')
    return
  }
  els.startButton.disabled = true
  els.startButton.textContent = '正在开始'
  state.job = null
  els.jobError.hidden = true
  try {
    const form = new FormData()
    form.append('file', state.file, state.file.name)
    const imported = await api('/api/actions/import_audio', { method: 'POST', body: form })
    if (!imported.audioId) throw new Error('导入音频失败。')
    const job = await api('/api/actions/start_transcription', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioId: imported.audioId, language: selectedLanguage() }),
    })
    state.job = job
    els.progressCard.hidden = false
    els.resultCard.hidden = true
    els.audio.removeAttribute('src')
    els.jobIds.textContent = `音频 ID ${shortId(job.audioId)} · 任务 ID ${shortId(job.id)}`
    els.jobIds.title = `音频 ID：${job.audioId}\n任务 ID：${job.id}`
    renderJob(job)
    els.progressCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    startPolling(job.id)
  } catch (error) {
    toast(error.message || '无法开始转写')
    updateStartState()
  } finally {
    if (state.engineReady) els.startButton.textContent = '开始转写'
  }
}

function startPolling(id) {
  stopPolling()
  state.pollFailures = 0
  const tick = async () => {
    try {
      const job = await api(`/api/jobs/${id}`)
      state.pollFailures = 0
      state.job = job
      renderJob(job)
      if (TERMINAL.has(job.status)) {
        stopPolling()
        els.startButton.disabled = false
        updateStartState()
        if (job.status === 'completed') {
          renderResult(job)
          loadHistory(state.historyQuery)
        }
      }
    } catch (error) {
      state.pollFailures += 1
      if (state.pollFailures >= 6) {
        stopPolling()
        showJobError(`无法获取进度：${error.message || '请检查本地服务'}`)
        els.startButton.disabled = false
        updateStartState()
      }
    }
  }
  tick()
  state.pollTimer = setInterval(tick, 700)
}

function stopPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer)
  state.pollTimer = null
}

function renderJob(job) {
  const status = job.status
  els.statusPill.textContent = STAGE_LABELS[status] || status
  els.statusPill.dataset.status = status
  els.progressCard.hidden = false

  const stageOrder = ['queued', 'converting', 'transcribing', 'completed']
  const currentIndex = stageOrder.indexOf(status)
  els.steps.querySelectorAll('li').forEach((li) => {
    const index = stageOrder.indexOf(li.dataset.stage)
    li.classList.toggle('done', currentIndex > index || status === 'completed')
    li.classList.toggle('current', currentIndex === index && !TERMINAL.has(status))
    li.classList.toggle('failed', status === 'failed' || status === 'canceled')
  })

  const percent = typeof job.progress === 'number' ? job.progress : null
  els.progressTrack.classList.toggle('indeterminate', !TERMINAL.has(status) && percent === null)
  if (percent !== null) {
    els.progressFill.style.width = `${percent}%`
    els.progressTrack.setAttribute('aria-valuenow', String(percent))
    els.progressTrack.removeAttribute('aria-valuetext')
  } else {
    els.progressFill.style.width = status === 'completed' ? '100%' : '0%'
    els.progressTrack.removeAttribute('aria-valuenow')
    els.progressTrack.setAttribute('aria-valuetext', STAGE_LABELS[status] || status)
  }
  els.progressValue.textContent = percent !== null ? `${percent}%` : STAGE_LABELS[status] || ''

  if (status === 'converting') els.progressDetail.textContent = '正在用随包 ffmpeg 转换为 16kHz 单声道音频…'
  else if (status === 'transcribing') els.progressDetail.textContent = `本地模型正在识别，已处理 ${percent ?? 0}%`
  else if (status === 'queued') els.progressDetail.textContent = '前面的任务完成后会自动开始。'
  else if (status === 'completed') els.progressDetail.textContent = job.error ?? `完成，共 ${job.segments.length} 段。`
  else els.progressDetail.textContent = ''

  els.cancelButton.hidden = TERMINAL.has(status)
  if (status === 'failed') showJobError(job.error || '转写失败，请重试。')
  else if (status === 'canceled') showJobError('已取消这次转写。')
  else els.jobError.hidden = true
}

function showJobError(message) {
  els.jobError.textContent = message
  els.jobError.hidden = false
}

async function cancelJob() {
  if (!state.job) return
  els.cancelButton.disabled = true
  try {
    const job = await api('/api/actions/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: state.job.id }),
    })
    state.job = job
    renderJob(job)
  } catch (error) {
    toast(error.message || '取消失败')
  } finally {
    els.cancelButton.disabled = false
  }
}

function renderResult(job) {
  state.job = job
  state.activeSegment = null
  state.pendingSeekMs = null
  els.resultCard.hidden = false
  const duration = job.durationMs ? `${formatClock(job.durationMs)} 音频` : '时长未知'
  const processing = typeof job.processingMs === 'number' ? `用时 ${(job.processingMs / 1000).toFixed(1)} 秒` : ''
  els.resultMeta.textContent = [
    job.fileName,
    job.language === 'zh' ? '中文' : 'English',
    `${job.segments.length} 段`,
    duration,
    processing,
  ].filter(Boolean).join(' · ')
  els.audio.src = `/api/jobs/${job.id}/audio`
  els.seekBar.value = '0'
  els.playerTime.textContent = '00:00 / 00:00'
  setPlayLabel(false)
  els.emptyNote.hidden = job.segments.length > 0
  renderSegments(job)
  els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  const heading = els.resultCard.querySelector('h2')
  if (heading) {
    try {
      heading.focus({ preventScroll: true })
    } catch {
      heading.focus()
    }
  }
}

function renderSegments(job) {
  els.segments.textContent = ''
  for (const segment of job.segments) {
    const item = document.createElement('li')
    item.className = 'segment'
    item.dataset.segmentId = String(segment.id)

    const timeButton = document.createElement('button')
    timeButton.type = 'button'
    timeButton.className = 'time-link'
    timeButton.textContent = formatClock(segment.startMs)
    timeButton.title = `${formatClock(segment.startMs)} → ${formatClock(segment.endMs)}`
    timeButton.setAttribute('aria-label', `跳转到第 ${segment.id} 段的 ${formatClock(segment.startMs)}`)
    timeButton.addEventListener('click', () => seekTo(segment.startMs))

    const text = document.createElement('p')
    text.className = 'segment-text'
    text.textContent = segment.text

    const tools = document.createElement('div')
    tools.className = 'segment-tools'

    const copyButton = document.createElement('button')
    copyButton.type = 'button'
    copyButton.className = 'btn-icon'
    copyButton.title = '复制本段'
    copyButton.setAttribute('aria-label', `复制第 ${segment.id} 段文字`)
    copyButton.textContent = '复制'
    copyButton.addEventListener('click', () => copyText(segment.text, `已复制第 ${segment.id} 段`))

    const editButton = document.createElement('button')
    editButton.type = 'button'
    editButton.className = 'btn-icon'
    editButton.title = '编辑本段'
    editButton.setAttribute('aria-label', `编辑第 ${segment.id} 段文字`)
    editButton.textContent = '编辑'
    editButton.addEventListener('click', () => beginEdit(item, segment, job))

    tools.append(copyButton, editButton)
    item.append(timeButton, text, tools)

    if (segment.revisions && segment.revisions.length) {
      const details = document.createElement('details')
      details.className = 'revisions'
      const summary = document.createElement('summary')
      summary.textContent = `已修改 ${segment.revisions.length} 次`
      details.append(summary)
      const list = document.createElement('ul')
      for (const revision of segment.revisions.slice().reverse()) {
        const row = document.createElement('li')
        const when = new Date(revision.at)
        row.textContent = `${Number.isNaN(when.getTime()) ? revision.at : when.toLocaleString()}：${revision.text}`
        list.append(row)
      }
      details.append(list)
      item.append(details)
    }

    els.segments.append(item)
  }
}

function beginEdit(item, segment, job) {
  if (item.querySelector('textarea')) return
  item.classList.add('editing')
  const area = document.createElement('textarea')
  area.value = segment.text
  area.rows = Math.max(2, Math.ceil(segment.text.length / 38))
  area.setAttribute('aria-label', `编辑第 ${segment.id} 段文字`)
  const actions = document.createElement('div')
  actions.className = 'segment-tools'
  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'btn btn-small btn-primary'
  save.textContent = '保存'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'btn btn-small btn-secondary'
  cancel.textContent = '取消'
  save.addEventListener('click', async () => {
    const text = area.value.trim()
    if (!text) {
      toast('字幕文字不能为空')
      return
    }
    if (text === segment.text) {
      renderSegments(state.job)
      return
    }
    try {
      const updated = await api(`/api/jobs/${job.id}/segments`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: { [segment.id]: text } }),
      })
      state.job = updated
      renderSegments(updated)
      toast('已保存修改')
    } catch (error) {
      toast(error.message || '保存失败')
    }
  })
  cancel.addEventListener('click', () => renderSegments(state.job))
  actions.append(save, cancel)
  item.querySelector('.segment-text').replaceWith(area)
  item.append(actions)
  area.focus()
  area.setSelectionRange(area.value.length, area.value.length)
}

function seekTo(ms) {
  els.resultCard.hidden = false
  if (!els.audio.src) {
    state.pendingSeekMs = ms
    return
  }
  try {
    els.audio.currentTime = ms / 1000
    void els.audio.play().catch(() => undefined)
    state.pendingSeekMs = null
  } catch {
    state.pendingSeekMs = ms
  }
  scrollSegmentIntoView(ms)
}

function applyPendingSeek() {
  if (state.pendingSeekMs === null) return
  try {
    els.audio.currentTime = state.pendingSeekMs / 1000
  } catch {
    // Ignore.
  }
  state.pendingSeekMs = null
}

async function togglePlay() {
  if (!els.audio.getAttribute('src')) return
  if (els.audio.paused) {
    try {
      await els.audio.play()
    } catch {
      toast('无法播放这段音频')
    }
  } else {
    els.audio.pause()
  }
}

function setPlayLabel(playing) {
  els.playToggle.textContent = playing ? '暂停' : '播放'
  els.playToggle.setAttribute('aria-label', playing ? '暂停音频' : '播放音频')
}

function updatePlayerTime() {
  const duration = Number.isFinite(els.audio.duration) ? els.audio.duration : 0
  const current = Number.isFinite(els.audio.currentTime) ? els.audio.currentTime : 0
  els.playerTime.textContent = `${formatClock(current * 1000)} / ${formatClock(duration * 1000)}`
  els.seekBar.value = duration > 0 ? String(Math.round((current / duration) * 1000)) : '0'
}

function scrollSegmentIntoView(ms) {
  const segment = state.job?.segments.find((item) => ms >= item.startMs && ms < item.endMs)
  if (!segment) return
  const node = els.segments.querySelector(`[data-segment-id="${segment.id}"]`)
  if (node) node.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

function highlightActiveSegment() {
  if (!state.job) return
  const ms = els.audio.currentTime * 1000
  const segment = state.job.segments.find((item) => ms >= item.startMs && ms < item.endMs)
  if (state.activeSegment === segment?.id) return
  state.activeSegment = segment?.id ?? null
  els.segments.querySelectorAll('.segment').forEach((node) => {
    node.classList.toggle('active', Number(node.dataset.segmentId) === state.activeSegment)
  })
}

async function copyAllText(withTimestamps) {
  if (!state.job || !state.job.segments.length) return
  const text = withTimestamps
    ? state.job.segments.map((segment) => `[${formatClock(segment.startMs)} - ${formatClock(segment.endMs)}] ${segment.text}`).join('\n')
    : state.job.segments.map((segment) => segment.text).join('\n')
  await copyText(text, withTimestamps ? '已复制带时间戳的全文' : '已复制全文')
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text)
    toast(message)
    return
  } catch {
    // Fall through to the selection based fallback.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', 'readonly')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    document.execCommand('copy')
    toast(message)
  } catch {
    toast('复制失败，请手动选择文字')
  } finally {
    area.remove()
  }
}

async function exportSrt() {
  if (!state.job) return
  try {
    const response = await fetch(`/api/jobs/${state.job.id}/srt`)
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(body.error || '无法生成 SRT')
    }
    const text = await response.text()
    const name = `${state.job.fileName.replace(/\.[^./\\]+$/, '')}.srt`
    let savedWithPicker = false
    if (window.showSaveFilePicker) {
      let handle = null
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'SRT 字幕', accept: { 'text/plain': ['.srt'] } }],
        })
      } catch (error) {
        if (error && error.name === 'AbortError') {
          toast('已取消导出')
          return
        }
        handle = null
      }
      if (handle) {
        const writable = await handle.createWritable()
        await writable.write(text)
        await writable.close()
        savedWithPicker = true
        toast(`已导出 ${name}`)
      }
    }
    if (savedWithPicker) return
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast(`已导出 ${name}`)
  } catch (error) {
    toast(error.message || '导出失败')
  }
}

function toggleGlossary() {
  els.glossaryPanel.hidden = !els.glossaryPanel.hidden
  if (!els.glossaryPanel.hidden) {
    els.glossaryPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    els.glossaryInput.focus()
  }
}

function toggleQc() {
  els.qcPanel.hidden = !els.qcPanel.hidden
  if (!els.qcPanel.hidden) els.qcPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function parseGlossary() {
  const lines = els.glossaryInput.value.split(/\r?\n/)
  const pairs = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^(.+?)\s*(?:=>|->|→|=)\s*(.+)$/.exec(trimmed)
    if (!match) continue
    const from = match[1].trim()
    const to = match[2].trim()
    if (!from || !to || from === to) continue
    pairs.push({ from, to })
    if (pairs.length >= 50) break
  }
  return pairs
}

function previewGlossary() {
  const pairs = parseGlossary()
  state.glossaryPairs = pairs
  els.glossaryPreviewList.textContent = ''
  if (!pairs.length) {
    els.glossaryPreviewList.textContent = '没有可用的术语行，请按「原词=替换词」填写。'
    els.glossaryApply.disabled = true
    return
  }
  let total = 0
  for (const pair of pairs) {
    let count = 0
    for (const segment of state.job?.segments ?? []) {
      count += countOccurrences(segment.text, pair.from)
    }
    total += count
    const row = document.createElement('div')
    row.className = 'panel-row'
    row.textContent = `${pair.from} → ${pair.to}：${count} 处`
    els.glossaryPreviewList.append(row)
  }
  const summary = document.createElement('p')
  summary.className = 'panel-hint'
  summary.textContent = `共找到 ${total} 处可替换内容。`
  els.glossaryPreviewList.prepend(summary)
  els.glossaryApply.disabled = total === 0
}

async function applyGlossary() {
  if (!state.job || !state.glossaryPairs.length) return
  const texts = {}
  for (const segment of state.job.segments) {
    let next = segment.text
    for (const pair of state.glossaryPairs) next = next.split(pair.from).join(pair.to)
    if (next !== segment.text) texts[segment.id] = next
  }
  if (!Object.keys(texts).length) {
    toast('没有需要替换的内容')
    return
  }
  els.glossaryApply.disabled = true
  try {
    const updated = await api(`/api/jobs/${state.job.id}/segments`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts }),
    })
    state.job = updated
    renderSegments(updated)
    previewGlossary()
    toast('术语表已应用')
  } catch (error) {
    toast(error.message || '应用术语表失败')
  } finally {
    els.glossaryApply.disabled = false
  }
}

function countOccurrences(text, needle) {
  if (!needle) return 0
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

function runQc() {
  const segments = state.job?.segments ?? []
  const maxDuration = Number(els.qcMaxDuration.value) || 8
  const minGap = Number(els.qcMinGap.value) || 0
  const maxCps = Number(els.qcMaxCps.value) || 9
  saveQcSettings(maxDuration, minGap, maxCps)
  els.qcResults.textContent = ''
  if (!segments.length) {
    els.qcResults.textContent = '还没有可检查的字幕。'
    return
  }
  const issues = []
  segments.forEach((segment, index) => {
    const duration = Math.max(0.001, (segment.endMs - segment.startMs) / 1000)
    if (duration > maxDuration) {
      issues.push({
        ms: segment.startMs,
        text: `第 ${segment.id} 段时长 ${duration.toFixed(1)} 秒，超过 ${maxDuration} 秒`,
      })
    }
    const characters = segment.text.replace(/\s/g, '').length
    const cps = characters / duration
    if (cps > maxCps) {
      issues.push({
        ms: segment.startMs,
        text: `第 ${segment.id} 段阅读速度 ${cps.toFixed(1)} 字/秒，超过 ${maxCps} 字/秒`,
      })
    }
    const next = segments[index + 1]
    if (next) {
      const gap = next.startMs - segment.endMs
      if (gap < minGap) {
        issues.push({
          ms: segment.startMs,
          text:
            gap < 0
              ? `第 ${segment.id} 段与第 ${next.id} 段时间重叠 ${Math.abs(gap)} 毫秒`
              : `第 ${segment.id} 段与第 ${next.id} 段间隔 ${gap} 毫秒，小于 ${minGap} 毫秒`,
        })
      }
    }
  })
  if (!issues.length) {
    const ok = document.createElement('p')
    ok.className = 'panel-row ok'
    ok.textContent = '检查通过：没有重叠、超长或阅读速度过快的问题。'
    els.qcResults.append(ok)
    return
  }
  for (const issue of issues) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'panel-row issue'
    row.textContent = issue.text
    row.addEventListener('click', () => seekTo(issue.ms))
    els.qcResults.append(row)
  }
}

async function loadHistory(query) {
  try {
    const data = await api(`/api/history${query ? `?q=${encodeURIComponent(query)}` : ''}`)
    els.historyList.textContent = ''
    const items = data.items || []
    els.historyEmpty.hidden = items.length > 0
    els.historyEmpty.textContent = query ? '没有匹配的历史转写。' : '还没有历史记录。'
    for (const item of items) {
      const li = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'history-item'
      button.setAttribute('aria-label', `打开历史转写 ${item.fileName}`)

      const title = document.createElement('strong')
      title.textContent = item.fileName
      const meta = document.createElement('span')
      meta.className = 'history-meta'
      meta.textContent = [
        item.language === 'zh' ? '中文' : 'English',
        new Date(item.createdAt).toLocaleString(),
        `${item.segmentCount} 段`,
      ].join(' · ')
      const preview = document.createElement('span')
      preview.className = 'history-preview'
      preview.textContent = item.textPreview || '（无文字）'
      button.append(title, meta, preview)
      button.addEventListener('click', () => openHistory(item.id))
      li.append(button)
      els.historyList.append(li)
    }
  } catch {
    els.historyEmpty.hidden = false
    els.historyEmpty.textContent = '无法读取历史记录。'
  }
}

async function openHistory(id) {
  try {
    const job = await api(`/api/jobs/${id}`)
    if (job.status !== 'completed') {
      toast('这条记录还没有完成。')
      return
    }
    state.job = job
    els.progressCard.hidden = true
    els.glossaryPanel.hidden = true
    els.qcPanel.hidden = true
    renderResult(job)
  } catch (error) {
    toast(error.message || '无法打开这条记录')
  }
}

function restoreSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('whispercpp.qc') || '{}')
    if (saved.maxDuration) els.qcMaxDuration.value = saved.maxDuration
    if (saved.minGap !== undefined) els.qcMinGap.value = saved.minGap
    if (saved.maxCps) els.qcMaxCps.value = saved.maxCps
    const glossary = localStorage.getItem('whispercpp.glossary')
    if (glossary) els.glossaryInput.value = glossary
  } catch {
    // Settings are optional.
  }
  els.glossaryInput.addEventListener('input', () => {
    try {
      localStorage.setItem('whispercpp.glossary', els.glossaryInput.value)
    } catch {
      // Ignore.
    }
  })
}

function saveQcSettings(maxDuration, minGap, maxCps) {
  try {
    localStorage.setItem('whispercpp.qc', JSON.stringify({ maxDuration, minGap, maxCps }))
  } catch {
    // Ignore.
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, options)
  const type = response.headers.get('content-type') || ''
  const payload = type.includes('application/json') ? await response.json() : await response.text()
  if (!response.ok) {
    const message = payload && typeof payload === 'object' ? payload.error : payload
    throw new Error(message || `请求失败（${response.status}）`)
  }
  return payload
}

function toast(message) {
  els.toast.textContent = message
  els.toast.hidden = false
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => {
    els.toast.hidden = true
  }, 2600)
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatClock(ms) {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

function shortId(id) {
  return id ? `${id.slice(0, 8)}…` : ''
}
