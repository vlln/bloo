import * as React from 'react'

/**
 * 乐观切换协议（防开关抖动与闪烁的唯一标准实现）：
 * 1. 点击瞬间立即切本地状态，不触发整组 disabled 变灰或卡片骨架重排；
 * 2. 后台静默同步，成功时静默对齐服务端返回值；
 * 3. 仅在失败时回滚该项到旧值并报告错误。
 */
export function useOptimisticMap<K extends string, V>(
  initial: Record<K, V>,
): {
  values: Record<K, V>
  error: string
  clearError: () => void
  commit: (key: K, nextValue: V, persist: (value: V) => Promise<Record<K, V> | void>) => Promise<void>
} {
  const [values, setValues] = React.useState<Record<K, V>>(initial)
  const [error, setError] = React.useState('')
  const latestRef = React.useRef(values)
  latestRef.current = values

  // 仅当外部初始对象引用变化且当前无待决更新时对齐，避免覆盖正在乐观提交的值。
  const pendingCountRef = React.useRef(0)
  React.useEffect(() => {
    if (pendingCountRef.current === 0) setValues(initial)
  }, [initial])

  const commit = React.useCallback(
    async (key: K, nextValue: V, persist: (value: V) => Promise<Record<K, V> | void>) => {
      const prevValue = latestRef.current[key]
      setError('')
      setValues((prev) => ({ ...prev, [key]: nextValue }))
      pendingCountRef.current += 1
      try {
        const synced = await persist(nextValue)
        if (synced && pendingCountRef.current === 1) {
          setValues(synced)
        }
      } catch (err) {
        setValues((prev) => ({ ...prev, [key]: prevValue }))
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
      }
    },
    [],
  )

  return {
    values,
    error,
    clearError: React.useCallback(() => setError(''), []),
    commit,
  }
}
