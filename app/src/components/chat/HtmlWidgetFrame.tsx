import * as React from 'react'
import { saveRichCardState } from '@/lib/gateway'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'

export interface WidgetThemeTokens {
  bgSurface: string
  bgElevated: string
  bgPanel: string
  bgPill: string
  textPrimary: string
  textSecondary: string
  textMuted: string
  borderHairline: string
  borderSubtle: string
  accent: string
  colorScheme: 'light' | 'dark'
}

const DEFAULT_LIGHT_TOKENS: WidgetThemeTokens = {
  bgSurface: '#ffffff',
  bgElevated: '#f6f7f9',
  bgPanel: '#f7f8fa',
  bgPill: '#eef0f4',
  textPrimary: '#1d2024',
  textSecondary: '#656c77',
  textMuted: '#98a0ad',
  borderHairline: 'rgba(29, 32, 36, 0.055)',
  borderSubtle: 'rgba(29, 32, 36, 0.09)',
  accent: '#2563eb',
  colorScheme: 'light',
}

const DEFAULT_DARK_TOKENS: WidgetThemeTokens = {
  bgSurface: '#181a1f',
  bgElevated: '#1f2229',
  bgPanel: '#1b1e25',
  bgPill: '#252933',
  textPrimary: '#f3f4f6',
  textSecondary: '#cbd5e1',
  textMuted: '#94a3b8',
  borderHairline: 'rgba(255, 255, 255, 0.06)',
  borderSubtle: 'rgba(255, 255, 255, 0.1)',
  accent: '#3b82f6',
  colorScheme: 'dark',
}

export function readCurrentWidgetThemeTokens(): WidgetThemeTokens {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return DEFAULT_LIGHT_TOKENS
  }
  const root = document.documentElement
  const isDark =
    root.classList.contains('dark')
    || root.getAttribute('data-theme') === 'dark'
    || (window.matchMedia?.('(prefers-color-scheme: dark)').matches
      && !root.classList.contains('light')
      && root.getAttribute('data-theme') !== 'light')
  const fallback = isDark ? DEFAULT_DARK_TOKENS : DEFAULT_LIGHT_TOKENS
  const cs = window.getComputedStyle(root)
  const readVar = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb
  return {
    bgSurface: readVar('--bg-surface', fallback.bgSurface),
    bgElevated: readVar('--bg-elevated', fallback.bgElevated),
    bgPanel: readVar('--bg-panel', fallback.bgPanel),
    bgPill: readVar('--bg-pill', fallback.bgPill),
    textPrimary: readVar('--text-primary', fallback.textPrimary),
    textSecondary: readVar('--text-secondary', fallback.textSecondary),
    textMuted: readVar('--text-muted', fallback.textMuted),
    borderHairline: readVar('--border-hairline', fallback.borderHairline),
    borderSubtle: readVar('--border-subtle', fallback.borderSubtle),
    accent: readVar('--accent-primary', readVar('--accent', fallback.accent)),
    colorScheme: isDark ? 'dark' : 'light',
  }
}

