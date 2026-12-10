// Unified Rich Card protocol (`CardRecord`), `CardStore` JSONL persistence,
// artifact-to-card builder, and deterministic plain-text channel degradation.
// Single source of truth: docs/3-architecture/rich-cards.md
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { formatWhaleUri, isWhaleUri, stripWhaleLinks } from './whale-uri.mjs'

export const CARD_MODES = Object.freeze(['structured', 'html'])
export const CARD_STATUSES = Object.freeze(['active', 'pending', 'resolved', 'expired', 'cancelled'])
export const CARD_CAPABILITIES = Object.freeze([
  'card:structured',
  'card:interactive',
  'card:update',
  'card:html',
  'card:app_nav',
])

const VALID_MODES = new Set(CARD_MODES)
const VALID_STATUSES = new Set(CARD_STATUSES)
const VALID_ACTION_KINDS = new Set(['open', 'submit', 'approve'])
const VALID_ACTION_STYLES = new Set(['primary', 'secondary', 'danger'])
const VALID_STEP_STATES = new Set(['done', 'running', 'pending', 'failed'])
const VALID_INPUT_KINDS = new Set(['single_select', 'multi_select', 'text'])

function cleanStr(val, maxLen = 4000) {
  if (typeof val !== 'string') return ''
  const trimmed = val.trim()
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function normalizeAction(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null
  const label = cleanStr(raw.label, 80)
  if (!label) return null
  const id = cleanStr(raw.id, 80) || `act_${idx + 1}`
  const kind = VALID_ACTION_KINDS.has(raw.kind) ? raw.kind : (raw.target ? 'open' : 'submit')
  const style = VALID_ACTION_STYLES.has(raw.style) ? raw.style : (idx === 0 ? 'primary' : 'secondary')
  const target = kind === 'open' ? cleanStr(raw.target, 1000) : ''
  const payload = raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload) ? raw.payload : undefined
  return {
    id,
    label,
    style,
    kind,
    ...(target ? { target } : {}),
    ...(payload ? { payload } : {}),
  }
}

function normalizeFields(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (const f of raw.slice(0, 12)) {
    if (!f || typeof f !== 'object') continue
    const label = cleanStr(f.label, 60)
    const value = cleanStr(String(f.value ?? ''), 300)
    if (label && value) out.push({ label, value })
  }
  return out.length ? out : undefined
}

function normalizeItems(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (let i = 0; i < Math.min(raw.length, 30); i += 1) {
    const it = raw[i]
    if (!it || typeof it !== 'object') continue
    const title = cleanStr(it.title, 200)
    if (!title) continue
    const subtitle = cleanStr(it.subtitle, 400)
    const url = cleanStr(it.url, 1000)
    const thumbnail = cleanStr(it.thumbnail, 1000)
    const action = it.action ? normalizeAction(it.action, i) : null
    out.push({
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(url ? { url } : {}),
      ...(thumbnail ? { thumbnail } : {}),
      ...(action ? { action } : {}),
    })
  }
  return out.length ? out : undefined
}

function normalizeSteps(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (const s of raw.slice(0, 20)) {
    if (!s || typeof s !== 'object') continue
    const label = cleanStr(s.label, 160)
    if (!label) continue
    const state = VALID_STEP_STATES.has(s.state) ? s.state : 'pending'
    const detail = cleanStr(s.detail, 300)
    out.push({ label, state, ...(detail ? { detail } : {}) })
  }
  return out.length ? out : undefined
}

function normalizeFile(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const path = cleanStr(raw.path ?? raw.pathOrUrl, 1000)
  if (!path) return undefined
  const name = cleanStr(raw.name, 200) || path.split('/').pop() || 'file'
  const mime = cleanStr(raw.mime, 120)
  return { path, name, ...(mime ? { mime } : {}) }
}

function normalizeInputs(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (let i = 0; i < Math.min(raw.length, 10); i += 1) {
    const inp = raw[i]
    if (!inp || typeof inp !== 'object') continue
    const name = cleanStr(inp.name, 80) || `field_${i + 1}`
    const label = cleanStr(inp.label, 120) || name
    const kind = VALID_INPUT_KINDS.has(inp.kind) ? inp.kind : 'single_select'
    const options = Array.isArray(inp.options)
      ? inp.options
          .map((opt) => {
            if (typeof opt === 'string') {
              const v = cleanStr(opt, 120)
              return v ? { value: v, label: v } : null
            }
            if (!opt || typeof opt !== 'object') return null
            const value = cleanStr(String(opt.value ?? opt.label ?? ''), 120)
            const lbl = cleanStr(String(opt.label ?? opt.value ?? ''), 160)
            return value && lbl ? { value, label: lbl } : null
          })
          .filter(Boolean)
      : undefined
    const placeholder = cleanStr(inp.placeholder, 160)
    out.push({
      name,
      label,
      kind,
      ...(options?.length ? { options } : {}),
      ...(inp.default !== undefined ? { default: inp.default } : {}),
      ...(placeholder ? { placeholder } : {}),
    })
  }
  return out.length ? out : undefined
}

