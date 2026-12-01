import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Handler = { fetch: (request: Request) => Promise<Response> }
let app: Handler

function post(path: string, body: unknown): Promise<Response> {
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

beforeAll(async () => {
  process.env.ACDE_APP_DATA = await mkdtemp(join(tmpdir(), 'whispercpp-api-'))
  app = (await import('../server.ts')).default as Handler
})

describe('HTTP API', () => {
  test('reports health', async () => {
    const response = await app.fetch(new Request('http://localhost/api/health'))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { ok: boolean; version: string; engine: Record<string, unknown> }
    expect(body.ok).toBe(true)
    expect(body.version).toBe('1.0.0')
    expect(typeof body.engine.model).toBe('boolean')
  })

  test('rejects an unknown language', async () => {
    const response = await post('/api/actions/start_transcription', { audioId: 'x', language: 'fr' })
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: string }
    expect(body.error).toContain('中文或英文')
  })

  test('rejects an unknown audio id', async () => {
    const response = await post('/api/actions/start_transcription', { audioId: 'missing', language: 'zh' })
    expect(response.status).toBe(404)
  })

  test('imports a file and rejects an empty one', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'voice .wav', { type: 'audio/wav' }))
    const imported = await app.fetch(new Request('http://localhost/api/actions/import_audio', { method: 'POST', body: form }))
    expect(imported.status).toBe(200)
    const body = (await imported.json()) as { audioId: string; fileName: string }
    expect(body.audioId.length).toBe(36)
    expect(body.fileName).toBe('voice .wav')

    const emptyForm = new FormData()
    emptyForm.append('file', new File([], 'empty.wav', { type: 'audio/wav' }))
    const empty = await app.fetch(new Request('http://localhost/api/actions/import_audio', { method: 'POST', body: emptyForm }))
    expect(empty.status).toBe(400)
  })

  test('returns 404 for missing jobs and unknown API routes', async () => {
    const missing = await app.fetch(new Request('http://localhost/api/jobs/00000000-0000-4000-8000-000000000000'))
    expect(missing.status).toBe(404)
    const unknown = await app.fetch(new Request('http://localhost/api/nope'))
    expect(unknown.status).toBe(404)
  })

  test('validates the cancel payload', async () => {
    const response = await post('/api/actions/cancel', {})
    expect(response.status).toBe(400)
  })

  test('exposes retask, undo and event routes', async () => {
    const id = '00000000-0000-4000-8000-000000000000'
    const retaskStart = await app.fetch(
      new Request(`http://localhost/api/jobs/${id}/segments/1/retranscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
    )
    expect(retaskStart.status).toBe(404)
    const undo = await app.fetch(new Request(`http://localhost/api/jobs/${id}/segments/1/undo`, { method: 'POST' }))
    expect(undo.status).toBe(404)
    const events = await app.fetch(new Request(`http://localhost/api/jobs/${id}/events`))
    expect(events.status).toBe(404)
    const retask = await app.fetch(new Request(`http://localhost/api/retasks/${id}`))
    expect(retask.status).toBe(404)
    const adopt = await post(`/api/retasks/${id}/adopt`, { expectedText: 'x' })
    expect(adopt.status).toBe(404)
    const malformed = await app.fetch(
      new Request('http://localhost/api/jobs/not-a-uuid/segments/1/retranscribe', { method: 'POST', body: '{}' }),
    )
    expect(malformed.status).toBe(404)
  })
})
