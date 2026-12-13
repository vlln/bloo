import { detectLocale, type UiLocale } from '@/lib/locale'

export const feishuLocale = detectLocale

export const feishuMessages = {
  zh: {
    scanStarting: '正在向飞书申请授权链接…', scanWaiting: '等待在飞书确认授权',
    scanSaving: '授权已确认，正在连接机器人…', scanAuthorized: '飞书授权已完成',
    scanExpired: '授权链接已过期，请重新生成', scanCancelled: '已取消授权',
    scanDenied: '飞书授权未获批准', scanFailed: '未能完成飞书授权，请重试或使用手动接入',
    section: '飞书连接', statusLabel: '连接状态', authLabel: '权限授权', workKey: '工作面板访问密钥', unlock: '解锁', loading: '读取连接状态…',
    qrAlt: '飞书授权二维码', openAuth: '打开授权',
    copyLink: '复制链接', copied: '已复制', copy: '复制',
    scanHint: (time: string) => `扫码确认，${time} 过期`, cancelAuth: '取消授权',
    createAuth: '新建授权',
    existingApp: '已有应用', existingAppId: 'App ID',
    generateLink: '生成链接',
    reauth: '重新授权',
    advancedConfig: '高级', manualConnect: '手动接入',
    connect: '连接', cancel: '取消',
    connection: (state: string) => state, online: '在线', connectFailed: '连接失败', connecting: '连接中', reconnect: '重连',
    openBot: '打开飞书机器人', chatReady: '已连接', authReady: '已授权', needPair: '待配对',
    regenerate: '重新生成', generatePair: '生成配对码',
  },
  en: {
    scanStarting: 'Requesting an authorization link from Feishu…', scanWaiting: 'Waiting for you to confirm in Feishu',
    scanSaving: 'Authorized, connecting the bot…', scanAuthorized: 'Feishu authorized',
    scanExpired: 'The link expired; generate a new one', scanCancelled: 'Authorization cancelled',
    scanDenied: 'Feishu did not approve the authorization', scanFailed: 'Could not finish Feishu authorization; retry or connect manually',
    section: 'Feishu connection', statusLabel: 'Status', authLabel: 'Authorization', workKey: 'Work panel access key', unlock: 'Unlock', loading: 'Reading connection status…',
    qrAlt: 'Feishu authorization QR code', openAuth: 'Open authorization',
    copyLink: 'Copy link', copied: 'Copied', copy: 'Copy',
    scanHint: (time: string) => `Scan to confirm, expires ${time}`, cancelAuth: 'Cancel authorization',
    createAuth: 'New bot',
    existingApp: 'Existing app', existingAppId: 'App ID',
    generateLink: 'Generate link',
    reauth: 'Re-authorize',
    advancedConfig: 'Advanced', manualConnect: 'Connect manually',
    connect: 'Connect', cancel: 'Cancel',
    connection: (state: string) => state, online: 'Online', connectFailed: 'Failed', connecting: 'Connecting', reconnect: 'Reconnect',
    openBot: 'Open Feishu bot', chatReady: 'Connected', authReady: 'Authorized', needPair: 'Pair required',
    regenerate: 'Regenerate', generatePair: 'Generate pairing code',
  },
} satisfies Record<UiLocale, Record<string, string | ((...args: never[]) => string)>>
