// Agent-scope plugin for `plugins/mcp-registry`:
// Exposes `mcp_propose` so HEAD can propose new MCP servers with mandatory user approval.
import { mcpToolSpecs } from './index.mjs'

export const name = 'whale-mcp-registry-agent'
export const inject = ['tools', 'mcpRegistry']

export function apply(ctx) {
  const approval = typeof ctx.get === 'function' ? ctx.get('approval') : ctx.approval
  const specs = mcpToolSpecs(ctx.mcpRegistry, { approval })
  const disposers = specs.map((spec) => ctx.tools.register(spec))
  const dispose = () => {
    for (const fn of disposers) {
      if (typeof fn === 'function') fn()
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'whale-mcp-registry-agent: tools')
  }
  return dispose
}
