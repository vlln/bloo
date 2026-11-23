import type { EditableFile, PersonaChange } from '@/lib/gateway'
import { usageLocale, type UsageLocale } from './usage-list-text'

export type FilesLocale = UsageLocale
export const filesLocale = usageLocale

export const filesMessages = {
  zh: {
    tab: '文件',
    intro: '她的记忆和人设就是这几份文件。你可以直接读，也可以直接改。',
    loading: '正在读取文件…', none: '还读不到这些文件', empty: '（空）',
    // What each file is for, shown at its top.
    purpose: {
      'MEMORY.md': '她记住的事：决定、约定和她在意的事。这是记忆账本的视图，你改的每一行都会写回账本，并记为确定。',
      'USER.md': '她对你的了解：称呼、偏好、习惯和雷区。同样写回账本，并记为确定。',
      'IDENTITY.md': '她是谁：来历、她看到的世界和性格。改完她下一次回话就读到。',
      'SOUL.md': '她怎么说话：口吻、长短和说话的习惯。改完她下一次回话就读到。',
    } as Record<string, string>,
    memoryHint: '一行一件事。带 [low] 或 [medium] 的行是她还不确定的，不进她随身带的记忆；去掉标记或改动这一行，就算你确认了。删掉一行，她就不再记这件事。',
    lines: (n: number) => `${n} 行`, open: (name: string) => `打开 ${name}`, close: (name: string) => `收起 ${name}`,
    edit: '编辑', editing: (name: string) => `编辑 ${name}`, save: '保存', saving: '正在保存…', cancel: '取消', reload: '重新载入',
    savedMemory: (c: NonNullable<EditableFile['changes']>) => c.created + c.corrected + c.revoked
      ? `已写回账本：新增 ${c.created} 条，改动 ${c.corrected} 条，删除 ${c.revoked} 条。` : '没有改动。',
    savedPersona: '已保存，她下一次回话就读到。聊到一半的对话可能还带着原来的口吻。',
    conflict: '这份文件在你编辑时变了。你写的还在上面，先复制要留的，再重新载入。',
    tooLong: '太长了，超出她一次能读进去的长度，没有保存。',
    secret: (line: string) => `这一行像是密码、验证码或证件号，她不能记，整份都没有保存：${line}`,
    emptyPersona: '人设文件不能留空，没有保存。',
    failed: (message: string) => `没有保存：${message}`,
    // Her own changes to a persona file: in effect at once, each with a one-click undo.
    hers: '她自己的改动',
    hersHint: '她改自己的人设马上生效，宿主只检查不为空、不超长、没有密钥；改完她会告诉你。不想要就点「撤回」，文件回到她改之前。',
    change: (id: number) => `第 ${id} 次`,
    state: { pending: '等待中', blocked: '等待中', accepted: '已生效', rejected: '没生效', superseded: '已作废', reverted: '已撤回' } as Record<PersonaChange['state'], string>,
    stateNote: {
      pending: '旧版本留下的改动，宿主下次启动时处理。',
      accepted: '已写进文件。',
      acceptedOld: '已写进文件；之后文件又变过，要改回去请直接编辑。',
      rejected: { empty: '改完文件是空的，文件已放回原样。', 'too-long': '改完超出了她一次能读的长度，文件已放回原样。', secret: '里面有像密钥或密码的内容，文件已放回原样。' } as Record<string, string>,
      rejectedOther: '没有通过检查，文件没有变。',
      reverted: '你撤回了这次改动，文件回到她改之前。',
      superseded: { 'owner-edit': '你在这之后自己改了这份文件，这次改动作废。', 'newer-change': '她又提了更新的改动，这一次作废。', 'file-replaced': '文件在这之前换了内容，这次改动作废。' } as Record<string, string>,
    },
    direct: '（不是用写文件工具改的）',
    undo: '撤回', undoing: '正在撤回…', undoFailed: '没撤回成功：文件在这之后又变了，刷新后再看。',
    added: '加了', removed: '去掉了', more: (n: number) => `还有 ${n} 行`, showChange: '看改了什么',
  },
  en: {
    tab: 'Files',
    intro: 'Her memory and persona are these files. You can read them and edit them directly.',
    loading: 'Loading files…', none: 'These files cannot be read right now', empty: '(empty)',
    purpose: {
      'MEMORY.md': 'What she remembers: decisions, agreements and things she cares about. This is a view of her memory ledger; every line you change is written back to the ledger as certain.',
      'USER.md': 'What she knows about you: how to address you, preferences, habits and things to avoid. Also written back to the ledger as certain.',
      'IDENTITY.md': 'Who she is: where she comes from, the world she sees and her character. She reads your edit from her next reply.',
      'SOUL.md': 'How she talks: her tone, how much she says and her habits of speech. She reads your edit from her next reply.',
    } as Record<string, string>,
    memoryHint: 'One thing per line. Lines tagged [low] or [medium] are ones she is not sure of yet and does not carry into every conversation; remove the tag or change the line and it counts as confirmed by you. Delete a line and she stops remembering it.',
    lines: (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`, open: (name: string) => `Open ${name}`, close: (name: string) => `Close ${name}`,
    edit: 'Edit', editing: (name: string) => `Edit ${name}`, save: 'Save', saving: 'Saving…', cancel: 'Cancel', reload: 'Reload',
    savedMemory: (c: NonNullable<EditableFile['changes']>) => c.created + c.corrected + c.revoked
      ? `Written back to the ledger: ${c.created} added, ${c.corrected} changed, ${c.revoked} removed.` : 'Nothing changed.',
    savedPersona: 'Saved. She reads it from her next reply; a conversation already under way may keep its earlier tone.',
    conflict: 'This file changed while you were editing. What you wrote is still above: copy what you want to keep, then reload.',
    tooLong: 'Too long for her to read in one go; not saved.',
    secret: (line: string) => `This line looks like a password, a verification code or an ID number, which she cannot keep. Nothing was saved: ${line}`,
    emptyPersona: 'A persona file cannot be left empty; not saved.',
    failed: (message: string) => `Not saved: ${message}`,
    hers: 'Her own changes',
    hersHint: 'A change she makes to her own persona takes effect at once; the host only checks that the file is not empty, not too long and holds no secret, and she tells you afterwards. Click Undo to put the file back as it was before her change.',
    change: (id: number) => `Change ${id}`,
    state: { pending: 'Waiting', blocked: 'Waiting', accepted: 'In effect', rejected: 'Not applied', superseded: 'Dropped', reverted: 'Undone' } as Record<PersonaChange['state'], string>,
    stateNote: {
      pending: 'Left over from an earlier version; the host settles it the next time it starts.',
      accepted: 'Written to the file.',
      acceptedOld: 'Written to the file. The file has changed again since, so edit it directly to change it back.',
      rejected: { empty: 'It left the file empty, so the file was put back.', 'too-long': 'It made the file too long for her to read in one go, so the file was put back.', secret: 'It contained what looks like a key or password, so the file was put back.' } as Record<string, string>,
      rejectedOther: 'It did not pass the check, so the file is unchanged.',
      reverted: 'You undid this change; the file is back as it was before it.',
      superseded: { 'owner-edit': 'You edited this file yourself afterwards, so this change was dropped.', 'newer-change': 'She made a newer change, so this one was dropped.', 'file-replaced': 'The file had changed before this, so this change was dropped.' } as Record<string, string>,
    },
    direct: ' (not made with the file tools)',
    undo: 'Undo', undoing: 'Undoing…', undoFailed: 'Not undone: the file has changed since. Reload and look again.',
    added: 'Added', removed: 'Removed', more: (n: number) => `${n} more ${n === 1 ? 'line' : 'lines'}`, showChange: 'See what changed',
  },
}

const SECRET = 'Likely secret, verification code or identity number cannot be remembered: '

/** The host's refusal in his words. Statuses and messages are the ones `/whale/work/files` answers with. */
export function describeSaveError(error: { status?: number; message?: string }, locale: FilesLocale) {
  const words = filesMessages[locale]
  const message = error.message ?? ''
  if (error.status === 409) return words.conflict
  if (error.status === 413) return words.tooLong
  if (message.startsWith(SECRET)) return words.secret(message.slice(SECRET.length))
  if (message === 'Persona file cannot be empty') return words.emptyPersona
  return words.failed(message)
}

/** Where one of her changes stands, in his words. */
export function describeChange(change: PersonaChange, locale: FilesLocale) {
  const note = filesMessages[locale].stateNote
  if (change.state === 'pending' || change.state === 'blocked') return note.pending
  if (change.state === 'rejected') return note.rejected[change.report?.reason ?? ''] ?? note.rejectedOther
  if (change.state === 'superseded') return note.superseded[change.report?.reason ?? ''] ?? note.superseded['file-replaced']
  if (change.state === 'reverted') return note.reverted
  return change.undoable ? note.accepted : note.acceptedOld
}

/** Local date and time of a change, short enough for one line at 390px. */
export function changeTime(iso: string | undefined, locale: FilesLocale) {
  const date = iso ? new Date(iso) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}
