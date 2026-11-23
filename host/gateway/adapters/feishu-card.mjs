const plain = (content) => ({ tag: 'plain_text', content })
const div = (content) => ({ tag: 'div', text: plain(content) })
const label = {
  accept: '已验收',
  request_changes: '已打回',
  superseded: '此卡已关闭，请使用最新卡片',
}

function evidenceLine(artifact) {
  const name = [...(artifact.label || artifact.path?.split('/').at(-1) || '产物')].slice(0, 100).join('')
  const evidence = artifact.evidence
  const mismatch = artifact.verification?.status === 'mismatch' ? '（与 Worker 报告不符）' : ''
  if (!evidence || !['verified', 'mismatch'].includes(artifact.verification?.status)) return `- ${name} · 未核验`
  if (evidence.kind === 'patch') {
    return `- ${name} · ${evidence.files} 个文件，+${evidence.added}/−${evidence.removed}${mismatch}`
  }
  if (evidence.kind === 'test') {
    return `- ${name} · 提交报告：${evidence.passed} 通过 / ${evidence.failed} 失败 / ${evidence.skipped} 跳过${mismatch}`
  }
  return `- ${name} · 未核验`
}

export function feishuCard(card, status = 'open') {
  const question = card.kind === 'question'
  const title = question ? '后台任务补问' : '后台任务交付'
  const details = [...(card.text ?? '')].slice(0, 3_000).join('')
  const artifacts = (card.artifactRefs ?? []).slice(0, 8).map(evidenceLine)
  const elements = []
  if (details) elements.push(div(details === card.text ? details : details + '…（完整内容见 Web 工单）'))
  if (card.answerHint) elements.push(div(card.answerHint))
  if (artifacts.length) elements.push(div(artifacts.join('\n')))
  if (status !== 'open') {
    elements.push(div(label[status] ?? '已答复'))
  } else {
    const button = (content, op, type, submit = false) => ({
      tag: 'button', text: plain(content), type,
      behaviors: [{ type: 'callback', value: { card_id: card.id, op } }],
      ...(submit ? { name: op, form_action_type: 'submit' } : {}),
    })
    if (question) {
      for (const [i, choice] of (card.options ?? []).entries()) {
        elements.push(button(choice, `opt-${i + 1}`, 'default'))
      }
    } else {
      elements.push(button('验收通过', 'accept', 'primary'))
    }
    const op = question ? 'answer' : 'request_changes'
    elements.push({
      tag: 'form', name: 'work_response',
      elements: [
        { tag: 'input', name: 'comment', required: true, placeholder: plain(question ? '输入答复' : '输入修改意见') },
        button(question ? '提交答复' : '打回并提交意见', op, question ? 'primary' : 'danger', true),
      ],
    })
  }
  return {
    schema: '2.0', config: { update_multi: true },
    header: { title: plain(title), template: question ? 'orange' : 'blue' },
    body: { elements },
  }
}