export function isAllowedWidgetOpenUri(uri: string): boolean {
  const trimmed = String(uri || '').trim()
  if (!trimmed || trimmed.length > 2000) return false
  if (/^https?:\/\//i.test(trimmed)) return true
  if (/^app:\/\//i.test(trimmed)) return true
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true
  return false
}

export function clampWidgetHeight(height: number): number {
  if (!Number.isFinite(height)) return 240
  return Math.max(120, Math.min(560, Math.round(height)))
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value ?? {}).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

function buildThemeCssVars(tokens: WidgetThemeTokens): string {
  return [
    `color-scheme: ${tokens.colorScheme};`,
    `--bg-surface: ${tokens.bgSurface};`,
    `--bg-elevated: ${tokens.bgElevated};`,
    `--bg-panel: ${tokens.bgPanel};`,
    `--bg-pill: ${tokens.bgPill};`,
    `--text-primary: ${tokens.textPrimary};`,
    `--text-secondary: ${tokens.textSecondary};`,
    `--text-muted: ${tokens.textMuted};`,
    `--border-hairline: ${tokens.borderHairline};`,
    `--border-subtle: ${tokens.borderSubtle};`,
    `--accent: ${tokens.accent};`,
    `--accent-primary: ${tokens.accent};`,
  ].join(' ')
}

/**
 * Builds the isolated `srcDoc` for a Track B sandboxed HTML widget.
 * Enforces strict CSP (no external script/network exfiltration), injects theme CSS tokens,
 * and exposes the thin `window.whale` postMessage bridge (`submit`, `setState`, `open`, `resize`).
 */
export function buildWidgetSrcDoc({
  cardId,
  html,
  themeTokens = DEFAULT_LIGHT_TOKENS,
  initialState = {},
}: {
  cardId: string
  html: string
  themeTokens?: WidgetThemeTokens
  initialState?: Record<string, unknown>
}): string {
  const safeCardId = escapeJsonForScript(cardId)
  const safeState = escapeJsonForScript(initialState)
  const themeVars = buildThemeCssVars(themeTokens)

  const bridgeScript = `
(function () {
  var CARD_ID = ${safeCardId};
  var state = ${safeState};
  var listeners = [];
  function post(type, extra) {
    try {
      window.parent.postMessage(Object.assign({ source: 'whale-widget', cardId: CARD_ID, type: type }, extra || {}), '*');
    } catch (_) {}
  }
  function notifyState() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](state); } catch (_) {}
    }
  }
  window.whale = {
    get state() { return state; },
    onState: function (fn) {
      if (typeof fn === 'function') listeners.push(fn);
      return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
    },
    submit: function (payload, summary) {
      post('submit', { payload: payload && typeof payload === 'object' ? payload : { value: payload }, summary: typeof summary === 'string' ? summary : undefined });
    },
    setState: function (partial) {
      if (!partial || typeof partial !== 'object' || Array.isArray(partial)) return;
      state = Object.assign({}, state, partial);
      notifyState();
      post('setState', { state: partial });
    },
    open: function (uri) {
      if (typeof uri === 'string' && uri.trim()) post('open', { uri: uri.trim() });
    },
    resize: function (height) {
      var h = Number(height);
      if (Number.isFinite(h)) post('resize', { height: h });
    }
  };
  window.addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || msg.source !== 'whale-host' || msg.cardId !== CARD_ID) return;
    if (msg.type === 'theme' && msg.tokens) {
      var r = document.documentElement.style;
      var t = msg.tokens;
      if (t.colorScheme) r.colorScheme = t.colorScheme;
      if (t.bgSurface) r.setProperty('--bg-surface', t.bgSurface);
      if (t.bgElevated) r.setProperty('--bg-elevated', t.bgElevated);
      if (t.bgPanel) r.setProperty('--bg-panel', t.bgPanel);
      if (t.bgPill) r.setProperty('--bg-pill', t.bgPill);
      if (t.textPrimary) r.setProperty('--text-primary', t.textPrimary);
      if (t.textSecondary) r.setProperty('--text-secondary', t.textSecondary);
      if (t.textMuted) r.setProperty('--text-muted', t.textMuted);
      if (t.borderHairline) r.setProperty('--border-hairline', t.borderHairline);
      if (t.borderSubtle) r.setProperty('--border-subtle', t.borderSubtle);
      if (t.accent) { r.setProperty('--accent', t.accent); r.setProperty('--accent-primary', t.accent); }
    } else if (msg.type === 'state' && msg.state && typeof msg.state === 'object') {
      state = Object.assign({}, msg.state);
      notifyState();
    }
  });
  function measureHeight() {
    try {
      var body = document.body;
      if (!body) return;
      var maxBottom = 0;
      var children = body.children;
      for (var i = 0; i < children.length; i++) {
        var r = children[i].getBoundingClientRect();
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      }
      var cs = window.getComputedStyle(body);
      var pb = parseFloat(cs.paddingBottom) || 0;
      var h = Math.ceil(maxBottom > 0 ? maxBottom + pb : (body.offsetHeight || document.documentElement.scrollHeight || 0));
      if (h > 0) post('resize', { height: h, auto: true });
    } catch (_) {}
  }
  window.addEventListener('load', function () {
    measureHeight();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measureHeight);
    if (typeof ResizeObserver === 'function' && document.body) {
      try {
        var ro = new ResizeObserver(measureHeight);
        ro.observe(document.body);
      } catch (_) {}
    }
  });
})();
`.trim()

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />
  <style>
    :root { ${themeVars} }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: transparent;
      color: var(--text-primary);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    body { padding: 0; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    button, input, select, textarea {
      font: inherit;
      color: inherit;
    }
  </style>
  <script>${bridgeScript}</script>
</head>
<body>${html}</body>
</html>`
}

interface HtmlWidgetFrameProps {
  cardId: string
  title: string
  html: string
  initialHeight?: number
  state?: Record<string, unknown>
  expanded?: boolean
  disabled?: boolean
  onOpenTarget?: (target: string, title?: string) => void
  onSubmitAction?: (payload: {
    card_id: string
    action_id?: string
    label?: string
    values?: Record<string, unknown>
    summary?: string
  }) => Promise<{ ok: boolean; error?: string }>
  onError?: (message: string) => void
}

export function HtmlWidgetFrame({
  cardId,
  title,
  html,
  initialHeight = 240,
  state,
  expanded = false,
  disabled = false,
  onOpenTarget,
  onSubmitAction,
  onError,
}: HtmlWidgetFrameProps) {
  const cw = chatMessages[chatLocale()]
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = React.useState<number>(() => clampWidgetHeight(initialHeight))
  const stateBufferRef = React.useRef<Record<string, unknown>>({})
  const stateTimerRef = React.useRef<number | null>(null)
  const initialThemeRef = React.useRef<WidgetThemeTokens | null>(null)
  const initialStateRef = React.useRef<Record<string, unknown> | undefined>(state)

  if (!initialThemeRef.current) {
    initialThemeRef.current = readCurrentWidgetThemeTokens()
  }

  const srcDoc = React.useMemo(
    () =>
      buildWidgetSrcDoc({
        cardId,
        html,
        themeTokens: initialThemeRef.current ?? readCurrentWidgetThemeTokens(),
        initialState: initialStateRef.current ?? {},
      }),
    [cardId, html],
  )

  // Sync updated persisted state from host into the live iframe without reloading it.
  React.useEffect(() => {
    if (!state || !iframeRef.current?.contentWindow) return
    iframeRef.current.contentWindow.postMessage(
      { source: 'whale-host', cardId, type: 'state', state },
      '*',
    )
  }, [cardId, state])

  // Watch theme changes on <html> and push live CSS variables into the iframe.
  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const pushTheme = () => {
      if (!iframeRef.current?.contentWindow) return
      iframeRef.current.contentWindow.postMessage(
        { source: 'whale-host', cardId, type: 'theme', tokens: readCurrentWidgetThemeTokens() },
        '*',
      )
    }
    const observer = new MutationObserver(pushTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    })
    return () => observer.disconnect()
  }, [cardId])

  // Listen to `window.whale` postMessage calls from this exact iframe instance.
  React.useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return
      const msg = ev.data as {
        source?: string
        cardId?: string
        type?: string
        height?: number
        uri?: string
        state?: Record<string, unknown>
        payload?: Record<string, unknown>
        summary?: string
      } | null
      if (!msg || msg.source !== 'whale-widget' || msg.cardId !== cardId) return

      if (msg.type === 'resize' && typeof msg.height === 'number') {
        if (!expanded) setHeight(clampWidgetHeight(msg.height))
        return
      }
      if (msg.type === 'open' && typeof msg.uri === 'string') {
        if (isAllowedWidgetOpenUri(msg.uri)) {
          onOpenTarget?.(msg.uri, title)
        }
        return
      }
      if (msg.type === 'setState' && msg.state && typeof msg.state === 'object' && !Array.isArray(msg.state)) {
        stateBufferRef.current = { ...stateBufferRef.current, ...msg.state }
        if (stateTimerRef.current !== null) window.clearTimeout(stateTimerRef.current)
        stateTimerRef.current = window.setTimeout(() => {
          const batch = stateBufferRef.current
          stateBufferRef.current = {}
          stateTimerRef.current = null
          void saveRichCardState(cardId, batch)
        }, 200)
        return
      }
      if (msg.type === 'submit' && !disabled && onSubmitAction) {
        void onSubmitAction({
          card_id: cardId,
          action_id: 'widget_submit',
          ...(msg.summary ? { label: msg.summary, summary: msg.summary } : {}),
          ...(msg.payload ? { values: msg.payload } : {}),
        }).then((res) => {
          if (res && !res.ok) onError?.(res.error || cw.submitFailed)
        }).catch((err) => {
          onError?.(err instanceof Error ? err.message : cw.submitFailed)
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      if (stateTimerRef.current !== null) {
        window.clearTimeout(stateTimerRef.current)
        stateTimerRef.current = null
      }
    }
  }, [cardId, disabled, expanded, onError, onOpenTarget, onSubmitAction, title])

  return (
    <iframe
      ref={iframeRef}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      style={{ height: expanded ? '100%' : `${height}px` }}
      className="w-full border-0 bg-transparent block"
    />
  )
}
