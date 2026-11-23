export type ConfirmationStatus = 'pending' | 'approving' | 'rejecting' | 'approved' | 'rejected' | 'gone'

export interface ConfirmationState<Card> {
  card: Card
  status: ConfirmationStatus
  /** Last submit error, shown on the card while it is still pending. */
  error?: string
  /** When the user decided or the host stopped listing the card. */
  decidedAt?: string
}

interface FlowMessage<Card> {
  id: string
  at?: string
  confirmation?: ConfirmationState<Card>
}

/** A card the host has already settled, as listed in its confirmation history. */
export interface DecidedCard<Card> {
  card: Card
  status: 'approved' | 'rejected' | 'gone'
  raisedAt?: string
  decidedAt?: string
}

export const confirmationMessageId = (cardId: string) => `confirmation-${cardId}`

export const isOpenConfirmation = (state?: { status: ConfirmationStatus }) =>
  !!state && ['pending', 'approving', 'rejecting'].includes(state.status)

/** Puts a card back where it was raised: before the first message that came after it. */
function insertByTime<Message extends { at?: string }>(messages: Message[], message: Message) {
  const raised = Date.parse(message.at ?? '')
  const index = Number.isNaN(raised) ? -1 : messages.findIndex(({ at }) => Date.parse(at ?? '') > raised)
  if (index < 0) messages.push(message)
  else messages.splice(index, 0, message)
}

/**
 * Folds the host's confirmations into the chat flow: new pending cards are appended where they arrive, and a
 * pending card the host no longer lists takes the final state from the host's history (or is marked gone when
 * the host has none). Decided cards the flow does not show yet, as after a page reload, are restored at the
 * time they were raised with their final state. Returns the same array when nothing changed.
 */
export function mergeConfirmations<Card extends { cardId: string; raisedAt?: string }, Message extends FlowMessage<Card>>(
  messages: Message[],
  cards: Card[],
  create: (card: Card, id: string, at: string) => Message,
  at: string = new Date().toISOString(),
  history: DecidedCard<Card>[] = [],
): Message[] {
  const listed = new Set(cards.map(({ cardId }) => cardId))
  const decided = new Map(history.map((entry) => [entry.card.cardId, entry]))
  const shown = new Set<string>()
  let changed = false
  const next = messages.map((message) => {
    const state = message.confirmation
    if (!state) return message
    shown.add(state.card.cardId)
    const final = decided.get(state.card.cardId)
    // The host's record wins over a local guess; a decision still being submitted is left alone.
    if (final && (state.status === 'pending' || state.status === 'gone') && state.status !== final.status) {
      changed = true
      return { ...message, confirmation: { card: state.card, status: final.status, decidedAt: final.decidedAt ?? at } }
    }
    if (state.status !== 'pending' || listed.has(state.card.cardId)) return message
    changed = true
    return { ...message, confirmation: { card: state.card, status: 'gone' as const, decidedAt: at } }
  })
  for (const { card, status, raisedAt, decidedAt } of history) {
    if (shown.has(card.cardId) || listed.has(card.cardId)) continue
    shown.add(card.cardId)
    changed = true
    const message = create(card, confirmationMessageId(card.cardId), raisedAt ?? card.raisedAt ?? at)
    insertByTime(next, { ...message, confirmation: { card, status, decidedAt: decidedAt ?? at } })
  }
  for (const card of cards) {
    if (shown.has(card.cardId)) continue
    shown.add(card.cardId)
    changed = true
    next.push(create(card, confirmationMessageId(card.cardId), card.raisedAt ?? at))
  }
  return changed ? next : messages
}

/** Applies a status change to one confirmation card in the flow. */
export function setConfirmationStatus<Card extends { cardId: string }, Message extends FlowMessage<Card>>(
  messages: Message[],
  cardId: string,
  change: Omit<ConfirmationState<Card>, 'card'>,
): Message[] {
  return messages.map((message) => message.confirmation?.card.cardId === cardId
    ? { ...message, confirmation: { card: message.confirmation.card, ...change } }
    : message)
}
