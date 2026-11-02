#!/usr/bin/env node
/**
 * 把鲸鱼娘的内容层从 DSH_HOME 里搬出来。
 *
 *   应用层 = DSH_HOME       profile / 插件 / preset（删了重装不影响她）
 *   内容层 = WHALE_HOME     workspace/ + sessions/（她和用户的全部记忆与历史）
 *
 * 用法：
 *   node scripts/move-home.mjs --dry-run          # 只看要做什么
 *   node scripts/move-home.mjs                    # 搬（先停掉宿主和宠物）
 *   node scripts/move-home.mjs --check            # 重启之后自检
 *
 * 默认：DSH_HOME=$DSH_HOME 或 ~/.dsh；旧数据 = WHALE_DATA 或 <DSH_HOME>/whale-girl；
 *       新家 = WHALE_HOME 或 ~/WhaleGirl/home。
 *
 * 会话：DSH 的会话按“工作区路径”分目录（sessions/<从 cwd 算出来的键>/<会话 id>），
 * 日志头里也带着 cwd。工作区搬走后这两个都得跟着改，否则旧会话挂不上。这里一并处理：
 * 整个 sessions/ 搬进新家、她那个工作区的目录改名、每条会话日志头的 cwd 重写成新路径。
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

/**
 * 宿主认的是 realpath：/tmp 在 macOS 上是 /private/tmp 的软链，路径拼写不一致会让
 * 工作区记录和会话头对不上（会话就被"过滤"掉了）。这里统一成 canonical。
 */
function canonical(path) {
  const abs = resolve(path)
  if (existsSync(abs)) return realpathSync(abs)
  try {
    return join(realpathSync(dirname(abs)), basename(abs))
  } catch {
    return abs
  }
}

const DSH = canonical(opt('dsh-home', process.env.DSH_HOME || join(homedir(), '.dsh')))
const FROM = canonical(opt('from', process.env.WHALE_DATA || join(DSH, 'whale-girl')))
const TO = canonical(opt('to', process.env.WHALE_HOME || join(homedir(), 'WhaleGirl', 'home')))
const DRY = flag('dry-run')
const CHECK = flag('check')
const FORCE = flag('force')

const OLD_WS = join(FROM, 'workspace')
const NEW_WS = join(TO, 'workspace')
const OLD_SESSIONS = join(DSH, 'sessions')
const NEW_SESSIONS = join(TO, 'sessions')
const MARK = join(TO, 'migration.json')

const say = (line = '') => console.log(line)
const fail = (line) => {
  console.error(`\n✗ ${line}`)
  process.exit(1)
}

/** DSH 的 sessions/<key> 目录名：cwd → 可读目录名（和 dsh-session-persistence-jsonl 同一套）。 */
function projectKey(cwd) {
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** 会话日志是一串独立的 zstd 帧；node 的单帧解码不解后续帧，所以走命令行。 */
function decodeLog(path) {
  try {
    return execFileSync('zstd', ['-dc', path], { maxBuffer: 1 << 30 }).toString('utf8')
  } catch (error) {
    fail(`解不开 ${path}（需要 zstd 命令行：brew install zstd）\n${error}`)
  }
}

/** 只改日志头里的 cwd，别的帧内容原样保留。 */
function rewriteLogCwd(path, oldCwd, newCwd) {
  const text = decodeLog(path)
  const lines = text.split('\n')
  let touched = 0
  const out = lines.map((line) => {
    if (!line) return line
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return line
    }
    if (event?.type === 'session' && event.cwd === oldCwd) {
      event.cwd = newCwd
      touched += 1
      return JSON.stringify(event)
    }
    return line
  })
  if (!touched) return 0
  // 会话日志的约定：**第一帧只能是那一行头**，后面才是事件帧。
  // 合成一帧会被判 "first frame is not exactly one header line"，整条会话就废了。
  const rest = out.slice(1).join('\n')
  const frames = [zstdCompressSync(Buffer.from(`${out[0]}\n`))]
  if (rest.length) frames.push(zstdCompressSync(Buffer.from(rest)))
  writeFileSync(path, Buffer.concat(frames))
  return touched
}

