import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { connectionsPageHtml } from '../host/lib/connections-page.mjs'

const script = connectionsPageHtml.match(/<script>([\s\S]*?)<\/script>/)[1]
class Element {
  constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.value = ''; this.dataset = {}; this.textContent = '' }
  append(...items) { this.children.push(...items) }
  replaceChildren(...items) { this.children = items }
  addEventListener(name, fn) { this.listeners[name] = fn }
  focus() { this.focused = true }
}
async function settle() { await new Promise(resolve => setImmediate(resolve)) }
async function page(language = 'zh-CN', targets = []) {
  const ids = Object.fromEntries(['status', 'startup-url', 'targets', 'empty', 'pair-form', 'refresh', 'pair'].map(id => [id, new Element()]))
  const labels = ['title', 'intro', 'urlLabel', 'hint', 'pair', 'targets', 'refresh', 'empty'].map(key => {
    const el = new Element(); el.dataset.copy = key; return el
  })
  const requests = [], history = []
  let rejectStatus = 0
  const document = {
    documentElement: {}, title: '', getElementById: id => ids[id], createElement: tag => new Element(tag),
    querySelectorAll: selector => selector === '[data-copy]' ? labels : [ids.pair, ids.refresh],
  }
  const context = vm.createContext({ document, navigator: { language }, URL, URLSearchParams, Date,
    location: { search: '?k=page-secret', pathname: '/whale/connections' },
    history: { replaceState: (...args) => history.push(args) }, window: { confirm: () => true },
    fetch: async (url, init) => {
      requests.push({ url, init, inputAtFetch: ids['startup-url'].value })
      const status = rejectStatus; rejectStatus = 0
      return { ok: !status, status, json: async () => url.startsWith('/whale/connections/data') ? { targets } : { ok: true, url: 'https://bad/?token=must-not-render' } }
    },
  })
  vm.runInContext(script, context)
  await settle()
  return { ids, labels, requests, history, document, reject: status => { rejectStatus = status } }
}
function rowText(el) { return [el.textContent, ...el.children.map(rowText)].join(' ') }

test('page has matching zh/en keys, no unsafe HTML sinks or credential persistence', () => {
  const dictionaries = vm.runInNewContext('(' + script.match(/const copy = (\{[\s\S]*?\n  \});/)[1] + ')')
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|console\./)
  assert.match(connectionsPageHtml, /name="referrer" content="no-referrer"/)
  new vm.Script(script)
})

test('renders public target metadata safely and selects browser language', async () => {
  const p = await page('en-US', [{ label: '<img onerror=evil>', origin: 'http://localhost:1234/?token=hidden', auth: 'expired', connected: false,
    error: 'https://bad/?token=hidden', pairedAt: '2026-01-01T00:00:00Z' }])
  assert.equal(p.document.documentElement.lang, 'en')
  assert.equal(p.labels[0].textContent, 'Connect DSH')
  assert.equal(p.history[0][2], '/whale/connections')
  const text = rowText(p.ids.targets)
  assert.match(text, /<img onerror=evil>/)
  assert.match(text, /Reconnect required/)
  assert.doesNotMatch(text, /token=hidden|https:\/\/bad/)
  assert.equal(p.requests[0].url, '/whale/connections/data?k=page-secret')
})

test('pair and reconnect clear startup URL before POST; errors do not echo secrets', async () => {
  const p = await page('zh-CN', [{ label: 'local', origin: 'http://localhost:1234', connected: true }])
  const input = p.ids['startup-url']
  input.value = 'http://localhost:1234/?token=private'
  p.ids['pair-form'].listeners.submit({ preventDefault() {} })
  await settle()
  const sent = p.requests.find(r => r.init.method === 'POST')
  assert.deepEqual(JSON.parse(sent.init.body), { action: 'pair', url: 'http://localhost:1234/?token=private' })
  assert.equal(sent.inputAtFetch, '')
  assert.equal(input.value, '')
  assert.doesNotMatch(rowText(p.ids.status), /token|private/)
  const reconnect = p.ids.targets.children[0].children.at(-1).children[1]
  reconnect.listeners.click()
  assert.equal(input.focused, true)
  assert.equal(input.value, '')
  p.reject(403)
  input.value = 'http://localhost:1234/?token=new-private'
  p.ids['pair-form'].listeners.submit({ preventDefault() {} })
  await settle()
  assert.match(p.ids.status.textContent, /重新打开/)
  assert.doesNotMatch(p.ids.status.textContent, /new-private/)
})

test('probe and remove use sanitized origin as API target', async () => {
  const p = await page('en', [{ label: 'host', origin: 'http://localhost:1234', connected: false }])
  let actions = p.ids.targets.children[0].children.at(-1).children
  await actions[0].listeners.click(); await settle()
  actions = p.ids.targets.children[0].children.at(-1).children
  await actions[2].listeners.click(); await settle()
  const bodies = p.requests.filter(r => r.init.method === 'POST').map(r => JSON.parse(r.init.body))
  assert.deepEqual(bodies, [{ action: 'probe', target: 'http://localhost:1234' }, { action: 'remove', target: 'http://localhost:1234' }])
})

test('desktop entry uses the expected route without logging the URL', () => {
  const pet = readFileSync(new URL('../desktop/pet/archive/pet.py', import.meta.url), 'utf8')
  assert.match(pet, /"menuConnections:"/)
  assert.match(pet, /\/whale\/connections\?k=%s/)
  const method = pet.match(/    def openConnections\(self\):([\s\S]*?)    def petClicked/)[1]
  assert.match(method, /connections_url\(\)/)
  assert.doesNotMatch(method, /log\([^\n]*(?:%|url)/)
})
