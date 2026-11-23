// What a task's result reads as when he looks at it later: the Worker's own words, without the lines the
// host put in front of them for the review and without this machine's directories.

const URL = String.raw`https?:\/\/[^\s<>"'）)」]+`
const SEGMENT = String.raw`[^\s\/\\，。；：、！？（）()「」『』《》"'“”‘’<>|*` + '`' + ']+'
// A path counts only when it starts where a path can start and its first directory is plain ASCII, so that
// "通过/失败" and "和/或" stay prose.
const PATH = String.raw`file:\/\/\S+|(?<![A-Za-z0-9._\/~-])~?\/(?:[A-Za-z0-9._@+-]+\/)+(?:${SEGMENT}\/)*(?:${SEGMENT})?|(?<![A-Za-z0-9])[A-Za-z]:\\(?:${SEGMENT}\\)*(?:${SEGMENT})?`
const LINKS = /!?\[([^\]\n]*)\]\(([^)\n]*)\)/g
const TOKENS = new RegExp(`(${URL})|(${PATH})`, 'gu')

const baseName = (path) => path.replace(/^file:\/\//, '').split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** Paths cut down to the file or folder they end in; web addresses are left alone. */
export function shortPaths(text) {
  return String(text ?? '')
    .replace(LINKS, (_all, label, target) => label.trim() || baseName(target))
    .replace(TOKENS, (all, url) => url ? all : baseName(all))
}

const HOST_PARAGRAPH = /^(?:同一问题第二次(?:被退回|出现)，停止重试|交付尚有未解决项|宿主未复跑自动测试。|宿主复跑：|宿主无法复跑测试)/

/**
 * A delivery card's text is the host's review lines followed by what the Worker wrote. This takes them
 * apart: `body` is the Worker's text, `checks` is what the host's lines said that is worth a word.
 */
export function deliveryParts(card) {
  const paragraphs = String(card?.text ?? '').trim().split(/\n{2,}/)
  const host = []
  while (paragraphs.length > 1 && (HOST_PARAGRAPH.test(paragraphs[0]) || paragraphs[0] === card?.quality?.verification)) {
    host.push(paragraphs.shift())
  }
  const said = [...host, card?.quality?.verification ?? ''].join('\n')
  const rerun = /宿主复跑：(\d+) 通过、(\d+) 失败、(\d+) 跳过/.exec(said)
  const ui = /界面验证：(\d+)\/(\d+)/.exec(said)
  const unresolved = card?.quality?.status === 'unresolved' || host.some((line) => line.startsWith('交付尚有未解决项'))
    ? Math.max(card?.quality?.findings?.length ?? 0, 1) : 0
  const checks = {
    ...(rerun ? { rerun: { passed: Number(rerun[1]), failed: Number(rerun[2]), skipped: Number(rerun[3]) } } : {}),
    ...(ui ? { ui: { completed: Number(ui[1]), required: Number(ui[2]) } } : {}),
    ...(unresolved ? { unresolved } : {}),
  }
  return { body: paragraphs.join('\n\n'), ...(Object.keys(checks).length ? { checks } : {}) }
}

/** Markdown and layout taken out, one statement per line; headings go unless they are all there is. */
function plainLines(text) {
  const lines = shortPaths(String(text ?? '').replace(/```[\s\S]*?(?:```|$)/g, '\n'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^\|/.test(line) && !/^[-=*_]{3,}$/.test(line))
  const prose = lines.filter((line) => !/^#{1,6}\s/.test(line))
  return (prose.length ? prose : lines)
    .map((line) => line
      .replace(/^(?:#{1,6}|>+)\s*/, '')
      .replace(/^(?:[-*+•]|\d+[.)、])\s+/, '')
      .replace(/(\*\*|__|`)/g, '')
      .replace(/\s+/g, ' ')
      .replace(/([，。；：、！？])\s+/g, '$1')
      .trim())
    .filter(Boolean)
}

const OPENERS = '「『“（(《'
const CLOSERS = '」』”）)》'

/** Sentences of one line; a full stop inside quotes or brackets does not end one. */
function sentences(line) {
  const out = []
  let depth = 0
  let start = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (OPENERS.includes(ch)) depth++
    else if (CLOSERS.includes(ch)) depth = Math.max(0, depth - 1)
    else if (!depth && ('。！？!?'.includes(ch) || (ch === '.' && (i + 1 === line.length || line[i + 1] === ' ') && !/\d/.test(line[i - 1] ?? '')))) {
      while ('。！？!?.'.includes(line[i + 1] ?? '\n')) i++
      out.push(line.slice(start, i + 1).trim())
      start = i + 1
    }
  }
  if (line.slice(start).trim()) out.push(line.slice(start).trim())
  return out
}

const glue = (a, b) => !a ? b : /[\u2e80-\u9fff\uff00-\uffef。，、；：！？」』”）》]$/.test(a) || /^[\u2e80-\u9fff\uff00-\uffef]/.test(b) ? a + b : `${a} ${b}`

/**
 * The opening of a text as plain prose: whole sentences until there are at least `min` characters, never
 * more than `max`. A first sentence like "清单理好了。" says too little on its own, so the next one joins it.
 */
export function plainSentence(text, { min = 14, max = 90 } = {}) {
  let out = ''
  for (const line of plainLines(text)) {
    for (const sentence of sentences(line)) {
      if (out && [...glue(out, sentence)].length > max) return out
      out = glue(out, sentence)
      if ([...out].length >= min) break
    }
    if ([...out].length >= min) break
    // A line that only announces what follows ("共 2 篇笔记：") is closed off before the next joins it.
    if (out && !/[。！？!?.；;]$/.test(out)) out = out.replace(/[：:，,]$/, '') + (/[\u2e80-\u9fff]/.test(out) ? '；' : ';')
  }
  out = out.replace(/[；;：:，,]$/, '')
  const chars = [...out]
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : out
}

/** What `GET /whale/work` adds to a task so the page has no host text or paths to clean up itself. */
export function resultView(task, card, done) {
  const delivery = card?.kind === 'delivery' ? deliveryParts(card) : undefined
  const source = delivery?.body ?? task.handoffSummary ?? ''
  const summary = plainSentence(source, { min: 60, max: 160 })
  const accepted = card?.decision?.actionId === 'accept' ? card.decision.at : undefined
  return {
    ...(summary ? { summary } : {}),
    ...(delivery?.checks ? { checks: delivery.checks } : {}),
    ...(done ? { finished: {
      at: task.doneAt ?? accepted ?? task.updatedAt,
      title: plainSentence(task.title || task.goal || '', { min: 1, max: 60 }),
      ...(source.trim() ? { sentence: plainSentence(source) } : {}),
    } } : {}),
  }
}
