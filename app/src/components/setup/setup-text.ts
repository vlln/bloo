import { detectLocale, type UiLocale } from '@/lib/locale'

export const setupLocale = detectLocale

export const setupMessages = {
  zh: {
    stageDsh: '检查环境', stagePlugin: '准备组件', stageHost: '启动服务', stageGateway: '建立连接',
    starting: '正在启动', ready: '已就绪', failed: '启动失败',
    needDsh: '需要安装 DeepSeek Harness CLI', installHint: '在终端中运行以下命令：', copyCommand: '复制命令',
    retryInstalled: '我已安装，重试', retry: '重试', statusUnknown: '等待本地服务响应…',
    openConsole: '打开后台控制台',
  },
  en: {
    stageDsh: 'Checking environment', stagePlugin: 'Preparing components', stageHost: 'Starting service', stageGateway: 'Connecting',
    starting: 'Starting', ready: 'Ready', failed: 'Startup failed',
    needDsh: 'Install DeepSeek Harness CLI first', installHint: 'Run this command in a terminal:', copyCommand: 'Copy command',
    retryInstalled: 'Installed, retry', retry: 'Retry', statusUnknown: 'Waiting for local service…',
    openConsole: 'Open console',
  },
} satisfies Record<UiLocale, Record<string, string>>
