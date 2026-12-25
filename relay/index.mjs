#!/usr/bin/env node
// Standalone CLI entry for the Bloo E2EE Relay server.
import { createRelayServer } from './server.mjs'

const args = process.argv.slice(2)
const flag = (name, fallback = '') => {
  const idx = args.indexOf(name)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback
}

const host = flag('--host', process.env.BLOO_RELAY_HOST || '127.0.0.1')
const port = Number(flag('--port', process.env.BLOO_RELAY_PORT || '18795')) || 18795
const dataDir = flag('--data-dir', process.env.BLOO_RELAY_DATA_DIR || './data')

const relay = createRelayServer({ dataDir })
const started = await relay.start({ host, port })
process.stdout.write(`${JSON.stringify({ ok: true, url: started.url, wsUrl: started.wsUrl, port: started.port })}\n`)

const shutdown = () => {
  void started.close().finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
