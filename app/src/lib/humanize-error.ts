import { detectLocale, type UiLocale } from './locale'

/**
 * Translate raw errors (network failures, HTTP statuses, structured backend
 * codes) into short user-facing sentences. Never surfaces the raw English
 * message: anything unrecognized falls back to a generic sentence, and the
 * original error stays available for `console.debug` at the call site.
 */

const copy: Record<UiLocale, {
  starting: string
  unreachable: string
  serverError: string
  notFound: string
  fileNotFound: string
  fileTooLarge: string
  ownerOnly: string
  unauthorized: string
  offline: string
  generic: string
}> = {
  zh: {
    starting: '后台正在准备',
    unreachable: '后台未连接',
    serverError: '服务出错',
    notFound: '没有这个内容',
    fileNotFound: '文件已不存在或已被移动',
    fileTooLarge: '文件过大，无法在应用内预览',
    ownerOnly: '仅限电脑主窗口访问',
    unauthorized: '请先在设置中填写访问密钥',
    offline: '后台未连接',
    generic: '出了点问题，稍后再试',
  },
  en: {
    starting: 'Getting ready',
    unreachable: 'Service offline',
    serverError: 'Service error',
    notFound: 'Not found',
    fileNotFound: 'File no longer exists or was moved',
    fileTooLarge: 'File is too large to preview in app',
    ownerOnly: 'Desktop only',
    unauthorized: 'Enter access key in Settings',
    offline: 'Service offline',
    generic: 'Something went wrong',
  },
}

interface ErrorLike {
  status?: number
  statusCode?: number
  code?: string
  message?: string
}

function asErrorLike(err: unknown): ErrorLike {
  if (err && typeof err === 'object') return err as ErrorLike
  return { message: typeof err === 'string' ? err : '' }
}

function statusOf(err: ErrorLike): number | null {
  const s = err.status ?? err.statusCode
  return typeof s === 'number' && Number.isFinite(s) ? s : null
}

function messageOf(err: ErrorLike): string {
  return String(err.message ?? '').toLowerCase()
}

/** Backend is still warming up (503 / host_starting / unavailable / starting). */
function isStartingError(err: ErrorLike): boolean {
  if (statusOf(err) === 503) return true
  if (err.code === 'host_starting') return true
  const msg = messageOf(err)
  return msg.includes('unavailable') || msg.includes('starting')
}

/** Backend process is down or refusing connections (502 / host_unreachable / ECONNREFUSED). */
function isUnreachableError(err: ErrorLike): boolean {
  if (statusOf(err) === 502) return true
  if (err.code === 'host_unreachable') return true
  const msg = messageOf(err)
  return msg.includes('unreachable') || msg.includes('econnrefused')
}

function isNetworkFailure(err: unknown): boolean {
  // fetch() rejects with a bare TypeError when the connection itself fails.
  return err instanceof TypeError && !(err instanceof RangeError)
}

/** True when the failure is transient — warming up or unreachable — and worth an automatic retry. */
export function isRetryableError(err: unknown): boolean {
  if (isNetworkFailure(err)) return true
  const e = asErrorLike(err)
  return isStartingError(e) || isUnreachableError(e)
}

/** User-facing sentence for any thrown error; never the raw English message. */
export function humanizeError(err: unknown, locale: UiLocale = detectLocale()): string {
  const words = copy[locale] ?? copy.zh
  const e = asErrorLike(err)
  if (isNetworkFailure(err)) return words.offline
  if (isStartingError(e)) return words.starting
  if (isUnreachableError(e)) return words.unreachable
  const msg = messageOf(e)
  if (msg.includes('no longer exists') || msg.includes('enoent')) return words.fileNotFound
  if (msg.includes('exceeds 512kb') || msg.includes('too large')) return words.fileTooLarge
  if (statusOf(e) === 401 || statusOf(e) === 403) {
    return e.code === 'OWNER_ONLY' ? words.ownerOnly : words.unauthorized
  }
  if (statusOf(e) === 500 || e.code === 'host_error') return words.serverError
  if (statusOf(e) === 404) return words.notFound
  return words.generic
}
