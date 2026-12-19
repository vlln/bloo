#!/usr/bin/env node
/**
 * 分层静态 UI 守卫（Layered Guardrail Lint）：
 * 按 Layer A（令牌/物理）→ Layer B（滚条/顶栏/按钮/列表/动效/文案）结构化拦截业务界面漂移。
 * 详见 docs/2-design/ui-design-system.md 与 app/AGENTS.md。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = new URL('..', import.meta.url).pathname
const EXEMPT_DIRS = new Set(['ui', 'dev', 'pet'])

export function lintBusinessFile(rel, content) {
  const errors = []
  const warnings = []
  const lines = content.split('\n')

  lines.forEach((line, idx) => {
    const lineNo = idx + 1
    if (line.includes('ui-guardrail: ignore')) return

    // ── [A-Token] 物理与令牌层 ──────────────────────────────────────────────
    if (/(?:bg|text|border|ring|shadow)-\[(?:#[0-9a-fA-F]{3,8}|rgba?\()/.test(line)) {
      errors.push(`[A-Token] ${rel}:${lineNo} 禁止硬编码颜色值，请使用 tokens.css 语义变量`)
    }
    const shadcnTokenMatch = line.match(/(?:^|[\s'"`:])((?:text-foreground|text-muted-foreground|text-primary|text-primary-foreground|text-destructive|border-border|bg-background|bg-muted|bg-primary|bg-destructive)(?:\/\d+)?)(?=$|[\s'"`])/)
    if (shadcnTokenMatch) {
      errors.push(`[A-Token] ${rel}:${lineNo} 禁止使用未在 tokens.css 定义的 shadcn 类名 "${shadcnTokenMatch[1]}"，请改用 var(--...) 语义变量`)
    }
    if (/hover:bg-\[var\(--bg-surface-hover\)\]/.test(line)) {
      errors.push(`[A-Token] ${rel}:${lineNo} 禁止使用已废弃的 hover:bg-[var(--bg-surface-hover)]，请统一使用 hover:bg-[var(--bg-hover)]`)
    }
    const spacingMatch = line.match(/\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap)-\[(\d+)px\]/)
    if (spacingMatch) {
      const px = Number(spacingMatch[1])
      if (px % 4 !== 0 && px !== 2) {
        errors.push(`[A-Token] ${rel}:${lineNo} 非 4px 网格间距 "${spacingMatch[0]}"，请改用标准 Tailwind 4px 网格类`)
      }
    }

    // ── [B-Scroll] 滚动条规范 ───────────────────────────────────────────────
    if (/\boverflow-y-auto\b/.test(line) && !/\bscroll-none\b/.test(line)) {
      errors.push(`[B-Scroll] ${rel}:${lineNo} 纵向滚动容器禁止使用原生/scroll-hover 滚动条，请使用 <ScrollArea> 或 scroll-none`)
    } else if (/\boverflow-(?:x-auto|auto)\b/.test(line) && !/\bscroll-(?:hover|none)\b/.test(line)) {
      errors.push(`[B-Scroll] ${rel}:${lineNo} 滚动容器必须显式声明 scroll-hover 或 scroll-none，禁止回退系统默认滚动条`)
    }

    // ── [B-Popover] 小浮层与下拉菜单规范 ─────────────────────────────────────
    if (/\babsolute\b/.test(line) && /\bliquid-glass-sheet\b/.test(line)) {
      errors.push(`[B-Popover] ${rel}:${lineNo} absolute 定位的小浮层禁止使用 liquid-glass-sheet（20px 大弹窗材质），请使用 <PopoverMenu>`)
    }

    // ── [B-Chrome] 顶栏与顶层玻璃按钮规范 ────────────────────────────────────
    if (line.includes('data-tauri-drag-region') && /\bh-(?:10|11|12|13|14|16)\b/.test(line)) {
      errors.push(`[B-Chrome] ${rel}:${lineNo} 顶栏高度必须统一为 h-[52px] (52px) 或使用 <ViewTopBar>`)
    }
    if (/\bliquid-glass-btn\b/.test(line)) {
      errors.push(`[B-Chrome] ${rel}:${lineNo} 业务组件禁止手写 liquid-glass-btn，请使用 <Button variant="chrome">`)
    }

    // ── [B-Button] 三层按钮与基础控件规范 ────────────────────────────────────
    if (/<input[^>]*role=["']switch["']/.test(line)) {
      errors.push(`[B-Button] ${rel}:${lineNo} 禁止手写 switch <input>，请使用 @/components/ui/switch`)
    }
    if (/<select\b/.test(line)) {
      errors.push(`[B-Button] ${rel}:${lineNo} 禁止使用原生 <select>，请使用 @/components/ui/select`)
    }
    if (/variant=["']danger["']/.test(line)) {
      errors.push(`[B-Button] ${rel}:${lineNo} 已废弃 variant="danger"，请统一使用 variant="destructive"`)
    }
    if (/\bsize=["']icon["']/.test(line)) {
      errors.push(`[B-Button] ${rel}:${lineNo} 已废除 Button size="icon"，纯图标按钮请统一使用 <IconAction>（顶栏玻璃钮用 <Button variant="chrome">）`)
    }
    if (/\bstroke-\[/.test(line)) {
      errors.push(`[B-Icon] ${rel}:${lineNo} Phosphor 图标不识别 Tailwind stroke-[...]，请改用原生 weight="regular"|"bold"|"duotone"`)
    }
    if (/\b(?:btn-glass-surface|btn-primary-surface)\b/.test(line) || /shadow-\[var\(--shadow-ghost-lift\)\]/.test(line)) {
      errors.push(`[B-Button] ${rel}:${lineNo} 业务组件禁止手写按钮材质类，请使用 <Button> 或 <IconAction>`)
    }
    if (/\bborder-dashed\b/.test(line) && /\bcursor-pointer\b/.test(line)) {
      errors.push(`[B-Button] ${rel}:${lineNo} 交互按钮禁止使用 border-dashed 虚线框，请使用实线 Tier 1 按钮或标准卡片行`)
    }
    const btnTextMatch = line.match(/<Button\b[^>]*>([^<{]+)<\/Button>/)
    if (btnTextMatch) {
      const label = btnTextMatch[1].trim()
      const zhCount = (label.match(/[\u4e00-\u9fff]/g) || []).length
      const enWords = label.split(/\s+/).filter(Boolean).length
      if (zhCount > 6 || (zhCount === 0 && enWords > 3)) {
        warnings.push(`[B-Button] ${rel}:${lineNo} Button 文案偏长 ("${label}")，建议精简为 1~2 词并把说明放入 tooltip`)
      }
    }

    // ── [B-List] 列表与折叠层次规范 ─────────────────────────────────────────
    if (/-mx-4\s+-my-3/.test(line)) {
      errors.push(`[B-List] ${rel}:${lineNo} 禁止使用 -mx-4 -my-3 负边距 hack，请使用标准 <PanelRow compact>`)
    }
    if (/\bw-full\b/.test(line) && /(?:^|[\s'"`])-mx-(?:\d+(?:\.\d+)?|\[\d+px\])/.test(line)) {
      errors.push(`[B-List] ${rel}:${lineNo} 禁止 w-full 与 -mx-* 混用（会导致右缘偏移错位），请改为 w-[calc(100%+...)]`)
    }

    // ── [B-Motion] 动效物理矩阵规范 ─────────────────────────────────────────
    if (/\btransition-all\b/.test(line)) {
      errors.push(`[B-Motion] ${rel}:${lineNo} 禁止使用 transition-all，请显式指定 transition-colors / transition-opacity / transition-transform`)
    }
    if (/\bduration-\[\d+ms\]/.test(line)) {
      errors.push(`[B-Motion] ${rel}:${lineNo} 禁止硬编码毫秒时长，请使用 tokens.css 动效令牌或标准 Tailwind 时长`)
    }
    if (/\bactive:scale-(?:\d+|\[(?!var\(--press-scale-)[^\]]+\])/.test(line)) {
      errors.push(`[B-Motion] ${rel}:${lineNo} 禁止手写散装 active:scale-* 数值，请使用 Button / IconAction 或 var(--press-scale-*) 令牌`)
    }
    if (/\bscaleX\([^)]+\)\s*scaleY\([^)]+\)/.test(line) || /\bactive:scale-[xy]-/.test(line)) {
      errors.push(`[B-Motion] ${rel}:${lineNo} 禁止对含字容器使用非等比 scaleX/scaleY 缩放（会触发 WebKit 位图重采样发糊）`)
    }
    if (/\bgroup-hover\/[^:\s'"]+:translate-x-/.test(line)) {
      errors.push(`[B-Motion] ${rel}:${lineNo} 禁止在列表/卡片行 hover 时对子箭头使用 translate-x 位移（会触发 WKWebView 合成层重栅格化露右缘细线）`)
    }

    // ── [B-Type] 整数步进字阶规范 ───────────────────────────────────────────
    if (/\btext-\[(?:12\.5|13\.5|14\.5)px\]/.test(line)) {
      errors.push(`[B-Type] ${rel}:${lineNo} 禁止散装半像素字号（12.5/13.5/14.5px），请使用 typography.ts 或标准整数步进（12/13/14px）`)
    }

    // ── [B-Nav] 返回按钮与动作去向符号单源规范 ──────────────────────────────
    if (/<(?:ChevronLeft|CaretLeft)\b/.test(line) && !rel.endsWith('mini-calendar.tsx')) {
      errors.push(`[B-Nav] ${rel}:${lineNo} 禁止手写返回图标按钮，请统一使用 <BackButton />`)
    }
    if (/\bArrowSquareOut\b/.test(line)) {
      errors.push(`[B-Signifier] ${rel}:${lineNo} 外部打开/外链符号统一使用 ArrowUpRight（↗），禁止混用 ArrowSquareOut`)
    }

    // ── [B-Error] Apple HIG 三层错误与空态规范 ────────────────────────────────
    if (/<StatusBanner\b|from ['"]@\/components\/ui\/status-banner['"]/.test(line)) {
      errors.push(`[B-Error] ${rel}:${lineNo} 已废弃正文顶部内联 StatusBanner，请改用居中 <ContentUnavailable>、全局连接态指示或 Toast`)
    }
    if (/<p\b(?![^>]*role=["']status["'])[^>]*\bpy-(?:12|16)\b[^>]*\btext-center\b/.test(line)) {
      errors.push(`[B-Empty] ${rel}:${lineNo} 业务页禁止手写居中空态 <p>，请统一使用 <ContentUnavailable>`)
    }
    if (/<(?:PanelRow|SettingsRow)\b[^>]*\bcontrol=\{\s*<span\b[^>]*>[^<]*\{/.test(line)) {
      errors.push(`[B-Panel] ${rel}:${lineNo} PanelRow/SettingsRow 纯文本状态值禁止塞进 control={<span>...</span>}，请改用 trailingText`)
    }
  })

  // ── [B-Card] 卡片嵌套层级与弹层规范 ────────────────────────────────────────
  if (/<div[^>]*\bborder\b[^>]*>\s*<HtmlWidgetFrame\b/.test(content)) {
    errors.push(`[B-Card] ${rel} 禁止在卡片内给 <HtmlWidgetFrame> 再套一层带 border 的容器（卡片套卡片），请直接以 ticket-divider 分隔挂载`)
  }
  if (/role=["']dialog["']/.test(content)) {
    errors.push(`[B-Sheet] ${rel} 业务组件禁止手写 role="dialog" 弹层，请统一复用 <Sheet> / <ReadingModal> / <ImageLightbox>`)
  }
  if (rel.startsWith('src/components/settings/')) {
    for (const m of content.matchAll(/<input\b[^>]*>/g)) {
      if (/\btype=["']file["']/.test(m[0])) continue
      const lineNo = content.slice(0, m.index).split('\n').length
      errors.push(`[B-Input] ${rel}:${lineNo} 设置页禁止手写裸 <input>，请统一复用 <Input variant="inline" /> 或 <Input />`)
    }
  }
  for (const m of content.matchAll(/<button\b[^>]*\btitle=/g)) {
    const lineNo = content.slice(0, m.index).split('\n').length
    const lineText = lines[lineNo - 1] ?? ''
    if (lineText.includes('ui-guardrail: ignore')) continue
    errors.push(`[B-Tooltip] ${rel}:${lineNo} 裸 <button> 禁止使用原生 title=，纯图标动作请改用 <IconAction label=...> 或 data-tooltip=`)
  }
  for (const m of content.matchAll(/\bcontrol=\{\s*(?:\([^)]*\)|<[^>]*)[\s\S]{0,240}?<StatusDot\b/g)) {
    const lineNo = content.slice(0, m.index).split('\n').length
    const lineText = lines[lineNo - 1] ?? ''
    if (lineText.includes('ui-guardrail: ignore')) continue
    errors.push(`[B-Panel] ${rel}:${lineNo} PanelRow/SettingsRow 禁止将 <StatusDot> 塞进 control 槽位，状态点必须放在 subtitle 副标题中`)
  }
  for (const m of content.matchAll(/\btitleAside=\{[\s\S]{0,240}?<StatusDot\b/g)) {
    const lineNo = content.slice(0, m.index).split('\n').length
    const lineText = lines[lineNo - 1] ?? ''
    if (lineText.includes('ui-guardrail: ignore')) continue
    errors.push(`[B-Panel] ${rel}:${lineNo} PageShell.titleAside 禁止放置聚合/镜像 <StatusDot>，状态点只归属具体对象行 subtitle`)
  }
  for (const m of content.matchAll(/<PanelRow\b[^>]*\bonClick=\{onOpen[A-Z]\w*\}[^>]*>/g)) {
    if (/\bexternal\b/.test(m[0])) continue
    const lineNo = content.slice(0, m.index).split('\n').length
    const lineText = lines[lineNo - 1] ?? ''
    if (lineText.includes('ui-guardrail: ignore')) continue
    errors.push(`[B-Signifier] ${rel}:${lineNo} 跨页跳转的 <PanelRow onClick={onOpen...}> 必须传 external（显示 ↗），禁止复用页内钻取 > 箭头`)
  }

  return { errors, warnings }
}

const TOOLTIP_PAREN_SHORTCUT_RE = /^(.*?)\s*\(([⌘⇧⌥⌃⏎↵⎋⌫⇥A-Za-z0-9,+\-/.[\];'\\=` ]{1,16})\)$/
const TOOLTIP_BARE_SHORTCUT_RE = /^[⌘⇧⌥⌃]+[A-Za-z0-9,./[\];'\\=`⏎↵⎋⌫⇥]?$/

export function lintShortcutFormat(rel, content) {
  const errors = []
  if (rel === 'src/components/ui/tooltip-host.tsx') return errors
  content.split('\n').forEach((line, idx) => {
    if (line.includes('ui-guardrail: ignore')) return
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
    // Forbid embedding macOS shortcut glyphs inside copy strings or template literals;
    // shortcuts must always be passed via structured `shortcut` / `data-tooltip-shortcut` props.
    const matches = line.matchAll(/(['"`])([^'"`]*[⌘⇧⌥⌃][^'"`]*)\1/g)
    for (const m of matches) {
      const val = m[2].trim()
      if (!val || TOOLTIP_BARE_SHORTCUT_RE.test(val)) continue
      errors.push(`[B-Tooltip] ${rel}:${idx + 1} 禁止将快捷键写进文案字符串 ("${val}")，请改用结构化 shortcut / data-tooltip-shortcut 属性`)
    }
  })
  return errors
}

export function lintHardcodedCopy(rel, content) {
  const errors = []
  const code = content
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
  code.forEach((raw, idx) => {
    if (raw.includes('ui-guardrail: ignore')) return
    const line = raw
      .replace(/(^|[^:])\/\/.*$/, '$1')
      .replace(/([(,=!&|?:]\s*)\/(?:\\.|[^/\n])+\/[a-z]*/g, '$1')
    if (/[\u4e00-\u9fff]/.test(line)) {
      errors.push(`[B-Copy] ${rel}:${idx + 1} 写死的界面文案，请放进本域 *-text.ts`)
    }
  })
  return errors
}

