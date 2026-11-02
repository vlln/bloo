#!/usr/bin/env node
/**
 * 把已经配好的 IM 机器人改成"她"：工作区 = 她的家，preset = whale，
 * 私聊对话直接绑到 whale-room。用户不用在钉钉里发 /m、/preset、/new。
 *
 * 为什么是改文件而不是调接口：
 *   dsh-im 5.9.0 的 DingTalk 通道只有 `bot.workspace.set` / `bot.agent-preset.set` 两个
 *   设置端点，**没有 `bot.session-binding.set`**（那个只在 email 通道的端点表里）。
 *   会话绑定只能走聊天里的 `/session`，或者直接写它的状态文件。这里选后者，一次改好。
 *   它的状态文件是启动时读进内存的，所以必须在**宿主停着**的时候改，改完重启才生效。
 *
 * 用法：
 *   node scripts/bind-im.mjs --dry-run
 *   node scripts/bind-im.mjs                     # 改（先停宿主）
 *   node scripts/bind-im.mjs --channel dingtalk  # 只改一个渠道
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const DSH = opt('dsh-home', process.env.DSH_HOME || join(homedir(), '.dsh'))
const DATA = opt('data', process.env.WHALE_HOME || join(homedir(), 'WhaleGirl', 'home'))
const CHANNEL = opt('channel', '')
const SESSION = opt('session', 'whale-room')
const PRESET = opt('preset', 'whale')
const DRY = flag('dry-run')
const FORCE = flag('force')
const ALL = flag('all') // 连群聊一起绑；默认只绑私聊 p2p:
const NO_CONFIG = flag('no-config') // 不改 profile（只改机器人自己的状态）

const HER_WORKSPACE = join(DATA, 'workspace')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')

const say = (line = '') => console.log(line)
const fail = (line) => {
  console.error(`\n✗ ${line}`)
  process.exit(1)
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function backup(path) {
  copyFileSync(path, `${path}.bak-${STAMP}`)
}

function hostRunning() {
  const uiPath = join(DATA, 'ui.json')
  if (!existsSync(uiPath)) return false
  try {
    const origin = String(readJson(uiPath).origin || '')
    const port = (origin.match(/^http:\/\/127\.0\.0\.1:(\d+)/) ?? [])[1]
    if (!port) return false
    execFileSync('nc', ['-z', '127.0.0.1', port], { timeout: 1000, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * profile 里的插件配置：之后新接入的机器人直接就是她，不用发指令。
 * 已有机器人各自的设置优先（上面已经按 bot 改过）。
 */
function patchProfiles() {
  const root = join(DSH, 'profiles')
  if (!existsSync(root)) return []
  const patched = []
  for (const name of readdirSync(root)) {
    const dir = join(root, name)
    const pkgPath = join(dir, 'package.json')
    if (!existsSync(pkgPath)) continue
    let pkg = ''
    try {
      pkg = readFileSync(pkgPath, 'utf8')
    } catch {
      continue
    }
    if (!pkg.includes('@xmanrui/dsh-im')) continue
    const patchPath = join(dir, 'cordis.patch.yml')
    const current = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
    if (/- id: xmanrui-dsh-im\b/.test(current)) {
      patched.push({ profile: name, state: '已经有这条配置，没动' })
      continue
    }
    const block = [
      '',
      '# 鲸鱼娘：IM 机器人默认就是她（之后新接入的机器人不用发指令）',
      '- id: xmanrui-dsh-im',
      '  config:',
      `    workspace: ${HER_WORKSPACE}`,
      `    agentPreset: ${PRESET}`,
      '',
    ].join('\n')
    if (!DRY) writeFileSync(patchPath, current.replace(/\s*$/, '\n') + block)
    patched.push({ profile: name, state: '写了默认工作区和 preset' })
  }
  return patched
}

function listChannels() {
  const root = join(DSH, 'integrations')
  if (!existsSync(root)) return []
  return readdirSync(root)
    .filter((name) => name.startsWith('dsh-') && name !== 'dsh-im')
    .filter((name) => statSync(join(root, name)).isDirectory())
    .filter((name) => !CHANNEL || name === `dsh-${CHANNEL}` || name === CHANNEL)
}

