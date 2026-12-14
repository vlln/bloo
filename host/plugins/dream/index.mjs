// Standalone Cordis plugin: ctx.dream (2-Stage Asynchronous Deep Inference & Self-Memory · M5 §3).
// Physical isolation boundary:
//   - Fact layer (<WHALE_HOME>/memory/) is strictly READ-ONLY to this plugin.
//   - Inference layer (<WHALE_HOME>/self/dreams/<YYYY-MM-DD>.md) stores evidence-anchored inferences.
//   - Self-memory layer (<WHALE_HOME>/self/SELF.md) stores her own experiences & growth notes.
// Pipeline is capped at 2 stages (Stage 1 breadth divergence -> Stage 2 critical falsification)
// to prevent diminishing returns and hallucination amplification, and stays thin for future ablation.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'
import { dirname, join, resolve, sep } from 'node:path'
import { runRoutineSession } from '../../lib/routine-session.mjs'

import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-dream'
export const manifestDescriptor = defineDescriptor({
  id: 'dream',
  category: 'runtime',
  order: 40,
  uri: 'whale://memory',
  summary: '2 阶异步反思（Dreaming）与物理隔离的自身记忆',
  tools: ['dream_publish'],
  doc: 'dream:reflect 负责 2 阶异步深度反思，产出写入 self/SELF.md 与 self/dreams/，与事实层 memory/ 物理隔离；有值得分享的洞察时最多发 1 条动态。用户可在 [记忆 → 日志/人格](whale://memory) 查看。',
})
export const DREAM_PERSPECTIVES = Object.freeze([
  'hidden-intent',
  'cross-link',
  'blind-spot',
])

const ALLOWED_SELF_PATH = /^(SELF\.md|dreams\/\d{4}-\d{2}-\d{2}\.md)$/

function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex')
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
    throw new Error(`Path escapes self root: ${targetPath}`)
  }
  return absTarget
}

export function validateSelfRelativePath(relPath) {
  const clean = String(relPath ?? '').trim().replace(/^\/+/, '')
  if (!ALLOWED_SELF_PATH.test(clean)) {
    throw new Error(`Disallowed self memory path: "${clean}"`)
  }
  return clean
}

function normalizeRefs(refs) {
  if (!Array.isArray(refs)) return []
  return [...new Set(refs.map((r) => String(r ?? '').trim()).filter(Boolean))]
}