const SHORT_LABEL_KEY_RE = /^(?:new|add|mark|delete|retry|pause|resume|clear|cancel|restore)[A-Z]|(?:Label|Toggle|Action|Button|Btn|Add|Tag)$|Kind[A-Z]/
const EMPTY_COPY_KEY_RE = /(?:^empty[A-Z]|Empty(?:Hint|Title)?$)/
const HINT_COPY_KEY_RE = /(?:Subtitle|Hint|Desc|Description|Notice|Note|Tip|Tooltip)$/
const LONG_COPY_KEY_RE = /(?:Placeholder|Hint|Desc|Description|Empty|Notice|Error|Message|Tooltip|Tip|Prefix|Summary)$/
const EXAMPLE_PAREN_RE = /（(?:如|例如)[:：]|\(e\.g\./i
const PREACHY_PLACEHOLDER_RE = /(?:回车(?:确认|继续|创建|提交|发送)|press\s+enter)/i

/**
 * [B-Text] Audit `*-text.ts` dictionaries:
 * 1. Forbid verbose parenthetical examples like `（如：…）` / `(e.g. …)`.
 * 2. Forbid preachy keyboard hints in placeholders (`回车确认/继续/创建`).
 * 3. Cap empty-state copy (`empty*` / `*Empty`) at <= 10 CJK chars (no lecturing prose).
 * 4. Cap short action/button/label Chinese copy at <= 6 CJK chars (excluding trailing `(#)` / `(@)` / `(⌘1)`).
 */
export function lintTextDictionary(relPath, content) {
  const errors = []
  const lines = content.split('\n')
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]
    for (const m of line.matchAll(/([A-Za-z0-9_]+)\s*:\s*'([^']*)'/g)) {
      const [, key, rawVal] = m
      if (EXAMPLE_PAREN_RE.test(rawVal)) {
        errors.push(`[B-Text] ${relPath}:${idx + 1} 文案 "${key}" 禁止带举例括号 ("${rawVal}")，请保持极简命名`)
        continue
      }
      if (/(?:Placeholder|Hint)$/.test(key) && PREACHY_PLACEHOLDER_RE.test(rawVal)) {
        errors.push(`[B-Text] ${relPath}:${idx + 1} 占位文案 "${key}" 禁止带说教式按键提示 ("${rawVal}")，请保持极简名词`)
        continue
      }
      if (EMPTY_COPY_KEY_RE.test(key)) {
        const cjkCount = (rawVal.match(/[\u4e00-\u9fff]/g) || []).length
        if (cjkCount > 10) {
          errors.push(`[B-Text] ${relPath}:${idx + 1} 空态文案 "${key}" 过长 ("${rawVal}")，请控制在 10 字以内，不要写说教解释`)
        }
        continue
      }
      if (HINT_COPY_KEY_RE.test(key)) {
        const cjkCount = (rawVal.match(/[\u4e00-\u9fff]/g) || []).length
        if (cjkCount > 7) {
          errors.push(`[B-Text] ${relPath}:${idx + 1} 副标题/提示文案 "${key}" 过长 ("${rawVal}")，请控制在 7 字以内`)
        } else if (cjkCount === 0) {
          const wordCount = rawVal.trim().split(/\s+/).filter(Boolean).length
          if (wordCount > 6) {
            errors.push(`[B-Text] ${relPath}:${idx + 1} English hint/subtitle "${key}" too long ("${rawVal}"), keep within 6 words`)
          }
        }
        continue
      }
      if (SHORT_LABEL_KEY_RE.test(key) && !LONG_COPY_KEY_RE.test(key)) {
        const stripped = rawVal.replace(/\s*\([^)]*\)\s*$/, '').trim()
        const cjkCount = (stripped.match(/[\u4e00-\u9fff]/g) || []).length
        if (cjkCount > 6) {
          errors.push(`[B-Text] ${relPath}:${idx + 1} 短按钮/标签文案 "${key}" 过长 ("${rawVal}")，请控制在 6 字以内`)
        }
      }
    }
  }
  return errors
}