function normalizeActions(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = raw.slice(0, 4).map((a, i) => normalizeAction(a, i)).filter(Boolean)
  return out.length ? out : undefined
}

/**
 * Normalize and validate a `CardRecord` from raw tool input or stored snapshot.
 * @param {Record<string, unknown>} raw
 * @param {{ now?: () => string }} [opts]
 */
export function normalizeCardRecord(raw = {}, { now = () => new Date().toISOString() } = {}) {
  const title = cleanStr(raw?.title, 200)
  const summary = cleanStr(raw?.summary, 600)
  if (!title) throw new Error('card requires a non-empty title')
  if (!summary) throw new Error('card requires a non-empty summary')

  // mode 推断：调用方给了 html/html_path 却漏写 mode 是高频模型失误（2026-12-04 实证：
  // 「泡泡场」交互卡被静默降级成空壳 structured 卡）。载荷里有 html 内容却按
  // structured 归一化等于把卡的核心扔掉，比报错更糟——此处显式推断为 html。
  const declared = VALID_MODES.has(raw?.mode) ? raw.mode : undefined
  const mode = declared ?? (cleanStr(raw?.html, 64) || cleanStr(raw?.html_path ?? raw?.htmlPath, 1000) ? 'html' : 'structured')
  const fields = normalizeFields(raw?.fields)
  const markdown = cleanStr(raw?.markdown, 12000) || undefined
  const items = normalizeItems(raw?.items)
  const steps = normalizeSteps(raw?.steps)
  const file = normalizeFile(raw?.file)
  const inputs = normalizeInputs(raw?.inputs)
  const actions = normalizeActions(raw?.actions)

  const hasInteractive = Boolean(
    (inputs && inputs.length > 0)
    || (actions && actions.some((a) => a.kind === 'submit' || a.kind === 'approve')),
  )
  const defaultStatus = hasInteractive ? 'pending' : 'active'
  const status = VALID_STATUSES.has(raw?.status) ? raw.status : defaultStatus

  const ts = now()
  const cardId = cleanStr(raw?.card_id ?? raw?.cardId, 120) || `card_${randomUUID().slice(0, 12)}`
  const channelId = cleanStr(raw?.channel_id ?? raw?.channelId ?? raw?.channel, 80) || undefined
  const html = mode === 'html' ? cleanStr(raw?.html, 64000) || undefined : undefined
  const htmlPath = mode === 'html' ? cleanStr(raw?.html_path ?? raw?.htmlPath, 1000) || undefined : undefined
  if (mode === 'html' && !html && !htmlPath) {
    throw new Error('html card requires a non-empty html or html_path')
  }
  const rawHeight = Number(raw?.height)
  const height = mode === 'html' && Number.isFinite(rawHeight)
    ? Math.max(120, Math.min(560, Math.round(rawHeight)))
    : (mode === 'html' ? 240 : undefined)
  let state
  if (raw?.state && typeof raw.state === 'object' && !Array.isArray(raw.state)) {
    const serialized = JSON.stringify(raw.state)
    if (serialized.length > 32768) {
      throw new Error('card state exceeds 32KB limit')
    }
    state = raw.state
  }
  const resolvedSummary = cleanStr(raw?.resolved_summary ?? raw?.resolvedSummary, 300) || undefined
  const resolvedPayload = raw?.resolved_payload && typeof raw.resolved_payload === 'object' ? raw.resolved_payload : undefined

  return {
    card_id: cardId,
    mode,
    title,
    summary,
    status,
    ...(channelId ? { channel_id: channelId } : {}),
    ...(fields ? { fields } : {}),
    ...(markdown ? { markdown } : {}),
    ...(items ? { items } : {}),
    ...(steps ? { steps } : {}),
    ...(file ? { file } : {}),
    ...(inputs ? { inputs } : {}),
    ...(actions ? { actions } : {}),
    ...(html ? { html } : {}),
    ...(htmlPath ? { html_path: htmlPath } : {}),
    ...(height ? { height } : {}),
    ...(state ? { state } : {}),
    ...(resolvedSummary ? { resolved_summary: resolvedSummary } : {}),
    ...(resolvedPayload ? { resolved_payload: resolvedPayload } : {}),
    created_at: cleanStr(raw?.created_at ?? raw?.createdAt, 64) || ts,
    updated_at: cleanStr(raw?.updated_at ?? raw?.updatedAt, 64) || ts,
  }
}

