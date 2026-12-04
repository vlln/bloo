// Compile a unified `CardRecord` (protocol/cards.mjs) into a Feishu card (JSON 2.0).
// Buttons and forms call back with { card_id, action_id }; the adapter turns that into the
// same card action the desktop sends, so both ends settle the one CardRecord.
// In-app targets (whale://, local paths) have no meaning in Feishu and are left out.
import { isWhaleUri, stripWhaleLinks } from '../../protocol/whale-uri.mjs'

const plain = (content) => ({ tag: 'plain_text', content: String(content).slice(0, 500) })
const markdown = (content) => ({ tag: 'markdown', content: stripWhaleLinks(String(content)).slice(0, 4_000) })
const STEP_GLYPH = { done: '✅', running: '⏳', pending: '⚪', failed: '❌' }
const STATUS_NOTE = { expired: '已过期', cancelled: '已取消' }
const BUTTON_TYPE = { primary: 'primary', secondary: 'default', danger: 'danger' }
const isWebUrl = (value) => /^https?:\/\//i.test(String(value || ''))

function contentElements(card) {
  const out = []
  if (card.summary) out.push(markdown(card.summary))
  if (card.markdown) out.push(markdown(card.markdown))
  if (card.fields?.length) out.push(markdown(card.fields.map((f) => `**${f.label}**：${f.value}`).join('\n')))
  if (card.items?.length) {
    out.push(markdown(card.items.map((it, i) => {
      const title = isWebUrl(it.url) && !isWhaleUri(it.url) ? `[${it.title}](${it.url})` : it.title
      return `${i + 1}. ${title}${it.subtitle ? ` — ${it.subtitle}` : ''}`
    }).join('\n')))
  }
  if (card.steps?.length) {
    out.push(markdown(card.steps.map((s) => `${STEP_GLYPH[s.state] || '⚪'} ${s.label}${s.detail ? `（${s.detail}）` : ''}`).join('\n')))
  }
  if (card.file?.name) out.push(markdown(`📎 ${card.file.name}（文件在电脑上，桌面端可打开）`))
  return out
}

function callbackButton(card, action, submit = false) {
  return {
    tag: 'button',
    text: plain(action.label),
    type: BUTTON_TYPE[action.style] || 'default',
    behaviors: [{ type: 'callback', value: { card_id: card.card_id, action_id: action.id } }],
    ...(submit ? { name: `submit_${action.id}`, form_action_type: 'submit' } : {}),
  }
}

function inputElement(input) {
  const options = (input.options ?? []).map((o) => ({ text: plain(o.label), value: o.value }))
  if (input.kind === 'text' || !options.length) {
    return { tag: 'input', name: input.name, required: false, placeholder: plain(input.placeholder || input.label) }
  }
  return {
    tag: input.kind === 'multi_select' ? 'multi_select_static' : 'select_static',
    name: input.name,
    placeholder: plain(input.placeholder || input.label),
    options,
  }
}

/** @param {ReturnType<import('../../protocol/cards.mjs').normalizeCardRecord>} card */
export function feishuCardFromRecord(card) {
  const elements = contentElements(card)
  const settled = card.status === 'resolved' || card.status === 'expired' || card.status === 'cancelled'
  const actions = card.actions ?? []
  const submits = actions.filter((a) => a.kind === 'submit' || a.kind === 'approve')
  const links = actions.filter((a) => a.kind === 'open' && isWebUrl(a.target) && !isWhaleUri(a.target))

  if (settled) {
    elements.push(markdown(card.status === 'resolved' ? `**${card.resolved_summary || '已处理'}**` : `**${STATUS_NOTE[card.status]}**`))
  } else if (card.inputs?.length) {
    elements.push({
      tag: 'form',
      name: `form_${card.card_id}`.slice(0, 100),
      elements: [
        ...card.inputs.map(inputElement),
        ...(submits.length ? submits : [{ id: 'submit', label: '提交', style: 'primary' }]).map((a) => callbackButton(card, a, true)),
      ],
    })
  } else {
    elements.push(...submits.map((a) => callbackButton(card, a)))
  }
  if (!settled) {
    for (const a of links) {
      elements.push({ tag: 'button', text: plain(a.label), type: 'default', behaviors: [{ type: 'open_url', default_url: a.target }] })
    }
  }
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: plain(card.title), template: settled ? 'grey' : submits.length || card.inputs?.length ? 'orange' : 'blue' },
    body: { elements },
  }
}
