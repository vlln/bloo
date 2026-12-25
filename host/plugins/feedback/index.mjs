// Standalone Cordis plugin: `ctx.feedback` (Trajectory-Aware Feedback Foundation).
// Exposes `POST /whale/feedback/bundle` via `ctx.whaleHttp` and registers `feedback` in `ctx.manifest`.
// Spec: docs/3-architecture/feedback.md.
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { readHeadChain } from '../../lib/head-chain.mjs'
import { defineDescriptor } from '../../protocol/manifest.mjs'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'
import {
  buildEvalSeedCandidate,
  buildFeedbackBundle,
  buildReflectionIssueDraft,
  collectRecentErrors,
  FEEDBACK_SCHEMA_VERSION,
  redactString,
} from './bundle.mjs'

const require = createRequire(import.meta.url)
const pkg = require('../../package.json')

export const name = 'whale-feedback'

export const manifestDescriptor = defineDescriptor({
  id: 'feedback',
  category: 'runtime',
  order: 90,
  uri: 'whale://settings',
  summary: '轨迹感知反馈地基（三层脱敏诊断包与本地反思闭环）',
  tools: ['feedback_inspect', 'feedback_propose'],
  doc: [
    '反馈地基提供确定性的三层证据包（feedback.v1），经 POST /gateway/feedback/bundle 或 feedback_inspect 生成：',
    '- Tier 0（运行态诊断）：版本、OS、路由/错误码、脱敏 Manifest 摘要、最近错误日志。',
    '- Tier 1（结构化轨迹骨架，默认）：最近 N 轮 turn/tool 调用骨架与耗时/错误态，不含私聊正文。',
    '- Tier 2（完整轨迹切片，显式勾选）：选中窗口的对话与工具入参出参，经纯函数脱敏。',
    '本地反思闭环：先调 `feedback_inspect` 归类「环境配置问题（env_config）」与「产品缺陷（product_defect）」，再调 `feedback_propose` 经用户确认卡批准后将脱敏草案与可选 Eval 种子写入 `<WHALE_HOME>/feedback/`；未批准绝不写盘。',
  ].join('\n'),
})

function defaultLogFiles() {
  const home = homedir()
  const runtimeDir = process.env.WHALE_RUNTIME
    || (process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'whale-girl')
      : join(home, '.whale', 'runtime'))
  return [
    { source: 'host', path: join(runtimeDir, 'logs', 'host.log') },
    { source: 'gateway', path: join(runtimeDir, 'logs', 'gateway.log') },
    { source: 'host', path: join(runtimeDir, 'host.log') },
    { source: 'gateway', path: join(runtimeDir, 'gateway.log') },
  ]
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

export const DEFAULT_FEEDBACK_ISSUE_URL = 'https://github.com/vlln/bloo/issues/new'

export function createFeedbackService({
  getHead = () => null,
  getController = () => null,
  getManifest = () => null,
  issueUrl = process.env.WHALE_FEEDBACK_ISSUE_URL ?? DEFAULT_FEEDBACK_ISSUE_URL,
  logFiles = defaultLogFiles(),
  appVersion = pkg.version || '0.0.0',
} = {}) {
  async function generateBundle(params = {}) {
    const tier = params.tier === 0 ? 0 : params.tier === 2 ? 2 : 1
    const manifest = getManifest()
    let manifestSummary = {}
    if (manifest && typeof manifest.list === 'function') {
      manifestSummary = {
        topics: manifest.list().map((t) => ({ id: t.id, category: t.category })),
      }
    }
    let sessions = []
    if (tier >= 1) {
      const head = getHead()
      const controller = getController()
      if (head && controller) {
        sessions = await readHeadChain(head, controller)
      }
    }
    const recentErrors = collectRecentErrors({ logFiles })
    const result = buildFeedbackBundle({
      tier,
      turns: params.turns,
      anchorMsgId: params.anchorMsgId,
      route: params.route,
      errorCode: params.errorCode,
      userNote: params.userNote,
      appVersion,
      manifestSummary,
      sessions,
      recentErrors,
    })
    return {
      ok: true,
      schemaVersion: FEEDBACK_SCHEMA_VERSION,
      ...result,
      ...(issueUrl ? { issueUrl } : {}),
    }
  }

  return {
    generateBundle,
    issueUrl: issueUrl || null,
  }
}