function formatDreamMarkdown(date, insights) {
  const sections = [
    `# 做梦推断 · ${date}`,
    '',
    '> 推断层（基于事实原文的 2 阶异步反思，每条均附原文证据锚点，不写入事实记忆库）。',
    '',
  ]
  for (const item of insights) {
    sections.push(`## ${item.title || item.perspective || '推断'}`)
    sections.push('')
    sections.push(item.body.trim())
    sections.push('')
    sections.push(`- 视角：\`${item.perspective || 'general'}\``)
    sections.push(`- 证据：${item.refs.map((r) => `\`${r}\``).join(' · ')}`)
    if (item.critiqueNote) sections.push(`- 证伪核查：${item.critiqueNote}`)
    sections.push('')
  }
  return `${sections.join('\n').trimEnd()}\n`
}

export function createDreamService(options = {}) {
  const whaleHome = resolveWhaleHome(options)
  const rootDir = resolve(options.rootDir || join(whaleHome, 'self'))
  const dreamsDir = join(rootDir, 'dreams')
  const selfFilePath = join(rootDir, 'SELF.md')
  const now = () => Number(options.now?.() ?? Date.now())
  const getFeed = typeof options.getFeed === 'function' ? options.getFeed : () => options.feed || null

  function resolveFile(relPath) {
    const clean = validateSelfRelativePath(relPath)
    return { clean, absPath: assertInside(rootDir, join(rootDir, clean)) }
  }

  function readFile(relPath) {
    const { clean, absPath } = resolveFile(relPath)
    const content = existsSync(absPath) ? readFileSync(absPath, 'utf8') : ''
    return { path: clean, content, hash: sha256(content) }
  }

  function writeFile(relPath, content, expectedHash) {
    const { clean, absPath } = resolveFile(relPath)
    const current = existsSync(absPath) ? readFileSync(absPath, 'utf8') : ''
    const currentHash = sha256(current)
    if (expectedHash && expectedHash !== currentHash) {
      const err = new Error('Self memory file changed concurrently')
      err.code = 'CONFLICT'
      err.currentContent = current
      err.currentHash = currentHash
      throw err
    }
    const text = String(content ?? '')
    atomicWrite(absPath, text)
    return { path: clean, hash: sha256(text) }
  }

  function listDreams() {
    if (!existsSync(dreamsDir)) return []
    const out = []
    for (const file of readdirSync(dreamsDir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(file)) continue
      const full = join(dreamsDir, file)
      const st = statSync(full)
      out.push({
        name: file,
        date: file.slice(0, 10),
        path: `dreams/${file}`,
        size: st.size,
        mtime: st.mtime.toISOString(),
      })
    }
    return out.sort((a, b) => b.date.localeCompare(a.date))
  }

  function getIndex() {
    const selfDoc = readFile('SELF.md')
    return {
      selfPath: 'SELF.md',
      selfContent: selfDoc.content,
      selfHash: selfDoc.hash,
      dreams: listDreams(),
    }
  }

  /**
   * 2-stage capped Dreaming pipeline:
   *   Stage 1 (breadth): diverge(facts, perspectives) -> candidate inferences with mandatory evidence refs
   *   Stage 2 (depth):   critique(facts, candidates)  -> falsify/filter to high-signal insights
   * Writes surviving insights to <self>/dreams/<YYYY-MM-DD>.md and posts at most 1 entry to ctx.feed.
   */
  async function runTwoStageDream({ facts, diverge, critique }) {
    if (typeof diverge !== 'function' || typeof critique !== 'function') {
      throw new Error('runTwoStageDream requires both diverge and critique functions')
    }

    // Stage 1: multi-perspective divergence; drop any candidate lacking evidence refs.
    const rawCandidates = (await diverge({ facts, perspectives: DREAM_PERSPECTIVES })) || []
    const groundedCandidates = rawCandidates
      .map((c) => ({
        perspective: String(c?.perspective || 'general').trim(),
        title: String(c?.title || '').trim(),
        body: String(c?.body || '').trim(),
        refs: normalizeRefs(c?.refs),
      }))
      .filter((c) => c.body && c.refs.length > 0)

    if (groundedCandidates.length === 0) {
      return { written: false, keptCount: 0, publishedEntry: null }
    }

    // Stage 2: critical falsification against original facts; drop hallucinations & platitudes.
    const reviewed = (await critique({ facts, candidates: groundedCandidates })) || []
    const kept = reviewed
      .filter((r) => r && r.verdict === 'keep')
      .map((r) => ({
        perspective: String(r.perspective || 'general').trim(),
        title: String(r.title || '').trim(),
        body: String(r.body || '').trim(),
        refs: normalizeRefs(r.refs),
        critiqueNote: String(r.critiqueNote || '').trim(),
        publishToFeed: Boolean(r.publishToFeed),
      }))
      .filter((r) => r.body && r.refs.length > 0)

    if (kept.length === 0) {
      return { written: false, keptCount: 0, publishedEntry: null }
    }

    const date = new Date(now()).toISOString().slice(0, 10)
    const relPath = `dreams/${date}.md`
    const markdown = formatDreamMarkdown(date, kept)
    writeFile(relPath, markdown)

    // At most 1 high-signal dream entry to Feed per run (never spam).
    let publishedEntry = null
    const top = kept.find((item) => item.publishToFeed) || null
    const feed = getFeed()
    if (top && feed && typeof feed.post === 'function') {
      publishedEntry = feed.post({
        author: 'whale',
        body: top.body,
      })
    }

    return {
      written: true,
      dreamPath: relPath,
      keptCount: kept.length,
      publishedEntry,
    }
  }

  return {
    rootDir,
    dreamsDir,
    selfFilePath,
    getIndex,
    readFile,
    writeFile,
    listDreams,
    runTwoStageDream,
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

export async function handleDreamHttp(req, res, url, { dream, readBody }) {
  if (!dream) return false
  if (req.method === 'GET' && url.pathname === '/whale/self/index') {
    sendJson(res, 200, { ok: true, ...dream.getIndex() })
    return true
  }
  if (req.method === 'GET' && url.pathname === '/whale/self/file') {
    const path = url.searchParams.get('path')
    if (!path) {
      sendJson(res, 400, { ok: false, error: 'path is required' })
      return true
    }
    try {
      sendJson(res, 200, { ok: true, ...dream.readFile(path) })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return true
  }
  if (req.method === 'POST' && url.pathname === '/whale/self/file') {
    try {
      const body = (await readBody(req)) || {}
      const result = dream.writeFile(body.path, body.content, body.expectedHash)
      sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      if (err && err.code === 'CONFLICT') {
        sendJson(res, 409, {
          ok: false,
          conflict: true,
          error: err.message,
          content: err.currentContent,
          hash: err.currentHash,
        })
      } else {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    }
    return true
  }
  return false
}

export function apply(ctx, config = {}) {
  let feedSvc = typeof ctx.get === 'function' ? ctx.get('feed') : ctx.feed
  let controllerSvc = typeof ctx.get === 'function' ? ctx.get('sessionController') : ctx.sessionController
  let wsRegistrySvc = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : ctx.workspaceRegistry
  let memorySvc = typeof ctx.get === 'function' ? ctx.get('memoryCqrs') : ctx.memoryCqrs
  let mattersSvc = typeof ctx.get === 'function' ? ctx.get('matters') : ctx.matters
  let routinesSvc = typeof ctx.get === 'function' ? ctx.get('routines') : ctx.routines
  const service = createDreamService({
    ...config,
    getFeed: () => feedSvc,
  })
  if (typeof ctx.provide === 'function') ctx.provide('dream', service)
  else ctx.dream = service

  const defaultRunDream = async () => {
    const today = new Date().toISOString().slice(0, 10)
    const memoryRoot = memorySvc?.rootDir || join(resolveWhaleHome(config), 'memory')
    const recentNotes = memorySvc?.listNotes ? memorySvc.listNotes(5).map((n) => n.path) : []
    const activeMatters = mattersSvc?.list ? (mattersSvc.list({ status: 'active' }).matters || []).slice(0, 8) : []
    const feedPrefs = feedSvc?.getPreferences ? feedSvc.getPreferences().content.trim() : ''
    const likedEntries = feedSvc?.list
      ? (feedSvc.list({ limit: 30 }).entries || []).filter((e) => e.liked).slice(0, 5)
      : []
    const prompt = [
      `请执行一次 2 阶异步做梦推断（dream:reflect，日期：\`${today}\`）。`,
      '',
      `事实记忆目录（严格只读，严禁修改）：\`${memoryRoot}\``,
      recentNotes.length ? `近期事实笔记：\n${recentNotes.map((p) => `- \`${p}\``).join('\n')}` : '近期事实笔记：（暂无）',
      activeMatters.length ? `当前活跃事项：\n${activeMatters.map((m) => `- ${m.title} (\`whale://matter/${m.id}\`)`).join('\n')}` : '当前活跃事项：（暂无）',
      feedPrefs ? `\n用户对动态版块的偏好说明：\n${feedPrefs}` : '',
      likedEntries.length ? `\n用户近期点过「喜欢」的动态（品味与兴趣偏好信号）：\n${likedEntries.map((e) => `- [${e.kind}] ${e.title || e.id}`).join('\n')}` : '',
      '',
      `步骤：先从 3 个视角做 1 阶广度推断，再对照原文做 2 阶批判证伪，仅将有明确证据锚点的高信噪比推断写入 \`dreams/${today}.md\`；如有值得用户看到的高价值洞察，调用 \`dream_publish\` 发布最多 1 条到动态。`,
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n')

    return runRoutineSession({
      ctx,
      getSessionController: () => controllerSvc,
      getWorkspaceRegistry: () => wsRegistrySvc,
      workspaceDir: service.rootDir,
      workspaceName: '做梦反思',
      agentPreset: 'whale-dream',
      sessionPrefix: 'whale-dream-reflect',
      title: `推断 · ${today}`,
      prompt,
    })
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['feed'], (scoped) => {
      feedSvc = scoped.feed
      return () => { feedSvc = null }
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
      (req, res, url, { readBody }) => handleDreamHttp(req, res, url, { dream: service, readBody }),
    ))
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'dream',
      title: 'Dream & Self',
      order: 70,
      routinePrefix: 'dream:',
      snapshot: () => {
        const idx = service.getIndex()
        const dreamItems = idx.dreams.slice(0, 20).map((d) => {
          let content = ''
          try { content = service.readFile(d.path).content } catch { content = '' }
          return {
            key: d.path,
            label: d.name,
            meta: `${d.size} B`,
            content,
          }
        })
        return {
          editor: {
            title: 'SELF.md',
            meta: 'Self & growth memory',
            content: idx.selfContent,
            saveAction: 'dream.saveSelf',
          },
          browser: {
            title: `Dreams (${dreamItems.length})`,
            empty: 'No dream records yet. Click Run reflect to run a real 2-stage reflection session.',
            items: dreamItems,
          },
        }
      },
      actions: [
        {
          id: 'dream.reflect',
          label: 'Run reflect',
          run: async () => {
            if (!routinesSvc?.trigger) throw new Error('Routines service unavailable')
            return routinesSvc.trigger('dream:reflect', {}, 'debug')
          },
        },
        {
          id: 'dream.saveSelf',
          label: 'Save SELF.md',
          run: (p) => service.writeFile('SELF.md', String(p.content ?? '')),
        },
      ],
    }))
    ctx.inject(['routines'], (scoped) => {
      routinesSvc = scoped.routines
      return scoped.routines.register({
        key: 'dream:reflect',
        title: '做梦推断',
        agent: {
          id: 'dream',
          title: '做梦反思',
        },
        description: '离线 2 阶异步深度推断：广度多视角解读事实原文，再经批判性证伪提纯，绝不写入事实记忆库。',
        deliver: 'silent',
        run: async ({ trigger, payload }) => {
          if (typeof config.runDream === 'function') {
            return config.runDream({ trigger, payload, dream: service })
          }
          return defaultRunDream()
        },
      })
    })
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => {
        const idx = service.index()
        return {
          hasSelf: Boolean(idx?.selfContent),
          dreamCount: idx?.dreams?.length ?? 0,
        }
      },
    }))
  }
  return service
}
