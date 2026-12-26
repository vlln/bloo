import * as React from 'react'
import {
  activeAuthToken,
  connectGatewayStream,
  detectClientChannelId,
  fetchGatewayHistory,
  focusMainWindow,
  hasRelaySession,
  initGatewayDiscovery,
  isTauriRuntime,
  type ConfirmationCard,
  type PresenceState,
  type RichCardRecord,
} from '@/shared/api'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import type { LiveNotificationEvent } from '@/lib/notifications'
import type { ChatMessage } from '@/components/chat/message-model'
import type { PrimaryView } from '@/components/nav/PrimaryNav'
import { setConfirmationStatus } from '@/components/work/confirmation-flow'
import {
  historyItemToMessage,
  isConversationInbound,
  isConversationOutbound,
  mergeTimelineTail,
  outboundToChatMessage,
} from '@/lib/timeline'
import { applyTurnFact, isHeadFact, settlesPending, type PendingMark, type TurnProblems } from '@/lib/turn-facts'

function confirmationMessage(card: ConfirmationCard, id: string, at: string): ChatMessage {
  return { id, role: 'assistant', text: '', at, confirmation: { card, status: 'pending' } }
}

export interface UseGatewayStreamParams {
  booted: boolean
  reconnectTick: number
  historyCursorRef: React.MutableRefObject<string | null>
  seenIdsRef: React.MutableRefObject<Set<string>>
  lastSeqRef: React.MutableRefObject<number>
  lastHeadFactRef: React.MutableRefObject<PendingMark | null>
  primaryViewRef: React.MutableRefObject<PrimaryView>
  chatAtBottomRef: React.MutableRefObject<boolean>
  setHistoryHasMore: React.Dispatch<React.SetStateAction<boolean>>
  setConnected: React.Dispatch<React.SetStateAction<boolean>>
  setPendingReply: React.Dispatch<React.SetStateAction<PendingMark | null>>
  setHeadTurnActive: React.Dispatch<React.SetStateAction<boolean>>
  setPresence: React.Dispatch<React.SetStateAction<PresenceState>>
  setDnd: React.Dispatch<React.SetStateAction<boolean>>
  setTurnProblems: React.Dispatch<React.SetStateAction<TurnProblems>>
  setReactions: React.Dispatch<React.SetStateAction<Record<string, { target: string; emoji: string; actor?: string }>>>
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>
  setFirstUnreadId: React.Dispatch<React.SetStateAction<string | null>>
  setUnreadCount: React.Dispatch<React.SetStateAction<number>>
  setPrimaryView: React.Dispatch<React.SetStateAction<PrimaryView>>
  bumpDataSync: () => void
  onNotify?: (event: LiveNotificationEvent) => void
  onAuthMissing?: () => void
}

