import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite
let MarkdownText
let WhaleNavProvider
let parseWhaleUri

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true } })
  ;({ MarkdownText } = await vite.ssrLoadModule('/src/components/chat/MarkdownText.tsx'))
  ;({ WhaleNavProvider, parseWhaleUri } = await vite.ssrLoadModule('/src/lib/whale-nav.tsx'))
})
after(async () => { await vite?.close() })

const md = '看 [周报目标](whale://goal/g_1)，旧卡片 [设置](app://settings/model)，外链 [官网](https://example.com)'

test('whale:// and app:// Markdown links render as in-app anchors under the navigation provider', () => {
  const html = renderToStaticMarkup(
    React.createElement(WhaleNavProvider, { value: () => {} }, React.createElement(MarkdownText, { text: md })),
  )
  assert.match(html, /<a href="whale:\/\/goal\/g_1"[^>]*>周报目标<\/a>/)
  assert.match(html, /<a href="app:\/\/settings\/model"[^>]*>设置<\/a>/)
  assert.match(html, /<a href="https:\/\/example.com"[^>]*target="_blank"[^>]*>官网<\/a>/)
  assert.doesNotMatch(html, /target="_blank"[^>]*>周报目标/)
})

test('without a navigation provider whale:// links degrade to their title text', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }))
  assert.match(html, /周报目标/)
  assert.doesNotMatch(html, /whale:\/\//)
})

test('the App resolves the same shared parser as the host', () => {
  assert.equal(parseWhaleUri('app://goals/g_1').uri, 'whale://goal/g_1')
  assert.equal(parseWhaleUri('whale://library/memory/../x'), null)
})
