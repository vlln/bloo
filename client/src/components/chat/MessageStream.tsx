import * as React from 'react'
import { ArrowDown, Check, ChevronRight, Copy, FileText, RefreshCw, X } from 'lucide-react'
import type { OutboundBlock } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { MarkdownText } from '@/components/chat/MarkdownText'
import { MentionKindIcon, type MentionRef } from '@/components/chat/PromptComposer'
import { cn } from '@/lib/utils'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  mentions?: MentionRef[]
  blocks?: OutboundBlock[]
  taskId?: string
  form?: string
  at: string
  pendingCard?: boolean
  resolvedLabel?: string
}

interface MessageStreamProps {
  messages: ChatMessage[]
  connected: boolean
  busy?: boolean
  highlightedCardId: string | null
  onRetryConnect: () => void
  onCardAction: (msg: ChatMessage, actionId: string, label: string, comment?: string) => void
  onMentionClick?: (mention: MentionRef) => void
  onOpenFile?: (pathOrUrl: string) => void
}

export function MessageStream({
  messages,
  connected,
  busy,
  highlightedCardId,
  onRetryConnect,
  onCardAction,
  onMentionClick,
  onOpenFile,
}: MessageStreamProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const [atBottom, setAtBottom] = React.useState(true)
  const [hasNewBelow, setHasNewBelow] = React.useState(false)
  const [lightboxSrc, setLightboxSrc] = React.useState<string | null>(null)
  const [previewFile, setPreviewFile] = React.useState<{ name: string; pathOrUrl: string } | null>(null)
  const [commentCardId, setCommentCardId] = React.useState<string | null>(null)
  const [commentDraft, setCommentDraft] = React.useState('')
  const [copiedMsgId, setCopiedMsgId] = React.useState<string | null>(null)
  const prevLenRef = React.useRef(messages.length)

  const copyMessageText = async (id: string, text: string) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedMsgId(id)
      window.setTimeout(() => setCopiedMsgId((cur) => (cur === id ? null : cur)), 1500)
    } catch {
      // Ignore clipboard permission errors.
    }
  }

  const formatTime = (iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }

  const scrollToBottom = React.useCallback((smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setHasNewBelow(false)
  }, [])

  React.useEffect(() => {
    const grew = messages.length > prevLenRef.current
    prevLenRef.current = messages.length
    if (!grew) return
    if (atBottom) {
      scrollToBottom(true)
    } else {
      setHasNewBelow(true)
    }
  }, [messages.length, atBottom, scrollToBottom])

  React.useEffect(() => {
    if (busy && atBottom) scrollToBottom(true)
  }, [busy, atBottom, scrollToBottom])

  React.useEffect(() => {
    if (!lightboxSrc && !previewFile) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxSrc(null)
        setPreviewFile(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxSrc, previewFile])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distance < 48
    setAtBottom(nearBottom)
    if (nearBottom) setHasNewBelow(false)
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {!connected && (
        <div className="mx-auto mt-3 px-3.5 py-1.5 rounded-full glass-surface flex items-center gap-2.5 text-[12px] text-[var(--status-danger)] animate-fade-up">
          <span>连接已断开</span>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px]" onClick={onRetryConnect}>
            <RefreshCw className="h-3 w-3" />
            重试
          </Button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="scroll-hover flex-1 overflow-y-auto px-5 pt-4 pb-28"
      >
        <div className="mx-auto max-w-[680px] flex flex-col">
          {messages.length === 0 ? (
            <div className="py-24 flex flex-col items-center justify-center text-center select-none animate-fade-up">
              <div className="h-3 w-3 rounded-full bg-[var(--accent-primary)] animate-breathe mb-4 shadow-[0_0_12px_var(--accent-primary)]" />
              <p className="text-[14px] text-[var(--text-primary)] opacity-80">我在，直接说就好。</p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const prev = messages[idx - 1]
              const sameSender = prev && prev.role === msg.role
              const spacingClass = idx === 0 ? '' : sameSender ? 'mt-2' : 'mt-5'

              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className={cn('group flex flex-col items-end animate-fade-up', spacingClass)}>
                    <div
                      className={cn(
                        'max-w-[76%] px-3.5 py-2 rounded-[16px] rounded-br-[6px]',
                        'bg-[var(--bg-user-bubble)] backdrop-blur-md',
                        'border border-[var(--border-subtle)] shadow-[var(--highlight-rim),var(--shadow-control)]',
                        'text-[14px] leading-[1.6] text-[var(--text-primary)] whitespace-pre-wrap break-words',
                      )}
                    >
                      {msg.mentions && msg.mentions.length > 0 && (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {msg.mentions.map((m) => (
                            <button
                              key={`${m.kind}-${m.id}`}
                              type="button"
                              onClick={() => onMentionClick?.(m)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:underline cursor-pointer"
                            >
                              <MentionKindIcon kind={m.kind} className="h-3 w-3 text-current" />
                              {m.label}
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.text}
                    </div>
                    <div className="mt-1 mr-1 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-150 text-[11px] text-[var(--text-secondary)]">
                      {msg.at && <span className="font-mono">{formatTime(msg.at)}</span>}
                      <button
                        type="button"
                        onClick={() => void copyMessageText(msg.id, msg.text)}
                        aria-label="复制"
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer transition-transform active:scale-95"
                      >
                        {copiedMsgId === msg.id ? (
                          <Check className="h-3 w-3 text-[var(--status-success)]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                )
              }

              const actionBlock = msg.blocks?.find((b) => b.type === 'action_group')
              const fileBlocks = msg.blocks?.filter((b) => b.type === 'file') ?? []
              const imageBlocks = msg.blocks?.filter((b) => b.type === 'image') ?? []
              const codeBlocks = msg.blocks?.filter((b) => b.type === 'code') ?? []
              const textBlocks = msg.blocks?.filter((b) => b.type === 'text') ?? []
              const bodyText =
                textBlocks.length > 0 ? textBlocks.map((b) => b.text).filter(Boolean).join('\n\n') : msg.text
              const isAcceptance = Boolean(msg.taskId || msg.form === 'digest')
              const isCommenting = commentCardId === msg.id

              return (
                <div
                  key={msg.id}
                  id={`msg-${msg.id}`}
                  className={cn('group flex flex-col items-start animate-fade-up', spacingClass)}
                >
                  <div
                    className={cn(
                      'max-w-[86%] sm:max-w-[540px] glass-surface rounded-[16px] rounded-bl-[6px] px-4 py-3',
                      'flex flex-col gap-2.5 transition-all duration-[var(--duration-panel)] ease-[var(--ease-panel)]',
                      highlightedCardId === msg.id && 'animate-card-pulse',
                    )}
                  >
                    {bodyText && <MarkdownText text={bodyText} />}

                    {codeBlocks.map((block, bIdx) => (
                      <MarkdownText
                        key={bIdx}
                        text={`\`\`\`${block.language || ''}\n${block.code || ''}\n\`\`\``}
                        className="w-full"
                      />
                    ))}

                    {imageBlocks.map((block, bIdx) => (
                      <figure
                        key={bIdx}
                        className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border-hairline)] max-w-[360px]"
                      >
                        {block.pathOrUrl && (
                          <button
                            type="button"
                            onClick={() => setLightboxSrc(block.pathOrUrl || null)}
                            className="block cursor-zoom-in"
                          >
                            <img
                              src={block.pathOrUrl}
                              alt={block.caption || ''}
                              className="block max-h-[260px] w-auto object-cover transition-transform duration-150 hover:scale-[1.01]"
                            />
                          </button>
                        )}
                        {block.caption && (
                          <figcaption className="px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
                            {block.caption}
                          </figcaption>
                        )}
                      </figure>
                    ))}

                    {fileBlocks.map((block, bIdx) => (
                      <button
                        key={bIdx}
                        type="button"
                        onClick={() => {
                          if (onOpenFile && block.pathOrUrl) {
                            onOpenFile(block.pathOrUrl)
                          } else {
                            setPreviewFile({
                              name: block.name || block.pathOrUrl || 'artifact',
                              pathOrUrl: block.pathOrUrl || '',
                            })
                          }
                        }}
                        className="w-full px-3 py-2 rounded-[10px] bg-[var(--bg-pill)] border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] flex items-center justify-between gap-2 text-[13px] cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                          <span className="font-medium text-[var(--text-primary)] truncate">
                            {block.name || block.pathOrUrl}
                          </span>
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
                      </button>
                    ))}

                    {actionBlock?.actions && actionBlock.actions.length > 0 && (
                      <div className="pt-2 border-t border-[var(--border-hairline)]">
                        {msg.resolvedLabel ? (
                          <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                            <Check className="h-3.5 w-3.5 text-[var(--status-success)] shrink-0" />
                            <span>{msg.resolvedLabel}</span>
                          </div>
                        ) : (
                          <div className="space-y-2.5">
                            {isCommenting && (
                              <input
                                type="text"
                                autoFocus
                                value={commentDraft}
                                placeholder="补充修改意见..."
                                onChange={(e) => setCommentDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && commentDraft.trim()) {
                                    onCardAction(msg, 'request_changes', '提意见', commentDraft.trim())
                                    setCommentCardId(null)
                                    setCommentDraft('')
                                  } else if (e.key === 'Escape') {
                                    setCommentCardId(null)
                                    setCommentDraft('')
                                  }
                                }}
                                className="w-full h-8 px-3 rounded-[9px] text-[12px] outline-none bg-[var(--bg-pill)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:border-[var(--accent-primary)]"
                              />
                            )}
                            <div className="flex items-center justify-end gap-2">
                              {actionBlock.actions.map((act) => {
                                const isFeedbackAction =
                                  isAcceptance && (act.id === 'request_changes' || act.id === 'revise')
                                return (
                                  <Button
                                    key={act.id}
                                    size="sm"
                                    variant={
                                      act.style === 'primary'
                                        ? 'primary'
                                        : act.style === 'danger'
                                          ? 'danger'
                                          : 'secondary'
                                    }
                                    onClick={() => {
                                      if (isFeedbackAction && !isCommenting) {
                                        setCommentCardId(msg.id)
                                        setCommentDraft('')
                                        return
                                      }
                                      onCardAction(msg, act.id, act.label, commentDraft.trim() || undefined)
                                      setCommentCardId(null)
                                      setCommentDraft('')
                                    }}
                                  >
                                    {isFeedbackAction && isCommenting ? '提交' : act.label}
                                  </Button>
                                )
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  {bodyText && (
                    <div className="mt-1 ml-1 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-150 text-[11px] text-[var(--text-secondary)]">
                      {msg.at && <span className="font-mono">{formatTime(msg.at)}</span>}
                      <button
                        type="button"
                        onClick={() => void copyMessageText(msg.id, bodyText)}
                        aria-label="复制"
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer transition-transform active:scale-95"
                      >
                        {copiedMsgId === msg.id ? (
                          <Check className="h-3 w-3 text-[var(--status-success)]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )
            })
          )}

          {busy && (
            <div className="mt-5 max-w-[260px] glass-surface rounded-[16px] rounded-bl-[6px] px-4 py-3 flex flex-col gap-2 animate-fade-up">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-3 w-28" />
            </div>
          )}
        </div>
      </div>

      {hasNewBelow && (
        <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-20 animate-fade-up">
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full px-3 h-7 text-[12px]"
            onClick={() => scrollToBottom(true)}
          >
            <ArrowDown className="h-3 w-3" />
            新回复
          </Button>
        </div>
      )}

      {lightboxSrc && (
        <div
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6 animate-fade-up"
        >
          <button
            type="button"
            aria-label="关闭预览"
            onClick={() => setLightboxSrc(null)}
            className="btn-glass-surface absolute top-4 right-4 h-8 w-8 rounded-full flex items-center justify-center cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
          <img
            src={lightboxSrc}
            alt=""
            onClick={(e) => e.stopPropagation()}
            className="max-h-[86vh] max-w-[90vw] rounded-[var(--radius-card)] shadow-2xl object-contain"
          />
        </div>
      )}

      {previewFile && (
        <div
          onClick={() => setPreviewFile(null)}
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-6 animate-fade-up"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] glass-elevated rounded-[var(--radius-window)] p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {previewFile.name}
                </span>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setPreviewFile(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="px-3 py-2.5 rounded-[var(--radius-control)] bg-[var(--bg-pill)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-secondary)] break-all">
              {previewFile.pathOrUrl || previewFile.name}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
