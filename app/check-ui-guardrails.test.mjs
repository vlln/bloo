import test from 'node:test'
import assert from 'node:assert/strict'
import { lintBusinessFile, lintDefinedCssVars, lintDumbRendererBoundary, lintHardcodedCopy, lintNoMiddotSeparator, lintShortcutFormat, lintTextDictionary, lintButtonCopyUsage, collectZhDictionary, loadDefinedCssVars } from './scripts/check-ui-guardrails.mjs'

test('anti-false-green: every layered UI guardrail rejects bad samples and accepts compliant samples', () => {
  const cases = [
    {
      name: '[A-Token] hardcoded hex color',
      bad: '<div className="bg-[#ff00aa]" />',
      good: '<div className="bg-[var(--bg-surface)]" />',
      tag: '[A-Token]',
    },
    {
      name: '[A-Token] undefined shadcn token class',
      bad: '<div className="border border-border/50 text-muted-foreground bg-background" />',
      good: '<div className="border border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-canvas)]" />',
      tag: '[A-Token]',
    },
    {
      name: '[A-Token] non-4px grid spacing',
      bad: '<div className="px-[13px]" />',
      good: '<div className="px-[16px]" />',
      tag: '[A-Token]',
    },
    {
      name: '[A-Token] deprecated hover:bg-[var(--bg-surface-hover)]',
      bad: '<div className="hover:bg-[var(--bg-surface-hover)]" />',
      good: '<div className="hover:bg-[var(--bg-hover)]" />',
      tag: '[A-Token]',
    },
    {
      name: '[B-Scroll] vertical overflow-y-auto using scroll-hover instead of ScrollArea/scroll-none',
      bad: '<div className="flex-1 overflow-y-auto scroll-hover px-4" />',
      good: '<div className="flex-1 overflow-y-auto scroll-none px-4" />',
      tag: '[B-Scroll]',
    },
    {
      name: '[B-Popover] absolute dropdown misusing liquid-glass-sheet',
      bad: '<div className="liquid-glass-sheet absolute right-0 top-9 z-40" />',
      good: '<PopoverMenu className="absolute right-0 top-9 z-40" />',
      tag: '[B-Popover]',
    },
    {
      name: '[B-Chrome] non-52px drag header (h-12 / h-14)',
      bad: '<header data-tauri-drag-region="deep" className="h-12 px-4" />',
      good: '<header data-tauri-drag-region="deep" className="h-[52px] px-4" />',
      tag: '[B-Chrome]',
    },
    {
      name: '[B-Chrome] hand-written liquid-glass-btn in business view',
      bad: '<button className="liquid-glass-btn h-8 w-8 rounded-full" />',
      good: '<Button variant="chrome" tooltip="Settings" />',
      tag: '[B-Chrome]',
    },
    {
      name: '[B-Button] deprecated variant="danger"',
      bad: '<Button variant="danger">Delete</Button>',
      good: '<Button variant="destructive">Delete</Button>',
      tag: '[B-Button]',
    },
    {
      name: '[B-Button] deprecated size="icon" on Button',
      bad: '<Button size="icon" variant="ghost"><Plus className="h-4 w-4" /></Button>',
      good: '<IconAction size="md" label="Add"><Plus className="h-4 w-4" /></IconAction>',
      tag: '[B-Button]',
    },
    {
      name: '[B-Icon] invalid Tailwind stroke-[...] on Phosphor icon',
      bad: '<Check className="h-3 w-3 stroke-[2.6]" />',
      good: '<Check className="h-3 w-3" weight="bold" />',
      tag: '[B-Icon]',
    },
    {
      name: '[B-Tooltip] native title= on raw <button>',
      bad: '<button type="button" title="Clear"><X /></button>',
      good: '<IconAction size="sm" label="Clear"><X /></IconAction>',
      tag: '[B-Tooltip]',
    },
    {
      name: '[B-Type] half-pixel font size drift',
      bad: '<span className="text-[13.5px] text-[var(--text-primary)]">Item</span>',
      good: '<span className="text-[14px] text-[var(--text-primary)]">Item</span>',
      tag: '[B-Type]',
    },
    {
      name: '[B-Motion] ad-hoc active:scale literal in business view',
      bad: '<button className="active:scale-95">Go</button>',
      good: '<button className="active:scale-[var(--press-scale-icon)]">Go</button>',
      tag: '[B-Motion]',
    },
    {
      name: '[B-Motion] group-hover translate-x chevron inside rounded row',
      bad: '<ChevronRight className="group-hover/row:translate-x-0.5" />',
      good: '<ChevronRight className="transition-colors group-hover/row:text-[var(--text-primary)]" />',
      tag: '[B-Motion]',
    },
    {
      name: '[B-Nav] hand-written ChevronLeft back button',
      bad: '<Button variant="chrome"><ChevronLeft className="h-4 w-4" /></Button>',
      good: '<BackButton label="Back" onClick={onBack} />',
      tag: '[B-Nav]',
    },
    {
      name: '[B-Signifier] ArrowSquareOut instead of ArrowUpRight',
      bad: 'import { ArrowSquareOut as ExternalLink } from "@phosphor-icons/react"',
      good: 'import { ArrowUpRight as ExternalLink } from "@phosphor-icons/react"',
      tag: '[B-Signifier]',
    },
    {
      name: '[B-Button] hand-written button surface classes',
      bad: '<button className="btn-glass-surface hover:shadow-[var(--shadow-ghost-lift)]" />',
      good: '<IconAction label="Like" />',
      tag: '[B-Button]',
    },
    {
      name: '[B-List] negative margin hack -mx-4 -my-3',
      bad: '<div className="-mx-4 -my-3 divide-y" />',
      good: '<div className="divide-y" />',
      tag: '[B-List]',
    },
    {
      name: '[B-List] w-full combined with -mx-* right-edge drift',
      bad: '<button className="w-full px-2 -mx-2 flex justify-between" />',
      good: '<button className="w-[calc(100%+16px)] px-2 -mx-2 flex justify-between" />',
      tag: '[B-List]',
    },
    {
      name: '[B-Motion] transition-all',
      bad: '<button className="transition-all" />',
      good: '<button className="transition-colors duration-150" />',
      tag: '[B-Motion]',
    },
    {
      name: '[B-Button] dashed border on interactive button',
      bad: '<button className="w-full rounded-[10px] border border-dashed cursor-pointer" />',
      good: '<Button size="sm" variant="secondary">Confirm</Button>',
      tag: '[B-Button]',
    },
    {
      name: '[B-Card] nested bordered box around HtmlWidgetFrame',
      bad: '<div className="rounded-[10px] border border-[var(--border-subtle)] p-1.5">\n  <HtmlWidgetFrame cardId="c1" title="t" html="<p/>" />\n</div>',
      good: '<div className="ticket-divider px-4 py-3 overflow-hidden">\n  <HtmlWidgetFrame cardId="c1" title="t" html="<p/>" />\n</div>',
      tag: '[B-Card]',
    },
    {
      name: '[B-Sheet] hand-written role="dialog" in business component instead of Sheet',
      bad: 'return createPortal(<div role="dialog" aria-modal="true" />, document.body)',
      good: 'return <Sheet title="Preview" onClose={onClose}><div /></Sheet>',
      tag: '[B-Sheet]',
    },
    {
      name: '[B-Motion] hardcoded millisecond duration',
      bad: '<div className="transition-opacity duration-[180ms]" />',
      good: '<div className="transition-opacity duration-[var(--duration-panel)]" />',
      tag: '[B-Motion]',
    },
    {
      name: '[B-Error] deprecated inline StatusBanner in business view',
      bad: '<StatusBanner message="后台未连接" />',
      good: '<ContentUnavailable title="后台未连接" />',
      tag: '[B-Error]',
    },
    {
      name: '[B-Empty] hand-rolled centered empty state paragraph',
      bad: '<p className="py-16 text-center text-[13.5px] text-[var(--text-muted)]">{t.empty}</p>',
      good: '<ContentUnavailable title={t.empty} />',
      tag: '[B-Empty]',
    },
    {
      name: '[B-Panel] plain text span stuffed into PanelRow control instead of trailingText',
      bad: '<PanelRow title={w.rowType} control={<span className="text-[12px] text-[var(--text-secondary)]">{val}</span>} />',
      good: '<PanelRow title={w.rowType} trailingText={val} />',
      tag: '[B-Panel]',
    },
  ]

  for (const c of cases) {
    const badRes = lintBusinessFile('src/components/sample/Sample.tsx', c.bad)
    assert.ok(
      badRes.errors.some((e) => e.includes(c.tag)),
      `expected ${c.name} to FAIL with ${c.tag}, got: ${JSON.stringify(badRes.errors)}`,
    )
    const goodRes = lintBusinessFile('src/components/sample/Sample.tsx', c.good)
    assert.deepEqual(goodRes.errors, [], `expected ${c.name} compliant sample to PASS, got: ${JSON.stringify(goodRes.errors)}`)
  }
})