function atomicWriteText(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, filePath)
}

function safeDraftSlug(raw) {
  const slug = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || `reflection-${Date.now().toString(36)}`
}

const DEFAULT_TOOL_OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export function feedbackToolSpecs(feedbackService, { approval, getApproval, whaleHome } = {}) {
  const resolveApproval = () => (typeof getApproval === 'function' ? getApproval() : approval) ?? null
  const redactCtx = () => {
    const resolvedHome = whaleHome || resolveWhaleHome()
    return { homeDir: homedir(), whaleHome: resolvedHome }
  }

  return [
    {
      name: 'feedback_inspect',
      description: 'Read a deterministic redacted FeedbackBundle (Tier 0 diagnostics, Tier 1 structural trajectory, or Tier 2 redacted slice) for local root-cause analysis.',
      parameters: {
        type: 'object',
        properties: {
          tier: { type: 'integer', enum: [0, 1, 2], description: 'Evidence level: 0 diagnostics, 1 structural (default), 2 redacted slice.' },
          turns: { type: 'integer', description: 'Recent turns window to inspect.' },
          anchorMsgId: { type: 'string', description: 'Optional anchor message id for Tier 2 slice.' },
          userNote: { type: 'string', description: 'Optional problem description from user.' },
        },
        additionalProperties: false,
      },
      output: DEFAULT_TOOL_OUTPUT,
      async execute(args = {}) {
        if (!feedbackService || typeof feedbackService.generateBundle !== 'function') {
          return { ok: false, error: 'feedback_service_unavailable' }
        }
        return feedbackService.generateBundle({
          tier: args.tier ?? 1,
          turns: args.turns,
          anchorMsgId: args.anchorMsgId,
          userNote: args.userNote,
        })
      },
    },
    {
      name: 'feedback_propose',
      description: 'Propose saving a redacted reflection issue draft and optional minimal Eval seed under <WHALE_HOME>/feedback/. Always requests explicit user approval first; writes nothing unless approved.',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['env_config', 'product_defect'], description: 'Classification of the issue.' },
          title: { type: 'string', description: 'Concise redacted issue title.' },
          rootCause: { type: 'string', description: 'Root cause hypothesis and recommended fix.' },
          evalSeed: { type: 'object', additionalProperties: true, description: 'Optional minimal reproducible Eval seed aligned with evals/cases/*.json.' },
          userNote: { type: 'string', description: 'Optional user note (will be redacted).' },
        },
        required: ['category', 'title', 'rootCause'],
        additionalProperties: false,
      },
      output: DEFAULT_TOOL_OUTPUT,
      async execute(args = {}) {
        const ctx = redactCtx()
        const category = args.category === 'env_config' ? 'env_config' : 'product_defect'
        const safeTitle = redactString(String(args.title || 'Untitled reflection').trim(), ctx)
        const safeCause = redactString(String(args.rootCause || '').trim(), ctx)
        const evalSeed = args.evalSeed ? buildEvalSeedCandidate(args.evalSeed, ctx) : null

        let tier1Markdown = ''
        if (feedbackService && typeof feedbackService.generateBundle === 'function') {
          const t1 = await feedbackService.generateBundle({ tier: 1 }).catch(() => null)
          tier1Markdown = t1?.markdown || ''
        }

        const draftMarkdown = buildReflectionIssueDraft({
          category,
          title: safeTitle,
          rootCause: safeCause,
          tier1Markdown,
          evalSeed,
          userNote: args.userNote,
        }, ctx)

        const approvalSvc = resolveApproval()
        if (!approvalSvc || typeof approvalSvc.request !== 'function') {
          return {
            ok: false,
            approved: false,
            reason: 'approval_unavailable',
            draftMarkdown,
            ...(evalSeed ? { evalSeed } : {}),
          }
        }

        let decision = 'unavailable'
        try {
          decision = await approvalSvc.request({
            tool: 'feedback_propose',
            toolName: 'feedback_propose',
            title: safeTitle,
            summary: draftMarkdown,
            reason: safeCause,
          })
        } catch {
          return {
            ok: false,
            approved: false,
            reason: 'approval_error',
            draftMarkdown,
            ...(evalSeed ? { evalSeed } : {}),
          }
        }

        const outcome = typeof decision === 'string' ? decision : decision?.decision
        if (outcome !== 'allowed-once') {
          return {
            ok: false,
            approved: false,
            reason: String(outcome || 'rejected'),
            draftMarkdown,
            ...(evalSeed ? { evalSeed } : {}),
          }
        }

        const root = ctx.whaleHome
        const slug = `${safeDraftSlug(safeTitle)}-${Date.now().toString(36)}`
        const draftPath = join(root, 'feedback', 'drafts', `${slug}.md`)
        atomicWriteText(draftPath, `${draftMarkdown}\n`)

        let seedPath = null
        if (evalSeed) {
          seedPath = join(root, 'feedback', 'eval-seeds', `${evalSeed.id}.json`)
          atomicWriteText(seedPath, `${JSON.stringify(evalSeed, null, 2)}\n`)
        }

        return {
          ok: true,
          approved: true,
          draftPath,
          ...(seedPath ? { seedPath } : {}),
          ...(feedbackService?.issueUrl ? { issueUrl: feedbackService.issueUrl } : {}),
          draftMarkdown,
        }
      },
    },
  ]
}

