#!/usr/bin/env node
// Vendor @larksuiteoapi/node-sdk (and its runtime dependency closure) into
// host/gateway/vendor/ so the Tauri .app — which ships host/gateway as a resource
// and never runs npm install — can still load the Feishu SDK.
//
// Layout mirrors ordinary node resolution:
//   vendor/@larksuiteoapi/node-sdk/...   the SDK itself
//   vendor/node_modules/<dep>/...      its dependencies (node walks up into this)
//
// The closure follows each package's own node_modules links (realpath) — under pnpm
// those links include transitives a package can require but does not declare —
// plus package.json dependencies resolved as fallback, so npm layouts work too.
//
// Usage: node scripts/vendor-lark-sdk.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sdkSpec = '@larksuiteoapi/node-sdk'
const vendorDir = join(root, 'host', 'gateway', 'vendor')
const req = createRequire(join(root, 'package.json'))

// Walk up to the dir that owns package.json (the package root under node_modules).
function packageRoot(file) {
  let dir = dirname(file)
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

function resolvePackageDir(spec, fromDir) {
  for (const target of [spec, `${spec}/package.json`]) {
    try {
      return packageRoot(req.resolve(target, { paths: [fromDir] }))
    } catch {
      // Try the direct link layout next (pnpm places dep links beside the package).
    }
  }
  const link = join(fromDir, 'node_modules', spec)
  if (existsSync(link)) return packageRoot(realpathSync(link))
  return null
}

// Dep links beside the package: `pkgDir/node_modules/<name>` (scoped one level down).
// Under pnpm these symlinks are the exact set the package can require at runtime.
function linkedDeps(pkgDir) {
  const found = new Map()
  const modules = join(pkgDir, 'node_modules')
  let entries = []
  try {
    entries = readdirSync(modules, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const scan = entry.name.startsWith('@')
      ? readdirSync(join(modules, entry.name), { withFileTypes: true })
          .map((inner) => ({ name: `${entry.name}/${inner.name}`, path: join(modules, entry.name, inner.name) }))
      : [{ name: entry.name, path: join(modules, entry.name) }]
    for (const item of scan) {
      try {
        const real = packageRoot(realpathSync(item.path))
        if (real) found.set(item.name, real)
      } catch {
        // Dangling link — resolution will report it if the package really needs it.
      }
    }
  }
  return found
}

const sdkDir = resolvePackageDir(sdkSpec, root)
if (!sdkDir) {
  console.error(`找不到 ${sdkSpec}：先在仓库根 pnpm install`)
  process.exit(1)
}

const seen = new Map() // name -> pkgDir (BFS keeps the SDK-nearest version)
const queue = [{ spec: sdkSpec, from: root }]
while (queue.length) {
  const { spec, from } = queue.shift()
  const pkgDir = spec === sdkSpec ? sdkDir : resolvePackageDir(spec, from)
  if (!pkgDir) continue
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  const name = typeof pkg.name === 'string' && pkg.name ? pkg.name : spec
  if (seen.has(name) && seen.get(name) === pkgDir) continue
  seen.set(name, pkgDir)
  for (const [depName, depDir] of linkedDeps(pkgDir)) queue.push({ spec: depName, from: depDir })
  for (const dep of Object.keys(pkg.dependencies || {})) queue.push({ spec: dep, from: pkgDir })
}

rmSync(vendorDir, { recursive: true, force: true })
mkdirSync(join(vendorDir, 'node_modules'), { recursive: true })
for (const [name, dir] of seen) {
  const dest = name === sdkSpec
    ? join(vendorDir, sdkSpec)
    : join(vendorDir, 'node_modules', name)
  // Skip the package's own node_modules: every needed dep already sits flat beside it.
  const modules = join(dir, 'node_modules')
  cpSync(dir, dest, {
    recursive: true,
    dereference: true,
    filter: (source) => source !== modules && !source.startsWith(`${modules}/`),
  })
}
writeFileSync(join(vendorDir, 'VENDORED.json'),
  `${JSON.stringify({ sdk: sdkSpec, packages: [...seen.keys()].sort(), at: new Date().toISOString() }, null, 2)}\n`)
console.log(`vendored ${seen.size} packages → host/gateway/vendor/`)
