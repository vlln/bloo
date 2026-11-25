import type { TaskSummary } from '@/lib/gateway'
import { summarizeUsage, usageTokenLabels } from './usage-summary'

const outcomeLabels: Record<string, string> = {
  success: '成功', error: '失败', cancelled: '取消', timeout: '超时', interrupted: '中断',
  blocked: '阻塞', 'max-tokens': '达到输出上限', unknown: '未知',
}
const percent = (rate: number | null) => rate === null ? '暂无数据'
  : rate.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 })
const seconds = (ms: number | null) => ms === null ? '暂无数据'
  : `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} 秒`

export function UsageStats({ tasks }: { tasks: TaskSummary[] }) {
  const stats = summarizeUsage(tasks)
  return (
    <div className="divide-y divide-[var(--border-hairline)] text-xs">
      <dl className="px-4 py-3 grid grid-cols-2 gap-3">
        <div><dt className="text-[var(--text-secondary)]">已观测工单</dt><dd className="mt-1 text-[13px] font-medium tabular-nums">{stats.runs.toLocaleString()}</dd></div>
        <div><dt className="text-[var(--text-secondary)]">回合</dt><dd className="mt-1 text-[13px] font-medium tabular-nums">{stats.turns.toLocaleString()}</dd></div>
        <div><dt className="text-[var(--text-secondary)]">成功回合</dt><dd className="mt-1 text-[13px] font-medium tabular-nums">{stats.successes.toLocaleString()}</dd></div>
        <div><dt className="text-[var(--text-secondary)]">回合成功率</dt><dd className="mt-1 text-[13px] font-medium tabular-nums">{percent(stats.successRate)}</dd></div>
      </dl>
      <div className="px-4 py-3 space-y-2">
        <h3 className="font-medium text-[var(--text-primary)]">DSH 已报告的用量</h3>
        {!stats.tokens.length ? <p className="text-[var(--text-secondary)]">暂无 token 数据</p> : (
          <>
            {stats.partial && <p className="text-[var(--text-secondary)]">只有部分用量记录（{stats.accountedRuns}/{stats.runs} 个工单有记录）。</p>}
            <dl className="grid grid-cols-2 gap-3">
              {stats.tokens.map(({ label, total, partial }) => (
                <div key={label}><dt className="text-[var(--text-secondary)]">{label}{partial ? '（部分）' : ''}</dt><dd className="mt-1 font-medium tabular-nums">{total.toLocaleString()}</dd></div>
              ))}
            </dl>
          </>
        )}
      </div>
      <p className="px-4 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">只统计工单中的 Worker；未知结果不计入成功率。不含主助手用量，不估算费用。</p>
      {tasks.some(({ diagnostics }) => diagnostics) && (
        <div className="px-4 py-3 space-y-2">
          <h3 className="font-medium">按工单查看</h3>
          {tasks.map(({ id, title, diagnostics: run }) => run && (
            <details key={id} className="rounded-[10px] border border-[var(--border-hairline)] p-2.5 break-words">
              <summary className="cursor-pointer font-medium">{title || id}</summary>
              <div className="mt-2 space-y-1 text-[var(--text-secondary)]">
                <p>回合成功率：{percent(run.successRate)}
                  {Object.entries(run.counts).map(([outcome, count]) => ` · ${outcomeLabels[outcome] ?? '未知'} ${count}`)}</p>
                <p>平均回合耗时：{seconds(run.meanTurnDurationMs)}</p>
                <p>工单总耗时：{run.taskDurationMs === null ? '未结算' : seconds(run.taskDurationMs)}</p>
                <p>用量：{run.usage.status === 'unavailable' ? '暂无数据' : (run.usage.status === 'partial' ? '部分记录' : '已记录')}
                  {Object.entries(run.usage.tokens ?? {}).map(([key, count]) =>
                    usageTokenLabels[key] ? ` · ${usageTokenLabels[key]} ${count.toLocaleString()}` : '')}</p>
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  )
}