/**
 * [B-Button] Usage-based cap: any dictionary string rendered as a `<Button>` label must be <= 6 CJK chars,
 * whatever its key is called (the key-name heuristic of lintTextDictionary cannot see keys like `authSignInBrowser`).
 */
export function collectZhDictionary(content) {
  const zhPart = content.split(/\n\s{2}en:\s*\{/)[0]
  const map = new Map()
  for (const m of zhPart.matchAll(/([A-Za-z0-9_]+)\s*:\s*'([^']*)'/g)) map.set(m[1], m[2])
  return map
}

function tagChildren(content, tag) {
  const out = []
  let from = 0
  for (;;) {
    const start = content.indexOf(`<${tag}`, from)
    if (start < 0) break
    from = start + tag.length + 1
    if (!/[\s>]/.test(content[from] ?? '')) continue
    let depth = 0
    let i = from
    for (; i < content.length; i += 1) {
      const c = content[i]
      if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      else if (c === '>' && depth === 0 && content[i - 1] !== '=') break
    }
    if (content[i - 1] === '/') continue
    const end = content.indexOf(`</${tag}>`, i)
    if (end < 0) break
    out.push({ index: start, children: content.slice(i + 1, end) })
    from = end
  }
  return out
}

export function lintButtonCopyUsage(rel, content, dict) {
  const errors = []
  const targets = [
    ...tagChildren(content, 'Button').map((x) => ({ ...x, cap: 6, what: '按钮标签', tag: 'B-Button' })),
    ...tagChildren(content, 'StatusDot').map((x) => ({ ...x, cap: 7, what: '状态副标题', tag: 'B-Button' })),
  ]
  for (const { index, children, cap, what, tag } of targets) {
    for (const m of children.matchAll(/\{\s*(?:t|w)\.(\w+)\s*\}/g)) {
      const val = dict.get(m[1])
      if (!val) continue
      const stripped = val.replace(/\s*\([^)]*\)\s*$/, '').trim()
      const cjk = (stripped.match(/[\u4e00-\u9fff]/g) || []).length
      if (cjk > cap) {
        const line = content.slice(0, index).split('\n').length
        errors.push(`[${tag}] ${rel}:${line} ${what}文案 "${m[1]}" 过长 ("${val}")，请控制在 ${cap} 字以内（如「登录」「已登录」，不要写成一句话）`)
      }
    }
  }
  return errors
}