function movePath(from, to) {
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    cpSync(from, to, { recursive: true, preserveTimestamps: true })
    rmSync(from, { recursive: true, force: true })
  }
}

function hostRunning() {
  const ui = readJson(join(FROM, 'ui.json'))
  const origin = String(ui?.origin || '')
  const match = origin.match(/^http:\/\/127\.0\.0\.1:(\d+)/)
  if (!match) return false
  try {
    execFileSync('nc', ['-z', '127.0.0.1', match[1]], { timeout: 1000, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** 她那个工作区的会话：目录改名 + 日志头 cwd 重写。 */
function migrateSessions() {
  if (!existsSync(NEW_SESSIONS)) {
    say('  · 没有 sessions/，跳过')
    return { moved: 0, rewritten: 0 }
  }
  const oldKey = projectKey(OLD_WS)
  const newKey = projectKey(NEW_WS)
  const oldDir = join(NEW_SESSIONS, oldKey)
  const newDir = join(NEW_SESSIONS, newKey)
  let moved = 0
  let rewritten = 0
  if (existsSync(oldDir)) {
    if (existsSync(newDir)) fail(`两个会话目录同时存在，先人工确认：${newDir}`)
    movePath(oldDir, newDir)
    say(`  · 会话目录 ${oldKey} → ${newKey}`)
    for (const id of readdirSync(newDir)) {
      const dir = join(newDir, id)
      if (!statSync(dir).isDirectory()) continue
      moved += 1
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.zstd')) continue
        rewritten += rewriteLogCwd(join(dir, name), OLD_WS, NEW_WS) ? 1 : 0
      }
    }
  } else {
    say('  · 她那个工作区没有会话目录（正常：还没聊过）')
  }
  return { moved, rewritten }
}

/** workspace.json 里她那个工作区的 path 换成新家，id 和 sessionIds 不动。 */
function migrateRegistry(movedIds) {
  const path = join(DSH, 'storages', 'workspace.json')
  const data = readJson(path)
  if (!data) {
    say('  · 没有 storages/workspace.json，跳过')
    return 0
  }
  let changed = 0
  for (const workspace of Object.values(data.tables?.workspaces ?? {})) {
    if (workspace?.path === OLD_WS || workspace?.path === resolve(OLD_WS)) {
      workspace.path = NEW_WS
      workspace.updatedAt = new Date().toISOString()
      changed += 1
    }
  }
  if (changed && !DRY) writeJson(path, data)
  say(`  · workspace.json：${changed} 个工作区改了 path`)
  return changed
}

/** 投影缓存里带着旧 cwd，搬完就是脏的；删掉让它重建。 */
function dropProjcache(sessionIds) {
  const dir = join(DSH, 'storages', 'session_projcache', 'sessions')
  if (!existsSync(dir)) return 0
  let removed = 0
  for (const id of readdirSync(dir)) {
    if (!sessionIds.includes(basename(id, '.json'))) continue
    if (!DRY) rmSync(join(dir, id), { force: true })
    removed += 1
  }
  say(`  · 删掉 ${removed} 条投影缓存（会自动重建）`)
  return removed
}

/** 会话根目录改到新家（内容是内容层，不该留在 DSH_HOME）。 */
function patchProfiles() {
  const root = join(DSH, 'profiles')
  if (!existsSync(root)) return 0
  let patched = 0
  for (const profile of readdirSync(root)) {
    const dir = join(root, profile)
    const pkg = join(dir, 'package.json')
    if (!existsSync(pkg)) continue
    let text = ''
    try {
      text = readFileSync(pkg, 'utf8')
    } catch {
      continue
    }
    if (!text.includes('whale-girl-bot')) continue
    const patchPath = join(dir, 'cordis.patch.yml')
    const current = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
    if (current.includes('session-persistence-jsonl')) {
      say(`  · ${profile}：已经指过会话根，跳过`)
      continue
    }
    const block = `\n# 鲸鱼娘：会话属于内容层，跟着 WHALE_HOME 走\n- id: session-persistence-jsonl\n  config:\n    root: ${NEW_SESSIONS}\n`
    if (!DRY) writeFileSync(patchPath, current.replace(/\s*$/, '\n') + block)
    say(`  · ${profile}：会话根 → ${NEW_SESSIONS}`)
    patched += 1
  }
  return patched
}

/** 宠物那个 LaunchAgent 还指着旧路径。 */
function patchPlist() {
  const path = join(homedir(), 'Library', 'LaunchAgents', 'com.whalegirl.pet.plist')
  if (!existsSync(path)) return false
  let xml = readFileSync(path, 'utf8')
  if (!xml.includes('<key>WHALE_DATA</key>')) {
    say('  · 宠物 plist 里没有 WHALE_DATA，跳过')
    return false
  }
  // 只改“指向这次要搬的那个目录”的 plist；别的安装（比如测试实例）不动。
  const pointing = (xml.match(/<key>WHALE_DATA<\/key><string>([^<]*)<\/string>/) ?? [])[1]
  if (pointing !== FROM) {
    say(`  · 宠物 plist 指向 ${pointing || '(空)'}，不是这次搬的目录，跳过`)
    return false
  }
  xml = xml.replace(
    /<key>WHALE_DATA<\/key><string>[^<]*<\/string>/,
    `<key>WHALE_HOME</key><string>${TO}</string>`,
  )
  xml = xml.replace(/<string>\/[^<]*\/pet-launch\.out<\/string>/g, `<string>${join(TO, 'pet-launch.out')}</string>`)
  xml = xml.replace(/<key>WHALE_BOOT_CMD<\/key><string>([^<]*)<\/string>/, (all, cmd) =>
    cmd.includes('WHALE_HOME=') ? all : `<key>WHALE_BOOT_CMD</key><string>WHALE_HOME=${TO} ${cmd}</string>`,
  )
  if (!DRY) writeFileSync(path, xml)
  say('  · 宠物 plist：WHALE_DATA → WHALE_HOME，日志和启动命令一起改')
  return true
}

function migrate() {
  say('鲸鱼娘：把内容层从 DSH_HOME 里搬出来')
  say(`  应用层 DSH_HOME   ${DSH}`)
  say(`  内容层 旧位置     ${FROM}`)
  say(`  内容层 新位置     ${TO}${DRY ? '   （dry-run，不动任何文件）' : ''}`)
  say('')
  if (!existsSync(FROM)) {
    if (existsSync(TO)) {
      say(`已经搬过了：${TO} 在，${FROM} 不在。`)
      return 0
    }
    fail(`旧位置不存在：${FROM}\n用 --from 指到她的数据目录（或先确认 DSH_HOME）`)
  }
  if (existsSync(TO) && readdirSync(TO).length) {
    fail(`新位置已经有东西了：${TO}\n先挪走或删掉，脚本不覆盖任何已有内容`)
  }
  if (!FORCE && hostRunning()) {
    fail('宿主还在跑（ui.json 里的端口能连上）。先停掉宿主和宠物，再搬；确认无关时加 --force。')
  }

  const ids = []
  const registry = readJson(join(DSH, 'storages', 'workspace.json'))
  for (const workspace of Object.values(registry?.tables?.workspaces ?? {})) {
    if (workspace?.path === OLD_WS) ids.push(...(workspace.sessionIds ?? []))
  }

  say('1) 搬内容层')
  if (!DRY) {
    mkdirSync(dirname(TO), { recursive: true })
    movePath(FROM, TO)
  }
  say(`  · ${FROM} → ${TO}`)

  say('2) 搬会话（sessions/ 属于内容层）')
  if (existsSync(OLD_SESSIONS)) {
    if (!DRY) movePath(OLD_SESSIONS, NEW_SESSIONS)
    say(`  · ${OLD_SESSIONS} → ${NEW_SESSIONS}`)
  } else {
    say('  · 没有 sessions/，跳过')
  }

  say('3) 改归属')
  const sessions = DRY ? { moved: 0, rewritten: 0 } : migrateSessions()
  migrateRegistry()
  if (!DRY) dropProjcache(ids)

  say('4) 改配置')
  patchProfiles()
  patchPlist()

  if (!DRY) {
    writeJson(MARK, {
      movedAt: new Date().toISOString(),
      from: FROM,
      to: TO,
      dshHome: DSH,
      sessions: sessions,
    })
  }

  say('')
  if (DRY) {
    say('dry-run 结束，没有动任何文件。')
    return 0
  }
  say('搬完了。接下来：')
  say('  1. 重启宿主（还是那条命令；如果新家不是默认的 ~/WhaleGirl/home，要带上 WHALE_HOME）')
  say('  2. 重启宠物：launchctl kickstart -k gui/$(id -u)/com.whalegirl.pet')
  say('  3. 自检：node scripts/move-home.mjs --check')
  say(`  4. 确认没事之后，${FROM} 那层壳应该已经空了；整个删掉也不影响她（内容全在 ${TO}）`)
  return 0
}

async function check() {
  const mark = readJson(MARK)
  say('鲸鱼娘：搬家自检')
  say(`  内容层 ${TO}`)
  if (!mark) fail(`没有 ${MARK}，这台机器还没跑过搬家`)
  let bad = 0

  const need = ['workspace/IDENTITY.md', 'workspace/SOUL.md', 'workspace/AGENTS.md', 'workspace/USER.md', 'workspace/MEMORY.md', 'workspace/NOTES.md', 'workspace/DREAMS.md']
  for (const rel of need) {
    const ok = existsSync(join(TO, rel))
    say(`  ${ok ? '✓' : '✗'} ${rel}`)
    if (!ok) bad += 1
  }
  const motion = join(TO, 'workspace', 'motion', 'clips')
  const clips = existsSync(motion) ? readdirSync(motion).filter((n) => n.endsWith('.json')).length : 0
  say(`  ${clips ? '✓' : '·'} 她自己的动作 ${clips} 个（0 个也正常）`)

  const packLog = join(TO, 'pack.log')
  if (existsSync(packLog)) {
    const lines = readFileSync(packLog, 'utf8').trim().split('\n')
    const last = lines[lines.length - 1]
    const at = (last.match(/^\[([^\]]+)\]/) ?? [])[1]
    const fresh = at ? Date.parse(at) >= Date.parse(mark.movedAt) : false
    say(`  ${fresh ? '✓' : '✗'} pack.log 搬家后有新行：${last.slice(0, 80)}`)
    if (!fresh) bad += 1
  } else {
    say('  ✗ 新家里没有 pack.log（宿主还没在新位置启动过？）')
    bad += 1
  }

  const ui = readJson(join(TO, 'ui.json'))
  if (!ui?.origin || !ui?.secret) {
    say('  ✗ 没有 ui.json，宿主还没起来')
    bad += 1
  } else {
    try {
      const url = `${ui.origin}/whale/talk/recent?k=${encodeURIComponent(ui.secret)}`
      const res = await fetch(url)
      const body = await res.json()
      const count = Array.isArray(body.messages) ? body.messages.length : 0
      say(`  ${res.ok ? '✓' : '✗'} /whale/talk/recent → HTTP ${res.status}，${count} 条消息，running=${body.running}`)
      if (!res.ok || !count) bad += 1
    } catch (error) {
      say(`  ✗ /whale/talk/recent 连不上：${error.message}`)
      bad += 1
    }
  }

  const oldLeft = existsSync(FROM) && readdirSync(FROM).length > 0
  say(`  ${oldLeft ? '·' : '✓'} 旧位置 ${FROM} ${oldLeft ? '还在（可以删）' : '已经空/不存在'}`)

  say('')
  if (bad) {
    say(`${bad} 项没过。宿主/宠物可能还在读旧位置，检查 WHALE_HOME 和 profile 里的会话根。`)
    process.exit(1)
  }
  say('全过了：她、记忆、动作、历史对话都在新家。')
}

if (CHECK) await check()
else migrate()
