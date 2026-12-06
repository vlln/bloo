import { detectLocale, type UiLocale } from '@/lib/locale'

export const settingsLocale = detectLocale

export const settingsMessages = {
  zh: {
    authSignedIn: '已登录 DeepSeek 账号', authSignInFailed: '发起登录失败', authSignedOut: '已退出 DeepSeek 账号', authSignOutFailed: '退出失败',
    authNoModels: '未返回可用模型，请手动填写模型 ID', authFetchFailed: '拉取模型失败', authSaved: '已保存模型配置', authSaveFailed: '保存失败',
    authKeyCleared: '已清除 API Key', authClearFailed: '清除失败', authSwitched: (model: string) => `已切换模型：${model}`, authSwitchFailed: '切换模型失败',
    authDialog: '模型接入', authLogoAlt: '鲸鱼娘', authTitleReady: '模型接入配置', authTitleSetup: '接入模型开始使用',
    authIntro: '登录 DeepSeek 账号或填写自定义 API Key，完成后即可对话', close: '关闭', authMethod: '接入方式',
    authAccount: '登录 DeepSeek', authApiKey: '填写 API Key', authSignOut: '退出', authModels: '可用模型',
    authWaiting: '正在等待浏览器完成 DeepSeek 授权，完成后会自动返回应用…', authReopen: '重新打开授权页', cancel: '取消',
    authModelAdvanced: '模型容量与能力', authModelList: '选择已拉取的模型', authContextWindow: '上下文窗口', authMaxTokens: '最大输出', authCapacityInvalid: '容量格式无效，例如 128k 或 1M', authModalImage: '支持图像输入',
    authUnavailable: '当前环境暂不支持账号登录，请使用 API Key', authSignInBrowser: '在浏览器中登录 DeepSeek',
    authAfterSignIn: '登录成功后将自动加载可用模型并返回应用', authCurrentKey: (preview: string) => `当前已配置：${preview}`,
    authKeyMasked: '已保存（脱敏）', authClear: '清除', authProtocol: '接口协议', authBaseUrl: 'API Base URL（选填，留空走官方地址）',
    authKeepKey: '留空保持当前密钥', authKeepKeyPlaceholder: '留空保持当前密钥，或无密钥端点可留空', authDefaultModel: '默认模型', authFetching: '拉取中…', authFetch: '拉取模型',
    authSaving: '保存中…', authSaveEnable: '保存并启用',
    title: '设置',
    catAppearance: '通用与外观', catChannels: '通道', catCapabilities: '能力与安全',
    offlineBanner: '本地服务暂未连接，连接恢复后将自动同步状态',
    appearance: '外观', colorMode: '颜色模式', light: '浅色', dark: '深色', system: '跟随系统', palette: '主题配色',
    accessKey: '访问密钥', gatewayKey: 'Gateway 密钥', keySaved: '已保存于当前浏览器标签页', keyMissing: '未配置',
    keyPlaceholder: '输入本地 Gateway 密钥', remove: '移除', replace: '更换', save: '保存',
    desktopChannels: '桌面通道', pet: '桌宠', petSubtitle: '常驻桌面轻陪伴前台', online: '在线', offline: '离线',
    petWindow: '桌宠窗口', petWindowSubtitle: '切换桌面形象显示或隐藏', toggleShow: '切换显示',
    dnd: '勿扰模式', dndSubtitle: '暂停主动提醒与桌宠气泡', gaze: '眼神跟随', gazeSubtitle: '桌宠注视并轻柔跟随光标方向',
    externalChannels: '外部消息渠道', feishu: '飞书', feishuSubtitle: '收发消息、确认卡片与长连接',
    localWorkers: '本地执行器', noWorkers: '暂无执行器', localWorkersSubtitle: '主助手按需自动调度本地执行器', running: '运行中', failed: '异常',
    activities: '后台活动', schedulesTitle: (n: number) => `定时任务 ${n} 项`, schedulesSubtitle: '归属各目标，可在这里开关',
    ownerGoal: (title: string) => `目标：${title}`, ownerWorker: '她派出的执行器',
    nextRun: (at: string) => `下次 ${at}`, lastRun: (at: string) => `上次 ${at}`, pending: '待触发',
    toggleLabel: (title: string) => `${title}开关`,
    skills: '技能库', skillsTitle: (n: number) => `已装配 ${n} 项技能`, skillsSubtitle: '跨助手可复用的标准办事流程',
    viewSkill: (name: string) => `查看技能 ${name}`, view: '查看',
    modelAccess: '模型接入', deepseekModel: '模型', deepseekAccount: 'DeepSeek 账号', apiKey: 'API Key',
    modelMissing: '尚未登录或配置 API Key', modelUnreadable: (why: string) => `读不到模型配置：${why}`, signIn: '登录 / 配置',
    dshConsole: 'DSH 后台控制台', dshConsoleSubtitle: '高级排障与更多底层配置', open: '打开',
  },
  en: {
    authSignedIn: 'Signed in to DeepSeek', authSignInFailed: 'Could not start sign-in', authSignedOut: 'Signed out of DeepSeek', authSignOutFailed: 'Could not sign out',
    authNoModels: 'No models returned; enter a model ID', authFetchFailed: 'Could not load models', authSaved: 'Model settings saved', authSaveFailed: 'Could not save',
    authKeyCleared: 'API Key cleared', authClearFailed: 'Could not clear', authSwitched: (model: string) => `Switched to ${model}`, authSwitchFailed: 'Could not switch model',
    authDialog: 'Model', authLogoAlt: 'Whale Girl', authTitleReady: 'Model settings', authTitleSetup: 'Connect a model to start',
    authIntro: 'Sign in to DeepSeek or enter your own API Key, then start chatting', close: 'Close', authMethod: 'Sign-in method',
    authAccount: 'DeepSeek account', authApiKey: 'API Key', authSignOut: 'Sign out', authModels: 'Available models',
    authWaiting: 'Waiting for DeepSeek authorization in your browser; you will return here automatically…', authReopen: 'Reopen authorization page', cancel: 'Cancel',
    authModelAdvanced: 'Model capacity and capabilities', authModelList: 'Pick from fetched models', authContextWindow: 'Context window', authMaxTokens: 'Max output', authCapacityInvalid: 'Invalid capacity, e.g. 128k or 1M', authModalImage: 'Accepts image input',
    authUnavailable: 'Account sign-in is not available here; use an API Key', authSignInBrowser: 'Sign in to DeepSeek in the browser',
    authAfterSignIn: 'After sign-in, available models load automatically', authCurrentKey: (preview: string) => `Current key: ${preview}`,
    authKeyMasked: 'Saved (masked)', authClear: 'Clear', authProtocol: 'API protocol', authBaseUrl: 'API Base URL (optional; blank uses the official endpoint)',
    authKeepKey: 'Leave blank to keep the current key', authKeepKeyPlaceholder: 'Blank keeps the saved key; keyless endpoints stay blank', authDefaultModel: 'Default model', authFetching: 'Loading…', authFetch: 'Load models',
    authSaving: 'Saving…', authSaveEnable: 'Save and enable',
    title: 'Settings',
    catAppearance: 'General', catChannels: 'Channels', catCapabilities: 'Capabilities & safety',
    offlineBanner: 'The local service is not connected; status will sync once it reconnects',
    appearance: 'Appearance', colorMode: 'Color mode', light: 'Light', dark: 'Dark', system: 'System', palette: 'Theme color',
    accessKey: 'Access key', gatewayKey: 'Gateway key', keySaved: 'Saved in this browser tab', keyMissing: 'Not set',
    keyPlaceholder: 'Enter the local Gateway key', remove: 'Remove', replace: 'Change', save: 'Save',
    desktopChannels: 'Desktop', pet: 'Desktop pet', petSubtitle: 'Always-on companion on your desktop', online: 'Online', offline: 'Offline',
    petWindow: 'Pet window', petWindowSubtitle: 'Show or hide her on the desktop', toggleShow: 'Show / hide',
    dnd: 'Do not disturb', dndSubtitle: 'Pause proactive reminders and pet bubbles', gaze: 'Eye tracking', gazeSubtitle: 'The pet gently follows your cursor',
    externalChannels: 'Messaging channels', feishu: 'Feishu', feishuSubtitle: 'Messages, confirmation cards and long connection',
    localWorkers: 'Local workers', noWorkers: 'No workers yet', localWorkersSubtitle: 'She schedules local workers when needed', running: 'Running', failed: 'Error',
    activities: 'Background activities', schedulesTitle: (n: number) => `${n} schedules`, schedulesSubtitle: 'Owned by goals; switch them here',
    ownerGoal: (title: string) => `Goal: ${title}`, ownerWorker: 'A worker she started',
    nextRun: (at: string) => `Next ${at}`, lastRun: (at: string) => `Last ${at}`, pending: 'Not run yet',
    toggleLabel: (title: string) => `Toggle ${title}`,
    skills: 'Skills', skillsTitle: (n: number) => `${n} skills installed`, skillsSubtitle: 'Reusable procedures she follows',
    viewSkill: (name: string) => `View skill ${name}`, view: 'View',
    modelAccess: 'Model', deepseekModel: 'Model', deepseekAccount: 'DeepSeek account', apiKey: 'API Key',
    modelMissing: 'Not signed in and no API Key set', modelUnreadable: (why: string) => `Could not read model setup: ${why}`, signIn: 'Sign in / set up',
    dshConsole: 'DSH console', dshConsoleSubtitle: 'Advanced troubleshooting and low-level settings', open: 'Open',
  },
} satisfies Record<UiLocale, Record<string, string | ((...args: never[]) => string)>>
/** zh: "12月5日 02:54"; en: "Dec 5, 2:54 AM" — no seconds, locale-appropriate order. */
export function formatShortTime(iso: string, locale: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (locale === 'zh') {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * Render an RRULE-ish string as human cadence. Handles the common daily/weekly shapes;
 * anything unrecognized collapses to empty (better silence than machine noise in the UI).
 */
export function humanizeRrule(raw: string | undefined, locale: string): string {
  if (!raw) return ''
  const zh = locale === 'zh'
  const time = raw.match(/T(\d{2})(\d{2})\d{2}/)
  const hhmm = time ? `${time[1]}:${time[2]}` : ''
  if (/FREQ=DAILY/.test(raw)) return zh ? `每天 ${hhmm}`.trim() : `Daily ${hhmm}`.trim()
  if (/FREQ=WEEKLY/.test(raw)) {
    const days = raw.match(/BYDAY=([A-Z,]+)/)?.[1]?.split(',') ?? []
    const zhDays: Record<string, string> = { MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六', SU: '日' }
    const enDays: Record<string, string> = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' }
    const table = zh ? zhDays : enDays
    const rendered = days.map((d) => table[d] || d).join(zh ? '、' : ' ')
    if (rendered) return zh ? `每周${rendered} ${hhmm}`.trim() : `Weekly ${rendered} ${hhmm}`.trim()
    return zh ? `每周 ${hhmm}`.trim() : `Weekly ${hhmm}`.trim()
  }
  if (/FREQ=HOURLY/.test(raw)) return zh ? '每小时' : 'Hourly'
  if (/FREQ=MINUTELY/.test(raw)) return zh ? '每分钟' : 'Every minute'
  if (/FREQ=MONTHLY/.test(raw)) return zh ? `每月 ${hhmm}`.trim() : `Monthly ${hhmm}`.trim()
  return ''
}
