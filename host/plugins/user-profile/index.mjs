// Standalone Cordis plugin: User Profile (<WHALE_HOME>/profile.json + optional local avatar image).
// Host scope provides `ctx.userProfile` and mounts GET/POST `/whale/profile` via `ctx.whaleHttp`.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveWhaleHome } from '../../protocol/whale-home.mjs'

export const name = 'whale-user-profile'
export const manifestMeta = { internal: true }

const MAX_NAME_CHARS = 48
const MAX_AVATAR_BYTES = 2 * 1024 * 1024
const AVATAR_MIME_TO_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
})
const EXT_TO_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
})
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i

function atomicWrite(filePath, content) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmp, content)
  renameSync(tmp, filePath)
}

export function createUserProfileService(config = {}) {
  const homeDir = resolveWhaleHome(config)
  const profilePath = join(homeDir, 'profile.json')

  function readRaw() {
    if (!existsSync(profilePath)) return { name: '', avatarFile: '', updatedAt: null }
    try {
      const parsed = JSON.parse(readFileSync(profilePath, 'utf8'))
      return {
        name: typeof parsed?.name === 'string' ? parsed.name.trim().slice(0, MAX_NAME_CHARS) : '',
        avatarFile: typeof parsed?.avatarFile === 'string' ? parsed.avatarFile.trim() : '',
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
      }
    } catch {
      return { name: '', avatarFile: '', updatedAt: null }
    }
  }

  function removeOldAvatars(keepFile = '') {
    for (const ext of Object.values(AVATAR_MIME_TO_EXT)) {
      const fname = `avatar.${ext}`
      if (fname === keepFile) continue
      const abs = join(homeDir, fname)
      if (existsSync(abs)) {
        try { rmSync(abs, { force: true }) } catch { /* ignore */ }
      }
    }
  }

  function get() {
    const raw = readRaw()
    let avatarDataUrl = null
    if (raw.avatarFile && /^avatar\.(png|jpg|webp|gif)$/.test(raw.avatarFile)) {
      const abs = join(homeDir, raw.avatarFile)
      if (existsSync(abs)) {
        try {
          const buf = readFileSync(abs)
          if (buf.length > 0 && buf.length <= MAX_AVATAR_BYTES) {
            const ext = raw.avatarFile.split('.').pop()
            const mime = EXT_TO_MIME[ext] || 'image/png'
            avatarDataUrl = `data:${mime};base64,${buf.toString('base64')}`
          }
        } catch {
          avatarDataUrl = null
        }
      }
    }
    return {
      name: raw.name,
      hasAvatar: Boolean(avatarDataUrl),
      avatarDataUrl,
      updatedAt: raw.updatedAt,
    }
  }

  function update(input = {}) {
    if (!input || typeof input !== 'object') throw new Error('Invalid profile payload')
    const current = readRaw()
    let nextName = current.name
    let nextAvatarFile = current.avatarFile

    if (input.name !== undefined) {
      if (typeof input.name !== 'string') throw new Error('name must be a string')
      nextName = input.name.trim().slice(0, MAX_NAME_CHARS)
    }

    mkdirSync(homeDir, { recursive: true })

    if (input.clearAvatar === true || input.avatarDataUrl === '' || input.avatarDataUrl === null) {
      removeOldAvatars('')
      nextAvatarFile = ''
    } else if (typeof input.avatarDataUrl === 'string' && input.avatarDataUrl.trim()) {
      const m = DATA_URL_RE.exec(input.avatarDataUrl.trim())
      if (!m) throw new Error('Unsupported avatar image format (use png, jpeg, webp, or gif)')
      const mime = m[1].toLowerCase()
      const ext = AVATAR_MIME_TO_EXT[mime]
      const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
      if (buf.length === 0 || buf.length > MAX_AVATAR_BYTES) {
        throw new Error('Avatar image must be between 1B and 2MB')
      }
      const fname = `avatar.${ext}`
      atomicWrite(join(homeDir, fname), buf)
      removeOldAvatars(fname)
      nextAvatarFile = fname
    }

    const updatedAt = new Date().toISOString()
    atomicWrite(profilePath, JSON.stringify({
      name: nextName,
      ...(nextAvatarFile ? { avatarFile: nextAvatarFile } : {}),
      updatedAt,
    }, null, 2) + '\n')
    return get()
  }

  return { get, update }
}

export async function handleUserProfileHttp(req, res, url, { userProfile, readBody } = {}) {
  if (url.pathname !== '/whale/profile' || !['GET', 'POST'].includes(req.method)) return false
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
    return true
  }
  if (!userProfile) return reply(503, { ok: false, error: 'User profile service unavailable' })

  if (req.method === 'GET') {
    return reply(200, { ok: true, ...userProfile.get() })
  }

  try {
    const body = await readBody(req, 4 * 1024 * 1024)
    const updated = userProfile.update(body || {})
    return reply(200, { ok: true, ...updated })
  } catch (err) {
    return reply(400, { ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

export function apply(ctx, config = {}) {
  const existing = typeof ctx?.get === 'function' ? ctx.get('userProfile') : null
  if (existing) return existing
  const service = createUserProfileService(config)
  if (typeof ctx?.provide === 'function') ctx.provide('userProfile', service)
  else if (ctx) ctx.userProfile = service

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['whaleHttp'], (scoped) => scoped.whaleHttp.register(
      (req, res, url, { readBody }) => handleUserProfileHttp(req, res, url, { userProfile: service, readBody }),
    ))
  } else if (ctx?.whaleHttp?.register) {
    ctx.whaleHttp.register((req, res, url, { readBody }) => handleUserProfileHttp(req, res, url, { userProfile: service, readBody }))
  }
  return service
}
