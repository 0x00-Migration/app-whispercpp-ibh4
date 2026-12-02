import {
  QC_SAMPLE_SRT,
  applyGlossaryToText,
  countTermOccurrences,
  findQcIssues,
  parseGlossaryText,
  parseSrt,
} from './text.js'

const $ = (selector) => document.querySelector(selector)

const state = {
  file: null,
  importedAudio: null,
  job: null,
  pollTimer: null,
  pollFailures: 0,
  historyQuery: '',
  pendingSeekMs: null,
  glossaryPairs: [],
  activeSegment: null,
  engineReady: false,
  auditionEndMs: null,
  retaskPoll: null,
  activeRetask: null,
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
  audioPath: $('#audio-path'),
  importPath: $('#import-path'),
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
  qcSrtInput: $('#qc-srt-input'),
  qcSrtRun: $('#qc-srt-run'),
  qcSrtSample: $('#qc-srt-sample'),
  qcSrtResults: $('#qc-srt-results'),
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
  els.importPath.addEventListener('click', importByPath)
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
  els.qcSrtSample.addEventListener('click', loadQcSample)
  els.qcSrtRun.addEventListener('click', runSrtQc)
  els.audio.addEventListener('timeupdate', () => {
    if (state.auditionEndMs !== null && els.audio.currentTime * 1000 >= state.auditionEndMs) {
      els.audio.pause()
      state.auditionEndMs = null
    }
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
    state.auditionEndMs = null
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
  state.importedAudio = null
  els.fileName.textContent = file.name
  els.fileSize.textContent = formatBytes(file.size)
  els.fileChip.hidden = false
  updateStartState()
}

function clearFile() {
  state.file = null
  state.importedAudio = null
  els.fileInput.value = ''
  els.audioPath.value = ''
  els.fileChip.hidden = true
  updateStartState()
}

// 总管 AI 通过路径导入：Dopame OS 的原生文件选择框不在语义树里，按名称操作不到。
async function importByPath() {
  const path = els.audioPath.value.trim()
  if (!path) {
    toast('请输入音频文件的绝对路径')
    return
  }
  els.importPath.disabled = true
  els.importPath.textContent = '正在导入'
  try {
    const imported = await api('/api/actions/import_audio_path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    })
    if (!imported.audioId) throw new Error('导入音频失败。')
    state.file = null
    state.importedAudio = imported
    els.fileInput.value = ''
    els.fileName.textContent = imported.fileName || path.split(/[\\/]/).pop() || path
    els.fileSize.textContent = imported.size ? formatBytes(imported.size) : ''
    els.fileChip.hidden = false
    updateStartState()
    toast(`已导入 ${els.fileName.textContent}`)
  } catch (error) {
    toast(error.message || '无法导入这个路径')
  } finally {
    els.importPath.disabled = false
    els.importPath.textContent = '按路径导入'
  }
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
  const hasAudio = Boolean(state.file || state.importedAudio)
  els.startButton.disabled = !hasAudio || Boolean(busy) || !ready
  if (!ready) els.startButton.textContent = '引擎不可用'
  else if (!busy) els.startButton.textContent = '开始转写'
}

function selectedLanguage() {
  const checked = document.querySelector('input[name="language"]:checked')
  return checked ? checked.value : 'zh'
}

async function startTranscription() {
  if (!state.file && !state.importedAudio) {
    toast('请先选择音频文件')
    return
  }
  if (state.activeRetask) closeRetaskPanel(state.activeRetask, true)
  els.startButton.disabled = true
  els.startButton.textContent = '正在开始'
  state.job = null
  els.jobError.hidden = true
  try {
    let audioId
    if (state.file) {
      const form = new FormData()
      form.append('file', state.file, state.file.name)
      const imported = await api('/api/actions/import_audio', { method: 'POST', body: form })
      if (!imported.audioId) throw new Error('导入音频失败。')
      audioId = imported.audioId
    } else {
      audioId = state.importedAudio.audioId
    }
    const job = await api('/api/actions/start_transcription', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioId, language: selectedLanguage() }),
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
  stopRetaskPolling()
  state.activeRetask = null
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

    const auditionButton = document.createElement('button')
    auditionButton.type = 'button'
    auditionButton.className = 'btn-icon'
    auditionButton.title = '试听本段'
    auditionButton.setAttribute('aria-label', `试听第 ${segment.id} 段`)
    auditionButton.textContent = '试听'
    auditionButton.addEventListener('click', () => auditionSegment(segment))

    const retaskButton = document.createElement('button')
    retaskButton.type = 'button'
    retaskButton.className = 'btn-icon'
    retaskButton.title = '只重新识别这一句'
    retaskButton.setAttribute('aria-label', `重新识别第 ${segment.id} 段`)
    retaskButton.textContent = '重转'
    retaskButton.addEventListener('click', () => openRetaskPanel(item, segment, job))

    tools.append(copyButton, editButton, auditionButton, retaskButton)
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
      const undo = document.createElement('button')
      undo.type = 'button'
      undo.className = 'btn btn-small btn-secondary'
      undo.textContent = '撤销最近修改'
      undo.setAttribute('aria-label', `撤销第 ${segment.id} 段最近修改`)
      undo.addEventListener('click', () => undoSegment(job, segment))
      details.append(list, undo)
      item.append(details)
    }

    els.segments.append(item)
  }
}

function beginEdit(item, segment, job) {
  if (item.querySelector('.segment-editor')) return
  const textNode = item.querySelector('.segment-text')
  if (!textNode) return
  const tools = item.querySelector('.segment-tools')
  if (tools) tools.hidden = true
  item.classList.add('editing')
  textNode.hidden = true
  const area = document.createElement('textarea')
  area.className = 'segment-editor'
  area.value = segment.text
  area.rows = Math.max(2, Math.ceil(segment.text.length / 38))
  area.setAttribute('aria-label', `编辑第 ${segment.id} 段文字`)
  const actions = document.createElement('div')
  actions.className = 'segment-editor-actions'
  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'btn btn-small btn-primary'
  save.textContent = '保存'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'btn btn-small btn-secondary'
  cancel.textContent = '取消'

  const finish = () => {
    area.remove()
    actions.remove()
    textNode.hidden = false
    if (tools) tools.hidden = false
    item.classList.remove('editing')
  }

  save.addEventListener('click', async () => {
    const text = area.value.trim()
    if (!text) {
      toast('字幕文字不能为空')
      return
    }
    if (text === segment.text) {
      finish()
      return
    }
    try {
      const updated = await api(`/api/jobs/${job.id}/segments`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: { [segment.id]: text } }),
      })
      state.job = updated
      if (state.activeRetask && state.activeRetask.segmentId === segment.id) {
        textNode.textContent = text
        finish()
        state.activeRetask.manualEdit = true
        state.activeRetask.onManualEdit?.(text)
        toast('已保存修改；重转结果返回后会再次对比')
      } else {
        renderSegments(updated)
        toast('已保存修改')
      }
    } catch (error) {
      toast(error.message || '保存失败')
    }
  })
  cancel.addEventListener('click', finish)
  actions.append(save, cancel)
  textNode.after(area)
  area.after(actions)
  area.focus()
  area.setSelectionRange(area.value.length, area.value.length)
}

