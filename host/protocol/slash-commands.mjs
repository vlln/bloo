// Deterministic cross-channel slash commands (executed before LLM so they work
// from Desktop, Feishu, QuickCapture, or any channel even when the active model is down).

const MODEL_CMD_RE = /^\/model(?:\s+(.+))?$/i

export function parseSlashCommand(text) {
  const clean = String(text || '').trim()
  const m = clean.match(MODEL_CMD_RE)
  if (m) {
    return { command: 'model', arg: String(m[1] || '').trim() }
  }
  return null
}

function formatModelEntry(m) {
  const prov = m.providerName || m.provider || ''
  const label = m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id
  return prov ? `${prov} / ${label}` : label
}

export function resolveModelQuery(models = [], query = '') {
  const q = String(query || '').trim()
  if (!q) return { ok: false, error: '请指定模型编号或名称' }
  if (/^\d+$/.test(q)) {
    const idx = Number(q) - 1
    if (idx >= 0 && idx < models.length) return { ok: true, model: models[idx] }
    return { ok: false, error: `编号 ${q} 超出范围（共 ${models.length} 个可用模型）` }
  }
  const lower = q.toLowerCase()
  const exact = models.find((m) => {
    const full = `${m.provider}/${m.id}`.toLowerCase()
    return m.id.toLowerCase() === lower || String(m.label || '').toLowerCase() === lower || full === lower
  })
  if (exact) return { ok: true, model: exact }
  const partial = models.filter((m) => {
    const hay = `${m.provider} ${m.providerName || ''} ${m.id} ${m.label || ''}`.toLowerCase()
    return hay.includes(lower)
  })
  if (partial.length === 1) return { ok: true, model: partial[0] }
  if (partial.length > 1) {
    const list = partial.slice(0, 6).map((m) => formatModelEntry(m)).join('、')
    return { ok: false, error: `匹配到多个模型：${list}，请写更具体或用编号` }
  }
  return { ok: false, error: `未找到模型「${q}」，发送 /model 查看可用列表` }
}

/**
 * Execute a deterministic slash command against the Host model-auth endpoint.
 * Returns `{ handled: false }` if `text` is not a supported slash command,
 * or `{ handled: true, command, replyText }` on completion.
 */
export async function executeSlashCommand({ text, fetchModelAuth, selectModel } = {}) {
  const parsed = parseSlashCommand(text)
  if (!parsed) return { handled: false }

  if (parsed.command === 'model') {
    if (typeof fetchModelAuth !== 'function' || typeof selectModel !== 'function') {
      return { handled: true, command: 'model', replyText: '当前宿主尚未就绪，暂无法查询或切换模型。' }
    }
    let snap
    try {
      snap = await fetchModelAuth()
    } catch (err) {
      return { handled: true, command: 'model', replyText: `读取模型列表失败：${err instanceof Error ? err.message : String(err)}` }
    }
    const models = Array.isArray(snap?.models) ? snap.models : []
    const cur = snap?.selection || {}
    const curHit = models.find((m) => m.id === cur.model && (!cur.provider || m.provider === cur.provider))
    const curText = curHit
      ? formatModelEntry(curHit)
      : (cur.model ? `${cur.provider ? `${cur.provider} / ` : ''}${cur.model}` : '未设置')

    if (!parsed.arg) {
      if (models.length === 0) {
        return {
          handled: true,
          command: 'model',
          replyText: `当前模型：${curText}\n暂无可切换的已配置模型，请在桌面端「设置 → 连接 → 模型接入」添加服务商。`,
        }
      }
      const lines = [
        `当前模型：${curText}`,
        '可用模型（回复 /model 编号或名称切换）：',
        ...models.map((m, i) => {
          const mark = m.id === cur.model && (!cur.provider || m.provider === cur.provider) ? '（当前）' : ''
          return `${i + 1}. ${formatModelEntry(m)}${mark}`
        }),
      ]
      return { handled: true, command: 'model', replyText: lines.join('\n') }
    }

    const matched = resolveModelQuery(models, parsed.arg)
    if (!matched.ok) {
      return { handled: true, command: 'model', replyText: matched.error }
    }
    try {
      await selectModel({ provider: matched.model.provider, model: matched.model.id })
      return {
        handled: true,
        command: 'model',
        switchedTo: matched.model,
        replyText: `已切换模型为：${formatModelEntry(matched.model)}`,
      }
    } catch (err) {
      return {
        handled: true,
        command: 'model',
        replyText: `切换模型失败：${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  return { handled: false }
}
