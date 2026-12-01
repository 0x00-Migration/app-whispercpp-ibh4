import { spawn, type ChildProcess } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, stat, writeFile, chmod } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import { basename, join, relative, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Segment } from './srt.ts'

export type Language = 'zh' | 'en'
export type JobStatus = 'queued' | 'converting' | 'transcribing' | 'completed' | 'failed' | 'canceled'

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
}

interface Job extends JobView {
  audioPath: string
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
}

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const MAX_TEXT_LENGTH = 5000
const JOB_TIMEOUT_MS = 10 * 60 * 1000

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

export class JobManager {
  readonly dataDir: string
  readonly assetsDir: string
  private engine: EnginePaths
  private jobs = new Map<string, Job>()
  private audios = new Map<string, { path: string; fileName: string }>()
  private queue: string[] = []
  private active = 0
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

  engineInfo(): EngineInfo {
    const modelPath = this.engine.model
    const modelBytes = existsSync(modelPath) ? statSync(modelPath).size : 0
    return {
      whisperCli: existsSync(this.engine.whisper),
      ffmpeg: existsSync(this.engine.ffmpeg),
      model: modelBytes > 0,
      modelBytes,
    }
  }

  private tool(name: 'whisper-cli' | 'ffmpeg'): string {
    const copied = join(this.dataDir, 'bin', name)
    return existsSync(copied) ? copied : join(this.assetsDir, 'bin', name)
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
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      processingMs: null,
      audioPath: audio.path,
      wavPath: join(dir, 'audio-16k.wav'),
      jsonBase: join(dir, 'transcript'),
      canceled: false,
      child: null,
      logTail: [],
    }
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
    const { audioRel: _audioRel, ...view } = raw
    const job: Job = {
      ...view,
      audioPath: typeof _audioRel === 'string' && !isAbsolute(_audioRel) ? join(this.dataDir, _audioRel) : '',
      wavPath: join(dir, 'audio-16k.wav'),
      jsonBase: join(dir, 'transcript'),
      canceled: view.status === 'canceled',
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
    job.canceled = true
    this.queue = this.queue.filter((queued) => queued !== id)
    const child = job.child
    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
      }, 2000)
    }
    job.status = 'canceled'
    job.progress = null
    job.finishedAt = new Date().toISOString()
    job.error = null
    await this.persist(job)
    return this.view(job)
  }

  async updateSegments(id: string, texts: Record<string, unknown>): Promise<JobView> {
    const job = await this.load(id)
    if (job.status !== 'completed') throw new HttpError(409, '转写还没有完成，暂时不能修改字幕。')
    const at = new Date().toISOString()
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
      }
    }
    await this.persist(job)
    return this.view(job)
  }

  async history(query: string): Promise<Array<Omit<JobView, 'segments'> & { textPreview: string; segmentCount: number }>> {
    const dir = join(this.dataDir, 'jobs')
    const entries = await readdir(dir).catch(() => [] as string[])
    const items = []
    for (const entry of entries) {
      const file = join(dir, entry, 'job.json')
      if (!existsSync(file)) continue
      try {
        const job = JSON.parse(await readFile(file, 'utf8')) as JobView
        if (job.status !== 'completed') continue
        const textPreview = job.segments.map((segment) => segment.text).join(' ').slice(0, 120)
        if (query) {
          const haystack = `${job.fileName} ${job.segments.map((segment) => segment.text).join(' ')}`.toLowerCase()
          if (!haystack.includes(query.toLowerCase())) continue
        }
        const { segments: _segments, ...rest } = job
        items.push({ ...rest, textPreview, segmentCount: job.segments.length })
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
    }
  }

  private pump(): void {
    if (this.active >= 1) return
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
    job.startedAt = new Date().toISOString()
    job.status = 'converting'
    job.progress = null
    try {
      await this.convert(job)
      if (job.canceled) return
      job.status = 'transcribing'
      job.progress = 0
      await this.transcribe(job)
      if (job.canceled) return
      const segments = await this.readSegments(job)
      job.segments = segments
      job.status = 'completed'
      job.progress = 100
      job.finishedAt = new Date().toISOString()
      job.processingMs = Date.now() - startedAt
      job.durationMs = segments.length ? segments[segments.length - 1].endMs : null
      job.error = segments.length ? null : '没有识别到语音内容，请确认录音里有清晰的说话声。'
      await this.persist(job)
    } catch (error) {
      if (job.canceled) return
      job.status = 'failed'
      job.progress = null
      job.finishedAt = new Date().toISOString()
      job.processingMs = Date.now() - startedAt
      job.error = error instanceof HttpError ? error.message : this.describeFailure(error, job.logTail)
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
    const threads = Math.max(2, Math.min(8, cpus().length))
    const args = [
      '-m',
      this.engine.model,
      '-f',
      job.wavPath,
      '-l',
      job.language,
      '-t',
      String(threads),
      '-oj',
      '-of',
      job.jsonBase,
      '--print-progress',
    ]
    if (job.language === 'zh') args.push('--prompt', '以下是普通话的句子。')
    return this.spawnStep(job, this.tool('whisper-cli'), args, '识别失败，请重试或换一段音频。', (line) => {
      const match = /progress\s*=\s*(\d+)%/.exec(line)
      if (match) job.progress = Math.min(99, Number(match[1]))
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
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        job.logTail.push('处理超时')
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
        reject(new HttpError(500, `${failureMessage}（${error.message}）`))
      })
      child.on('close', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        job.child = null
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
        const startMs = typeof item.offsets?.from === 'number' ? item.offsets.from : parseTimestamp(item.timestamps?.from ?? '')
        const endMs = typeof item.offsets?.to === 'number' ? item.offsets.to : parseTimestamp(item.timestamps?.to ?? '')
        return {
          id: index + 1,
          startMs,
          endMs: Math.max(endMs, startMs + 1),
          text: String(item.text ?? '').replace(/\s+/g, ' ').trim(),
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
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
