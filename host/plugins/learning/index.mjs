// Standalone Cordis plugin: ctx.learning (Draft-Confirmed Continuous Learning · M5 §2).
// Saves skill and worker-template proposals as drafts under <DSH_HOME>/learning/drafts/
// and posts a proposal card to `ctx.feed`. Nothing touches live skills or templates until
// the owner explicitly accepts the draft in the Feed view.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'

export const name = 'whale-learning'
export const LEARNING_KINDS = Object.freeze(['skill', 'worker-template'])
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/

function defaultDshHome(config = {}) {
  return resolve(config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh'))
}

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
  if (kind === 'worker-template') {
    const normalized = clean.startsWith('worker-') ? clean : `worker-${clean}`
    if (!SAFE_SLUG.test(normalized)) {
      throw new Error(`Invalid worker-template name "${normalized}"`)
    }
    return normalized
  }
  return clean
}

function makeDraftId(ms) {
  return `drf_${ms.toString(36)}_${randomBytes(3).toString('hex')}`
}

export function createLearningService(options = {}) {
  const dshHome = defaultDshHome(options)
  const rootDir = resolve(options.rootDir || join(dshHome, 'learning'))
  const draftsDir = join(rootDir, 'drafts')
  const backupsDir = join(rootDir, 'backups')
  const skillsDir = resolve(options.skillsDir || join(dshHome, 'skills'))
  const workerTemplatesDir = resolve(options.workerTemplatesDir || join(dshHome, 'worker-templates'))
  const now = () => Number(options.now?.() ?? Date.now())
  const getFeed = typeof options.getFeed === 'function'
    ? options.getFeed
    : () => options.feed || null

  function draftPath(draftId) {
    const id = String(draftId ?? '').trim()
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) throw new Error(`Invalid draftId: ${draftId}`)
    return assertInside(draftsDir, join(draftsDir, `${id}.json`))
  }

  function resolveLiveTargetPath(kind, targetName) {
    if (kind === 'skill') {
      return assertInside(skillsDir, join(skillsDir, targetName, 'SKILL.md'))
    }
    if (kind === 'worker-template') {
      return assertInside(workerTemplatesDir, join(workerTemplatesDir, `${targetName}.md`))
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

    const feed = getFeed()
    let entry = null
    if (feed && typeof feed.post === 'function') {
      entry = feed.post({
        author: input.author || 'learning',
        kind: 'proposal',
        title: summary,
        body: reason ? `${summary}\n\n${reason}` : summary,
        refs,
        proposal: {
          draftId,
          targetKind: kind,
          targetName,
          status: 'pending',
        },
      })
      draft.entryId = entry.id
    }

    saveDraftRaw(draft)
    return { draft, entry }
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
    workerTemplatesDir,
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
      description: 'Propose a reusable SKILL.md or worker-template draft for the owner to review and accept in the Feed. Never writes directly to live skills.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['skill', 'worker-template'], description: 'Draft target type: skill or worker-template.' },
          name: { type: 'string', description: 'Lowercase slug name (a-z, 0-9, hyphens), e.g. weekly-digest.' },
          summary: { type: 'string', description: 'One-line summary shown in the Feed proposal card.' },
          content: { type: 'string', description: 'Full SKILL.md or worker template Markdown content.' },
          reason: { type: 'string', description: 'Why this pattern is worth saving based on real recent work.' },
          refs: { type: 'array', items: { type: 'string' }, description: 'Optional whale:// or memory file evidence anchors.' },
        },
        required: ['kind', 'name', 'summary', 'content', 'reason'],
        additionalProperties: false,
      },
      output: DEFAULT_OUTPUT,
      async execute(args) {
        const { draft, entry } = learning.propose({ ...args, author: 'whale' })
        return {
          ok: true,
          draftId: draft.draftId,
          entryId: entry?.id || null,
          name: draft.name,
          status: draft.status,
          note: 'Saved as a pending draft in the Feed; takes effect only after the owner accepts it.',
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
  let feedSvc = typeof ctx.get === 'function' ? ctx.get('feed') : ctx.feed
  const service = createLearningService({
    ...config,
    getFeed: () => feedSvc,
  })
  if (typeof ctx.provide === 'function') ctx.provide('learning', service)
  else ctx.learning = service

  if (typeof ctx.inject === 'function') {
    ctx.inject(['feed'], (scoped) => {
      feedSvc = scoped.feed
      return () => { feedSvc = null }
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url) => handleLearningHttp(req, res, url, { learning: service }),
    ))
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'learning',
      title: 'Learning',
      order: 60,
      snapshot: () => ({
        skillsDir: service.skillsDir,
        workerTemplatesDir: service.workerTemplatesDir,
        drafts: service.listDrafts().slice(0, 15),
      }),
      actions: [
        {
          id: 'learning.propose-test',
          label: 'Propose Test Skill Draft',
          params: [{ name: 'name', label: 'Skill slug', type: 'string', default: 'debug-demo-skill' }],
          run: (p) => {
            const slug = String(p.name || 'debug-demo-skill').trim()
            const res = service.propose({
              kind: 'skill',
              name: slug,
              summary: `调试测试技能草稿 (${slug})`,
              content: `---\nname: ${slug}\ndescription: Debug test skill draft\n---\n# ${slug}\n\nCreated from DSH Debug Console.`,
              reason: '通过 DSH 调试面一键生成，用于在「动态」页测试草稿预览与采纳/丢弃闭环。',
              author: 'learning',
            })
            scoped.debugRegistry.emit({ domain: 'learning', event: 'learning:proposed', summary: `Draft ${res.draft.draftId} (${slug})`, data: res.draft })
            return res
          },
        },
      ],
    }))
    ctx.inject(['routines'], (scoped) => scoped.routines.register({
      key: 'learning:review',
      title: '持续学习复盘',
      agent: {
        id: 'learning',
        title: '持续学习',
      },
      description: '定期复盘近期结案目标与笔记，将可复用流程沉淀为技能或执行器草稿（经「动态」确认后生效）。',
      deliver: 'silent',
      run: async ({ trigger, payload }) => {
        if (typeof config.runReview === 'function') {
          return config.runReview({ trigger, payload, learning: service })
        }
        return { skipped: true, reason: 'no_review_runner_configured' }
      },
    }))
  }
  return service
}
