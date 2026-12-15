import { fetchWork } from '@/shared/api/client'

export type FeedbackTier = 0 | 1 | 2

export interface FeedbackBundleRequest {
  tier: FeedbackTier
  turns?: number
  anchorMsgId?: string
  route?: string
  errorCode?: string
  userNote?: string
}

export interface FeedbackBundleResponse {
  ok: boolean
  schemaVersion: string
  bundle: Record<string, unknown>
  markdown: string
  issueUrl?: string
  offlineFallback?: boolean
}

export interface OpenFeedbackDetail {
  route?: string
  errorCode?: string
  anchorMsgId?: string
}

export const OPEN_FEEDBACK_EVENT = 'whale:open-feedback'

export function dispatchOpenFeedback(detail: OpenFeedbackDetail = {}) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<OpenFeedbackDetail>(OPEN_FEEDBACK_EVENT, { detail }))
}

function buildOfflineFallback(req: FeedbackBundleRequest): FeedbackBundleResponse {
  const createdAt = new Date().toISOString()
  const bundle = {
    schemaVersion: 'feedback.v1',
    createdAt,
    tier: 0,
    meta: {
      appVersion: 'client-offline',
      os: typeof navigator !== 'undefined' ? navigator.platform || 'unknown' : 'unknown',
      arch: 'unknown',
      ...(req.route ? { route: req.route } : {}),
      ...(req.errorCode ? { errorCode: req.errorCode } : {}),
    },
    ...(req.userNote ? { userNote: req.userNote } : {}),
    diagnostics: {
      manifestSummary: { offline: true },
      recentErrors: req.errorCode ? [{ source: 'client', message: req.errorCode }] : [],
    },
  }
  const lines = [
    '## Bloo 反馈报告（Tier 0 离线模式）',
    '',
    '### 用户描述',
    req.userNote?.trim() ? req.userNote.trim() : '_（未填写，请在此补充现象与预期行为）_',
    '',
    '### 运行环境（Tier 0）',
    `- 客户端状态: \`offline\``,
    ...(req.route ? [`- 页面路由: \`${req.route}\``] : []),
    ...(req.errorCode ? [`- 错误信息: \`${req.errorCode}\``] : []),
    `- 采集时间: \`${createdAt}\``,
  ]
  return {
    ok: true,
    schemaVersion: 'feedback.v1',
    bundle,
    markdown: `${lines.join('\n')}\n`,
    offlineFallback: true,
  }
}

export async function fetchFeedbackBundle(
  req: FeedbackBundleRequest,
  signal?: AbortSignal,
): Promise<FeedbackBundleResponse> {
  try {
    return await fetchWork<FeedbackBundleResponse>('/gateway/feedback/bundle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    })
  } catch (err) {
    if (signal?.aborted) throw err
    return buildOfflineFallback(req)
  }
}