function seekTo(ms) {
  state.auditionEndMs = null
  els.resultCard.hidden = false
  if (!els.audio.getAttribute('src')) {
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

function auditionSegment(segment) {
  state.auditionEndMs = segment.endMs
  if (!els.audio.getAttribute('src')) {
    state.pendingSeekMs = segment.startMs
    return
  }
  try {
    els.audio.currentTime = segment.startMs / 1000
    void els.audio.play().catch(() => toast('无法播放这一段音频'))
  } catch {
    state.pendingSeekMs = segment.startMs
  }
}

function stopRetaskPolling() {
  if (state.retaskPoll) {
    clearInterval(state.retaskPoll)
    state.retaskPoll = null
  }
}

function focusSegmentAction(segmentId, prefix) {
  setTimeout(() => {
    const label = `${prefix}第 ${segmentId} 段`
    for (const button of document.querySelectorAll('button')) {
      if (button.getAttribute('aria-label') === label) {
        button.focus()
        return
      }
    }
  }, 0)
}

function setRetaskStatus(ctx, message, isError = false) {
  ctx.status.textContent = message
  ctx.status.classList.toggle('error', isError)
}

function openRetaskPanel(item, segment, job) {
  if (state.activeRetask) closeRetaskPanel(state.activeRetask, true)
  const panel = document.createElement('div')
  panel.className = 'retask-panel'
  panel.setAttribute('role', 'group')
  panel.setAttribute('aria-label', `局部重新识别第 ${segment.id} 段`)

  const range = document.createElement('div')
  range.className = 'retask-range'
  const startLabel = document.createElement('label')
  startLabel.textContent = '起点（秒）'
  const startInput = document.createElement('input')
  startInput.type = 'text'
  startInput.inputMode = 'decimal'
  startInput.id = `retask-start-${segment.id}`
  startInput.autocomplete = 'off'
  startInput.value = (segment.startMs / 1000).toFixed(1)
  startLabel.append(startInput)
  const endLabel = document.createElement('label')
  endLabel.textContent = '终点（秒）'
  const endInput = document.createElement('input')
  endInput.type = 'text'
  endInput.inputMode = 'decimal'
  endInput.id = `retask-end-${segment.id}`
  endInput.autocomplete = 'off'
  endInput.value = (segment.endMs / 1000).toFixed(1)
  endLabel.append(endInput)
  startInput.setAttribute('aria-label', `第 ${segment.id} 段重转起点（秒）`)
  endInput.setAttribute('aria-label', `第 ${segment.id} 段重转终点（秒）`)

  const startButton = document.createElement('button')
  startButton.type = 'button'
  startButton.className = 'btn btn-small btn-primary'
  startButton.textContent = '开始重新识别'
  startButton.setAttribute('aria-label', `开始重新识别第 ${segment.id} 段`)
  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'btn btn-small btn-secondary'
  closeButton.textContent = '关闭'
  closeButton.setAttribute('aria-label', `关闭第 ${segment.id} 段重转面板`)
  range.append(startLabel, endLabel, startButton, closeButton)

  const status = document.createElement('p')
  status.className = 'retask-status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.textContent = `默认使用本段 ${formatClock(segment.startMs)}–${formatClock(segment.endMs)}；可微调范围后只重转这一句。`

  const compare = document.createElement('div')
  compare.className = 'retask-compare'
  compare.hidden = true
  const originalColumn = document.createElement('div')
  const originalTitle = document.createElement('h4')
  originalTitle.textContent = '原句'
  const originalText = document.createElement('p')
  originalText.className = 'retask-original'
  originalText.textContent = segment.text
  originalColumn.append(originalTitle, originalText)
  const candidateColumn = document.createElement('div')
  const candidateTitle = document.createElement('h4')
  candidateTitle.textContent = '候选'
  const candidateText = document.createElement('p')
  candidateText.className = 'retask-candidate'
  candidateText.textContent = '等待候选文字…'
  candidateColumn.append(candidateTitle, candidateText)
  compare.append(originalColumn, candidateColumn)

  const actions = document.createElement('div')
  actions.className = 'retask-actions'
  actions.hidden = true
  const adoptButton = document.createElement('button')
  adoptButton.type = 'button'
  adoptButton.className = 'btn btn-small btn-primary'
  adoptButton.textContent = '采纳候选'
  adoptButton.setAttribute('aria-label', `采纳第 ${segment.id} 段候选`)
  const discardButton = document.createElement('button')
  discardButton.type = 'button'
  discardButton.className = 'btn btn-small btn-secondary'
  discardButton.textContent = '放弃候选'
  discardButton.setAttribute('aria-label', `放弃第 ${segment.id} 段候选`)
  actions.append(adoptButton, discardButton)

  panel.append(range, status, compare, actions)
  item.append(panel)

  const ctx = {
    id: null,
    segmentId: segment.id,
    panel,
    status,
    compare,
    originalText,
    candidateText,
    actions,
    adoptButton,
    startButton,
    startInput,
    endInput,
    closeButton,
    displayedOriginal: segment.text,
    retask: null,
    manualEdit: false,
    onManualEdit(text) {
      ctx.manualEdit = true
      if (!ctx.retask || ctx.retask.status === 'running') {
        setRetaskStatus(ctx, `原句已在重转期间被手工修改为「${text}」。候选返回后会再次对比，不会自动覆盖。`)
      }
    },
  }
  state.activeRetask = ctx

  startButton.addEventListener('click', () => beginRetask(ctx, job, segment))
  closeButton.addEventListener('click', () => closeRetaskPanel(ctx, true))
  adoptButton.addEventListener('click', () => adoptRetask(ctx))
  discardButton.addEventListener('click', () => closeRetaskPanel(ctx, true))
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  startInput.focus()
}

async function beginRetask(ctx, job, segment) {
  const startSec = Number(ctx.startInput.value)
  const endSec = Number(ctx.endInput.value)
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
    setRetaskStatus(ctx, '请填写有效的起止时间，终点必须晚于起点。', true)
    return
  }
  ctx.startButton.disabled = true
  ctx.startInput.disabled = true
  ctx.endInput.disabled = true
  ctx.compare.hidden = true
  ctx.actions.hidden = true
  ctx.closeButton.textContent = '取消重转'
  ctx.closeButton.setAttribute('aria-label', `取消第 ${segment.id} 段重转`)
  setRetaskStatus(ctx, `正在截取 ${(endSec - startSec).toFixed(1)} 秒音频并调用本地模型…`)
  try {
    const retask = await api(`/api/jobs/${job.id}/segments/${segment.id}/retranscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startMs: Math.round(startSec * 1000), endMs: Math.round(endSec * 1000) }),
    })
    ctx.id = retask.id
    applyRetask(ctx, retask)
    stopRetaskPolling()
    state.retaskPoll = setInterval(() => pollRetask(ctx), 400)
  } catch (error) {
    ctx.startButton.disabled = false
    ctx.startInput.disabled = false
    ctx.endInput.disabled = false
    setRetaskStatus(ctx, error.message || '无法开始局部重转', true)
  }
}

async function pollRetask(ctx) {
  if (!ctx.id) return
  try {
    const retask = await api(`/api/retasks/${ctx.id}`)
    applyRetask(ctx, retask)
    if (retask.status !== 'running') {
      stopRetaskPolling()
      ctx.startButton.disabled = false
      ctx.startInput.disabled = false
      ctx.endInput.disabled = false
    }
  } catch (error) {
    stopRetaskPolling()
    ctx.startButton.disabled = false
    ctx.startInput.disabled = false
    ctx.endInput.disabled = false
    setRetaskStatus(ctx, `无法获取单句重转状态：${error.message || '请重试'}`, true)
  }
}

function applyRetask(ctx, retask) {
  ctx.retask = retask
  const running = retask.status === 'running'
  ctx.closeButton.textContent = running ? '取消重转' : '关闭'
  ctx.closeButton.setAttribute('aria-label', running ? `取消第 ${ctx.segmentId} 段重转` : `关闭第 ${ctx.segmentId} 段重转面板`)
  const inputSeconds = retask.inputDurationMs !== null ? (retask.inputDurationMs / 1000).toFixed(2) : null
  const processing = retask.processingMs !== null ? `${retask.processingMs} 毫秒` : null
  if (retask.status === 'running') {
    setRetaskStatus(
      ctx,
      `正在识别第 ${ctx.segmentId} 段（请求 ${((retask.inputEndMs - retask.inputStartMs) / 1000).toFixed(1)} 秒）…`,
    )
    return
  }
  if (retask.status === 'failed') {
    ctx.compare.hidden = true
    ctx.actions.hidden = true
    ctx.startButton.disabled = false
    setRetaskStatus(ctx, retask.error || '单句重转失败，请调整范围后重试。', true)
    return
  }
  if (retask.status === 'canceled') {
    ctx.compare.hidden = true
    ctx.actions.hidden = true
    ctx.startButton.disabled = false
    setRetaskStatus(ctx, '已取消这次单句重转。')
    return
  }
  if (retask.status === 'completed' || retask.status === 'adopted') {
    ctx.compare.hidden = false
    ctx.originalText.textContent = ctx.displayedOriginal
    ctx.candidateText.textContent = retask.candidate || '（空）'
    const durationText =
      inputSeconds !== null
        ? `实际输入 ${inputSeconds} 秒 / 整段 ${((state.job?.durationMs ?? 0) / 1000).toFixed(1)} 秒`
        : '输入时长未知'
    const timing = [durationText, processing ? `推理 ${processing}` : null].filter(Boolean).join(' · ')
    const conflict =
      retask.currentText !== null && retask.currentText !== retask.originalText
        ? '原句已被手工修改，已保留修改；首次采纳会再次确认。'
        : ''
    if (retask.status === 'adopted') {
      setRetaskStatus(ctx, `已采纳。${timing}`)
      ctx.actions.hidden = true
      return
    }
    if (retask.candidateSame) {
      ctx.actions.hidden = true
      setRetaskStatus(ctx, `候选与原句相同，无需修改。${timing}`)
      return
    }
    ctx.actions.hidden = false
    ctx.adoptButton.disabled = !retask.candidate
    setRetaskStatus(
      ctx,
      [conflict || '候选已生成，可以并排对比；点击采纳才会写入修订历史。', timing, retask.adjusted ? '范围已扩展到最短 0.4 秒。' : '']
        .filter(Boolean)
        .join(' '),
    )
  }
}

async function adoptRetask(ctx) {
  if (!ctx.id) return
  ctx.adoptButton.disabled = true
  try {
    const result = await api(`/api/retasks/${ctx.id}/adopt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedText: ctx.displayedOriginal }),
    })
    state.job = result.job
    stopRetaskPolling()
    renderSegments(result.job)
    toast(result.message)
    focusSegmentAction(ctx.segmentId, '重新识别')
  } catch (error) {
    const payload = error.payload
    if (payload && typeof payload.currentText === 'string' && typeof payload.candidate === 'string') {
      ctx.displayedOriginal = payload.currentText
      ctx.originalText.textContent = payload.currentText
      ctx.candidateText.textContent = payload.candidate
      ctx.compare.hidden = false
      ctx.actions.hidden = false
      setRetaskStatus(ctx, '原句已被修改，已保留手工修改。请对比后再次点击采纳。')
      toast('检测到手工修改，未覆盖原句')
    } else {
      setRetaskStatus(ctx, error.message || '采纳失败', true)
    }
    ctx.adoptButton.disabled = false
  }
}

