// 「后台」 (L1): the Agent list and an Agent's detail render from the host's projection.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, view, w
const esc = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

before(async () => {
  vite = await createServer({ root: new URL('.', import.meta.url).pathname, logLevel: 'error', server: { middlewareMode: true } })
  view = await vite.ssrLoadModule('/src/components/agents/AgentsView.tsx')
  const text = await vite.ssrLoadModule('/src/components/agents/agents-text.ts')
  w = text.agentsMessages[text.agentsLocale()]
})
after(async () => { await vite?.close() })

const now = new Date().toISOString()
const agents = [
  { id: 'head', kind: 'head', title: '', status: 'running', lastActiveAt: now },
  { id: 'memory', kind: 'system', title: '记忆整理', status: 'failed', enabled: true, lastActiveAt: now },
  { id: 'worker:wrk_a', kind: 'worker', key: 'wrk_a', title: '整理周报', type: 'worker-code', typeName: '写代码', status: 'running', createdAt: now, lastActiveAt: now },
  { id: 'worker:wrk_b', kind: 'worker', key: 'wrk_b', title: '昨天的任务', type: 'worker-general', typeName: '通用', status: 'done', createdAt: '2020-01-01T00:00:00Z', lastActiveAt: '2020-01-01T00:05:00Z' },
]
const pane = (props) => renderToStaticMarkup(React.createElement(view.AgentListPane, {
  agents, loaded: true, error: '', onReload: () => {}, selectedId: 'head', onSelect: () => {}, personaName: '鲸鱼娘', ...props,
}))
const detail = (props) => renderToStaticMarkup(React.createElement(view.AgentDetailPane, {
  connected: true, selectedId: props.detail?.agent.id ?? '', error: null, onRetry: () => {}, headContext: null, personaName: '鲸鱼娘',
  onToggleRoutine: async () => {}, onStopWorker: async () => {}, onOpenGoals: () => {}, onOpenMemory: () => {}, ...props,
}))

test('the list groups HEAD, system Agents and Workers; old Workers fold under "earlier"', () => {
  const html = pane()
  for (const label of [w.groupHead, w.groupSystem, w.groupWorkers]) assert.match(html, esc(label))
  assert.match(html, /鲸鱼娘/)
  assert.match(html, esc(w.statusReplying), 'HEAD shows whether she is replying')
  assert.match(html, /记忆整理/)
  assert.match(html, esc(w.statusFailed))
  assert.match(html, /整理周报/)
  assert.match(html, /写代码/, 'each Worker shows its type by the preset\'s own name')
  assert.match(html, esc(w.earlier(1)))
  assert.doesNotMatch(html, /昨天的任务/, 'earlier Workers stay folded until asked for')
  assert.match(pane({ agents: agents.slice(0, 2) }), esc(w.noWorkers))
  assert.match(pane({ error: 'host down' }), /host down/)
})

test('HEAD detail lists every wakeup; only the routine has a switch', () => {
  const html = detail({
    detail: {
      ok: true,
      agent: agents[0],
      wakeups: [
        { id: 'messages', kind: 'messages' },
        { id: 'routine:heartbeat', kind: 'routine', key: 'heartbeat', title: '心跳', description: '', enabled: false, toggle: 'routine', status: 'idle', lastRunAt: null },
        { id: 'schedules', kind: 'schedules', count: 2, nextRunAt: null },
        { id: 'worker-reports', kind: 'worker-reports' },
      ],
    },
    headContext: { ok: true, sessionId: 's', lastActiveAt: now, rotatedAt: now, windows: 3, tokenUsage: null, contextPressure: { pressureTokens: 32_000, contextWindow: 128_000 }, contextBreakdown: null },
  })
  for (const label of [w.sectionWakeups, w.wakeMessages, w.wakeWorkerReports, w.wakeSchedulesHint(2, '')]) assert.match(html, esc(label))
  assert.match(html, esc(`aria-label="${w.toggleLabel('心跳')}"`))
  assert.equal((html.match(/role="switch"/g) ?? []).length, 1, 'messages and worker reports cannot be switched off')
  assert.match(html, esc(w.contextUsage('32k', '128k', 25)))
})

test('a system Agent shows its runs with the failure reason verbatim', () => {
  const html = detail({
    detail: {
      ok: true,
      agent: agents[1],
      wakeups: [{ id: 'routine:memory:semantic', kind: 'routine', key: 'memory:semantic', title: '记忆每日整理', description: '', enabled: true, toggle: 'routine', status: 'failed', lastRunAt: now, error: 'model refused' }],
      runs: [{ key: 'memory:semantic', trigger: 'cron:daily', status: 'failed', startedAt: now, finishedAt: now, durationMs: 10, error: 'model refused' }],
    },
  })
  assert.match(html, esc(w.sectionRuns))
  assert.equal((html.match(/model refused/g) ?? []).length, 2)
  assert.match(html, esc(w.openMemory))
})

test('a running Worker shows task, process and a stop button, but no input', () => {
  const html = detail({
    detail: {
      ok: true,
      agent: agents[2],
      wakeups: [{ id: 'dispatch', kind: 'dispatch' }],
      worker: {
        prompt: '整理本周的周报并发给我',
        result: '',
        sessionId: 'whale-worker-1',
        completedAt: null,
        transcript: [
          { kind: 'task', text: '整理本周的周报并发给我', at: now },
          { kind: 'tool', name: 'bash', at: now },
          { kind: 'assistant', text: '找到 3 份草稿', at: now },
        ],
      },
    },
  })
  assert.match(html, /整理本周的周报并发给我/)
  assert.match(html, esc(w.usedTool('bash')))
  assert.match(html, /找到 3 份草稿/)
  assert.match(html, esc(w.stop))
  assert.match(html, esc(w.wakeDispatch))
  assert.match(html, esc(w.rowType))
  assert.doesNotMatch(html, /worker-code/, 'the internal id stays out of sight')
  assert.doesNotMatch(html, /<textarea|<input(?![^>]*role="switch")/, 'Workers take no human input')
  assert.match(detail({ detail: null, error: { id: 'worker:x', message: '', missing: true }, selectedId: 'worker:x' }), esc(w.notFound))
})
