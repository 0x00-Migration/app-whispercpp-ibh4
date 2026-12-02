import { spawn, type ChildProcess } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, stat, writeFile, chmod, rm } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import { basename, join, relative, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Segment } from './srt.ts'
import { toSimplified } from './t2s.ts'

export type Language = 'zh' | 'en'
export type JobStatus = 'queued' | 'converting' | 'transcribing' | 'completed' | 'failed' | 'canceled'
export type RetaskStatus = 'running' | 'completed' | 'failed' | 'canceled' | 'adopted'

export interface JobEvent {
  at: string
  type: string
  detail?: string
}

export interface JobView {
  id: string
  fileName: string
  language: Language
  status: JobStatus
  progress: number | null
  segments: Segment[]
  error: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  processingMs: number | null
  audioId: string
  events: JobEvent[]
}

export interface RetaskView {
  id: string
  jobId: string
  segmentId: number
  status: RetaskStatus
  inputStartMs: number
  inputEndMs: number
  inputDurationMs: number | null
  adjusted: boolean
  candidate: string | null
  error: string | null
  startedAt: string
  finishedAt: string | null
  processingMs: number | null
  originalText: string
  currentText: string | null
  candidateSame: boolean
}

interface Job extends JobView {
  audioPath: string
  wavPath: string
  jsonBase: string
  canceled: boolean
  child: ChildProcess | null
  logTail: string[]
}

interface Retask {
  id: string
  jobId: string
  segmentId: number
  status: RetaskStatus
  inputStartMs: number
  inputEndMs: number
  inputDurationMs: number | null
  adjusted: boolean
  candidate: string | null
  error: string | null
  startedAt: string
  finishedAt: string | null
  processingMs: number | null
  originalText: string
  dir: string
  wavPath: string
  jsonBase: string
  canceled: boolean
  child: ChildProcess | null
  logTail: string[]
}

interface EnginePaths {
  whisper: string
  ffmpeg: string
  model: string
}

export interface EngineInfo {
  whisperCli: boolean
  ffmpeg: boolean
  model: boolean
  modelBytes: number
  decode: DecodeSettings
}

export interface DecodeSettings {
  threads: number
  beamSize: number
  bestOf: number
  noFallback: boolean
  maxContext: number
  carryPrompt: boolean
}

interface DecodeSettingsInternal extends DecodeSettings {
  source: 'env' | 'default'
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const MAX_TEXT_LENGTH = 5000
const MAX_EVENTS = 200
const JOB_TIMEOUT_MS = 10 * 60 * 1000
const RETASK_TIMEOUT_MS = 2 * 60 * 1000
const MIN_RETASK_MS = 400
const MAX_RETASK_MS = 120_000
const DEFAULT_ZH_PROMPT = '以下是普通话的句子。'

function zhPrompt(): string {
  return process.env.WHISPER_ZH_PROMPT ?? DEFAULT_ZH_PROMPT
}

function sanitizeFileName(name: string): string {
  const base = basename(name).replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/:*?"<>|]/g, '_').trim()
  return (base || 'audio').slice(0, 120)
}

function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name)
  return match ? `.${match[1].toLowerCase()}` : '.bin'
}

function parseTimestamp(value: string): number {
  const match = /^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/.exec(value.trim())
  if (!match) return 0
  return Number(match[1]) * 3_600_000 + Number(match[2]) * 60_000 + Number(match[3]) * 1000 + Number(match[4])
}

function now(): string {
  return new Date().toISOString()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function numeric(value: unknown, fallback: number, name: string): number {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new HttpError(400, `${name} 必须是数字。`)
  return Math.round(parsed)
}

async function wavDurationMs(path: string): Promise<number> {
  const data = await readFile(path)
  if (data.length < 44) return 0
  let offset = 12
  let sampleRate = 0
  let channels = 0
  let bits = 0
  let dataSize = 0
  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4)
    const size = data.readUInt32LE(offset + 4)
    if (id === 'fmt ' && offset + 24 <= data.length) {
      channels = data.readUInt16LE(offset + 10)
      sampleRate = data.readUInt32LE(offset + 12)
      bits = data.readUInt16LE(offset + 22)
    } else if (id === 'data') {
      dataSize = Math.min(size, data.length - offset - 8)
      break
    }
    offset += 8 + size + (size % 2)
  }
  const bytesPerSecond = sampleRate * channels * (bits / 8)
  return bytesPerSecond > 0 ? Math.round((dataSize / bytesPerSecond) * 1000) : 0
}

