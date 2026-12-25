import { detectLocale, type UiLocale } from '@/lib/locale'

export const setupLocale = detectLocale

export const setupMessages = {
  zh: {
    stageDsh: '检查环境', stagePlugin: '准备组件', stageHost: '启动服务', stageGateway: '建立连接',
    starting: '正在启动', ready: '已就绪', failed: '启动失败',
    needDsh: '需要安装 DeepSeek Harness CLI', installHint: '或在终端运行：', copyCommand: '复制命令',
    installOneClick: '一键安装运行环境', installingDsh: '正在安装 DeepSeek Harness…',
    retryInstalled: '我已安装，重试', retry: '重试', statusUnknown: '等待本地服务响应…',
    openConsole: '打开控制台',
    remoteTitle: '连接主机', gatewayUrlLabel: '主机地址', gatewayUrlPlaceholder: 'https://your-host',
    pairCodeLabel: '配对码', pairCodePlaceholder: 'XXXX-XXXX',
    pairInputLabel: '配对口令', pairInputPlaceholder: '粘贴链接或 bloo1_ 口令',
    pairLanToggle: '局域网直连', pairRelayToggle: '扫码口令配对',
    pairConnect: '配对连接', pairFailed: '配对失败，请核对地址与配对码',
    scanButton: '扫码配对', scanTitle: '扫码配对', scanHint: '对准桌面二维码',
    scanOpening: '正在打开摄像头', scanDenied: '未授予相机权限',
    scanUnavailable: '无法打开摄像头', scanCancel: '取消',
  },
  en: {
    stageDsh: 'Checking environment', stagePlugin: 'Preparing components', stageHost: 'Starting service', stageGateway: 'Connecting',
    starting: 'Starting', ready: 'Ready', failed: 'Startup failed',
    needDsh: 'Install DeepSeek Harness CLI first', installHint: 'Or run in a terminal:', copyCommand: 'Copy command',
    installOneClick: 'Install runtime', installingDsh: 'Installing DeepSeek Harness…',
    retryInstalled: 'Installed, retry', retry: 'Retry', statusUnknown: 'Waiting for local service…',
    openConsole: 'Open console',
    remoteTitle: 'Connect host', gatewayUrlLabel: 'Host URL', gatewayUrlPlaceholder: 'https://your-host',
    pairCodeLabel: 'Pairing code', pairCodePlaceholder: 'XXXX-XXXX',
    pairInputLabel: 'Pairing link or token', pairInputPlaceholder: 'Paste link or bloo1_ token',
    pairLanToggle: 'LAN direct', pairRelayToggle: 'Token pairing',
    pairConnect: 'Pair', pairFailed: 'Pairing failed; check URL and code',
    scanButton: 'Scan QR', scanTitle: 'Scan QR', scanHint: 'Point at desktop QR',
    scanOpening: 'Opening camera', scanDenied: 'Camera permission denied',
    scanUnavailable: 'Camera unavailable', scanCancel: 'Cancel',
  },
} satisfies Record<UiLocale, Record<string, string>>
