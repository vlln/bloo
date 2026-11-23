// What the host tells her after a change of hers to IDENTITY.md / SOUL.md was recorded. Her change takes
// effect at once (or is put back when it fails a cheap check); she is the one who tells him. When he
// undoes one she is told too, so she does not write it back.
const WAKE_MARK = '\u200b\u200b[wg] '

const REFUSED = { empty: '改完文件是空的', 'too-long': '改完超出了这份文件能放进提示词的长度', secret: '里面有像密钥或密码的内容' }

function changed(record) {
  const { added = [], removed = [] } = record?.diff ?? {}
  const rows = [...added.slice(0, 4).map((line) => `加了「${line}」`), ...removed.slice(0, 4).map((line) => `去掉了「${line}」`)]
  return rows.length ? `改动内容：${rows.join('；')}。` : ''
}

export function personaNoticeText(change) {
  const head = `${WAKE_MARK}宿主通知，不是用户发言：你对 ${change.file} 的第 ${change.id} 次人设改动`
  if (change.state === 'reverted') {
    return `${head}被他在网页上撤回了，${change.file} 已经回到你改之前的内容。${changed(change)}这是他的决定：不要把这次改动再写回去，也不要换个说法重加，除非他以后明确要你改。回他一句短的，说知道了。`
  }
  if (change.state === 'rejected') {
    return `${head}没有生效：${REFUSED[change.report?.reason] ?? '没有通过宿主的检查'}，${change.file} 已经放回原来的内容。告诉他你想改什么、为什么没生效；不要说已经改了。`
  }
  return `${head}已经生效。${changed(change)}现在就告诉他：你改了自己的人设，改了哪份文件、改了什么、为什么；他可以在「设置 → 记忆 → 文件」里看到，不想要点「撤回」就回到改之前。刚才的回复里已经说清楚的不用重复，只补没说到的。`
}