test('anti-false-green: shortcut tooltip format and hardcoded Chinese copy guardrails', () => {
  const fullWidth = lintShortcutFormat('src/components/sample/sample-text.ts', "collapseHint: '收起（⌘.）'")
  assert.ok(fullWidth.some((e) => e.includes('[B-Tooltip]')))

  const middleDot = lintShortcutFormat('src/components/sample/sample-text.ts', "infoHint: '助手信息 · ⌘.'")
  assert.ok(middleDot.some((e) => e.includes('[B-Tooltip]')))

  const embeddedParen = lintShortcutFormat('src/components/sample/sample-text.ts', "backHint: 'Back (⌘[)'")
  assert.ok(embeddedParen.some((e) => e.includes('[B-Tooltip]')), 'embedding shortcut inside copy string must FAIL')

  const templateConcat = lintShortcutFormat('src/components/nav/PrimaryNav.tsx', 'title={`${t.agents} (⌘6)`}')
  assert.ok(templateConcat.some((e) => e.includes('[B-Tooltip]')), 'concatenating shortcut into template literal must FAIL')

  const bareShortcutProp = lintShortcutFormat('src/components/nav/PrimaryNav.tsx', '<Button tooltip={t.back} shortcut="⌘[" />')
  assert.deepEqual(bareShortcutProp, [], 'bare structured shortcut prop must PASS')

  const badCopy = lintHardcodedCopy('src/components/sample/Sample.tsx', '<span>写死文案</span>')
  assert.ok(badCopy.some((e) => e.includes('[B-Copy]')))

  const badExample = lintTextDictionary('src/components/sample/sample-text.ts', "newProjectPlaceholder: '项目名称（如：东京自由行）'")
  assert.ok(badExample.some((e) => e.includes('[B-Text]')))

  const badLongLabel = lintTextDictionary('src/components/sample/sample-text.ts', "addMatterToProject: '在此项目新建事项'")
  assert.ok(badLongLabel.some((e) => e.includes('[B-Text]')))

  const goodText = lintTextDictionary('src/components/sample/sample-text.ts', "newMatter: '新建事项'\nareaAdd: '标签 (#)'")
  assert.deepEqual(goodText, [])

  const goodCopy = lintHardcodedCopy('src/components/sample/Sample.tsx', '// 中文注释允许\n<span>{t.label}</span>')
  assert.deepEqual(goodCopy, [])

  const badAnyModal = lintBusinessFile('src/components/feed/ActivityTimeline.tsx', '<div role="dialog" className="fixed inset-0" />')
  assert.ok(badAnyModal.errors.some((e) => e.includes('[B-Sheet]')), 'hand-written role="dialog" in business view must FAIL')

  const goodAnyModal = lintBusinessFile('src/components/feed/ActivityTimeline.tsx', '<Sheet title="Preview" onClose={onClose}><div /></Sheet>')
  assert.deepEqual(goodAnyModal.errors, [], 'Sheet primitive usage must PASS')
})

