#!/usr/bin/env node
// 开发自链接：让测试/脚本里的 `import 'whale-girl-bot/...'` 解析到 host/ 包。
// 与 real-dsh 测试把 host/ symlink 进 profile node_modules 是同一模式；
// 幂等，已在就不动。node_modules/ 不入库。
import { existsSync, mkdirSync, symlinkSync, lstatSync, readlinkSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const modules = join(root, 'node_modules')
const target = join(modules, 'whale-girl-bot')
const host = join(root, 'host')

if (existsSync(host) === false) { console.error('host/ 不存在'); process.exit(1) }
mkdirSync(modules, { recursive: true })

if (existsSync(target) === false && (() => { try { lstatSync(target); return false } catch { return true } })()) {
    symlinkSync(relative(modules, host), target, 'junction')
    console.log(`linked node_modules/whale-girl-bot → ${relative(modules, host)}`)
} else {
    const dest = (() => { try { return readlinkSync(target) } catch { return null } })()
    if (dest && dest !== relative(modules, host)) console.log(`warning: 已存在的链接指向 ${dest}`)
}
