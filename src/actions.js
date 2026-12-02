// 总管 AI 可调用函数（acde:actions）。
// 声明在 acde.config.jsonc 的 actions 里；旧版 acdev 没有 acde:actions 时静默跳过，
// 页面和原有接口不受影响。
(async () => {
  let actions
  try {
    // 拼接 specifier：0.1.3 的 acdev check 还不认识 acde:actions（新版才提供），
    // 这样既能在当前工具链构建，也能在新版运行时正常加载。
    const mod = await import('acde' + ':' + 'actions')
    actions = mod.actions
  } catch (err) {
    console.log('acde:actions 尚不可用：' + err)
    return
  }

  const fail = (code, message) => ({ error: { code, message } })
  const ok = (output) => ({ ok: true, output })

  async function api(path, options) {
    const res = await fetch(path, options)
    const data = await res.json().catch(() => ({}))
    if (!res.ok || (data && data.error)) {
      throw new Error((data && data.error) || 'HTTP ' + res.status)
    }
    return data
  }

  function languageOf(value) {
    if (value === 'zh' || value === 'en') return value
    return null
  }

  async function waitForJob(jobId, timeoutMs, progress) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      const job = await api('/api/actions/get_transcript?jobId=' + encodeURIComponent(jobId))
      if (progress) {
        const percent = typeof job.progress === 'number' ? job.progress : 0
        progress(Math.min(0.99, percent / 100), job.status || '转写中')
      }
      if (job.status === 'completed') return job
      if (job.status === 'failed') throw new Error(job.error || '转写失败')
      if (job.status === 'canceled') throw new Error('转写已取消')
      await new Promise((resolve) => setTimeout(resolve, 700))
    }
    throw new Error('等待转写完成超时')
  }

  actions.handle('import_audio', async (args) => {
    if (!args || typeof args.path !== 'string' || !args.path.trim()) {
      return fail('bad_args', 'path 必填，且必须是本机绝对路径')
    }
    return ok(
      await api('/api/actions/import_audio_path', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: args.path }),
      }),
    )
  })

  actions.handle('start_transcription', async (args) => {
    if (!args || typeof args.audioId !== 'string') return fail('bad_args', 'audioId 必填')
    const language = languageOf(args.language)
    if (!language) return fail('bad_args', 'language 只能是 en 或 zh')
    return ok(
      await api('/api/actions/start_transcription', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ audioId: args.audioId, language }),
      }),
    )
  })

  // 一步完成：按路径导入 -> 开始转写 -> 等待完成（默认等待并报告进度）。
  actions.handle('transcribe_audio', async (args, call) => {
    if (!args || typeof args.path !== 'string' || !args.path.trim()) {
      return fail('bad_args', 'path 必填，且必须是本机绝对路径')
    }
    const language = languageOf(args.language)
    if (!language) return fail('bad_args', 'language 只能是 en 或 zh')
    const imported = await api('/api/actions/import_audio_path', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: args.path }),
    })
    const job = await api('/api/actions/start_transcription', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audioId: imported.audioId, language }),
    })
    if (args.wait === false) return ok({ audioId: imported.audioId, job })
    const finished = await waitForJob(job.id, 600000, call && call.progress)
    return ok({ audioId: imported.audioId, job: finished })
  })

  actions.handle('get_transcript', async (args) => {
    if (!args || typeof args.jobId !== 'string' || !args.jobId) return fail('bad_args', 'jobId 必填')
    return ok(await api('/api/actions/get_transcript?jobId=' + encodeURIComponent(args.jobId)))
  })

  actions.handle('export_srt', async (args) => {
    if (!args || typeof args.jobId !== 'string' || !args.jobId) return fail('bad_args', 'jobId 必填')
    if (typeof args.path !== 'string' || !args.path.trim()) return fail('bad_args', 'path 必填，且必须是本机绝对路径')
    return ok(
      await api('/api/actions/export_srt_path', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jobId: args.jobId, path: args.path }),
      }),
    )
  })

  actions.handle('cancel_transcription', async (args) => {
    if (!args || typeof args.jobId !== 'string' || !args.jobId) return fail('bad_args', 'jobId 必填')
    return ok(
      await api('/api/actions/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jobId: args.jobId }),
      }),
    )
  })

  actions.handle('search_history', async (args) => {
    const query = args && typeof args.query === 'string' ? args.query : ''
    return ok(await api('/api/history?q=' + encodeURIComponent(query)))
  })
})()
