import { usageLocale, type UsageLocale } from '@/components/settings/usage-list-text'

export type ChatLocale = UsageLocale
export const chatLocale = usageLocale

export const chatMessages = {
  zh: {
    you: '你',
    quote: '引用',
    quotingYou: (sender: string) => `回复 ${sender}`,
    replyPlaceholder: '回复',
    quoteEmpty: '（无文字）',
    newReply: '新回复',
    replying: '回复中…',
    copy: '复制',
    disconnected: '连接已断开',
    retry: '重试',
    emptyHint: '我在，直接说就好。',
    closePreview: '关闭预览',
    openLink: '打开证据链接',
    send: '发送',
    attach: '添加附件',
    input: '输入消息',
    placeholder: '说点什么... (@ 引用 · / 技能与命令)',
    placeholderOffline: '等待重连...',
    sendFailed: '发送失败',
  },
  en: {
    you: 'You',
    quote: 'Quote',
    quotingYou: (sender: string) => `Reply to ${sender}`,
    replyPlaceholder: 'Reply',
    quoteEmpty: '(no text)',
    newReply: 'New messages',
    replying: 'Replying…',
    copy: 'Copy',
    disconnected: 'Disconnected',
    retry: 'Retry',
    emptyHint: "I'm here — just say it.",
    closePreview: 'Close preview',
    openLink: 'Open evidence link',
    send: 'Send',
    attach: 'Add attachments',
    input: 'Message input',
    placeholder: 'Say something... (@ mention · / skills and commands)',
    placeholderOffline: 'Waiting to reconnect...',
    sendFailed: 'Could not send',
  },
} as const