function patchChannel(dir, label) {
  const workspacesPath = join(dir, 'workspaces.json')
  const botsDir = join(dir, 'bots')
  const result = { channel: label, bots: [], bound: [], sessions: [] }

  if (existsSync(workspacesPath)) {
    const data = readJson(workspacesPath)
    if (data?.version !== 2) fail(`${workspacesPath} 的 version 不是 2（是 ${data?.version}），形态变了，先人工看一眼`)
    const bots = existsSync(botsDir) ? readdirSync(botsDir).filter((n) => statSync(join(botsDir, n)).isDirectory()) : []
    data.workspaces = data.workspaces || {}
    data.agentPresets = data.agentPresets || {}
    for (const botId of bots) {
      result.bots.push(botId)
      const before = data.workspaces[botId]
      data.workspaces[botId] = HER_WORKSPACE
      data.agentPresets[botId] = PRESET
      result.bound.push({ botId, before, workspace: HER_WORKSPACE, preset: PRESET })
    }
    if (!DRY && result.bound.length) {
      backup(workspacesPath)
      writeFileSync(workspacesPath, `${JSON.stringify(data, null, 2)}\n`)
    }
  }

  if (existsSync(botsDir)) {
    for (const botId of readdirSync(botsDir)) {
      const statePath = join(botsDir, botId, 'state.json')
      if (!existsSync(statePath)) continue
      const state = readJson(statePath)
      if (state?.version !== 1) fail(`${statePath} 的 version 不是 1（是 ${state?.version}），形态变了，先人工看一眼`)
      const sessions = state.sessions ?? {}
      let changed = 0
      for (const key of Object.keys(sessions)) {
        const isDirect = key.startsWith('p2p:') || key.startsWith('direct:dm:')
        if (!isDirect && !ALL) continue
        if (sessions[key] === SESSION) continue
        result.sessions.push({ botId, key, before: sessions[key], after: SESSION })
        sessions[key] = SESSION
        changed += 1
      }
      if (!DRY && changed) {
        backup(statePath)
        writeFileSync(statePath, `${JSON.stringify({ ...state, sessions }, null, 2)}\n`)
      }
    }
  }
  return result
}

say('把 IM 机器人改成她')
say(`  应用层 DSH_HOME  ${DSH}`)
say(`  内容层 WHALE_HOME ${DATA}${DRY ? '   （dry-run，不动文件）' : ''}`)
say(`  她的工作区       ${HER_WORKSPACE}`)
if (!existsSync(HER_WORKSPACE)) fail(`她的工作区不存在：${HER_WORKSPACE}\n先跑完搬家的那一步（scripts/move-home.mjs）`)
if (!FORCE && hostRunning()) fail('宿主还在跑（ui.json 的端口连得上）。dsh-im 的状态是启动时读进内存的，必须先停宿主再改。')
say('')

const channels = listChannels()
if (!channels.length) fail(`没找到 IM 通道目录（${join(DSH, 'integrations')}/dsh-*）`)
for (const name of channels) {
  const dir = join(DSH, 'integrations', name)
  const result = patchChannel(dir, name)
  say(`${name}`)
  if (!result.bots.length) say('  · 没有机器人')
  for (const row of result.bound) {
    say(`  · ${row.botId}：工作区 ${row.before || '(没设)'} → ${row.workspace}，preset ${PRESET}`)
  }
  for (const row of result.sessions) {
    say(`  · 对话 ${row.key}：${row.before} → ${row.after}`)
  }
  if (!result.sessions.length) say(`  · 没有需要改绑的私聊对话${ALL ? '' : '（群聊不绑；要绑加 --all）'}`)
}

if (!NO_CONFIG) {
  const patched = patchProfiles()
  if (patched.length) {
    say('')
    say('profile 默认值')
    for (const row of patched) say(`  · ${row.profile}：${row.state}`)
  }
}

say('')
if (DRY) {
  say('dry-run 结束，没有动任何文件。')
} else {
  say('改好了。重启宿主后：')
  say(`  · 钉钉私聊发一句 → 直接进 ${SESSION}，她在桌面面板里能看到同一段对话`)
  say('  · 之后新接入的机器人会跟着 profile 里的 config.workspace / config.agentPreset')
}
