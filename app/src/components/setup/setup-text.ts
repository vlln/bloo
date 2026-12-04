import { detectLocale, type UiLocale } from '@/lib/locale'

export const setupLocale = detectLocale

export const setupMessages = {
  zh: {
    stageDsh: '检查 DeepSeek Harness', stagePlugin: '准备插件', stageHost: '启动后台服务', stageGateway: '启动网关',
    title: '正在准备鲸鱼娘', subtitle: '正在准备，第一次会慢一点。', ready: '已就绪，正在进入…', failed: '启动失败',
    needDsh: '需要先安装 DeepSeek Harness CLI', installHint: '在终端中运行以下命令完成安装：', copyCommand: '复制命令',
    retryInstalled: '我已安装，重试', retry: '重试', statusUnknown: '暂时读不到启动状态，仍在等待后端就绪。',
    openConsole: '打开后台配置模型 Key',
  },
  en: {
    stageDsh: 'Checking DeepSeek Harness', stagePlugin: 'Preparing the plugin', stageHost: 'Starting the host', stageGateway: 'Starting the gateway',
    title: 'Getting Whale Girl ready', subtitle: 'Setting things up; the first launch takes a bit longer.', ready: 'Ready, opening…', failed: 'Startup failed',
    needDsh: 'Install the DeepSeek Harness CLI first', installHint: 'Run this command in a terminal:', copyCommand: 'Copy command',
    retryInstalled: 'Installed, retry', retry: 'Retry', statusUnknown: 'Cannot read startup status yet; still waiting for the backend.',
    openConsole: 'Open the console to set a model key',
  },
} satisfies Record<UiLocale, Record<string, string>>