export class JobManager {
  readonly dataDir: string
  readonly assetsDir: string
  private engine: EnginePaths
  private jobs = new Map<string, Job>()
  private audios = new Map<string, { path: string; fileName: string }>()
  private retasks = new Map<string, Retask>()
  private queue: string[] = []
  private active = 0
  private retaskActive = 0
  private toolsReady = false

  constructor(assetsDir: string, dataDir: string) {
    this.assetsDir = assetsDir
    this.dataDir = dataDir
    this.engine = {
      whisper: join(assetsDir, 'bin', 'whisper-cli'),
      ffmpeg: join(assetsDir, 'bin', 'ffmpeg'),
      model: join(assetsDir, 'models', 'ggml-base.bin'),
    }
  }

  async init(): Promise<void> {
    await mkdir(join(this.dataDir, 'jobs'), { recursive: true })
    await mkdir(join(this.dataDir, 'audio'), { recursive: true })
    await mkdir(join(this.dataDir, 'bin'), { recursive: true })
    await this.ensureTools()
  }

  private async ensureTools(): Promise<void> {
    for (const name of ['whisper-cli', 'ffmpeg'] as const) {
      const source = join(this.assetsDir, 'bin', name)
      if (!existsSync(source)) continue
      const target = join(this.dataDir, 'bin', name)
      try {
        const sourceStat = await stat(source)
        const targetStat = existsSync(target) ? await stat(target) : null
        if (!targetStat || targetStat.size !== sourceStat.size) {
          await copyFile(source, target)
          await chmod(target, 0o755)
        }
      } catch {
        // If the copy fails the original path is still tried when a job runs.
      }
    }
    this.toolsReady = true
  }

  private decodeSettings(): DecodeSettingsInternal {
    const defaultThreads = Math.max(2, Math.min(8, cpus().length))
    const hasEnv = Boolean(
      process.env.WHISPER_THREADS ||
        process.env.WHISPER_BEAM_SIZE ||
        process.env.WHISPER_BEST_OF ||
        process.env.WHISPER_NO_FALLBACK ||
        process.env.WHISPER_MAX_CONTEXT ||
        process.env.WHISPER_CARRY_PROMPT,
    )
    return {
      threads: envInt('WHISPER_THREADS', defaultThreads, 1, 64),
      beamSize: envInt('WHISPER_BEAM_SIZE', 5, 1, 16),
      bestOf: envInt('WHISPER_BEST_OF', 5, 1, 16),
      noFallback: process.env.WHISPER_NO_FALLBACK === '1',
      maxContext: envInt('WHISPER_MAX_CONTEXT', 0, -1, 4096),
      carryPrompt: process.env.WHISPER_CARRY_PROMPT === '1',
      source: hasEnv ? 'env' : 'default',
    }
  }

  engineInfo(): EngineInfo {
    const modelPath = this.engine.model
    const modelBytes = existsSync(modelPath) ? statSync(modelPath).size : 0
    return {
      whisperCli: existsSync(this.engine.whisper),
      ffmpeg: existsSync(this.engine.ffmpeg),
      model: modelBytes > 0,
      modelBytes,
      decode: this.decodeSettings(),
    }
  }

  private tool(name: 'whisper-cli' | 'ffmpeg'): string {
    const copied = join(this.dataDir, 'bin', name)
    return existsSync(copied) ? copied : join(this.assetsDir, 'bin', name)
  }

  private pushEvent(job: Job, type: string, detail?: string): void {
    job.events.push(detail ? { at: now(), type, detail } : { at: now(), type })
    if (job.events.length > MAX_EVENTS) job.events = job.events.slice(-MAX_EVENTS)
  }

  async importAudio(fileName: string, bytes: Uint8Array): Promise<{ audioId: string; fileName: string; size: number }> {
    if (bytes.byteLength === 0) throw new HttpError(400, '音频文件是空的。')
    if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new HttpError(413, '音频文件超过 100MB 限制。')
    const audioId = randomUUID()
    const safeName = sanitizeFileName(fileName)
    const dir = join(this.dataDir, 'audio', audioId)
    await mkdir(dir, { recursive: true })
    const path = join(dir, `input${extensionOf(safeName)}`)
    await writeFile(path, bytes)
    this.audios.set(audioId, { path, fileName: safeName })
    return { audioId, fileName: safeName, size: bytes.byteLength }
  }