/**
 * [A-Middot] 禁止一切硬编码中点分隔符（`·` / `\u00b7`）：
 * UI 信息分组必须使用结构化布局间距（flex gap / 独立容器）或自然语言标点，禁止用中点字符偷懒拼接 UI。
 */
export function lintNoMiddotSeparator(rel, content) {
  const errors = []
  const lines = content
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
  lines.forEach((raw, idx) => {
    if (raw.includes('ui-guardrail: ignore')) return
    const line = raw.replace(/(^|[^:])\/\/.*$/, '$1')
    if (/\u00b7|\\u00b7/i.test(line)) {
      errors.push(`[A-Middot] ${rel}:${idx + 1} 禁止硬编码 \`·\` 分隔符，请改用结构化布局间距（flex gap）或自然语义`)
    }
  })
  return errors
}

/**
 * [C-Boundary] Dumb Renderer 契约守卫：
 * UI 层只做结构化 Envelope -> View 的机械渲染，禁止用正则从正文抽取引用、
 * 剥离正文行、或静默修补/吞掉业务协议错误（如 sticker:）。
 */
export function lintDumbRendererBoundary(rel, content) {
  const errors = []
  const lines = content.split('\n')
  lines.forEach((line, idx) => {
    const lineNo = idx + 1
    if (line.includes('ui-guardrail: ignore')) return
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
    if (line.includes('(图片|文件|贴纸)') || /\/\^\\\[\(图片\|文件\|贴纸\)/.test(line)) {
      errors.push(`[C-Boundary] ${rel}:${lineNo} 禁止 UI 剥离正文中的 [图片]/[文件]/[贴纸] 行（正文必须无损透传）`)
    }
    if (/\/\^>\\s[\+\*]/.test(line)) {
      errors.push(`[C-Boundary] ${rel}:${lineNo} 禁止 UI 用正则从正文反向抽取 Markdown 引用块（结构化引用必须走 replyTo 字段）`)
    }
    if (/\bsticker:/.test(line)) {
      errors.push(`[C-Boundary] ${rel}:${lineNo} 禁止 UI 层特殊处理/兜底非标准 sticker: 协议（由 Producer 与 Gateway 保证）`)
    }
  })
  return errors
}

function walk(dir, ext = '.tsx') {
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
    if (st.isDirectory()) out.push(...walk(full, ext))
    else if (name.endsWith(ext)) out.push(full)
  }
  return out
}

