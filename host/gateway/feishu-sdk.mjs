// Resolve @larksuiteoapi/node-sdk in three places, in order:
//   1. ordinary node resolution (package installs where optionalDependencies landed)
//   2. WHALE_SDK_PATH — a package dir, its entry file, or a node_modules dir containing it
//   3. ../vendor/{@larksuiteoapi/node-sdk,node_modules} — the .app build vendors the SDK
//      under Resources/gateway/vendor/ because the bundle never runs npm install.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SPEC = '@larksuiteoapi/node-sdk'
const GATEWAY_DIR = dirname(fileURLToPath(import.meta.url))

function entryOf(dir) {
  if (!dir) return ''
  if (existsSync(dir) && statSync(dir).isFile()) return dir
  if (existsSync(join(dir, 'package.json'))) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const entry = join(dir, typeof pkg.main === 'string' && pkg.main ? pkg.main : 'index.js')
    if (existsSync(entry)) return entry
  }
  if (existsSync(join(dir, 'index.js'))) return join(dir, 'index.js')
  return ''
}

// The require is rooted inside the resolved package dir so the CJS entry keeps its own
// module paths; deps sit in the standard node_modules walk-up (vendor/node_modules included).
function resolveEntry() {
  const req = createRequire(import.meta.url)
  try {
    return pathToFileURL(req.resolve(SPEC)).href
  } catch {
    // Fall through to explicit locations below.
  }
  const candidates = []
  const env = String(process.env.WHALE_SDK_PATH || '').trim()
  if (env) {
    const base = resolve(env)
    candidates.push(base)
    candidates.push(join(base, SPEC))
  }
  candidates.push(join(GATEWAY_DIR, 'vendor', SPEC))
  candidates.push(join(GATEWAY_DIR, 'vendor', 'node_modules', SPEC))
  for (const dir of candidates) {
    const entry = entryOf(dir)
    if (entry) return pathToFileURL(entry).href
  }
  const error = new Error(`${SPEC} 不可用：不在 node_modules，也没有 WHALE_SDK_PATH 或 vendor 副本`)
  error.code = 'lark-sdk-unavailable'
  throw error
}

let loading = null

/** Load the lark node-sdk once; every caller shares the resolution result. */
export function loadFeishuSdk() {
  loading ??= import(resolveEntry()).catch((error) => {
    loading = null
    throw error
  })
  return loading
}