export async function handleFeedbackHttp(req, res, url, { feedback, readBody }) {
  if (req.method === 'POST' && url.pathname === '/whale/feedback/bundle') {
    let body = {}
    try {
      const raw = await readBody(req, 64 * 1024)
      if (typeof raw === 'string') {
        body = raw ? JSON.parse(raw) : {}
      } else if (raw && typeof raw === 'object') {
        body = raw
      }
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_json' })
      return true
    }
    try {
      const payload = await feedback.generateBundle(body)
      sendJson(res, 200, payload)
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  return false
}

export function apply(ctx, config = {}) {
  let headSvc = null
  let controllerSvc = null
  let manifestSvc = null

  const service = createFeedbackService({
    getHead: () => headSvc,
    getController: () => controllerSvc,
    getManifest: () => manifestSvc,
    issueUrl: config.issueUrl ?? process.env.WHALE_FEEDBACK_ISSUE_URL ?? DEFAULT_FEEDBACK_ISSUE_URL,
  })

  if (typeof ctx.provide === 'function') ctx.provide('feedback', service)
  else ctx.feedback = service

  if (typeof ctx.inject === 'function') {
    ctx.inject(['head'], (scoped) => { headSvc = scoped.head; return () => { headSvc = null } })
    ctx.inject(['sessionController'], (scoped) => { controllerSvc = scoped.sessionController; return () => { controllerSvc = null } })
    ctx.inject(['manifest'], (scoped) => {
      manifestSvc = scoped.manifest
      const unregister = scoped.manifest.register({
        ...manifestDescriptor,
        state: () => ({
          schemaVersion: FEEDBACK_SCHEMA_VERSION,
          tiers: [0, 1, 2],
          issueUrlConfigured: Boolean(service.issueUrl),
        }),
      })
      return () => {
        unregister()
        manifestSvc = null
      }
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleFeedbackHttp(req, res, url, { feedback: service, readBody }),
    ))
  }

  return service
}