/**
 * 收集 tokens.css / index.css 中定义的全部 CSS 自定义属性名（--xxx），用于拦截静默失效的未定义变量。
 */
export function loadDefinedCssVars() {
  const vars = new Set()
  for (const name of ['tokens.css', 'index.css']) {
    const file = join(ROOT, 'src/styles', name)
    try {
      const css = readFileSync(file, 'utf8')
      for (const m of css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
        vars.add(m[1])
      }
    } catch {
      // ignore missing style file in synthetic test
    }
  }
  return vars
}

export function lintDefinedCssVars(rel, content, definedVars) {
  const errors = []
  const localVars = new Set()
  for (const m of content.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    localVars.add(m[1])
  }
  const lines = content.split('\n')
  lines.forEach((line, idx) => {
    if (line.includes('ui-guardrail: ignore')) return
    for (const m of line.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,|\))/g)) {
      const token = m[1]
      // Allow CSS variables with explicit fallback `var(--foo, ...)`
      const hasFallback = m[0].endsWith(',')
      if (hasFallback) continue
      if (!definedVars.has(token) && !localVars.has(token)) {
        errors.push(`[A-Var] ${rel}:${idx + 1} 引用了未在 tokens.css/index.css 定义的 CSS 变量 "${token}"`)
      }
    }
  })
  return errors
}

