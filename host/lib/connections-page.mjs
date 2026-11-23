// Standalone pairing UI. The host owns credentials; this page receives public target metadata only.
export const connectionsPageHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>连接 DSH · 鲸鱼娘</title>
<style>
:root { color-scheme:light dark; --bg:Canvas; --ink:CanvasText; --line:GrayText; --accent:LinkText; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 system-ui,sans-serif; }
main { max-width:760px; margin:auto; padding:36px 24px; }
h1 { font-size:24px; margin:0 0 8px; } h2 { font-size:18px; margin:28px 0 12px; }
p { margin:8px 0 16px; } label { display:block; margin-bottom:6px; }
input,button { font:inherit; border:1px solid var(--line); border-radius:8px; padding:9px 12px; background:var(--bg); color:var(--ink); }
input { width:100%; } button { cursor:pointer; } button:disabled { cursor:wait; opacity:.6; }
button.primary { color:var(--accent); } :focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
ul { list-style:none; padding:0; } li { border-top:1px solid var(--line); padding:16px 0; }
strong,small { display:block; overflow-wrap:anywhere; } small { opacity:.8; }
#status { min-height:1.6em; } #pair-hint { font-size:13px; opacity:.8; }
</style>
</head>
<body>
<main>
<h1 data-copy="title"></h1>
<p data-copy="intro"></p>
<form id="pair-form" autocomplete="off">
<label for="startup-url" data-copy="urlLabel"></label>
<input id="startup-url" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-describedby="pair-hint">
<p id="pair-hint" data-copy="hint"></p>
<div class="actions"><button class="primary" id="pair" type="submit" data-copy="pair"></button></div>
</form>
<p id="status" role="status" aria-live="polite"></p>
<div class="actions"><h2 data-copy="targets"></h2><button id="refresh" type="button" data-copy="refresh"></button></div>
<p id="empty" data-copy="empty" hidden></p>
<ul id="targets"></ul>
</main>
<script>
(() => {
  const copy = {
    zh: {
      title: '连接 DSH', intro: '连接一个 DSH，让她能查看和安排那里的工作。',
      urlLabel: 'DSH 启动地址', hint: '粘贴 DSH 启动时显示的完整地址。重新连接也使用新的启动地址；提交后输入会立即清空。',
      pair: '连接 / 重新连接', targets: '已连接的 DSH', refresh: '刷新', empty: '还没有连接 DSH。',
      connected: '已连接', disconnected: '未连接', expired: '需要重新连接', unreachable: '暂时无法连接', unknown: '尚未探测',
      probe: '探测', reconnect: '重新连接', remove: '移除', removeConfirm: '移除这个连接？不会删除那里的会话。',
      pairedAt: '配对时间', expiresAt: '认证有效期', noDate: '未知',
      loading: '正在处理…', paired: '连接成功。', removed: '连接已移除。', probed: '探测完成。',
      failed: '操作未完成，请检查连接后重试。', expiredPage: '本页面连接已失效，请从桌宠菜单重新打开。',
      reconnectHint: '请在上方粘贴这个 DSH 的新启动地址，然后点击连接。', invalidUrl: '请输入有效的 HTTP 或 HTTPS 启动地址。',
      remoteError: '目标报告连接错误，请探测或重新连接。'
    },
    en: {
      title: 'Connect DSH', intro: 'Connect a DSH host so she can view and arrange work there.',
      urlLabel: 'DSH startup URL', hint: 'Paste the complete URL printed when DSH starts. Use a new startup URL to reconnect; the input clears immediately on submission.',
      pair: 'Connect / reconnect', targets: 'Connected DSH hosts', refresh: 'Refresh', empty: 'No DSH hosts connected yet.',
      connected: 'Connected', disconnected: 'Disconnected', expired: 'Reconnect required', unreachable: 'Unreachable', unknown: 'Not checked',
      probe: 'Probe', reconnect: 'Reconnect', remove: 'Remove', removeConfirm: 'Remove this connection? Its sessions will not be deleted.',
      pairedAt: 'Paired', expiresAt: 'Authentication expires', noDate: 'Unknown',
      loading: 'Working…', paired: 'Connected.', removed: 'Connection removed.', probed: 'Probe complete.',
      failed: 'Could not finish. Check the connection and try again.', expiredPage: 'This page has expired. Reopen it from the pet menu.',
      reconnectHint: 'Paste this host’s new startup URL above, then choose Connect.', invalidUrl: 'Enter a valid HTTP or HTTPS startup URL.',
      remoteError: 'The host reported a connection error. Probe or reconnect.'
    }
  };
  const lang = /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
  const t = copy[lang];
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t.title;
  document.querySelectorAll('[data-copy]').forEach(el => { el.textContent = t[el.dataset.copy]; });
  // Keep the page secret only in this closure; remove it from the visible URL/history entry.
  const key = new URLSearchParams(location.search).get('k') || '';
  history.replaceState(null, '', location.pathname);
  const status = document.getElementById('status');
  const input = document.getElementById('startup-url');
  const list = document.getElementById('targets');
  let busy = false;
  function message(text) { status.textContent = text; }
  function lock(value) {
    busy = value;
    document.querySelectorAll('button').forEach(button => { button.disabled = value; });
    input.disabled = value;
  }
  async function call(path, body) {
    const response = await fetch(path + '?k=' + encodeURIComponent(key), {
      method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    });
    if (!response.ok) throw new Error(response.status === 403 ? 'expired-page' : 'request-failed');
    const result = await response.json();
    if (result.ok === false) throw new Error('request-failed');
    return result;
  }
  function originOnly(value) {
    try {
      const url = new URL(String(value || ''));
      return /^https?:$/.test(url.protocol) ? url.origin : '';
    } catch { return ''; }
  }
  // Never render URL query strings or arbitrary server errors, which can contain authentication URLs.
  function safeLabel(value, fallback) {
    const text = String(value || '').trim();
    return !text || /https?:|[?#]|token|cookie|secret/i.test(text) ? fallback : text;
  }
  function dateText(value) {
    const date = new Date(value || '');
    return Number.isNaN(date.getTime()) ? t.noDate : date.toLocaleString(lang);
  }
  function node(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function render(targets) {
    list.replaceChildren();
    document.getElementById('empty').hidden = targets.length !== 0;
    for (const target of targets) {
      const origin = originOnly(target.origin);
      if (!origin) continue;
      const row = document.createElement('li');
      row.append(node('strong', safeLabel(target.label, origin)), node('small', origin));
      const state = target.connected ? t.connected : target.auth === 'expired' ? t.expired
        : target.auth === 'unreachable' ? t.unreachable : target.auth === 'unknown' ? t.unknown : t.disconnected;
      row.append(node('span', state));
      if (target.error) row.append(node('small', t.remoteError));
      row.append(node('small', t.pairedAt + ': ' + dateText(target.pairedAt)), node('small', t.expiresAt + ': ' + dateText(target.expiresAt)));
      const actions = document.createElement('div');
      actions.className = 'actions';
      const probe = node('button', t.probe); probe.type = 'button';
      probe.addEventListener('click', () => act({ action: 'probe', target: origin }, t.probed));
      const reconnect = node('button', t.reconnect); reconnect.type = 'button';
      reconnect.addEventListener('click', () => { input.value = ''; input.focus(); message(t.reconnectHint); });
      const remove = node('button', t.remove); remove.type = 'button';
      remove.addEventListener('click', () => { if (window.confirm(t.removeConfirm)) act({ action: 'remove', target: origin }, t.removed); });
      actions.append(probe, reconnect, remove); row.append(actions); list.append(row);
    }
  }
  async function load() {
    const data = await call('/whale/connections/data');
    render(Array.isArray(data.targets) ? data.targets : []);
  }
  function fail(error) { message(error.message === 'expired-page' ? t.expiredPage : t.failed); }
  async function act(body, success) {
    if (busy) return;
    lock(true); message(t.loading);
    try { await call('/whale/connections/action', body); await load(); message(success); }
    catch (error) { fail(error); }
    finally { lock(false); }
  }
  document.getElementById('pair-form').addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const url = input.value.trim();
    input.value = '';
    if (!originOnly(url)) { message(t.invalidUrl); return; }
    void act({ action: 'pair', url }, t.paired);
  });
  document.getElementById('refresh').addEventListener('click', async () => {
    if (busy) return;
    lock(true); message(t.loading);
    try { await load(); message(''); } catch (error) { fail(error); } finally { lock(false); }
  });
  lock(true);
  load().catch(fail).finally(() => lock(false));
})();
</script>
</body>
</html>`