test('anti-false-green: [C-Boundary] Dumb Renderer guardrail blocks UI content patching', () => {
  const stripMediaLine = lintDumbRendererBoundary('src/lib/timeline.ts', 'text.split("\\n").filter((l) => !/^\\[(图片|文件|贴纸)\\]/.test(l))')
  assert.ok(stripMediaLine.some((e) => e.includes('[C-Boundary]')))

  const sliceQuote = lintDumbRendererBoundary('src/components/chat/MessageStream.tsx', 'const m = /^>\\s+([^\\n]+)\\n\\n([\\s\\S]+)$/.exec(msg.text)')
  assert.ok(sliceQuote.some((e) => e.includes('[C-Boundary]')))

  const patchSticker = lintDumbRendererBoundary('src/components/chat/MarkdownText.tsx', 'if (src.startsWith("sticker:")) return null')
  assert.ok(patchSticker.some((e) => e.includes('[C-Boundary]')))

  const clean = lintDumbRendererBoundary('src/components/chat/MessageStream.tsx', 'const parsed = msg.replyTo?.envelopeId ? parseWhaleUri(msg.replyTo.envelopeId) : null')
  assert.deepEqual(clean, [])
})

test('anti-false-green: [A-Var] guardrail blocks undefined CSS variables while allowing defined tokens and fallbacks', () => {
  const vars = loadDefinedCssVars()
  const bad = '<span className="bg-[var(--bg-active)]" />'
  const good = '<span className="bg-[var(--bg-pill)] w-[var(--custom-w,12px)]" />'
  assert.ok(lintDefinedCssVars('src/components/sample/Sample.tsx', bad, vars).some((e) => e.includes('[A-Var]')))
  assert.deepEqual(lintDefinedCssVars('src/components/sample/Sample.tsx', good, vars), [])
})