function closeRetaskPanel(ctx, cancelRunning) {
  if (!ctx) return
  if (cancelRunning && ctx.retask && ctx.retask.status === 'running' && ctx.id) {
    setRetaskStatus(ctx, '正在取消单句重转…')
    ctx.closeButton.disabled = true
    void api(`/api/retasks/${ctx.id}/cancel`, { method: 'POST' })
      .then((retask) => {
        applyRetask(ctx, retask)
        ctx.closeButton.disabled = false
        stopRetaskPolling()
      })
      .catch((error) => {
        ctx.closeButton.disabled = false
        setRetaskStatus(ctx, error.message || '取消失败', true)
      })
    return
  }
  if (state.activeRetask === ctx) {
    stopRetaskPolling()
    state.activeRetask = null
  }
  ctx.panel.remove()
}

async function undoSegment(job, segment) {
  try {
    const updated = await api(`/api/jobs/${job.id}/segments/${segment.id}/undo`, { method: 'POST' })
    state.job = updated
    renderSegments(updated)
    toast('已撤销这一段的最近一次修改')
    focusSegmentAction(segment.id, '重新识别')
  } catch (error) {
    toast(error.message || '撤销失败')
  }
}

function applyPendingSeek() {
  if (state.pendingSeekMs === null) return
  try {
    els.audio.currentTime = state.pendingSeekMs / 1000
  } catch {
    // Ignore.
  }
  state.pendingSeekMs = null
  if (state.auditionEndMs !== null) void els.audio.play().catch(() => undefined)
}

