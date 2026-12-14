// Standalone Cordis plugin: the owner's local note library (docs/ROADMAP.md M4 §3).
// It is a path, not a sync engine: she reads it with her own file tools, is told to write only
// in the subdirectory the owner allowed (an agreement: the app runs DSH with full file access,
// so the sandbox does not hold her to it; see ./agent.mjs), and the library shows it as a
// read-only source. The owner alone mounts it, through this plugin's
// own profile config; she has no tool that changes it.
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { createDirectorySource } from '../../lib/directory-source.mjs'
import { handleLibraryHttp } from '../../lib/library-http.mjs'

import { defineDescriptor } from '../../protocol/manifest.mjs'

export const name = 'whale-vault'
export const manifestDescriptor = defineDescriptor({
  id: 'vault',
  category: 'extensions',
  order: 30,
  uri: 'whale://settings/capabilities/vault',
  summary: '外部本地笔记库（如 Obsidian Vault）挂载与可写目录',
  doc: '用户可在 [设置 → 能力与安全 → 外部笔记库](whale://settings/capabilities/vault) 挂载一个本地笔记目录并可选指定允许写入的子文件夹（留空为只读）。挂载后一级导航会出现 [笔记](whale://notes)。',
})

export const Config = z.object({
  vaults: z.array(z.object({
    name: z.string().default(''),
    path: z.string().default(''),
    /** A subdirectory she may write in; empty keeps the whole library read-only. */
    writable: z.string().default(''),
  })).default([]),
})

const slug = (raw) => String(raw || '').trim().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '')

/**
 * The configured library, checked against the disk. The config is a list so more can come
 * later; the UI and what she is told use only the first. A bad entry carries `error`.
 */
export function resolveVault(config = {}) {
  const raw = (Array.isArray(config.vaults) ? config.vaults : []).find((v) => String(v?.path || '').trim())
  if (!raw) return null
  const path = String(raw.path).trim()
  const name = slug(raw.name) || slug(basename(path)) || 'notes'
  if (!isAbsolute(path)) return { name, path, error: `Not an absolute path: ${path}` }
  let root
  try {
    root = realpathSync(path)
    if (!statSync(root).isDirectory()) return { name, path, error: `Not a folder: ${path}` }
  } catch {
    return { name, path, error: `Folder not found: ${path}` }
  }
  const sub = String(raw.writable || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!sub) return { name, path, root, writable: '', writableDir: null }
  if (sub.split('/').some((seg) => !seg || seg === '..' || seg.startsWith('.'))) {
    return { name, path, root, writable: sub, writableDir: null, error: `Writable folder not allowed: ${sub}` }
  }
  const dir = resolve(join(root, sub))
  try {
    mkdirSync(dir, { recursive: true })
    const real = realpathSync(dir)
    if (real !== root && !real.startsWith(root + sep)) throw new Error('outside')
    return { name, path, root, writable: sub, writableDir: real }
  } catch {
    return { name, path, root, writable: sub, writableDir: null, error: `Writable folder leaves the library: ${sub}` }
  }
}

export function apply(ctx, config = {}) {
  const vault = resolveVault(config)
  if (vault?.error) console.warn(`[whale-girl] note library: ${vault.error}`)
  const service = {
    /** The mounted library, or null; `error` when the config does not hold up on disk. */
    current: () => vault,
  }
  if (typeof ctx.provide === 'function') ctx.provide('vault', service)
  else ctx.vault = service

  if (vault?.root && typeof ctx.inject === 'function') {
    ctx.inject(['librarySources'], (scoped) => scoped.librarySources.register(
      createDirectorySource({ id: `vault:${vault.name}`, title: vault.name, root: vault.root }),
    ))
  }
  if (typeof ctx.inject === 'function') {
    let configEditor = null
    ctx.inject(['configEditor'], (scoped) => {
      configEditor = scoped.configEditor
      return () => { configEditor = null }
    })
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleLibraryHttp(req, res, url, { vault: service, configEditor, readBody }),
    ))
    ctx.inject(['manifest'], (scoped) => scoped.manifest.register({
      ...manifestDescriptor,
      state: () => {
        const v = service.primary?.()
        return v
          ? { mounted: true, name: v.name, root: v.root, writableDir: v.writable || null }
          : { mounted: false }
      },
    }))
  }
  return service
}