test('anti-false-green: [A-Middot] guardrail blocks hardcoded middot separators in code and copy', () => {
  const inJsx = lintNoMiddotSeparator('src/components/sample/Sample.tsx', '<span>{a} · {b}</span>')
  assert.ok(inJsx.some((e) => e.includes('[A-Middot]')))

  const inJoin = lintNoMiddotSeparator('src/components/sample/sample.ts', "const s = [a, b].join(' · ')")
  assert.ok(inJoin.some((e) => e.includes('[A-Middot]')))

  const inEscape = lintNoMiddotSeparator('src/components/sample/sample.ts', "const s = a + '\\u00b7' + b")
  assert.ok(inEscape.some((e) => e.includes('[A-Middot]')))

  const commentAllowed = lintNoMiddotSeparator('src/components/sample/Sample.tsx', '// 注释里的 · 不拦截\n<div className="flex items-center gap-2"><span>{a}</span><span>{b}</span></div>')
  assert.deepEqual(commentAllowed, [])
})

test('anti-false-green: [B-Button] caps any dictionary copy rendered as a Button label, whatever its key is named', () => {
  const dict = collectZhDictionary("authSignInBrowser: '在浏览器中登录 DeepSeek'\nsignIn: '登录'\n  en: {\nsignIn: 'x'")
  assert.equal(dict.get('signIn'), '登录')
  const bad = '<Button size="sm" onClick={() => go()}>\n  <span>{t.authSignInBrowser}</span>\n</Button>'
  assert.ok(lintButtonCopyUsage('src/components/sample/Sample.tsx', bad, dict).some((e) => e.includes('[B-Button]')))
  const good = '<Button size="sm" onClick={() => go()}>{t.signIn}</Button>'
  assert.deepEqual(lintButtonCopyUsage('src/components/sample/Sample.tsx', good, dict), [])
  const notButton = '<p>{t.authSignInBrowser}</p>'
  assert.deepEqual(lintButtonCopyUsage('src/components/sample/Sample.tsx', notButton, dict), [])
})
