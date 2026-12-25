#!/usr/bin/env node
/**
 * 仓库级静态架构守卫（npm run check）：
 * 把机器 100% 可判定的工程红线下沉为确定性检查（目标 < 2s），替代自然语言重复提醒。
 *
 * 守卫项：
 *   1. 四处版本号锁步（host / app / tauri.conf.json / Cargo.toml）
 *   2. host/package.json 打包白名单（files + 静态 exports）与必需入口存在性
 *   3. host/life.mjs 行数只减不增水位线（新能力必须做成 Cordis 插件）
 *   4. 文档内部相对 Markdown 链接无断链（docs/、README.md、AGENTS.md、CHANGELOG.md）
 *   5. 跨层依赖方向守卫（host/gateway 禁引 host/lib；app UI 原语层禁引 API 与业务域）
 *   6. 串联前端 UI 静态守卫（app/scripts/check-ui-guardrails.mjs）
 *   7. 顺手统计 COMPAT: 标记数量（只读报告，便于版本升级时审计淘汰）
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LIFE_MJS_MAX_LINES = 1790

const errors = []
const notes = []

function fail(scope, message) {
  errors.push(`[${scope}] ${message}`)
}

function readJson(relPath) {
  return JSON.parse(readFileSync(join(ROOT, relPath), 'utf8'))
}

// 1. 四处版本号锁步
function checkVersionLockstep() {
  const hostVer = readJson('host/package.json').version
  const appVer = readJson('app/package.json').version
  const tauriVer = readJson('app/src-tauri/tauri.conf.json').version
  const cargoToml = readFileSync(join(ROOT, 'app/src-tauri/Cargo.toml'), 'utf8')
  const cargoMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)
  const cargoVer = cargoMatch ? cargoMatch[1] : null

  const versions = {
    'host/package.json': hostVer,
    'app/package.json': appVer,
    'app/src-tauri/tauri.conf.json': tauriVer,
    'app/src-tauri/Cargo.toml': cargoVer,
  }
  const unique = new Set(Object.values(versions))
  if (unique.size !== 1 || !hostVer) {
    fail(
      'version-lockstep',
      `四处版本号不一致：${Object.entries(versions).map(([k, v]) => `${k}=${v}`).join(', ')}`,
    )
  } else {
    notes.push(`version=${hostVer}`)
  }
}

// 2. host/package.json 打包白名单与必需文件
function checkHostPackageManifest() {
  const pkg = readJson('host/package.json')
  const hostDir = join(ROOT, 'host')
  const files = Array.isArray(pkg.files) ? pkg.files : []

  for (const required of ['cordis.patch.yml', 'index.mjs']) {
    if (!files.includes(required)) {
      fail('host-manifest', `host/package.json files 白名单缺少必需项：${required}`)
    }
  }

  for (const entry of files) {
    if (entry.includes('*')) {
      const baseDir = entry.split('*')[0].replace(/\/$/, '') || '.'
      if (!existsSync(join(hostDir, baseDir))) {
        fail('host-manifest', `files 通配目录不存在：host/${entry}`)
      }
      continue
    }
    if (!existsSync(join(hostDir, entry))) {
      fail('host-manifest', `files 白名单指向的文件/目录不存在：host/${entry}`)
    }
  }

  const exportsMap = pkg.exports && typeof pkg.exports === 'object' ? pkg.exports : {}
  for (const [subpath, target] of Object.entries(exportsMap)) {
    if (typeof target !== 'string' || target.includes('*')) continue
    if (!existsSync(join(hostDir, target))) {
      fail('host-manifest', `exports["${subpath}"] 目标不存在：host/${target}`)
    }
  }
}

// 3. host/life.mjs 只减不增水位线
function checkLifeWaterline() {
  const lifePath = join(ROOT, 'host/life.mjs')
  const lines = readFileSync(lifePath, 'utf8').replace(/\n$/, '').split('\n').length
  if (lines > LIFE_MJS_MAX_LINES) {
    fail(
      'life-waterline',
      `host/life.mjs 当前 ${lines} 行，超过只减不增水位上限 ${LIFE_MJS_MAX_LINES} 行；新能力请做成 host/plugins/<name>/ Cordis 插件`,
    )
  } else {
    notes.push(`life.mjs=${lines}/${LIFE_MJS_MAX_LINES}L`)
  }
}

// 4. 文档内部相对 Markdown 链接校验
function walkMarkdown(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walkMarkdown(full, out)
    else if (name.endsWith('.md')) out.push(full)
  }
  return out
}

function stripCode(md) {
  return md.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]+`/g, '')
}

function checkDocLinks() {
  const mdFiles = [
    ...walkMarkdown(join(ROOT, 'docs')),
    ...['README.md', 'AGENTS.md', 'CHANGELOG.md', 'LESSONS.md']
      .map((f) => join(ROOT, f))
      .filter((f) => existsSync(f)),
  ]

  const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g
  let checked = 0

  for (const file of mdFiles) {
    const relFile = relative(ROOT, file)
    const cleaned = stripCode(readFileSync(file, 'utf8'))
    for (const match of cleaned.matchAll(linkRe)) {
      let target = match[1].trim()
      if (!target) continue
      // 去掉可选标题，例如 (path/to/file.md "title")
      target = target.replace(/\s+"[^"]*"$/, '').replace(/^<|>$/g, '')
      if (
        target.startsWith('#') ||
        /^(https?:|mailto:|whale:|app:|file:|data:)/i.test(target)
      ) {
        continue
      }
      const pathPart = target.split('#')[0].split('?')[0]
      if (!pathPart) continue
      // 跳过历史归档目录或本机不提交文件的可选引用
      if (pathPart.includes('docs.bak/') || pathPart.endsWith('AGENTS.local.md')) continue
      checked += 1
      const resolved = resolve(dirname(file), decodeURIComponent(pathPart))
      if (!existsSync(resolved)) {
        fail('doc-links', `${relFile} 断链 → ${target}`)
      }
    }
  }
  notes.push(`docs-links=${checked}`)
}

// 5. 跨层依赖方向守卫
function walkSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'vendor' || name === 'dist') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walkSourceFiles(full, out)
    else if (/\.(m?js|cjs|ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

function checkLayerBoundaries() {
  // 5a. host/gateway/** 禁止 import host/lib/**（Tauri 仅打包 host/gateway 与 host/protocol）
  const gatewayFiles = walkSourceFiles(join(ROOT, 'host/gateway'))
  const gatewayBadRe = /from\s+['"][^'"]*\.\.\/lib\//g
  for (const file of gatewayFiles) {
    const text = readFileSync(file, 'utf8')
    if (gatewayBadRe.test(text)) {
      fail('layer-gateway', `${relative(ROOT, file)} 不得 import ../lib/（Tauri 打包不含 host/lib，请放到 host/protocol/）`)
    }
    gatewayBadRe.lastIndex = 0
  }

  // 5b. app/src/components/ui/**（及 app/src/ui/**）禁止 import API 层或业务域
  const uiDirs = [join(ROOT, 'app/src/components/ui'), join(ROOT, 'app/src/ui')]
  const uiApiBadRe = /from\s+['"](?:@\/lib\/(?:gateway|[^'"]*-api)|@\/shared\/api(?:\/[^'"]*)?)['"]/
  const uiDomainBadRe = /from\s+['"]@\/(?:features|components\/(?:matters|memory|library|feed|settings|agents|agent|work|pet|setup|skills))\//
  for (const dir of uiDirs) {
    for (const file of walkSourceFiles(dir)) {
      const text = readFileSync(file, 'utf8')
      if (uiApiBadRe.test(text)) {
        fail('layer-ui', `${relative(ROOT, file)} 属于纯 UI 原语层，不得依赖 API 客户端（请把数据请求留在业务域/Presenter）`)
      }
      if (uiDomainBadRe.test(text)) {
        fail('layer-ui', `${relative(ROOT, file)} 属于纯 UI 原语层，不得反向依赖业务域组件`)
      }
    }
  }
  notes.push('layers=ok')
}

function parseSemver(v) {
  const m = String(v || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

// 6. COMPAT(remove-by: X.Y.Z): 可过期兼容契约检查（格式门禁 + 发版到期阻断）
function checkCompatMarkers() {
  const hostPkg = readJson('host/package.json')
  const currentVersion = hostPkg.version
  const dirs = ['host', 'app/src'].map((d) => join(ROOT, d))
  let count = 0
  function scan(dir) {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'vendor' || name === 'dist') continue
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) scan(full)
      else if (/\.(m?js|cjs|ts|tsx|rs)$/.test(name)) {
        const rel = relative(ROOT, full)
        const lines = readFileSync(full, 'utf8').split('\n')
        lines.forEach((line, idx) => {
          if (!/\bCOMPAT\b\s*[:(]/.test(line)) return
          count += 1
          const m = line.match(/\bCOMPAT\(remove-by:\s*(\d+\.\d+\.\d+)\):/)
          if (!m) {
            fail('compat-format', `${rel}:${idx + 1} 必须使用可过期格式 "COMPAT(remove-by: X.Y.Z): <原因>"`)
            return
          }
          if (compareSemver(currentVersion, m[1]) >= 0) {
            fail('compat-expired', `${rel}:${idx + 1} 已到期 (remove-by=${m[1]} <= 当前版本 ${currentVersion})，请先清理该兼容分支再发布`)
          }
        })
      }
    }
  }
  for (const d of dirs) scan(d)
  notes.push(`COMPAT=${count}(ok)`)
}

// 6b. cordis.patch.yml 中所有 whale-girl-bot/* specifier 必须在 host/package.json exports 中可解析且文件存在
function checkCordisPatchExports() {
  const patchPath = join(ROOT, 'host/cordis.patch.yml')
  const pkg = readJson('host/package.json')
  const exportsMap = pkg.exports || {}
  const resolveExport = (subpath) => {
    const direct = exportsMap[subpath]
    if (direct) return typeof direct === 'string' ? direct : direct?.default ?? null
    for (const [pattern, target] of Object.entries(exportsMap)) {
      if (!pattern.includes('*')) continue
      const [prefix, suffix] = pattern.split('*')
      if (subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
        const star = subpath.slice(prefix.length, subpath.length - suffix.length)
        const raw = typeof target === 'string' ? target : target?.default
        if (raw) return raw.replace('*', star)
      }
    }
    return null
  }
  const text = readFileSync(patchPath, 'utf8')
  const seen = new Set()
  for (const m of text.matchAll(/name:\s*['"]?(whale-girl-bot(?:\/[^\s'"]+)?)['"]?/g)) {
    const spec = m[1]
    if (seen.has(spec)) continue
    seen.add(spec)
    const subpath = spec === 'whale-girl-bot' ? '.' : `./${spec.slice('whale-girl-bot/'.length)}`
    const resolved = resolveExport(subpath)
    if (!resolved) {
      fail('cordis-export', `host/cordis.patch.yml 引用了 "${spec}"，但 host/package.json exports 缺少 "${subpath}"`)
      continue
    }
    if (!existsSync(join(ROOT, 'host', resolved))) {
      fail('cordis-export', `host/cordis.patch.yml "${spec}" -> "${resolved}" 目标文件不存在`)
    }
  }
  notes.push(`cordis-specs=${seen.size}`)
}

// 6c. 后端下发给 UI 副标题的 Worker 预设 description 必须遵守与 [B-Text] 相同的长度红线（中文 <= 7 字，纯英文 <= 6 词）
function checkWorkerPresetSubtitles() {
  const checkText = (source, id, rawVal) => {
    const val = String(rawVal || '').trim()
    const cjkCount = (val.match(/[\u4e00-\u9fff]/g) || []).length
    if (cjkCount > 7) {
      fail('worker-subtitle', `${source} "${id}" 副标题过长 ("${val}")，请控制在 7 字以内`)
    } else if (cjkCount === 0 && val) {
      const wordCount = val.split(/\s+/).filter(Boolean).length
      if (wordCount > 6) {
        fail('worker-subtitle', `${source} "${id}" English subtitle too long ("${val}"), keep within 6 words`)
      }
    }
  }
  const patchText = readFileSync(join(ROOT, 'host/cordis.patch.yml'), 'utf8')
  for (const m of patchText.matchAll(/id:\s*(worker-[a-z0-9-]+)[\s\S]{0,200}?description:\s*([^\n]+)/g)) {
    checkText('host/cordis.patch.yml', m[1], m[2].replace(/^['"]|['"]$/g, ''))
  }
  const acpText = readFileSync(join(ROOT, 'host/plugins/worker/acp-runtime.mjs'), 'utf8')
  for (const m of acpText.matchAll(/id:\s*'(worker-[a-z0-9-]+)'[\s\S]{0,240}?description:\s*'([^']*)'/g)) {
    checkText('host/plugins/worker/acp-runtime.mjs', m[1], m[2])
  }
}

// 6. 串联前端 UI 静态守卫
function runUiGuardrails() {
  const uiScript = join(ROOT, 'app/scripts/check-ui-guardrails.mjs')
  const res = spawnSync(process.execPath, [uiScript], {
    cwd: join(ROOT, 'app'),
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    const out = [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
    fail('ui-guardrails', out || `exit code ${res.status}`)
  } else {
    notes.push('ui-guardrails=ok')
  }
}

// 7. System Manifest 契约与投影文档新鲜度守卫
function runManifestGuardrails() {
  const script = join(ROOT, 'scripts/gen-self-docs.mjs')
  const res = spawnSync(process.execPath, [script, '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    const out = [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
    fail('manifest', out || `exit code ${res.status}`)
  } else {
    notes.push((res.stdout || 'manifest=ok').trim())
  }
}

// 8. 常驻规则与错题本行数预算守卫：防止过程日记与重复废话污染每轮上下文
function checkAgentsBudget() {
  const budgets = [
    ['AGENTS.md', 100],
    ['app/AGENTS.md', 60],
    ['host/AGENTS.md', 60],
    ['LESSONS.md', 80],
  ]
  const summary = []
  for (const [rel, maxLines] of budgets) {
    const full = join(ROOT, rel)
    if (!existsSync(full)) continue
    const lines = readFileSync(full, 'utf8').split('\n').length
    summary.push(`${rel}=${lines}/${maxLines}L`)
    if (lines > maxLines) {
      fail('agents-budget', `${rel} 当前 ${lines} 行，超过预算上限 ${maxLines} 行（请淘汰过时或重复内容，不要只增不减）`)
    }
  }
  if (summary.length) notes.push(`agents=${summary.join(',')}`)
}

// 9. 错题本纯度守卫：防止 LESSONS.md 退化成具体参数清单或设计文档副本
function checkLessonsHygiene() {
  const full = join(ROOT, 'LESSONS.md')
  if (!existsSync(full)) return
  const lines = readFileSync(full, 'utf8').split('\n')
  let count = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.startsWith('- ')) continue
    count++
    const lineNo = i + 1
    if (/#[0-9a-fA-F]{6}\b/.test(line)) {
      fail('lessons', `LESSONS.md:${lineNo} 禁止写入具体色号（具体参数归代码/设计文档，错题本只记可迁移教训）`)
    }
    if (/[①②③④⑤]/.test(line)) {
      fail('lessons', `LESSONS.md:${lineNo} 禁止在单条教训中堆砌编号规范清单（一条只写一个可迁移原理）`)
    }
    if (line.length > 240) {
      fail('lessons', `LESSONS.md:${lineNo} 单条长度 ${line.length} 字超过 240 字上限，请浓缩为「原理：根因」一句话`)
    }
    if (!/Seen \d+× \(\d{4}-\d{2}-\d{2}\)/.test(line)) {
      fail('lessons', `LESSONS.md:${lineNo} 缺少溯源标记 Seen N× (YYYY-MM-DD)`)
    }
  }
  notes.push(`lessons=${count}(ok)`)
}

// 10. 内部事件唯一入口守卫：禁止除 head（唯一通道）与 feed（用户评论入站）外的插件直接 prompt HEAD 会话
function checkHeadInternalEventFunnel() {
  const pluginsDir = join(ROOT, 'host/plugins')
  const allowed = new Set(['host/plugins/head/index.mjs', 'host/plugins/feed/index.mjs'])
  const walkJs = (dir, out = []) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules') continue
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) walkJs(full, out)
      else if (/\.(mjs|js|ts)$/.test(name)) out.push(full)
    }
    return out
  }
  for (const file of walkJs(pluginsDir)) {
    const rel = relative(ROOT, file)
    if (allowed.has(rel)) continue
    const src = readFileSync(file, 'utf8')
    if (/\bcurrentSessionId\b/.test(src) && /\.prompt\s*\(/.test(src)) {
      fail('head-funnel', `${rel} 同时引用了 currentSessionId 与 .prompt()；向 HEAD 注入内部事件必须走 ctx.head.injectInternalEvent()，禁止伪造用户消息`)
    }
  }
}

// 11. 客户端统一传输层守卫：禁止业务与 API 模块绕过 GatewayTransport 直接调用 fetch()、new EventSource() 或 new WebSocket()
function checkClientTransportBoundary() {
  const srcDir = join(ROOT, 'app/src')
  const allowedHttp = new Set([
    'app/src/shared/api/transport.ts',
    'app/src/components/dev/promo-gateway.ts',
  ])
  const allowedWs = new Set([
    'app/src/shared/api/relay-transport.ts',
  ])
  for (const file of walkSourceFiles(srcDir)) {
    const rel = relative(ROOT, file)
    const stripped = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    if (!allowedHttp.has(rel)) {
      if (/\bnew\s+EventSource\s*\(/.test(stripped)) {
        fail('client-transport', `${rel} 不得直接调用 new EventSource()（请改用 getGatewayTransport().subscribe()）`)
      }
      if (/\bfetch\s*\(/.test(stripped)) {
        fail('client-transport', `${rel} 不得直接调用 fetch()（请改用 getGatewayTransport().request()）`)
      }
    }
    if (!allowedWs.has(rel) && /\bnew\s+WebSocket\s*\(/.test(stripped)) {
      fail('client-transport', `${rel} 不得直接调用 new WebSocket()（请改用 relay-transport.ts 统一加密隧道）`)
    }
  }
}

checkVersionLockstep()
checkHostPackageManifest()
checkLifeWaterline()
checkDocLinks()
checkLayerBoundaries()
checkCompatMarkers()
checkCordisPatchExports()
checkWorkerPresetSubtitles()
runUiGuardrails()
runManifestGuardrails()
checkAgentsBudget()
checkLessonsHygiene()
checkHeadInternalEventFunnel()
checkClientTransportBoundary()

if (errors.length > 0) {
  console.error(`\n✖ Arch guardrails failed (${errors.length} error(s)):\n`)
  for (const err of errors) console.error(`  - ${err}`)
  console.error('')
  process.exit(1)
}

console.log(`✔ Arch guardrails passed (${notes.join(' · ')})`)
