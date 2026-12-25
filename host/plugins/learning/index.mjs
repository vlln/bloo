// Standalone Cordis plugin: ctx.learning (Draft-Confirmed Continuous Learning · M5 §2).
// Saves SKILL.md proposals as drafts under <WHALE_HOME>/learning/drafts/
// and delivers an interactive approval card to main chat. Nothing touches live skills
// until the owner explicitly accepts the draft on the card.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'
import { dirname, join, resolve, sep } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { runRoutineSession } from '../../lib/routine-session.mjs'
import { normalizeCardRecord } from '../../protocol/cards.mjs'

import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-learning'
export const manifestDescriptor = defineDescriptor({
  id: 'learning',
  category: 'runtime',
  order: 70,
  uri: 'whale://memory',
  summary: '草稿审批制的持续学习与技能沉淀闭环',
  tools: ['learning_propose'],
  doc: '通过 learning_propose 或后台 learning:review 产出 SKILL.md 技能草稿，并在主对话发出交互审批卡；仅在用户显式采纳后原子落盘生效，绝不静默改正式技能目录。',
})
export const LEARNING_KINDS = Object.freeze(['skill'])
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/

function atomicWrite(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, filePath)
}

function assertInside(rootDir, targetPath) {
  const absRoot = resolve(rootDir)
  const absTarget = resolve(targetPath)
  if (absTarget !== absRoot && !absTarget.startsWith(`${absRoot}${sep}`)) {
    throw new Error(`Target path escapes allowed root: ${targetPath}`)
  }
  return absTarget
}

export function normalizeTargetName(kind, rawName) {
  const clean = String(rawName ?? '').trim()
  if (!SAFE_SLUG.test(clean)) {
    throw new Error(`Invalid ${kind} name "${clean}": must match ${SAFE_SLUG}`)
  }
  return clean
}

function makeDraftId(ms) {
  return `drf_${ms.toString(36)}_${randomBytes(3).toString('hex')}`
}

