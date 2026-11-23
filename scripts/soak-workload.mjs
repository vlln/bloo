export function soakDuration(text) {
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000
  const parts = [...String(text).matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)]
  if (!parts.length || parts.map(([part]) => part).join('') !== text) throw new Error(`Invalid duration: ${text}`)
  return parts.reduce((sum, [, amount, unit]) => sum + Number(amount) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[unit]), 0)
}

export function soakActionDue({ now, startedAt, durationMs, nextAction }) {
  return now >= startedAt && now - startedAt < durationMs && now >= nextAction
}

export function rejectionText({ previous, revision = 1, repeat = false } = {}) {
  if (repeat && previous) return previous
  const instructions = ['Put the requested result first, then give one brief reason.',
    'Use a single concise sentence that explicitly answers the original request.',
    'Label the result clearly and omit conversational preamble.',
    'Keep the conclusion and its supporting reason on separate short lines.',
    'Restate the requested outcome unambiguously, without extra suggestions.']
  return `${instructions[(revision - 1) % instructions.length]} Review request ${revision}.`
}

export function approveWorkloadConfirmation(card) {
  if (card?.tool !== 'remember') return false
  try { return JSON.parse(card.detail)?.action === 'revoke' } catch { return false }
}

export function codeFixture(browser = false) {
  const html = `<!doctype html><meta name="viewport" content="width=device-width"><title>Welcome</title><button onclick="document.querySelector('output').textContent='Welcome'">Reveal</button><output></output>`
  const files = browser ? {
    'page.mjs': `export const html = ${JSON.stringify(html)}\n`,
    'server.mjs': 'import { createServer } from "node:http"\nimport { html } from "./page.mjs"\ncreateServer((req, res) => { res.setHeader("Content-Type", "text/html"); res.end(html) }).listen(Number(process.env.PORT), "127.0.0.1")\n',
    'answer.test.mjs': 'import test from "node:test"\nimport assert from "node:assert/strict"\nimport { runInNewContext } from "node:vm"\nimport { html } from "./page.mjs"\ntest("Reveal displays Welcome", () => { const output = { textContent: "" }; runInNewContext(html.match(/onclick="([^"]+)"/)[1], { document: { querySelector: () => output } }); assert.equal(output.textContent, "Welcome") })\n',
  } : {
    'answer.mjs': 'export const answer = 42\n',
    'answer.test.mjs': 'import test from "node:test"\nimport assert from "node:assert/strict"\nimport { answer } from "./answer.mjs"\ntest("exports 42", () => assert.equal(answer, 42))\n',
  }
  const patch = Object.entries(files).map(([name, text]) => {
    const lines = text.trimEnd().split('\n')
    return [`diff --git a/${name} b/${name}`, 'new file mode 100644', '--- /dev/null', `+++ b/${name}`,
      `@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`), ''].join('\n')
  }).join('')
  return { files, patch, tests: ['answer.test.mjs'], ...(browser ? { ui: { kind: 'app', entry: 'server.mjs' } } : {}) }
}
