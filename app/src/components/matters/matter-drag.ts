/**
 * Pure ordering helper for Matter Pointer-Events magnetic drag-and-drop.
 * Computes the new `order` value when inserting an item at `targetIndex` among `siblings`
 * (where `siblings` is already sorted ascending by `order` and excludes the dragged item).
 */
export function computeInsertedOrder(
  siblings: ReadonlyArray<{ order?: number }>,
  targetIndex: number,
): number {
  if (siblings.length === 0) return 10
  const clampedIdx = Math.max(0, Math.min(targetIndex, siblings.length))
  if (clampedIdx === 0) {
    return (siblings[0].order ?? 0) - 10
  }
  if (clampedIdx >= siblings.length) {
    return (siblings[siblings.length - 1].order ?? 0) + 10
  }
  const prev = siblings[clampedIdx - 1].order ?? 0
  const next = siblings[clampedIdx].order ?? prev + 10
  if (prev === next) return prev + 0.001
  return (prev + next) / 2
}