/**
 * Build a unified structured `CardRecord` for `artifact_deliver` outputs.
 */
export function buildArtifactCard({ artifactId, title, summary, path, goalTitle, mime, channelId, createdAt } = {}) {
  const cleanTitle = cleanStr(title, 200) || '产物文件'
  const cleanSummary = cleanStr(summary, 600) || `已生成「${cleanTitle}」`
  const fields = goalTitle ? [{ label: '所属目标', value: cleanStr(goalTitle, 120) }] : undefined
  const isTextReadable = /\.(md|markdown|txt|json|csv|yaml|yml|log)$/i.test(String(path || ''))
  return normalizeCardRecord({
    card_id: artifactId ? `art_${String(artifactId).replace(/^art_/, '')}` : undefined,
    mode: 'structured',
    title: cleanTitle,
    summary: cleanSummary,
    status: 'active',
    ...(channelId ? { channel_id: channelId } : {}),
    ...(createdAt ? { created_at: createdAt, updated_at: createdAt } : {}),
    ...(fields ? { fields } : {}),
    file: { path, name: cleanTitle, ...(mime ? { mime } : {}) },
    actions: [
      {
        id: 'open_artifact',
        label: isTextReadable ? '阅读全文' : '打开文件',
        style: 'primary',
        kind: 'open',
        target: path,
      },
    ],
  })
}

/**
 * Build a lightweight single-line receipt card for newly created persistent objects
 * (`goal_create` / `schedule_create`), giving deterministic in-chat observability and
 * one-click `whale://` navigation without flooding the conversation with heavy cards.
 */
export function buildObjectReceiptCard({ kind, id, title, detail, channelId = 'desktop', createdAt } = {}) {
  const safeKind = kind === 'schedule' ? 'schedule' : 'goal'
  const cleanId = cleanStr(id, 120)
  const cleanTitle = cleanStr(title, 160) || (safeKind === 'schedule' ? '定时任务' : '目标')
  const cleanDetail = cleanStr(detail, 240)
  const target = cleanId ? formatWhaleUri(safeKind, [cleanId]) : formatWhaleUri(safeKind)
  const summary = cleanDetail || (safeKind === 'schedule' ? `已设定时：${cleanTitle}` : `已创建目标：${cleanTitle}`)
  return normalizeCardRecord({
    card_id: `rcpt_${safeKind}_${cleanId || randomUUID().slice(0, 8)}`,
    mode: 'structured',
    title: cleanTitle,
    summary,
    status: 'active',
    ...(channelId ? { channel_id: channelId } : {}),
    ...(createdAt ? { created_at: createdAt, updated_at: createdAt } : {}),
    actions: [
      {
        id: 'open_object',
        label: '查看',
        style: 'secondary',
        kind: 'open',
        target,
      },
    ],
  })
}

const STEP_GLYPH = { done: '✓', running: '▸', pending: '·', failed: '✗' }

/**
 * Deterministic progressive degradation for plain-text IM channels (WeChat, iMessage, etc.).
 * Drops in-app `whale://` (and legacy `app://`) addresses and open actions, renders lists/steps/options cleanly, and preserves title + summary.
 * @param {ReturnType<typeof normalizeCardRecord>} card
 */
export function degradeCardToText(card) {
  if (!card || typeof card !== 'object') return ''
  const lines = [`【${card.title}】`]
  if (card.summary) lines.push(card.summary)
  if (card.status === 'resolved' && card.resolved_summary) {
    lines.push(card.resolved_summary)
    return stripWhaleLinks(lines.join('\n'))
  }
  if (card.markdown) lines.push(card.markdown)
  if (Array.isArray(card.fields) && card.fields.length) {
    lines.push(card.fields.map((f) => `${f.label}：${f.value}`).join(' · '))
  }
  if (Array.isArray(card.items) && card.items.length) {
    card.items.forEach((it, idx) => {
      const head = `${idx + 1}. ${it.title}${it.subtitle ? ` — ${it.subtitle}` : ''}`
      lines.push(it.url && !isWhaleUri(it.url) ? `${head}\n   ${it.url}` : head)
    })
  }
  if (Array.isArray(card.steps) && card.steps.length) {
    for (const s of card.steps) {
      lines.push(`${STEP_GLYPH[s.state] || '·'} ${s.label}${s.detail ? `（${s.detail}）` : ''}`)
    }
  }
  if (Array.isArray(card.inputs) && card.inputs.length) {
    for (const inp of card.inputs) {
      if (Array.isArray(inp.options) && inp.options.length) {
        lines.push(`${inp.label}：${inp.options.map((o, i) => `${i + 1}. ${o.label}`).join(' / ')}`)
      } else {
        lines.push(`${inp.label}：（请直接回复内容）`)
      }
    }
  }
  const submitActions = (Array.isArray(card.actions) ? card.actions : []).filter(
    (a) => a.kind === 'submit' || a.kind === 'approve',
  )
  if (submitActions.length) {
    lines.push(`可选操作：${submitActions.map((a) => a.label).join(' / ')}（直接回复即可）`)
  }
  return stripWhaleLinks(lines.join('\n'))
}

