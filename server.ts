import { fileURLToPath } from 'node:url'
import { dirname, extname, join, basename } from 'node:path'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { HttpError, JobManager, type Language } from './server/jobs.ts'
import { buildSrt, contentDispositionSrt } from './server/srt.ts'

const APP_VERSION = '1.0.0'
const here = dirname(fileURLToPath(import.meta.url))

function findAssetsDir(): string {
  const candidates = [
    join(here, 'web', 'whisper'),
    join(here, '..', 'web', 'whisper'),
    join(here, 'public', 'whisper'),
    join(here, '..', 'public', 'whisper'),
  ]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'bin', 'whisper-cli'))) return candidate
  }
  return candidates[0]
}

function dataDir(): string {
  return process.env.ACDE_APP_DATA || join(homedir(), '.local', 'share', 'acde', 'apps', 'whispercpp')
}

let managerPromise: Promise<JobManager> | null = null

async function manager(): Promise<JobManager> {
  if (!managerPromise) {
    managerPromise = (async () => {
      const instance = new JobManager(findAssetsDir(), dataDir())
      await instance.init()
      return instance
    })()
  }
  return managerPromise
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

function fail(error: unknown): Response {
  if (error instanceof HttpError) {
    return json({ error: error.message, code: error.status, ...(error.details ?? {}) }, error.status)
  }
  const message = error instanceof Error && error.message ? error.message : '服务器处理失败。'
  return json({ error: message.slice(0, 400), code: 500 }, 500)
}

function languageOf(value: unknown): Language {
  if (value === 'zh' || value === 'en') return value
  throw new HttpError(400, '请选择识别语言：中文或英文。')
}

function stringField(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `缺少参数：${name}。`)
  return value
}

function jobIdFrom(url: URL): string {
  return stringField(url.searchParams.get('jobId'), 'jobId')
}

async function bodyJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = await request.json()
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    return value as Record<string, unknown>
  } catch {
    throw new HttpError(400, '请求内容不是有效的 JSON。')
  }
}

async function importAudio(request: Request) {
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new HttpError(400, '上传内容不是有效的表单。')
  }
  const file = form.get('file')
  if (!(file instanceof Blob) || file.size === 0) throw new HttpError(400, '请选择要转写的音频文件。')
  const fileName = typeof (file as File).name === 'string' && (file as File).name ? (file as File).name : 'audio'
  const bytes = new Uint8Array(await file.arrayBuffer())
  const result = await (await manager()).importAudio(fileName, bytes)
  return json(result)
}

// 总管 AI 调用：按本机绝对路径导入，避免依赖文件选择对话框。
async function importAudioPath(request: Request) {
  const body = await bodyJson(request)
  const filePath = stringField(body.path, 'path')
  let data: Buffer
  try {
    data = await readFile(filePath)
  } catch {
    throw new HttpError(400, `找不到文件：${filePath}`)
  }
  if (!data.byteLength) throw new HttpError(400, '文件为空。')
  const result = await (await manager()).importAudio(basename(filePath), new Uint8Array(data))
  return json(result)
}

// 导出 SRT：给了 path 就写到那里，没给就写到 ~/Downloads/<音频名>.srt。
// Dopame OS 窗口不处理浏览器下载，也不便操作原生保存对话框，所以由后端直接落盘。
async function exportSrtToPath(request: Request) {
  const body = await bodyJson(request)
  const job = await (await manager()).getOrLoad(stringField(body.jobId, 'jobId'))
  if (job.status !== 'completed') throw new HttpError(409, '转写还没有完成。')
  const fallback = join(
    homedir(),
    'Downloads',
    `${basename(job.fileName).replace(/\.[^./\\]+$/, '')}.srt`,
  )
  const target =
    typeof body.path === 'string' && body.path.trim() ? body.path.trim() : fallback
  const srt = buildSrt(job.segments)
  try {
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, srt, 'utf8')
  } catch {
    throw new HttpError(400, `无法写入：${target}`)
  }
  return json({ path: target, bytes: Buffer.byteLength(srt, 'utf8') })
}

function audioType(fileName: string): string {
  switch (extname(fileName).toLowerCase()) {
    case '.wav':
      return 'audio/wav'
    case '.mp3':
      return 'audio/mpeg'
    case '.m4a':
    case '.mp4':
      return 'audio/mp4'
    case '.ogg':
    case '.oga':
      return 'audio/ogg'
    case '.opus':
      return 'audio/ogg'
    case '.flac':
      return 'audio/flac'
    case '.webm':
      return 'audio/webm'
    default:
      return 'application/octet-stream'
  }
}

