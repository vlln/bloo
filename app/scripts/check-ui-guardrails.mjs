#!/usr/bin/env node
/**
 * 静态 UI 守卫（Guardrail Lint）：
 * 拦截业务界面中的低级 UI 漂移（硬编码颜色、非 4px 网格随意像素间距、手写开关/下拉框、写死的界面文案）。
 * 详见 docs/2-design/ui-design-system.md 与 app/AGENTS.md。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const TARGET_DIRS = [
  'src/components/nav',
  'src/components/agent',
  'src/components/goals',
  'src/components/settings',
  'src/components/chat',
  'src/components/work',
  'src/components/setup',
]

const errors = []
const warnings = []

function walk(dir) {
  const out = []
  let entries = []
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walk(full))
    else if (name.endsWith('.tsx')) out.push(full)
  }
  return out
}

for (const relDir of TARGET_DIRS) {
  for (const file of walk(join(ROOT, relDir))) {
    const rel = relative(ROOT, file)
    const content = readFileSync(file, 'utf8')
    const lines = content.split('\n')

    lines.forEach((line, idx) => {
      const lineNo = idx + 1
      if (line.includes('ui-guardrail: ignore')) return

      // 1. 禁止业务组件手写开关或原生 select
      if (/<input[^>]*role=["']switch["']/.test(line)) {
        errors.push(`${rel}:${lineNo} 禁止手写 switch <input>，请使用 @/components/ui/switch`)
      }
      if (/<select\b/.test(line)) {
        errors.push(`${rel}:${lineNo} 禁止使用原生 <select>，请使用 @/components/ui/select`)
      }

      // 2. 禁止在业务组件里硬编码 hex / rgb 颜色（必须走 tokens.css 变量）
      if (/(?:bg|text|border|ring|shadow)-\[(?:#[0-9a-fA-F]{3,8}|rgba?\()/.test(line)) {
        errors.push(`${rel}:${lineNo} 禁止硬编码颜色值，请使用 tokens.css 语义变量`)
      }

      // 3. 禁止破坏 4px 网格的随意像素间距（允许 2px/4px/8px/12px/16px/20px）
      const spacingMatch = line.match(/\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap)-\[(\d+)px\]/)
      if (spacingMatch) {
        const px = Number(spacingMatch[1])
        if (px % 4 !== 0 && px !== 2) {
          errors.push(`${rel}:${lineNo} 非 4px 网格间距 "${spacingMatch[0]}"，请改用标准 Tailwind 4px 网格类`)
        }
      }

      // 4. 提醒按钮文案过长（超过 8 个汉字或 4 个英文词）
      const btnTextMatch = line.match(/<Button\b[^>]*>([^<{]+)<\/Button>/)
      if (btnTextMatch) {
        const label = btnTextMatch[1].trim()
        const zhCount = (label.match(/[\u4e00-\u9fff]/g) || []).length
        const enWords = label.split(/\s+/).filter(Boolean).length
        if (zhCount > 6 || (zhCount === 0 && enWords > 3)) {
          warnings.push(`${rel}:${lineNo} Button 文案偏长 ("${label}")，建议精简为 1~2 词并把说明放入 tooltip`)
        }
      }
    })
  }
}

// 5. 界面文案集中在各域 *-text.ts：组件里不得写死中文（注释与正则字面量除外）
const COPY_ROOTS = ['src/App.tsx', 'src/components']
const COPY_EXEMPT = new Set([
  'src/components/pet/PetStudioApp.tsx', // 开发态调试工具
  'src/components/dev/UiShowcase.tsx', // 开发态组件陈列
  'src/components/settings/UsageStats.tsx', // 无引用的旧组件
  'src/components/work/MemoryEntries.tsx', // 无引用的旧组件
])
const copyFiles = COPY_ROOTS.flatMap((p) => (p.endsWith('.tsx') ? [join(ROOT, p)] : walk(join(ROOT, p))))
for (const file of copyFiles) {
  const rel = relative(ROOT, file)
  if (COPY_EXEMPT.has(rel)) continue
  const code = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
  code.forEach((raw, idx) => {
    if (raw.includes('ui-guardrail: ignore')) return
    const line = raw
      .replace(/(^|[^:])\/\/.*$/, '$1')
      .replace(/([(,=!&|?:]\s*)\/(?:\\.|[^/\n])+\/[a-z]*/g, '$1')
    if (/[\u4e00-\u9fff]/.test(line)) errors.push(`${rel}:${idx + 1} 写死的界面文案，请放进本域 *-text.ts`)
  })
}

if (warnings.length > 0) {
  console.warn(`UI guardrail warnings (${warnings.length}):`)
  for (const w of warnings) console.warn(`  ⚠ ${w}`)
}

if (errors.length > 0) {
  console.error(`UI guardrail errors (${errors.length}):`)
  for (const e of errors) console.error(`  ✖ ${e}`)
  process.exit(1)
}

console.log('✔ UI guardrails passed (0 errors)')