/**
 * Append-only JSONL-backed in-memory `CardStore` (survives restarts & HEAD rotations).
 * @param {string} [filePath] - Optional path to `cards.jsonl`; omit for pure in-memory store.
 */
export function createCardStore(filePath = '') {
  const byId = new Map()
  const order = []

  function remember(card) {
    const existed = byId.has(card.card_id)
    byId.set(card.card_id, card)
    if (!existed) order.push(card.card_id)
  }

  function appendDisk(card) {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      appendFileSync(filePath, `${JSON.stringify(card)}\n`, 'utf8')
    } catch {
      // Non-fatal persistence error; in-memory state stays authoritative for current run.
    }
  }

  if (filePath && existsSync(filePath)) {
    try {
      const lines = readFileSync(filePath, 'utf8').split('\n')
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed?.card_id && parsed?.title && parsed?.summary) {
            remember(parsed)
          }
        } catch {
          // Skip torn tail line.
        }
      }
    } catch {
      // Ignore unreadable store file on cold boot.
    }
  }

  return {
    create(raw) {
      const card = normalizeCardRecord(raw)
      remember(card)
      appendDisk(card)
      return card
    },
    upsert(raw) {
      const id = cleanStr(raw?.card_id ?? raw?.cardId, 120)
      if (id && byId.has(id)) {
        return this.update(id, raw)
      }
      return this.create(raw)
    },
    update(cardId, patch = {}) {
      const existing = byId.get(cardId)
      if (!existing) return null
      const merged = normalizeCardRecord({
        ...existing,
        ...patch,
        card_id: existing.card_id,
        created_at: existing.created_at,
        updated_at: new Date().toISOString(),
        ...(patch?.state && existing.state ? { state: { ...existing.state, ...patch.state } } : {}),
      })
      remember(merged)
      appendDisk(merged)
      return merged
    },
    resolve(cardId, { actionId, label, values, summary } = {}) {
      const existing = byId.get(cardId)
      if (!existing) return { ok: false, reason: 'card_not_found' }
      if (existing.status === 'resolved' || existing.status === 'cancelled' || existing.status === 'expired') {
        return { ok: false, alreadySettled: true, reason: `card_already_${existing.status}`, card: existing }
      }
      const inputByName = new Map((existing.inputs ?? []).map((inp) => [inp.name, inp]))
      const valueSummary = values && typeof values === 'object' && inputByName.size > 0
        ? Object.entries(values)
            .filter(([k]) => inputByName.has(k))
            .map(([k, v]) => {
              const inp = inputByName.get(k)
              const fieldLabel = inp?.label || k
              const optionLabelOf = (rawVal) => {
                const s = String(rawVal ?? '').trim()
                if (!s) return ''
                const match = inp?.options?.find((opt) => opt.value === s)
                return match?.label || s
              }
              const formatted = Array.isArray(v)
                ? v.map(optionLabelOf).filter(Boolean).join('、')
                : optionLabelOf(v)
              return formatted ? `${fieldLabel}：${formatted}` : ''
            })
            .filter(Boolean)
            .join('；')
        : ''
      const resolvedSummary = cleanStr(summary, 300)
        || (label && valueSummary ? `${label}（${valueSummary}）`
          : label ? label
            : valueSummary ? valueSummary
              : '已处理')
      const resolvedPayload = {
        ...(actionId ? { actionId } : {}),
        ...(label ? { label } : {}),
        ...(values && typeof values === 'object' ? { values } : {}),
      }
      const updated = this.update(cardId, {
        status: 'resolved',
        resolved_summary: resolvedSummary,
        resolved_payload: resolvedPayload,
      })
      return { ok: true, card: updated }
    },
    get(cardId) {
      return byId.get(cardId) ?? null
    },
    list(limit = 200) {
      const ids = order.slice(-Math.max(1, limit))
      return ids.map((id) => byId.get(id)).filter(Boolean)
    },
  }
}