  async start(audioId: string, language: Language): Promise<JobView> {
    if (this.retaskActive > 0) {
      throw new HttpError(409, '正在重新识别某一句，请等它结束后再开始整段转写。')
    }
    const audio = this.audios.get(audioId)
    if (!audio) throw new HttpError(404, '找不到这个音频 ID，请重新导入。')
    if (!this.toolsReady) throw new HttpError(503, '转写引擎还没有准备好。')
    const info = this.engineInfo()
    if (!info.whisperCli || !info.ffmpeg || !info.model) {
      throw new HttpError(503, '安装包缺少转写引擎文件，请重新安装应用。')
    }
    const id = randomUUID()
    const dir = join(this.dataDir, 'jobs', id)
    await mkdir(dir, { recursive: true })
    const job: Job = {
      id,
      audioId,
      fileName: audio.fileName,
      language,
      status: 'queued',
      progress: null,
      segments: [],
      error: null,
      createdAt: now(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      processingMs: null,
      events: [],
      audioPath: audio.path,
      wavPath: join(dir, 'audio-16k.wav'),
      jsonBase: join(dir, 'transcript'),
      canceled: false,
      child: null,
      logTail: [],
    }
    this.pushEvent(job, 'queued', `audioId=${audioId}`)
    this.jobs.set(id, job)
    this.queue.push(id)
    this.pump()
    return this.view(job)
  }

  get(id: string): JobView {
    const job = this.jobs.get(id)
    if (!job) throw new HttpError(404, '找不到这个转写任务。')
    return this.view(job)
  }

  private async load(id: string): Promise<Job> {
    const existing = this.jobs.get(id)
    if (existing) return existing
    const dir = join(this.dataDir, 'jobs', id)
    const file = join(dir, 'job.json')
    if (!existsSync(file)) throw new HttpError(404, '找不到这个转写任务。')
    const raw = JSON.parse(await readFile(file, 'utf8')) as JobView & { audioRel?: string }
    const { audioRel: _audioRel, ...rest } = raw
    const job: Job = {
      ...rest,
      events: Array.isArray(rest.events) ? rest.events.slice(-MAX_EVENTS) : [],
      audioPath: typeof _audioRel === 'string' && !isAbsolute(_audioRel) ? join(this.dataDir, _audioRel) : '',
      wavPath: join(dir, 'audio-16k.wav'),
      jsonBase: join(dir, 'transcript'),
      canceled: rest.status === 'canceled',
      child: null,
      logTail: [],
    }
    this.jobs.set(id, job)
    return job
  }

  async getOrLoad(id: string): Promise<JobView> {
    return this.view(await this.load(id))
  }

  async audioPath(id: string): Promise<{ path: string; fileName: string }> {
    const job = await this.load(id)
    if (!job.audioPath || !existsSync(job.audioPath)) throw new HttpError(404, '找不到这个任务的音频。')
    return { path: job.audioPath, fileName: job.fileName }
  }

  async cancel(id: string): Promise<JobView> {
    const job = await this.load(id)
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'canceled') return this.view(job)
    const stage = job.status
    job.canceled = true
    this.queue = this.queue.filter((queued) => queued !== id)
    const child = job.child
    if (child && child.exitCode === null) {
      this.pushEvent(job, 'cancel_requested', `stage=${stage} pid=${child.pid ?? ''}`)
      child.kill('SIGTERM')
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
      }, 2000)
    } else {
      this.pushEvent(job, 'cancel_requested', `stage=${stage} no-running-process`)
    }
    job.status = 'canceled'
    job.progress = null
    job.finishedAt = now()
    job.error = null
    if (job.startedAt) job.processingMs = Date.now() - new Date(job.startedAt).getTime()
    if (!child || child.exitCode !== null) await this.cleanupTemporaryFiles(job)
    await this.persist(job)
    return this.view(job)
  }

  async updateSegments(id: string, texts: Record<string, unknown>): Promise<JobView> {
    const job = await this.load(id)
    if (job.status !== 'completed') throw new HttpError(409, '转写还没有完成，暂时不能修改字幕。')
    const at = now()
    let changed = 0
    for (const segment of job.segments) {
      if (!(String(segment.id) in texts)) continue
      const raw = texts[String(segment.id)]
      if (typeof raw !== 'string') throw new HttpError(400, '字幕文字必须是字符串。')
      if (raw.length > MAX_TEXT_LENGTH) throw new HttpError(400, `单条字幕不能超过 ${MAX_TEXT_LENGTH} 个字符。`)
      const text = raw.replace(/\s+/g, ' ').trim()
      if (!text) throw new HttpError(400, '字幕文字不能为空。')
      if (text !== segment.text) {
        segment.revisions = [...(segment.revisions ?? []), { text: segment.text, at }].slice(-20)
        segment.text = text
        changed += 1
      }
    }
    if (changed) this.pushEvent(job, 'segment_edited', `segments=${changed} source=manual`)
    await this.persist(job)
    return this.view(job)
  }

  async undoSegment(id: string, segmentId: number): Promise<JobView> {
    const job = await this.load(id)
    if (job.status !== 'completed') throw new HttpError(409, '转写还没有完成，暂时不能撤销修改。')
    const segment = job.segments.find((item) => item.id === segmentId)
    if (!segment) throw new HttpError(404, '找不到这一条字幕。')
    const revision = segment.revisions?.pop()
    if (!revision) throw new HttpError(409, '这一段没有可撤销的修改。')
    segment.text = revision.text
    this.pushEvent(job, 'segment_undo', `segment=${segmentId}`)
    await this.persist(job)
    return this.view(job)
  }

  async startRetask(jobId: string, segmentId: number, startInput?: unknown, endInput?: unknown): Promise<RetaskView> {
    if (this.active > 0 || this.queue.length > 0) {
      throw new HttpError(409, '整段转写正在进行，请完成或取消后再重新识别单句。')
    }
    if (this.retaskActive > 0) throw new HttpError(409, '已经有一句正在重新识别，请稍候。')
    const job = await this.load(jobId)
    if (job.status !== 'completed') throw new HttpError(409, '整段转写还没有完成。')
    const segment = job.segments.find((item) => item.id === segmentId)
    if (!segment) throw new HttpError(404, '找不到这一条字幕。')
    const limit = Math.max(job.durationMs ?? segment.endMs, segment.endMs)
    let startMs = clamp(numeric(startInput, segment.startMs, '起点'), 0, Math.max(0, limit - 1))
    let endMs = clamp(numeric(endInput, segment.endMs, '终点'), 0, limit)
    if (endMs <= startMs) throw new HttpError(400, '局部起点必须早于终点。')
    let adjusted = false
    if (endMs - startMs < MIN_RETASK_MS) {
      adjusted = true
      if (startMs === 0) {
        endMs = Math.min(limit, MIN_RETASK_MS)
      } else if (endMs === limit) {
        startMs = Math.max(0, limit - MIN_RETASK_MS)
      } else {
        const extra = MIN_RETASK_MS - (endMs - startMs)
        startMs = Math.max(0, startMs - Math.floor(extra / 2))
        endMs = Math.min(limit, startMs + MIN_RETASK_MS)
        if (endMs - startMs < MIN_RETASK_MS) startMs = Math.max(0, endMs - MIN_RETASK_MS)
      }
    }
    if (endMs - startMs > MAX_RETASK_MS) {
      throw new HttpError(400, '局部范围不能超过 120 秒。')
    }
    if (endMs - startMs <= 0) throw new HttpError(400, '局部范围太短，无法重新识别。')

    const id = randomUUID()
    const dir = join(this.dataDir, 'jobs', jobId, 'retasks', id)
    await mkdir(dir, { recursive: true })
    const retask: Retask = {
      id,
      jobId,
      segmentId,
      status: 'running',
      inputStartMs: startMs,
      inputEndMs: endMs,
      inputDurationMs: null,
      adjusted,
      candidate: null,
      error: null,
      startedAt: now(),
      finishedAt: null,
      processingMs: null,
      originalText: segment.text,
      dir,
      wavPath: join(dir, 'cut.wav'),
      jsonBase: join(dir, 'candidate'),
      canceled: false,
      child: null,
      logTail: [],
    }
    this.retasks.set(id, retask)
    this.retaskActive = 1
    this.pushEvent(job, 'retask_started', `segment=${segmentId} input=${startMs}-${endMs}ms adjusted=${adjusted}`)
    await this.persist(job)
    void this.runRetask(retask, job)
    return this.retaskView(retask, segment)
  }

  async getRetask(id: string): Promise<RetaskView> {
    const retask = this.retasks.get(id)
    if (!retask) throw new HttpError(404, '找不到这个单句重转任务。')
    const job = await this.load(retask.jobId)
    const segment = job.segments.find((item) => item.id === retask.segmentId) ?? null
    return this.retaskView(retask, segment)
  }

  async cancelRetask(id: string): Promise<RetaskView> {
    const retask = this.retasks.get(id)
    if (!retask) throw new HttpError(404, '找不到这个单句重转任务。')
    if (retask.status !== 'running') {
      return this.getRetask(id)
    }
    retask.canceled = true
    const child = retask.child
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
      }, 2000)
    }
    retask.status = 'canceled'
    retask.finishedAt = now()
    retask.processingMs = Date.now() - new Date(retask.startedAt).getTime()
    const job = await this.load(retask.jobId)
    this.pushEvent(job, 'retask_canceled', `segment=${retask.segmentId}`)
    await this.persist(job)
    return this.getRetask(id)
  }

  async adoptRetask(
    id: string,
    expectedText: unknown,
  ): Promise<{
    status: 'adopted' | 'same'
    message: string
    job: JobView
    retask: RetaskView
  }> {
    const retask = this.retasks.get(id)
    if (!retask) throw new HttpError(404, '找不到这个单句重转任务。')
    if (retask.status !== 'completed' || !retask.candidate) {
      throw new HttpError(409, '候选文字还没有准备好，暂时不能采纳。')
    }
    const job = await this.load(retask.jobId)
    const segment = job.segments.find((item) => item.id === retask.segmentId)
    if (!segment) throw new HttpError(404, '找不到这一条字幕。')
    const candidate = retask.candidate.trim()
    const current = segment.text.trim()
    if (candidate === current) {
      return {
        status: 'same',
        message: '候选与原句相同，没有修改。',
        job: this.view(job),
        retask: this.retaskView(retask, segment),
      }
    }
    if (typeof expectedText !== 'string') {
      throw new HttpError(400, '缺少 expectedText，无法确认要替换的原文。')
    }
    if (expectedText.trim() !== current) {
      throw new HttpError(409, '原句在重转期间已被修改，已保留手工修改；请对比后再次确认。', {
        currentText: current,
        candidate,
      })
    }
    segment.revisions = [...(segment.revisions ?? []), { text: segment.text, at: now() }].slice(-20)
    segment.text = candidate
    retask.status = 'adopted'
    this.pushEvent(job, 'segment_adopted', `segment=${segment.id} inputMs=${retask.inputDurationMs ?? ''}`)
    await this.persist(job)
    return {
      status: 'adopted',
      message: '已采纳候选文字，时间轴保持不变。',
      job: this.view(job),
      retask: this.retaskView(retask, segment),
    }
  }

  async history(
    query: string,
  ): Promise<
    Array<
      Omit<JobView, 'segments' | 'events'> & {
        textPreview: string
        segmentCount: number
        matchMs: number | null
        matchText: string | null
      }
    >
  > {
    const dir = join(this.dataDir, 'jobs')
    const entries = await readdir(dir).catch(() => [] as string[])
    const items = []
    for (const entry of entries) {
      const file = join(dir, entry, 'job.json')
      if (!existsSync(file)) continue
      try {
        const job = JSON.parse(await readFile(file, 'utf8')) as JobView
        if (job.status !== 'completed') continue
        let matchMs: number | null = null
        let matchText: string | null = null
        if (query) {
          const needle = query.toLowerCase()
          const segment = job.segments.find((item) => item.text.toLowerCase().includes(needle))
          if (segment) {
            matchMs = segment.startMs
            matchText = segment.text
          } else if (!job.fileName.toLowerCase().includes(needle)) {
            continue
          }
        }
        const textPreview = (matchText ?? job.segments.map((segment) => segment.text).join(' ')).slice(0, 120)
        const { segments: _segments, events: _events, ...rest } = job
        items.push({ ...rest, textPreview, segmentCount: job.segments.length, matchMs, matchText })
      } catch {
        // A half-written or removed job is skipped.
      }
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return items.slice(0, 50)
  }

  private view(job: Job): JobView {
    return {
      id: job.id,
      audioId: job.audioId,
      fileName: job.fileName,
      language: job.language,
      status: job.status,
      progress: job.progress,
      segments: job.segments,
      error: job.error,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      durationMs: job.durationMs,
      processingMs: job.processingMs,
      events: job.events,
    }
  }

  private retaskView(retask: Retask, segment: Segment | null): RetaskView {
    const candidate = retask.candidate?.trim() ?? null
    const current = segment?.text.trim() ?? null
    return {
      id: retask.id,
      jobId: retask.jobId,
      segmentId: retask.segmentId,
      status: retask.status,
      inputStartMs: retask.inputStartMs,
      inputEndMs: retask.inputEndMs,
      inputDurationMs: retask.inputDurationMs,
      adjusted: retask.adjusted,
      candidate,
      error: retask.error,
      startedAt: retask.startedAt,
      finishedAt: retask.finishedAt,
      processingMs: retask.processingMs,
      originalText: retask.originalText,
      currentText: current,
      candidateSame: Boolean(candidate && current && candidate === current),
    }
  }

  private pump(): void {
    if (this.active >= 1 || this.retaskActive > 0) return
    const id = this.queue.shift()
    if (!id) return
    const job = this.jobs.get(id)
    if (!job || job.canceled) {
      this.pump()
      return
    }
    this.active += 1
    void this.run(job).finally(() => {
      this.active -= 1
      this.pump()
    })
  }

  private async run(job: Job): Promise<void> {
    const startedAt = Date.now()
    job.startedAt = now()
    job.status = 'converting'
    job.progress = null
    this.pushEvent(job, 'stage', 'converting')
    try {
      await this.convert(job)
      if (job.canceled) return
      job.status = 'transcribing'
      job.progress = 0
      this.pushEvent(job, 'stage', 'transcribing')
      await this.transcribe(job)
      if (job.canceled) return
      const segments = await this.readSegments(job)
      if (job.canceled) return
      job.segments = segments
      job.status = 'completed'
      job.progress = 100
      job.finishedAt = now()
      job.processingMs = Date.now() - startedAt
      job.durationMs = segments.length ? segments[segments.length - 1].endMs : null
      job.error = segments.length ? null : '没有识别到语音内容，请确认录音里有清晰的说话声。'
      this.pushEvent(job, 'completed', `segments=${segments.length} processingMs=${job.processingMs}`)
    } catch (error) {
      if (job.canceled) return
      job.status = 'failed'
      job.progress = null
      job.finishedAt = now()
      job.processingMs = Date.now() - startedAt
      job.error = error instanceof HttpError ? error.message : this.describeFailure(error, job.logTail)
      this.pushEvent(job, 'failed', job.error.slice(0, 200))
    } finally {
      if (job.startedAt && job.processingMs === null) job.processingMs = Date.now() - startedAt
      await this.cleanupTemporaryFiles(job)
      await this.persist(job)
    }
  }

  private convert(job: Job): Promise<void> {
    const args = [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      job.audioPath,
      '-vn',
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      job.wavPath,
    ]
    return this.spawnStep(job, this.tool('ffmpeg'), args, '音频转换失败，请确认文件没有损坏（支持 WAV、MP3、M4A、OGG 等常见格式）。')
  }

  private transcribe(job: Job): Promise<void> {
    const decode = this.decodeSettings()
    const args = [
      '-m',
      this.engine.model,
      '-f',
      job.wavPath,
      '-l',
      job.language,
      '-t',
      String(decode.threads),
      '-bs',
      String(decode.beamSize),
      '-bo',
      String(decode.bestOf),
      '-oj',
      '-of',
      job.jsonBase,
      '--print-progress',
    ]
    if (decode.noFallback) args.push('-nf')
    if (decode.maxContext >= 0) args.push('-mc', String(decode.maxContext))
    if (decode.carryPrompt) args.push('--carry-initial-prompt')
    if (job.language === 'zh' && zhPrompt()) args.push('--prompt', zhPrompt())
    return this.spawnStep(job, this.tool('whisper-cli'), args, '识别失败，请重试或换一段音频。', (line) => {
      const match = /progress\s*=\s*(\d+)%/.exec(line)
      if (!match) return
      const progress = Math.min(99, Number(match[1]))
      if (job.progress !== progress) {
        job.progress = progress
        this.pushEvent(job, 'progress', `${progress}%`)
      }
    })
  }

  private spawnStep(
    job: Job,
    command: string,
    args: string[],
    failureMessage: string,
    onLine?: (line: string) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!existsSync(command)) {
        reject(new HttpError(503, '安装包里的转写引擎文件缺失。'))
        return
      }
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      job.child = child
      this.pushEvent(job, 'process_start', `${basename(command)} pid=${child.pid ?? ''}`)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        job.logTail.push('处理超时')
        this.pushEvent(job, 'process_timeout', basename(command))
        child.kill('SIGKILL')
      }, JOB_TIMEOUT_MS)

      const consume = (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (!line.trim()) continue
          job.logTail.push(line.trim())
          if (job.logTail.length > 40) job.logTail.shift()
          onLine?.(line)
        }
      }
      child.stdout?.on('data', consume)
      child.stderr?.on('data', consume)

      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        job.child = null
        this.pushEvent(job, 'process_error', `${basename(command)} ${error.message}`.slice(0, 160))
        reject(new HttpError(500, `${failureMessage}（${error.message}）`))
      })
      child.on('close', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        job.child = null
        this.pushEvent(job, 'process_exit', `${basename(command)} code=${code ?? 'null'} signal=${signal ?? 'null'}`)
        if (job.canceled) {
          resolve()
          return
        }
        if (code === 0) {
          resolve()
          return
        }
        const detail = this.briefDetail(job.logTail)
        reject(new Error(detail ? `${failureMessage} ${detail}` : `${failureMessage}（退出码 ${code ?? signal}）`))
      })
    })
  }

  private async runRetask(retask: Retask, job: Job): Promise<void> {
    const startedAt = Date.now()
    if (retask.canceled) {
      await this.cleanupRetaskFiles(job, retask)
      this.retaskActive = 0
      await this.persist(job)
      return
    }
    try {
      const cutStart = retask.inputStartMs / 1000
      const cutDuration = (retask.inputEndMs - retask.inputStartMs) / 1000
      const cutArgs = [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        job.audioPath,
        '-ss',
        cutStart.toFixed(3),
        '-t',
        cutDuration.toFixed(3),
        '-vn',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        retask.wavPath,
      ]
      await this.spawnRetask(job, retask, this.tool('ffmpeg'), cutArgs, '无法截取这一段音频。')
      if (retask.canceled) return

      retask.inputDurationMs = (await wavDurationMs(retask.wavPath)) || retask.inputEndMs - retask.inputStartMs
      const decode = this.decodeSettings()
      const whisperArgs = [
        '-m',
        this.engine.model,
        '-f',
        retask.wavPath,
        '-l',
        job.language,
        '-t',
        String(decode.threads),
        '-bs',
        String(decode.beamSize),
        '-bo',
        String(decode.bestOf),
        '-oj',
        '-of',
        retask.jsonBase,
      ]
      if (decode.noFallback) whisperArgs.push('-nf')
      if (decode.maxContext >= 0) whisperArgs.push('-mc', String(decode.maxContext))
      if (decode.carryPrompt) whisperArgs.push('--carry-initial-prompt')
      if (job.language === 'zh' && zhPrompt()) whisperArgs.push('--prompt', zhPrompt())
      await this.spawnRetask(job, retask, this.tool('whisper-cli'), whisperArgs, '单句重新识别失败。')
      if (retask.canceled) return

      const candidate = await this.readRetaskCandidate(retask, job.language)
      if (!candidate) throw new HttpError(422, '这一段没有识别到语音，请调整范围后重试。')
      if (retask.canceled) return
      retask.candidate = candidate
      retask.status = 'completed'
      retask.finishedAt = now()
      retask.processingMs = Date.now() - startedAt
      this.pushEvent(
        job,
        'retask_completed',
        `segment=${retask.segmentId} inputMs=${retask.inputDurationMs} processingMs=${retask.processingMs}`,
      )
    } catch (error) {
      if (!retask.canceled) {
        retask.status = 'failed'
        retask.error = error instanceof HttpError ? error.message : this.describeFailure(error, retask.logTail)
        retask.finishedAt = now()
        retask.processingMs = Date.now() - startedAt
        this.pushEvent(job, 'retask_failed', `segment=${retask.segmentId} ${retask.error.slice(0, 160)}`)
      }
    } finally {
      this.retaskActive = 0
      retask.child = null
      if (retask.status === 'canceled' && retask.processingMs === null) {
        retask.processingMs = Date.now() - startedAt
      }
      await this.cleanupRetaskFiles(job, retask)
      await this.persist(job)
    }
  }

  private spawnRetask(
    job: Job,
    retask: Retask,
    command: string,
    args: string[],
    failureMessage: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!existsSync(command)) {
        reject(new HttpError(503, '安装包里的转写引擎文件缺失。'))
        return
      }
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      retask.child = child
      this.pushEvent(job, 'retask_process_start', `${basename(command)} segment=${retask.segmentId} pid=${child.pid ?? ''}`)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        retask.logTail.push('处理超时')
        child.kill('SIGKILL')
      }, RETASK_TIMEOUT_MS)

      const consume = (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (!line.trim()) continue
          retask.logTail.push(line.trim())
          if (retask.logTail.length > 30) retask.logTail.shift()
        }
      }
      child.stdout?.on('data', consume)
      child.stderr?.on('data', consume)

      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        retask.child = null
        reject(new HttpError(500, `${failureMessage}（${error.message}）`))
      })
      child.on('close', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        retask.child = null
        this.pushEvent(
          job,
          'retask_process_exit',
          `${basename(command)} segment=${retask.segmentId} code=${code ?? 'null'} signal=${signal ?? 'null'}`,
        )
        if (retask.canceled) {
          resolve()
          return
        }
        if (code === 0) {
          resolve()
          return
        }
        const detail = this.briefDetail(retask.logTail)
        reject(new Error(detail ? `${failureMessage} ${detail}` : `${failureMessage}（退出码 ${code ?? signal}）`))
      })
    })
  }

  private async readRetaskCandidate(retask: Retask, language: Language): Promise<string> {
    const jsonPath = `${retask.jsonBase}.json`
    if (!existsSync(jsonPath)) throw new HttpError(500, '单句识别没有生成结果文件。')
    const data = JSON.parse(await readFile(jsonPath, 'utf8')) as {
      transcription?: Array<{ text?: string }>
    }
    const list = Array.isArray(data.transcription) ? data.transcription : []
    const separator = language === 'zh' ? '' : ' '
    const text = list
      .map((item) => String(item.text ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(separator)
      .trim()
    return language === 'zh' ? toSimplified(text) : text
  }

  private async cleanupTemporaryFiles(job: Job): Promise<void> {
    const removed: string[] = []
    for (const path of [job.wavPath, `${job.jsonBase}.json`]) {
      if (!existsSync(path)) continue
      await rm(path, { force: true }).catch(() => undefined)
      removed.push(basename(path))
    }
    if (removed.length) this.pushEvent(job, 'cleanup', removed.join(','))
  }

  private async cleanupRetaskFiles(job: Job, retask: Retask): Promise<void> {
    if (!existsSync(retask.dir)) return
    await rm(retask.dir, { recursive: true, force: true }).catch(() => undefined)
    this.pushEvent(job, 'retask_cleanup', `segment=${retask.segmentId}`)
  }

  private briefDetail(lines: string[]): string {
    const useful = lines
      .filter((line) => /error|failed|invalid|not found|could not|unsupported|no such|超时/i.test(line))
      .slice(-2)
      .map((line) => line.replace(/^\[[^\]]+\]\s*/, '').slice(0, 160))
    return useful.join('；')
  }

  private describeFailure(error: unknown, lines: string[]): string {
    if (error instanceof Error && error.message) return error.message.slice(0, 400)
    return this.briefDetail(lines) || '转写失败，请重试。'
  }

  private async readSegments(job: Job): Promise<Segment[]> {
    const jsonPath = `${job.jsonBase}.json`
    if (!existsSync(jsonPath)) throw new HttpError(500, '识别引擎没有生成结果文件。')
    const data = JSON.parse(await readFile(jsonPath, 'utf8')) as {
      transcription?: Array<{
        timestamps?: { from?: string; to?: string }
        offsets?: { from?: number; to?: number }
        text?: string
      }>
    }
    const list = Array.isArray(data.transcription) ? data.transcription : []
    return list
      .map((item, index) => {
        const startMs =
          typeof item.offsets?.from === 'number' ? item.offsets.from : parseTimestamp(item.timestamps?.from ?? '')
        const endMs = typeof item.offsets?.to === 'number' ? item.offsets.to : parseTimestamp(item.timestamps?.to ?? '')
        const rawText = String(item.text ?? '').replace(/\s+/g, ' ').trim()
        const text = job.language === 'zh' ? toSimplified(rawText) : rawText
        return {
          id: index + 1,
          startMs,
          endMs: Math.max(endMs, startMs + 1),
          text,
          ...(text !== rawText ? { rawText } : {}),
        }
      })
      .filter((segment) => segment.text.length > 0)
  }

  private async persist(job: Job): Promise<void> {
    const payload = { ...this.view(job), audioRel: relative(this.dataDir, job.audioPath) }
    const file = join(this.dataDir, 'jobs', job.id, 'job.json')
    await writeFile(file, JSON.stringify(payload, null, 2), 'utf8').catch(() => undefined)
  }
}

export class HttpError extends Error {
  readonly status: number
  readonly details?: Record<string, unknown>
  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.details = details
  }
}