export function createLearningService(options = {}) {
  const whaleHome = resolveWhaleHome(options)
  const rootDir = resolve(options.rootDir || join(whaleHome, 'learning'))
  const draftsDir = join(rootDir, 'drafts')
  const backupsDir = join(rootDir, 'backups')
  const skillsDir = resolve(options.skillsDir || join(whaleHome, 'skills'))
  const now = () => Number(options.now?.() ?? Date.now())
  const onDeliverCard = typeof options.onDeliverCard === 'function' ? options.onDeliverCard : null

  function draftPath(draftId) {
    const id = String(draftId ?? '').trim()
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) throw new Error(`Invalid draftId: ${draftId}`)
    return assertInside(draftsDir, join(draftsDir, `${id}.json`))
  }

  function resolveLiveTargetPath(kind, targetName) {
    if (kind === 'skill') {
      return assertInside(skillsDir, join(skillsDir, targetName, 'SKILL.md'))
    }
    throw new Error(`Unsupported learning kind: ${kind}`)
  }

  function readDraftRaw(draftId) {
    const file = draftPath(draftId)
    if (!existsSync(file)) throw new Error(`Draft not found: ${draftId}`)
    return JSON.parse(readFileSync(file, 'utf8'))
  }

  function saveDraftRaw(draft) {
    atomicWrite(draftPath(draft.draftId), `${JSON.stringify(draft, null, 2)}\n`)
  }

  function propose(input = {}) {
    const kind = String(input.kind || '').trim()
    if (!LEARNING_KINDS.includes(kind)) {
      throw new Error(`Invalid learning kind "${kind}"; expected one of ${LEARNING_KINDS.join(', ')}`)
    }
    const targetName = normalizeTargetName(kind, input.name)
    const summary = String(input.summary ?? '').trim()
    const content = String(input.content ?? '').trim()
    const reason = String(input.reason ?? '').trim()
    if (!summary) throw new Error('Learning proposal summary is required')
    if (!content) throw new Error('Learning proposal content is required')

    const ms = now()
    const draftId = makeDraftId(ms)
    const refs = Array.isArray(input.refs) ? input.refs.map((r) => String(r).trim()).filter(Boolean) : []
    const draft = {
      draftId,
      kind,
      name: targetName,
      summary,
      content,
      reason,
      refs,
      status: 'pending',
      createdAt: new Date(ms).toISOString(),
    }

    const card = normalizeCardRecord({
      card_id: `crd_learn_${draftId}`,
      mode: 'structured',
      title: `新技能草稿：${targetName}`,
      summary,
      markdown: [
        reason ? `> ${reason}` : '',
        '```markdown\n' + content + '\n```',
      ].filter(Boolean).join('\n\n'),
      actions: [
        { id: 'discard', label: '丢弃', style: 'secondary', payload: { learningDraftId: draftId, decision: 'discard' } },
        { id: 'accept', label: '采纳生效', style: 'primary', payload: { learningDraftId: draftId, decision: 'accept' } },
      ],
      channelId: 'desktop',
    })
    draft.cardId = card.card_id
    saveDraftRaw(draft)
    if (onDeliverCard) onDeliverCard(card)
    return { draft, card }
  }

  function getDraft(draftId) {
    const draft = readDraftRaw(draftId)
    const targetPath = resolveLiveTargetPath(draft.kind, draft.name)
    const existingContent = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : null
    return { ...draft, existingContent }
  }

  function listDrafts(status = '') {
    if (!existsSync(draftsDir)) return []
    const wantStatus = String(status || '').trim()
    const out = []
    for (const file of readdirSync(draftsDir)) {
      if (!file.endsWith('.json')) continue
      try {
        const draft = JSON.parse(readFileSync(join(draftsDir, file), 'utf8'))
        if (wantStatus && draft.status !== wantStatus) continue
        out.push(draft)
      } catch {
        // Ignore malformed draft file.
      }
    }
    return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  function accept(draftId) {
    const draft = readDraftRaw(draftId)
    if (draft.status !== 'pending') {
      throw new Error(`Draft "${draftId}" is already ${draft.status}`)
    }
    const targetPath = resolveLiveTargetPath(draft.kind, draft.name)
    let backupPath = null
    if (existsSync(targetPath)) {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-')
      backupPath = assertInside(backupsDir, join(backupsDir, `${draft.name}.${stamp}.bak`))
      atomicWrite(backupPath, readFileSync(targetPath, 'utf8'))
    }
    atomicWrite(targetPath, `${draft.content.replace(/\s+$/, '')}\n`)

    draft.status = 'accepted'
    draft.resolvedAt = new Date(now()).toISOString()
    draft.appliedPath = targetPath
    if (backupPath) draft.backupPath = backupPath
    saveDraftRaw(draft)
    return draft
  }

  function discard(draftId) {
    const draft = readDraftRaw(draftId)
    if (draft.status !== 'pending') {
      throw new Error(`Draft "${draftId}" is already ${draft.status}`)
    }
    draft.status = 'discarded'
    draft.resolvedAt = new Date(now()).toISOString()
    saveDraftRaw(draft)
    return draft
  }

  return {
    rootDir,
    skillsDir,
    propose,
    getDraft,
    listDrafts,
    accept,
    discard,
  }
}

const DEFAULT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function learningToolSpecs(learning) {
  return [
    {
      name: 'learning_propose',
      description: 'Propose a reusable SKILL.md draft as an interactive approval card in main chat; takes effect once the owner accepts it.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['skill'], description: 'Draft target type (defaults to skill).' },
          name: { type: 'string', description: 'Lowercase slug name (a-z, 0-9, hyphens), e.g. weekly-digest.' },
          summary: { type: 'string', description: 'One-line summary shown on the chat approval card.' },
          content: { type: 'string', description: 'Full SKILL.md Markdown content.' },
          reason: { type: 'string', description: 'Why this pattern is worth saving based on real recent work.' },
          refs: { type: 'array', items: { type: 'string' }, description: 'Optional whale:// or memory file evidence anchors.' },
        },
        required: ['name', 'summary', 'content', 'reason'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        const { draft, card } = learning.propose({ kind: 'skill', ...args, author: 'whale' })
        return {
          ok: true,
          draftId: draft.draftId,
          cardId: card?.card_id || null,
          name: draft.name,
          status: draft.status,
        }
      },
    },
  ]
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

