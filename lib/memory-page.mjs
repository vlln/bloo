// The "她记得的" page: one screen, three blocks, no technical words.
// Served by the host plugin; the pet opens it with the page secret in the URL.

export const memoryPageHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>鲸鱼娘 · 她记得的</title>
<style>
  :root { color-scheme: light dark; --ink:#1d2126; --muted:#6b7280; --line:#e5e7eb; --card:#fff; --bg:#f7f8fa; --accent:#2f6df6; --danger:#c2410c; }
  @media (prefers-color-scheme: dark) { :root { --ink:#e8eaed; --muted:#9aa2ad; --line:#2a2f36; --card:#16191d; --bg:#0f1114; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font: 15px/1.6 -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 40px 24px 56px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.lede { color: var(--muted); margin: 0 0 28px; }
  section { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px; margin-bottom: 16px; }
  h2 { font-size: 15px; margin: 0 0 12px; color: var(--muted); font-weight: 600; letter-spacing: .02em; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; gap: 8px; align-items: center; padding: 7px 0; border-top: 1px solid var(--line); }
  li:first-child { border-top: none; }
  li input[type=text] { flex: 1; min-width: 0; font: inherit; color: inherit; background: transparent; border: 1px solid transparent; border-radius: 8px; padding: 5px 8px; }
  li input[type=text]:focus { border-color: var(--line); outline: none; background: var(--bg); }
  button { font: inherit; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--muted); padding: 4px 10px; cursor: pointer; }
  button:hover { color: var(--ink); border-color: var(--muted); }
  button.primary { color: var(--accent); border-color: var(--accent); }
  button.danger { color: var(--danger); border-color: var(--danger); }
  .empty { color: var(--muted); font-size: 14px; padding: 6px 0; }
  .recent-day { padding: 6px 0; border-top: 1px solid var(--line); }
  .recent-day:first-child { border-top: none; }
  .recent-day b { display: block; font-weight: 600; color: var(--muted); font-size: 13px; margin-bottom: 2px; }
  .recent-day span { display: block; }
  footer { margin-top: 24px; color: var(--muted); font-size: 13px; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .status { color: var(--muted); font-size: 13px; min-height: 18px; }
  dialog { border: 1px solid var(--line); border-radius: 12px; padding: 20px 22px; background: var(--card); color: var(--ink); max-width: 340px; }
  dialog p { margin: 0 0 16px; }
  dialog menu { display: flex; justify-content: flex-end; gap: 8px; margin: 0; padding: 0; }
</style>
</head>
<body>
<main>
  <h1>她记得的</h1>
  <p class="lede">她照着这些记住你。看得见、改得动，才算她的记性。</p>

  <section>
    <h2>关于你</h2>
    <ul id="user"></ul>
    <p class="empty" id="user-empty" hidden>她还没记住关于你的事。</p>
  </section>

  <section>
    <h2>她在盯</h2>
    <ul id="commitments"></ul>
    <p class="empty" id="commitments-empty" hidden>她现在没盯着什么事。</p>
  </section>

  <section>
    <h2>最近</h2>
    <div id="recent"></div>
    <p class="empty" id="recent-empty" hidden>最近还没有记下什么。</p>
  </section>

  <footer>
    <span>她照着这些记住你。</span>
    <button class="danger" id="clear">清空记忆</button>
  </footer>
  <p class="status" id="status"></p>
</main>

<dialog id="confirm">
  <p>清空之后，她就不记得关于你的事了。<br>这一步不能撤回。</p>
  <menu>
    <button id="cancel">再想想</button>
    <button class="danger" id="confirm-clear">清空</button>
  </menu>
</dialog>

<script>
(() => {
  const key = new URLSearchParams(location.search).get('k') || ''
  const status = document.getElementById('status')
  const say = (text, ms = 2500) => {
    status.textContent = text
    if (text) setTimeout(() => { if (status.textContent === text) status.textContent = '' }, ms)
  }
  const call = async (path, init) => {
    const res = await fetch(path + '?k=' + encodeURIComponent(key), init)
    if (!res.ok) throw new Error(await res.text())
    return res.json()
  }
  const act = (body) => call('/whale/memory/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  const row = (text, onSave, onDelete) => {
    const li = document.createElement('li')
    const input = document.createElement('input')
    input.type = 'text'
    input.value = text
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onSave(input.value) } })
    input.addEventListener('blur', () => { if (input.value !== text) onSave(input.value) })
    li.append(input)
    if (onDelete) {
      const del = document.createElement('button')
      del.textContent = '删掉'
      del.addEventListener('click', () => onDelete())
      li.append(del)
    }
    return li
  }

  const render = (data) => {
    const user = document.getElementById('user')
    user.textContent = ''
    for (const item of data.user) {
      user.append(row(item.text,
        (value) => { if (value.trim()) act({ action: 'user/update', id: item.id, revision: item.revision, text: value }).then(load).catch((e) => say('没存上：' + e.message)) },
        () => act({ action: 'user/delete', id: item.id, revision: item.revision }).then(load).catch((e) => say('没删掉：' + e.message))))
    }
    document.getElementById('user-empty').hidden = data.user.length > 0

    const commitments = document.getElementById('commitments')
    commitments.textContent = ''
    for (const item of data.commitments) {
      const li = document.createElement('li')
      const span = document.createElement('span')
      span.style.flex = '1'
      span.textContent = item.text
      const done = document.createElement('button')
      done.textContent = '不盯了'
      done.addEventListener('click', () => act({ action: 'commitment/close', index: item.index }).then(load).catch((e) => say('没改掉：' + e.message)))
      li.append(span, done)
      commitments.append(li)
    }
    document.getElementById('commitments-empty').hidden = data.commitments.length > 0

    const recent = document.getElementById('recent')
    recent.textContent = ''
    for (const day of data.recent) {
      const box = document.createElement('div')
      box.className = 'recent-day'
      const head = document.createElement('b')
      head.textContent = day.label
      box.append(head)
      for (const line of day.lines) {
        const span = document.createElement('span')
        span.textContent = line
        box.append(span)
      }
      recent.append(box)
    }
    document.getElementById('recent-empty').hidden = data.recent.length > 0
  }

  const load = () => call('/whale/memory/data').then(render).catch((e) => say('没读到：' + e.message))

  const dialog = document.getElementById('confirm')
  document.getElementById('clear').addEventListener('click', () => dialog.showModal())
  document.getElementById('cancel').addEventListener('click', () => dialog.close())
  document.getElementById('confirm-clear').addEventListener('click', () => {
    dialog.close()
    act({ action: 'memory/clear' }).then(() => { say('清空了。'); load() }).catch((e) => say('没清掉：' + e.message))
  })

  load()
})()
</script>
</body>
</html>`