export function useGatewayStream({
  booted,
  reconnectTick,
  historyCursorRef,
  seenIdsRef,
  lastSeqRef,
  lastHeadFactRef,
  primaryViewRef,
  chatAtBottomRef,
  setHistoryHasMore,
  setConnected,
  setPendingReply,
  setHeadTurnActive,
  setPresence,
  setDnd,
  setTurnProblems,
  setReactions,
  setMessages,
  setFirstUnreadId,
  setUnreadCount,
  setPrimaryView,
  bumpDataSync,
  onNotify,
  onAuthMissing,
}: UseGatewayStreamParams) {
  const onNotifyRef = React.useRef(onNotify)
  onNotifyRef.current = onNotify
  const onAuthMissingRef = React.useRef(onAuthMissing)
  onAuthMissingRef.current = onAuthMissing
  React.useEffect(() => {
    if (!booted) return
    let cancelled = false
    let closeStream: (() => void) | undefined
    const hydrateHistory = async () => {
      try {
        const history = await fetchGatewayHistory()
        if (cancelled) return false
        historyCursorRef.current = history.nextCursor ?? null
        setHistoryHasMore(Boolean(history.hasMore))
        if (typeof history.outboxSeq === 'number') {
          lastSeqRef.current = Math.max(lastSeqRef.current, history.outboxSeq)
        }
        const hydrated = (history.items || []).map(historyItemToMessage)
        for (const m of hydrated) seenIdsRef.current.add(m.id)
        if (hydrated.length > 0) {
          setMessages((prev) => mergeTimelineTail(prev, hydrated))
          return true
        }
        return false
      } catch {
        return false
      }
    }

    // Words on another channel are not live bubbles: their place on the timeline (a fold)
    // comes from the host projection, fetched shortly after the channel activity and
    // again when the HEAD turn that produced it ends.
    let tailTimer: number | undefined
    let channelActivity = false
    const refreshTimelineTail = () => {
      window.clearTimeout(tailTimer)
      tailTimer = window.setTimeout(async () => {
        try {
          const page = await fetchGatewayHistory()
          if (cancelled) return
          const items = (page.items || []).map(historyItemToMessage)
          for (const m of items) seenIdsRef.current.add(m.id)
          setMessages((prev) => mergeTimelineTail(prev, items))
        } catch {
          // The next channel event or turn end fetches again.
        }
      }, 400)
    }
    const noteChannelActivity = () => {
      channelActivity = true
      refreshTimelineTail()
    }

    void initGatewayDiscovery()
      .then(async () => {
        if (cancelled) return
        if (!isTauriRuntime() && detectClientChannelId() === 'mobile' && !activeAuthToken() && !hasRelaySession()) {
          onAuthMissingRef.current?.()
          return
        }
        const loaded = await hydrateHistory()
        if (cancelled) return
        closeStream = connectGatewayStream({
          afterSeq: lastSeqRef.current,
          onReady: (data) => {
            setConnected(true)
            // A (re)connected stream may have missed facts: trust presence until new ones arrive.
            setPendingReply(null)
            setHeadTurnActive(false)
            if (data.presence) {
              setPresence(data.presence)
              if (typeof data.presence.dnd === 'boolean') setDnd(data.presence.dnd)
            }
            if (!loaded && seenIdsRef.current.size === 0) {
              void hydrateHistory().then((ok) => {
                if (!ok && !cancelled) {
                  window.setTimeout(() => {
                    if (!cancelled && seenIdsRef.current.size === 0) void hydrateHistory()
                  }, 1500)
                }
              })
            }
          },
          onPresence: (next) => {
            setPresence((prev) => {
              if ((prev.busy || prev.running) && !next.busy && !next.running) bumpDataSync()
              return next
            })
            if (typeof next.dnd === 'boolean') setDnd(next.dnd)
          },
          onTurnFact: (fact) => {
            if (isHeadFact(fact) && typeof fact.seq === 'number') {
              lastHeadFactRef.current = { seq: fact.seq, epoch: fact.epoch }
              setPendingReply((mark) => (mark && settlesPending(fact, mark) ? null : mark))
            }
            if (fact.source === 'turn') setHeadTurnActive(fact.kind === 'started')
            if (fact.source === 'turn' && fact.kind !== 'started' && channelActivity) {
              channelActivity = false
              refreshTimelineTail()
            }
            setTurnProblems((prev) => applyTurnFact(prev, fact))
          },
          onTurnFactsReset: () => {
            lastHeadFactRef.current = null
            setPendingReply(null)
            setHeadTurnActive(false)
          },
          onReaction: (reaction) => {
            setReactions((prev) => {
              const next = { ...prev }
              const key = `${reaction.target}|${reaction.emoji}|${reaction.actor ?? 'user'}`
              if (reaction.action === 'added') next[key] = { target: reaction.target, emoji: reaction.emoji, actor: reaction.actor ?? 'user' }
              else delete next[key]
              return next
            })
          },
          onInbound: (record) => {
            if (record?.kind === 'inbound' && !isConversationInbound(record)) {
              noteChannelActivity()
              return
            }
            if (!record?.id || seenIdsRef.current.has(record.id)) return
            seenIdsRef.current.add(record.id)
            if ((record as { kind?: string }).kind === 'system') {
              setMessages((prev) => [...prev, { id: record.id, role: 'system', text: record.text, at: record.at }])
              return
            }
            setMessages((prev) => {
              if (prev.some((m) => m.id === record.id)) return prev
              const nowMs = Date.now()
              const pendingIdx = prev.findIndex((m) => {
                if (m.role !== 'user' || !(m.id.startsWith('user-') || m.id.startsWith('local-'))) return false
                const age = nowMs - Date.parse(m.at)
                if (!Number.isFinite(age) || age > 15_000) return false
                return m.text.trim() === record.text.trim()
              })
              if (pendingIdx >= 0) {
                return prev.map((m, idx) => (idx === pendingIdx ? { ...m, id: record.id, sendState: undefined } : m))
              }
              return [
                ...prev,
                { id: record.id, role: 'user', text: record.text, at: record.at, replyTo: record.replyTo },
              ]
            })
          },
          onOutbound: (record) => {
            if (typeof record.seq === 'number') {
              lastSeqRef.current = Math.max(lastSeqRef.current, record.seq)
            }
            if (!isConversationOutbound(record)) {
              noteChannelActivity()
              return
            }
            const msgId = record.id || `out-${record.seq}`
            if (seenIdsRef.current.has(msgId)) return
            seenIdsRef.current.add(msgId)
            const msg = outboundToChatMessage(record)
            setMessages((prev) => {
              const cardId = msg.card?.card_id
              if (cardId) {
                const existingIdx = prev.findIndex((m) => m.id === cardId || m.card?.card_id === cardId)
                if (existingIdx >= 0) {
                  return prev.map((m, idx) => (idx === existingIdx ? { ...m, card: msg.card, text: msg.text || m.text } : m))
                }
              }
              return [...prev, msg]
            })
            bumpDataSync()
            const away = primaryViewRef.current !== 'chat' || document.hidden || !document.hasFocus() || !chatAtBottomRef.current
            if (away) {
              setFirstUnreadId((cur) => cur ?? msgId)
              setUnreadCount((n) => n + 1)
            }
            if (msg.role === 'assistant') {
              const snippet = (msg.card?.title || msg.text || '').trim()
              if (snippet) {
                onNotifyRef.current?.({
                  level: 'L2',
                  body: snippet,
                  channel: record.channelId,
                  dedupeKey: 'chat:assistant',
                })
              }
            }
          },
          onCardUpsert: (card: RichCardRecord) => {
            if (!card?.card_id) return
            seenIdsRef.current.add(card.card_id)
            setMessages((prev) => {
              const idx = prev.findIndex((m) => m.id === card.card_id || m.card?.card_id === card.card_id)
              if (idx >= 0) {
                return prev.map((m, i) => (i === idx ? { ...m, card, text: card.summary || m.text } : m))
              }
              return [
                ...prev,
                {
                  id: card.card_id,
                  role: 'assistant',
                  text: card.summary || card.title,
                  at: card.created_at || new Date().toISOString(),
                  card,
                },
              ]
            })
            bumpDataSync()
          },
          onSurfaceFocus: (focus) => {
            if (focus.target === 'main') {
              void focusMainWindow()
              setPrimaryView('chat')
            }
          },
          onApprovalRequest: (req) => {
            if (!req?.id) return
            const msgId = `appr-${req.id}`
            if (seenIdsRef.current.has(msgId)) return
            seenIdsRef.current.add(msgId)
            const at = req.createdAt || new Date().toISOString()
            const summaryText = (req.summary || req.reason || '').trim()
            const card: ConfirmationCard = {
              cardId: `approval:${req.id}`,
              tool: req.tool || 'approval',
              ...(summaryText ? { summary: { key: 'confirmation.execute', text: summaryText } } : {}),
              detail: summaryText || chatMessages[chatLocale()].approvalDetail,
              raisedAt: at,
            }
            setMessages((prev) => [...prev, confirmationMessage(card, msgId, at)])
            onNotifyRef.current?.({
              level: 'L3',
              body: card.detail,
              dedupeKey: `approval:${req.id}`,
            })
          },
          onApprovalResolved: (res) => {
            if (!res?.id) return
            const approved = res.decision === 'allowed-once' || res.decision === 'approved'
            setMessages((prev) => setConfirmationStatus(prev, `approval:${res.id}`, {
              status: approved ? 'approved' : 'rejected',
              decidedAt: new Date().toISOString(),
            }))
          },
          onError: () => {
            setConnected(false)
          },
        })
      })
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void hydrateHistory()
        bumpDataSync()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      cancelled = true
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      window.clearTimeout(tailTimer)
      closeStream?.()
    }
  }, [booted, reconnectTick])
}