export async function handleLearningHttp(req, res, url, { learning }) {
  if (!learning) return false
  if (req.method === 'GET' && url.pathname === '/whale/learning/draft') {
    const id = url.searchParams.get('id')
    if (!id) {
      sendJson(res, 400, { ok: false, error: 'id is required' })
      return true
    }
    try {
      sendJson(res, 200, { ok: true, draft: learning.getDraft(id) })
    } catch (err) {
      sendJson(res, 404, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'GET' && url.pathname === '/whale/learning/drafts') {
    const status = url.searchParams.get('status') || ''
    sendJson(res, 200, { ok: true, drafts: learning.listDrafts(status) })
    return true
  }
  return false
}

export function apply(ctx, config = {}) {
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  let wsRegistrySvc = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
  let memorySvc = typeof ctx.get === 'function' ? ctx.get('memoryCqrs') : ctx.memoryCqrs
  let mattersSvc = typeof ctx.get === 'function' ? ctx.get('matters') : ctx.matters
  let routinesSvc = typeof ctx.get === 'function' ? ctx.get('routines') : ctx.routines
  let headSvc = typeof ctx.get === 'function' ? ctx.get('head') : ctx.head
  let backgroundReviewCards = null
  const service = createLearningService({
    ...config,
    onDeliverCard: (card) => {
      if (Array.isArray(backgroundReviewCards)) {
        backgroundReviewCards.push(card)
        return
      }
      ctx.emit?.('card/deliver', card)
    },
  })
  if (typeof ctx.provide === 'function') ctx.provide('learning', service)
  else ctx.learning = service

  if (typeof ctx.on === 'function') {
    ctx.on('card/action', ({ card, actionId }) => {
      const action = Array.isArray(card?.actions) ? card.actions.find((a) => a.id === actionId) : null
      const draftId = action?.payload?.learningDraftId
        || (typeof card?.card_id === 'string' && card.card_id.startsWith('crd_learn_') ? card.card_id.slice('crd_learn_'.length) : '')
      const decision = action?.payload?.decision || (actionId === 'accept' || actionId === 'discard' ? actionId : '')
      if (!draftId || (decision !== 'accept' && decision !== 'discard')) return
      try {
        if (decision === 'accept') service.accept(draftId)
        else service.discard(draftId)
      } catch (err) {
        ctx.logger?.warn?.(`[whale-learning] card action failed for ${draftId}: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  const defaultRunReview = async () => {
    const today = new Date().toISOString().slice(0, 10)
    const memoryRoot = memorySvc?.rootDir || join(resolveWhaleHome(config), 'memory')
    const recentNotes = memorySvc?.listNotes ? memorySvc.listNotes(7).map((n) => n.path) : []
    const doneMatters = mattersSvc?.list ? (mattersSvc.list({ status: 'done' }).matters || []).slice(0, 8) : []
    const existingDrafts = service.listDrafts('pending').map((d) => `${d.kind}/${d.name}`)
    const prompt = [
      `执行一次持续学习复盘（learning:review，日期：${today}）。`,
      '',
      `事实记忆目录（只读）：${memoryRoot}`,
      recentNotes.length ? `近期笔记：\n${recentNotes.map((p) => `- ${p}`).join('\n')}` : '近期笔记：（暂无）',
      doneMatters.length ? `近期已完成事项：\n${doneMatters.map((m) => `- ${m.title} (whale://matter/${m.id})`).join('\n')}` : '近期已完成事项：（暂无）',
      existingDrafts.length ? `已有待确认草稿：${existingDrafts.join(', ')}` : '已有待确认草稿：（暂无）',
    ].join('\n')

    const collected = []
    backgroundReviewCards = collected
    try {
      const res = await runRoutineSession({
        ctx,
        getSessionController: () => controllerSvc,
        getWorkspaceRegistry: () => wsRegistrySvc,
        workspaceDir: service.rootDir,
        workspaceName: '持续学习',
        agentPreset: 'whale-learning',
        agentId: 'learning',
        sessionPrefix: 'whale-learning-review',
        title: `复盘 · ${today}`,
        prompt,
      })
      if (collected.length > 0 && typeof headSvc?.injectInternalEvent === 'function') {
        const lines = collected.map((c) => `- ${c.title}：${c.summary || ''}`).join('\n')
        await headSvc.injectInternalEvent(
          `后台持续学习复盘新生成了 ${collected.length} 份技能草稿（尚未直接弹出卡片，待合适时机向用户说明并用 learning_propose 或引导查看）：\n${lines}`,
          { sourceKind: 'routine_report', attrs: { key: 'learning:review', title: '持续学习复盘' } },
        )
      }
      return res
    } finally {
      backgroundReviewCards = null
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['head'], (scoped) => {
      headSvc = scoped.head
      return () => { headSvc = null }
    })
    ctx.inject(['sessionController'], (scoped) => {
      controllerSvc = scoped.sessionController
      return () => { controllerSvc = null }
    })
    ctx.inject(['workspaceRegistry'], (scoped) => {
      wsRegistrySvc = scoped.workspaceRegistry
      return () => { wsRegistrySvc = null }
    })
    ctx.inject(['memoryCqrs'], (scoped) => {
      memorySvc = scoped.memoryCqrs
      return () => { memorySvc = null }
    })
    ctx.inject(['matters'], (scoped) => {
      mattersSvc = scoped.matters
      return () => { mattersSvc = null }
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url) => handleLearningHttp(req, res, url, { learning: service }),
    ))
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'learning',
      title: 'Learning',
      order: 60,
      routinePrefix: 'learning:',
      snapshot: () => {
        const drafts = service.listDrafts().slice(0, 30)
        return {
          skillsDir: service.skillsDir,
          browser: {
            title: `Drafts (${drafts.length})`,
            empty: 'No learning drafts yet. Click Run review to run a real background review session.',
            items: drafts.map((d) => ({
              key: d.draftId,
              label: `[${d.status}] ${d.kind === 'skill' ? `skill/${d.name}` : d.name}`,
              meta: `${String(d.createdAt || '').slice(0, 16).replace('T', ' ')}${d.appliedPath ? ` · applied` : ''}`,
              content: [
                `# ${d.summary}`,
                d.reason ? `> Reason: ${d.reason}` : '',
                d.refs?.length ? `Refs: ${d.refs.join(', ')}` : '',
                '---',
                d.content,
              ].filter(Boolean).join('\n\n'),
            })),
          },
        }
      },
      actions: [
        {
          id: 'learning.review',
          label: 'Run review',
          run: async () => {
            if (!routinesSvc?.trigger) throw new Error('Routines service unavailable')
            return routinesSvc.trigger('learning:review', {}, 'debug')
          },
        },
      ],
    }))
    ctx.inject(['routines'], (scoped) => {
      routinesSvc = scoped.routines
      return scoped.routines.register({
        key: 'learning:review',
        title: '持续学习复盘',
        agent: {
          id: 'learning',
          title: '持续学习',
        },
        description: '定期复盘近期结案目标与笔记，将可复用流程沉淀为技能草稿（经主对话审批卡确认后生效）。',
        deliver: 'silent',
        schedule: { kind: 'daily', hour: 4 },
        timeoutMs: 5 * 60_000,
        run: async ({ trigger, payload }) => {
          if (typeof config.runReview === 'function') {
            return config.runReview({ trigger, payload, learning: service })
          }
          return defaultRunReview()
        },
      })
    })
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => ({
        pendingDrafts: service.listDrafts?.()?.filter((d) => d.status === 'pending').length ?? 0,
      }),
    }))
  }
  return service
}