async function togglePlay() {
  state.auditionEndMs = null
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
    // 由本地后端直接落盘：Dopame OS 窗口既不处理浏览器下载，也不便操作原生保存框。
    // 默认写到 ~/Downloads/<音频名>.srt，toast 会显示完整路径。
    const saved = await api('/api/actions/export_srt_path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: state.job.id }),
    })
    toast(`已导出到 ${saved.path}`)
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

function previewGlossary() {
  const pairs = parseGlossaryText(els.glossaryInput.value)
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
      count += countTermOccurrences(segment.text, pair.from)
    }
    total += count
    const row = document.createElement('div')
    row.className = 'panel-row'
    row.textContent = `${pair.from} → ${pair.to}：${count} 处`
    els.glossaryPreviewList.append(row)
  }
  const summary = document.createElement('p')
  summary.className = 'panel-hint'
  summary.textContent = `共找到 ${total} 处可替换内容。英文与型号按整词边界匹配，不会替换更长的相似型号。`
  els.glossaryPreviewList.prepend(summary)
  els.glossaryApply.disabled = total === 0
}

async function applyGlossary() {
  if (!state.job || !state.glossaryPairs.length) return
  const texts = {}
  for (const segment of state.job.segments) {
    const next = applyGlossaryToText(segment.text, state.glossaryPairs)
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

function readQcSettings() {
  const maxDuration = Number(els.qcMaxDuration.value) || 8
  const minGap = Number(els.qcMinGap.value) || 0
  const maxCps = Number(els.qcMaxCps.value) || 9
  saveQcSettings(maxDuration, minGap, maxCps)
  return { maxDuration, minGap, maxCps }
}

function renderQcIssues(container, issues, seekable) {
  container.textContent = ''
  if (!issues.length) {
    const ok = document.createElement('p')
    ok.className = 'panel-row ok'
    ok.textContent = '检查通过：没有重叠、超长或阅读速度过快的问题。'
    container.append(ok)
    return
  }
  for (const issue of issues) {
    const row = document.createElement(seekable ? 'button' : 'div')
    if (seekable) row.type = 'button'
    row.className = `panel-row issue ${issue.kind === 'overlap' ? 'overlap' : ''}`
    row.textContent = issue.text
    if (seekable) row.addEventListener('click', () => seekTo(issue.ms))
    container.append(row)
  }
}

function runQc() {
  const segments = state.job?.segments ?? []
  const settings = readQcSettings()
  if (!segments.length) {
    els.qcResults.textContent = '还没有可检查的字幕。'
    return
  }
  const issues = findQcIssues(segments, settings)
  renderQcIssues(els.qcResults, issues, true)
}

function loadQcSample() {
  els.qcSrtInput.value = QC_SAMPLE_SRT
  els.qcSrtResults.textContent = '已载入含已知重叠的示例，点「检查这段 SRT」查看结果。'
}

function runSrtQc() {
  const settings = readQcSettings()
  try {
    const cues = parseSrt(els.qcSrtInput.value)
    const issues = findQcIssues(cues, settings, '条')
    renderQcIssues(els.qcSrtResults, issues, false)
  } catch (error) {
    els.qcSrtResults.textContent = error.message || 'SRT 解析失败。'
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
      const metaBits = [
        item.language === 'zh' ? '中文' : 'English',
        new Date(item.createdAt).toLocaleString(),
        `${item.segmentCount} 段`,
      ]
      if (typeof item.matchMs === 'number') metaBits.push(`匹配 ${formatClock(item.matchMs)}`)
      meta.textContent = metaBits.join(' · ')
      const preview = document.createElement('span')
      preview.className = 'history-preview'
      preview.textContent = item.textPreview || '（无文字）'
      button.append(title, meta, preview)
      button.addEventListener('click', () => openHistory(item.id, item.matchMs))
      li.append(button)
      els.historyList.append(li)
    }
  } catch {
    els.historyEmpty.hidden = false
    els.historyEmpty.textContent = '无法读取历史记录。'
  }
}

async function openHistory(id, matchMs = null) {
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
    if (typeof matchMs === 'number') setTimeout(() => seekTo(matchMs), 60)
  } catch (error) {
    toast(error.message || '无法打开这条记录')
  }
}

function restoreSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('whispercpp.qc') || '{}')
    els.qcMaxDuration.value = String(saved.maxDuration ?? 8)
    els.qcMinGap.value = String(saved.minGap ?? 40)
    els.qcMaxCps.value = String(saved.maxCps ?? 9)
    const glossary = localStorage.getItem('whispercpp.glossary')
    if (glossary) els.glossaryInput.value = glossary
  } catch {
    els.qcMaxDuration.value = '8'
    els.qcMinGap.value = '40'
    els.qcMaxCps.value = '9'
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
    const error = new Error(message || `请求失败（${response.status}）`)
    error.payload = payload
    throw error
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
