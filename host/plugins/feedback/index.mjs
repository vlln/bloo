// Standalone Cordis plugin: `ctx.feedback` (Trajectory-Aware Feedback Foundation).
// Exposes `POST /whale/feedback/bundle` via `ctx.whaleHttp` and registers `feedback` in `ctx.manifest`.
// Spec: docs/3-architecture/feedback.md.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readHeadChain } from '../../lib/head-chain.mjs'
import { defineDescriptor } from '../../protocol/manifest.mjs'
import { buildFeedbackBundle, collectRecentErrors, FEEDBACK_SCHEMA_VERSION } from './bundle.mjs'

const require = createRequire(import.meta.url)
const pkg = require('../../package.json')

export const name = 'whale-feedback'

export const manifestDescriptor = defineDescriptor({
  id: 'feedback',
  category: 'runtime',
  order: 90,
  uri: 'whale://settings',
  summary: '轨迹感知反馈地基（三层脱敏诊断包与可替换投递）',
  doc: [
    '反馈地基提供确定性的三层证据包（feedback.v1），经 POST /gateway/feedback/bundle 生成：',
    '- Tier 0（运行态诊断）：版本、OS、路由/错误码、脱敏 Manifest 摘要、最近错误日志。',
    '- Tier 1（结构化轨迹骨架，默认）：最近 N 轮 turn/tool 调用骨架与耗时/错误态，不含私聊正文。',
    '- Tier 2（完整轨迹切片，显式勾选）：选中窗口的对话与工具入参出参，经纯函数脱敏并由用户预览编辑后导出。',
    '所有敏感路径与凭据均由纯函数剥离；未来可在此地基上挂接本地反思 Skill/Agent 做脱敏压缩与 Eval 回流。',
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
