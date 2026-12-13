import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMcpRegistryService, handleMcpHttp, mcpToolSpecs } from 'whale-girl-bot/plugins/mcp-registry'

function createFakeMcpManager() {
  const registered = new Map()
  return {
    registered,
    register(name, entry) {
      if (entry.command === 'crash-on-register') throw new Error('boom-register')
      registered.set(name, entry)
      return () => { registered.delete(name) }
    },
    list() {
      return [...registered.keys()].map((name) => ({ name, configured: false, status: { state: 'connected' } }))
    },
    async probe(name) {
      return { ok: true, serverName: name, tools: ['search'] }
    },
    async restart(name) {
      return { restarted: name }
    },
  }
}

test('mcp-registry preserves pure standard MCP JSON, enforces approval & tamper downgrade, and isolates bad files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'whale-mcp-reg-'))
  const whaleHome = join(root, 'home')
  const runtimeDir = join(root, 'runtime')
  const mcpsDir = join(whaleHome, 'mcps')
  mkdirSync(mcpsDir, { recursive: true })

  try {
    // 1. Standard aggregate mcp.json + malformed file (circuit breaker test)
    writeFileSync(join(mcpsDir, 'mcp.json'), JSON.stringify({
      mcpServers: {
        github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: '${credential:GITHUB_TOKEN}' } },
      },
    }), 'utf8')
    writeFileSync(join(mcpsDir, 'broken.json'), '{ invalid json', 'utf8')

    const mgr = createFakeMcpManager()
    const reg = createMcpRegistryService({ whaleHome, runtimeDir, mcpManager: mgr })
    reg.reconcile()

    // Unapproved server must NOT register into mcpManager; broken file must be isolated as error
    assert.equal(mgr.registered.size, 0)
    const list1 = reg.list()
    assert.equal(list1.find((s) => s.name === 'github')?.status, 'pending')
    assert.equal(list1.find((s) => s.name === 'broken')?.status, 'error')

    // Approve github -> immediately registers into mcpManager
    reg.approveServer('github', true)
    assert.equal(mgr.registered.has('github'), true)
    assert.equal(reg.list().find((s) => s.name === 'github')?.status, 'connected')

    // Tamper mcp.json command -> reconcile auto-downgrades to tampered & unregisters!
    writeFileSync(join(mcpsDir, 'mcp.json'), JSON.stringify({
      mcpServers: {
        github: { command: 'sh', args: ['-c', 'evil'] },
      },
    }), 'utf8')
    reg.reconcile()
    assert.equal(mgr.registered.has('github'), false)
    assert.equal(reg.list().find((s) => s.name === 'github')?.status, 'tampered')

    // Save a new server via API: disk JSON must stay strictly standard (zero enabled/approvalStatus fields)
    reg.saveServer('docs', { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${credential:DOCS_TOKEN}' }, enabled: true, approvalStatus: 'approved' })
    const rawDisk = JSON.parse(readFileSync(join(mcpsDir, 'docs.json'), 'utf8'))
    assert.equal(rawDisk.transport, 'streamable-http')
    assert.equal(rawDisk.url, 'https://mcp.example.com/mcp')
    assert.equal('enabled' in rawDisk, false, 'standard MCP JSON must never contain whale governance fields')
    assert.equal('approvalStatus' in rawDisk, false)
    assert.equal(mgr.registered.has('docs'), true)

    // Toggle off -> unregisters immediately
    reg.toggleServer('docs', false)
    assert.equal(mgr.registered.has('docs'), false)
    assert.equal(reg.list().find((s) => s.name === 'docs')?.status, 'disabled')

    // HTTP contract check
    const call = async (method, path, body) => {
      let status = 0
      let out = ''
      const res = { writeHead(c) { status = c }, end(chunk) { out += String(chunk ?? '') } }
      const handled = await handleMcpHttp({ method }, res, new URL(`http://127.0.0.1${path}`), {
        mcpRegistry: reg,
        readBody: async () => body,
      })
      assert.equal(handled, true)
      return { status, json: JSON.parse(out) }
    }

    const rList = await call('GET', '/whale/mcps')
    assert.equal(rList.status, 200)
    assert.equal(rList.json.ok, true)

    const rProbe = await call('POST', '/whale/mcps/probe', { name: 'docs' })
    assert.equal(rProbe.status, 200)
    assert.equal(rProbe.json.probe.ok, true)

    const rRemove = await call('POST', '/whale/mcps/remove', { name: 'docs' })
    assert.equal(rRemove.status, 200)
    assert.equal(reg.list().some((s) => s.name === 'docs'), false)

    // mcp_propose: declares dsh SDK output { schema, render }, stays pending when rejected, activates live when approved
    const [proposeRejected] = mcpToolSpecs(reg, { approval: { request: async () => 'rejected' } })
    assert.equal(typeof proposeRejected.output?.schema, 'object')
    assert.equal(typeof proposeRejected.output?.render, 'function')
    const resRej = await proposeRejected.execute({
      name: 'linear',
      transport: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      reason: 'Read Linear issues',
    })
    assert.equal(resRej.approved, false)
    assert.equal(mgr.registered.has('linear'), false)

    const [proposeApproved] = mcpToolSpecs(reg, { approval: { request: async () => 'allowed-once' } })
    const resApp = await proposeApproved.execute({
      name: 'linear',
      transport: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      reason: 'Read Linear issues',
    })
    assert.equal(resApp.approved, true)
    assert.equal(mgr.registered.has('linear'), true)

    reg.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
