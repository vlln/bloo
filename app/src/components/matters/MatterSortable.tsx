import type { ReactNode } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Matter } from '@/lib/matters-api'
import { cn } from '@/lib/utils'

export interface MatterDragData {
  type: 'matter'
  matter: Matter
  containerId: string
  projectId?: string | null
  folded?: boolean
}

export interface ContainerDragData {
  type: 'container'
  containerId: string
  projectId?: string | null
  folded?: boolean
}

export interface ActionDragData {
  type: 'action'
  action: 'someday' | 'canceled'
}

export function DroppableMatterContainer({
  containerId,
  projectId,
  folded = false,
  items,
  as = 'div',
  className,
  children,
}: {
  containerId: string
  projectId?: string | null
  folded?: boolean
  items?: string[]
  as?: 'div' | 'section'
  className?: string
  children: ReactNode
}) {
  const { setNodeRef } = useDroppable({
    id: `container:${containerId}`,
    data: {
      type: 'container',
      containerId,
      projectId,
      folded,
    } satisfies ContainerDragData,
  })
  const Tag = as
  const content = items ? (
    <SortableContext items={items} strategy={verticalListSortingStrategy}>
      {children}
    </SortableContext>
  ) : (
    children
  )
  return (
    <Tag ref={setNodeRef} className={className}>
      {content}
    </Tag>
  )
}

export function SortableMatterItem({
  matter,
  containerId,
  projectId,
  folded = false,
  disabled = false,
  children,
}: {
  matter: Matter
  containerId: string
  projectId?: string | null
  folded?: boolean
  disabled?: boolean
  children: (props: {
    setNodeRef: (node: HTMLElement | null) => void
    dragProps: Record<string, unknown>
    style: React.CSSProperties
    isDragging: boolean
  }) => ReactNode
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: matter.id,
    disabled,
    data: {
      type: 'matter',
      matter,
      containerId,
      projectId,
      folded,
    } satisfies MatterDragData,
  })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  return (
    <>
      {children({
        setNodeRef,
        dragProps: disabled ? {} : { ...attributes, ...listeners },
        style,
        isDragging,
      })}
    </>
  )
}

export function DroppableActionSlot({
  action,
  className,
  activeClassName,
  children,
}: {
  action: 'someday' | 'canceled'
  className?: string
  activeClassName?: string
  children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `action:${action}`,
    data: {
      type: 'action',
      action,
    } satisfies ActionDragData,
  })
  return (
    <div ref={setNodeRef} className={cn(className, isOver && activeClassName)}>
      {children}
    </div>
  )
}