function main() {
  const componentsRoot = join(ROOT, 'src/components')
  const businessDirs = readdirSync(componentsRoot)
    .filter((name) => !EXEMPT_DIRS.has(name) && statSync(join(componentsRoot, name)).isDirectory())
    .map((name) => `src/components/${name}`)

  const errors = []
  const warnings = []

  for (const relDir of businessDirs) {
    for (const file of walk(join(ROOT, relDir), '.tsx')) {
      const rel = relative(ROOT, file)
      const res = lintBusinessFile(rel, readFileSync(file, 'utf8'))
      errors.push(...res.errors)
      warnings.push(...res.warnings)
    }
  }

  // Enforce Portal mounting for every role="dialog" inside ui/ primitives as well.
  for (const file of walk(join(componentsRoot, 'ui'), '.tsx')) {
    const rel = relative(ROOT, file)
    const content = readFileSync(file, 'utf8')
    if (/role=["']dialog["']/.test(content) && !/\bcreatePortal\s*\(/.test(content)) {
      errors.push(`[B-Card] ${rel} ui 原语内的 role="dialog" 弹层必须通过 createPortal(..., document.body) 挂载，防止被父容器 transform/overflow 裁切`)
    }
  }

  for (const file of [...walk(componentsRoot, '.ts'), ...walk(componentsRoot, '.tsx')]) {
    const rel = relative(ROOT, file)
    if (rel.startsWith('src/components/dev/')) continue
    const content = readFileSync(file, 'utf8')
    errors.push(...lintShortcutFormat(rel, content))
    if (rel.endsWith('-text.ts')) {
      errors.push(...lintTextDictionary(rel, content))
    }
  }

  const zhDict = new Map()
  for (const file of walk(componentsRoot, '.ts')) {
    if (file.endsWith('-text.ts')) for (const [k, v] of collectZhDictionary(readFileSync(file, 'utf8'))) zhDict.set(k, v)
  }
  for (const file of walk(componentsRoot, '.tsx')) {
    const rel = relative(ROOT, file)
    if (rel.startsWith('src/components/dev/')) continue
    errors.push(...lintButtonCopyUsage(rel, readFileSync(file, 'utf8'), zhDict))
  }

  const copyRoots = ['src/App.tsx', 'src/components']
  const copyExempt = new Set([
    'src/components/dev/UiShowcase.tsx',
  ])
  const copyFiles = copyRoots.flatMap((p) => (p.endsWith('.tsx') ? [join(ROOT, p)] : walk(join(ROOT, p), '.tsx')))
  for (const file of copyFiles) {
    const rel = relative(ROOT, file)
    if (copyExempt.has(rel)) continue
    errors.push(...lintHardcodedCopy(rel, readFileSync(file, 'utf8')))
  }

  const boundaryFiles = [
    join(ROOT, 'src/App.tsx'),
    join(ROOT, 'src/lib/timeline.ts'),
    ...walk(componentsRoot, '.ts'),
    ...walk(componentsRoot, '.tsx'),
  ]
  for (const file of boundaryFiles) {
    const rel = relative(ROOT, file)
    if (rel.startsWith('src/components/dev/')) continue
    errors.push(...lintDumbRendererBoundary(rel, readFileSync(file, 'utf8')))
  }

  const srcRoot = join(ROOT, 'src')
  const definedCssVars = loadDefinedCssVars()
  for (const file of [...walk(srcRoot, '.ts'), ...walk(srcRoot, '.tsx')]) {
    const rel = relative(ROOT, file)
    const text = readFileSync(file, 'utf8')
    errors.push(...lintNoMiddotSeparator(rel, text))
    errors.push(...lintDefinedCssVars(rel, text, definedCssVars))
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

  console.log(`✔ UI guardrails passed (0 errors, ${businessDirs.length} business domains checked)`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
}
