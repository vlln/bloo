import type { TaskSummary } from '@/lib/gateway'

export const usageTokenLabels: Record<string, string> = {
  inputTokens: '输入 token',
  outputTokens: '输出 token',
  totalTokens: '总 token',
  cacheReadTokens: '缓存读取 token',
  cacheWriteTokens: '缓存写入 token',
  reasoningTokens: '推理 token',
}

export function summarizeUsage(tasks: TaskSummary[]) {
  const runs = tasks.flatMap(({ diagnostics }) => diagnostics?.turns ? [diagnostics] : [])
  const metered = runs.filter(({ usage }) => usage.status !== 'unavailable')
  const known = runs.reduce((sum, { turns, counts }) => sum + turns - (counts.unknown ?? 0), 0)
  const successes = runs.reduce((sum, { counts }) => sum + (counts.success ?? 0), 0)
  const tokens = Object.entries(usageTokenLabels).flatMap(([key, label]) => {
    const samples = metered.flatMap(({ usage }) => usage.tokens?.[key] === undefined ? [] : [usage.tokens[key]])
    const total = samples.reduce((sum, amount) => sum + amount, 0)
    return samples.length > 0 && Number.isSafeInteger(total) ? [{ label, total, partial: samples.length < metered.length }] : []
  })

  return {
    runs: runs.length,
    turns: runs.reduce((sum, { turns }) => sum + turns, 0),
    successes,
    successRate: known ? successes / known : null,
    accountedRuns: metered.length,
    partial: runs.some(({ usage }) => usage.status !== 'available'),
    tokens,
  }
}
