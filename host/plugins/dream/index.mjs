// Standalone Cordis plugin: ctx.dream (2-Stage Asynchronous Deep Inference & Self-Memory · M5 §3).
// Physical isolation boundary:
//   - Fact layer (<DSH_HOME>/memory/) is strictly READ-ONLY to this plugin.
//   - Inference layer (<DSH_HOME>/self/dreams/<YYYY-MM-DD>.md) stores evidence-anchored inferences.
//   - Self-memory layer (<DSH_HOME>/self/SELF.md) stores her own experiences & growth notes.
// Pipeline is capped at 2 stages (Stage 1 breadth divergence -> Stage 2 critical falsification)
// to prevent diminishing returns and hallucination amplification, and stays thin for future ablation.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

export const name = 'whale-dream'
export const DREAM_PERSPECTIVES = Object.freeze([
  'hidden-intent',
  'cross-link',
  'blind-spot',
])

const ALLOWED_SELF_PATH = /^(SELF\.md|dreams\/\d{4}-\d{2}-\d{2}\.md)$/

function defaultDshHome(config = {}) {
  return resolve(config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh'))
}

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
  const dshHome = defaultDshHome(options)
  const rootDir = resolve(options.rootDir || join(dshHome, 'self'))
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
        author: 'dream',
        kind: 'dream',
        title: top.title || `做梦联想 · ${date}`,
        body: top.body,
        refs: top.refs,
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
  const service = createDreamService({
    ...config,
    getFeed: () => feedSvc,
  })
  if (typeof ctx.provide === 'function') ctx.provide('dream', service)
  else ctx.dream = service

  if (typeof ctx.inject === 'function') {
    ctx.inject(['feed'], (scoped) => {
      feedSvc = scoped.feed
      return () => { feedSvc = null }
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleDreamHttp(req, res, url, { dream: service, readBody }),
    ))
    ctx.inject(['debugRegistry'], (scoped) => scoped.debugRegistry.register({
      id: 'dream',
      title: 'Dream & Self',
      order: 70,
      snapshot: () => service.getIndex(),
      actions: [
        {
          id: 'dream.sample-reflect',
          label: 'Run Sample 2-Stage Dream',
          run: async () => {
            const res = await service.runTwoStageDream({
              facts: { source: 'debug_console' },
              diverge: async () => [
                {
                  perspective: 'cross-link',
                  title: '调试示例做梦推断',
                  body: '这是一条经 2 阶广度发散与批判证伪管线生成的示例推断，已落盘至 self/dreams/，不写入事实记忆库。',
                  refs: ['whale://memory/MEMORY.md'],
                },
              ],
              critique: async ({ candidates }) => candidates.map((c) => ({
                ...c,
                verdict: 'keep',
                publishToFeed: true,
                critiqueNote: 'Debug console smoke verification',
              })),
            })
            scoped.debugRegistry.emit({ domain: 'dream', event: 'dream:reflected', summary: `Dream kept=${res.keptCount}`, data: res })
            return res
          },
        },
      ],
    }))
    ctx.inject(['routines'], (scoped) => scoped.routines.register({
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
        return { skipped: true, reason: 'no_dream_runner_configured' }
      },
    }))
  }
  return service
}