async function audioResponse(request: Request, id: string): Promise<Response> {
  const { path, fileName } = await (await manager()).audioPath(id)
  const data = await readFile(path)
  const size = data.byteLength
  const headers = new Headers({
    'Content-Type': audioType(fileName),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  })
  const range = request.headers.get('range')
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (match) {
      const start = match[1] ? Number(match[1]) : 0
      const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
      if (start <= end && start < size) {
        const slice = data.subarray(start, end + 1)
        headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
        headers.set('Content-Length', String(slice.byteLength))
        return new Response(request.method === 'HEAD' ? null : slice, { status: 206, headers })
      }
    }
  }
  headers.set('Content-Length', String(size))
  return new Response(request.method === 'HEAD' ? null : data, { status: 200, headers })
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method
    try {
      if (path === '/api/health' && method === 'GET') {
        const instance = await manager()
        return json({ ok: true, version: APP_VERSION, engine: instance.engineInfo() })
      }
      if (path === '/api/actions/import_audio' && method === 'POST') {
        return await importAudio(request)
      }
      if (path === '/api/actions/import_audio_path' && method === 'POST') {
        return await importAudioPath(request)
      }
      if (path === '/api/actions/export_srt_path' && method === 'POST') {
        return await exportSrtToPath(request)
      }
      if (path === '/api/actions/start_transcription' && method === 'POST') {
        const body = await bodyJson(request)
        const audioId = stringField(body.audioId, 'audioId')
        const job = await (await manager()).start(audioId, languageOf(body.language))
        return json(job, 202)
      }
      if (path === '/api/actions/cancel' && method === 'POST') {
        const body = await bodyJson(request)
        return json(await (await manager()).cancel(stringField(body.jobId, 'jobId')))
      }
      if (path === '/api/actions/get_transcript' && method === 'GET') {
        return json(await (await manager()).getOrLoad(jobIdFrom(url)))
      }
      if (path === '/api/actions/export_srt' && method === 'GET') {
        const job = await (await manager()).getOrLoad(jobIdFrom(url))
        if (job.status !== 'completed') throw new HttpError(409, '转写还没有完成。')
        return new Response(buildSrt(job.segments), {
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Disposition': contentDispositionSrt(job.fileName),
            'Cache-Control': 'no-store',
          },
        })
      }
      if (path === '/api/history' && method === 'GET') {
        const query = (url.searchParams.get('q') ?? '').trim()
        return json({ items: await (await manager()).history(query) })
      }

      const segmentMatch = /^\/api\/jobs\/([0-9a-f-]{36})\/segments\/(\d+)\/(retranscribe|undo)$/.exec(path)
      if (segmentMatch) {
        const [, id, segmentText, action] = segmentMatch
        const segmentId = Number(segmentText)
        const instance = await manager()
        if (action === 'retranscribe' && method === 'POST') {
          const body = await bodyJson(request)
          const retask = await instance.startRetask(id, segmentId, body.startMs, body.endMs)
          return json(retask, 202)
        }
        if (action === 'undo' && method === 'POST') {
          return json(await instance.undoSegment(id, segmentId))
        }
      }

      const retaskMatch = /^\/api\/retasks\/([0-9a-f-]{36})(?:\/(cancel|adopt))?$/.exec(path)
      if (retaskMatch) {
        const [, id, action] = retaskMatch
        const instance = await manager()
        if (!action && method === 'GET') return json(await instance.getRetask(id))
        if (action === 'cancel' && method === 'POST') return json(await instance.cancelRetask(id))
        if (action === 'adopt' && method === 'POST') {
          const body = await bodyJson(request)
          return json(await instance.adoptRetask(id, body.expectedText))
        }
      }

      const eventsMatch = /^\/api\/jobs\/([0-9a-f-]{36})\/events$/.exec(path)
      if (eventsMatch && method === 'GET') {
        const job = await (await manager()).getOrLoad(eventsMatch[1])
        return json({ jobId: job.id, events: job.events })
      }

      const jobMatch = /^\/api\/jobs\/([0-9a-f-]{36})(\/[a-z]+)?$/.exec(path)
      if (jobMatch) {
        const id = jobMatch[1]
        const action = jobMatch[2] ?? ''
        const instance = await manager()
        if (action === '' && method === 'GET') return json(await instance.getOrLoad(id))
        if (action === '/cancel' && method === 'POST') return json(await instance.cancel(id))
        if (action === '/srt' && method === 'GET') {
          const job = await instance.getOrLoad(id)
          if (job.status !== 'completed') throw new HttpError(409, '转写还没有完成。')
          return new Response(buildSrt(job.segments), {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Disposition': contentDispositionSrt(job.fileName),
              'Cache-Control': 'no-store',
            },
          })
        }
        if (action === '/audio' && (method === 'GET' || method === 'HEAD')) return await audioResponse(request, id)
        if (action === '/segments' && method === 'PATCH') {
          const body = await bodyJson(request)
          const texts = body.texts
          if (!texts || typeof texts !== 'object' || Array.isArray(texts)) {
            throw new HttpError(400, '请提供要修改的字幕内容。')
          }
          return json(await instance.updateSegments(id, texts as Record<string, unknown>))
        }
      }

      if (path.startsWith('/api/')) return json({ error: '没有这个接口。', code: 404 }, 404)
      return new Response('Not found', { status: 404 })
    } catch (error) {
      return fail(error)
    }
  },
}
