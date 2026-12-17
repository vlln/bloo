// HTTP routes for Rich Cards (`/whale/cards`, `/whale/card-action`).

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
  return true
}

export async function handleCardsHttp(req, res, url, {
  cardStore,
  readBody,
  ctx,
  getTargetSession,
  injectInternalEvent,
  debugBus,
}) {
  if (url.pathname === '/whale/cards') {
    if (req.method === 'GET') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 200)))
      return sendJson(res, 200, { ok: true, cards: cardStore.list(limit) })
    }
    if (req.method === 'POST') {
      let body = {}
      try { body = await readBody(req, 512 * 1024) } catch { body = {} }
      try {
        if (body?.op === 'update' && body?.card_id) {
          const updated = cardStore.update(String(body.card_id), body.patch ?? body)
          if (!updated) return sendJson(res, 404, { ok: false, error: `card_not_found: ${body.card_id}` })
          return sendJson(res, 200, { ok: true, card: updated })
        }
        const created = cardStore.upsert(body?.card ?? body)
        return sendJson(res, 200, { ok: true, card: created })
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String(err?.message ?? err) })
      }
    }
  }

  if (req.method === 'POST' && url.pathname === '/whale/card-action') {
    let body = {}
    try { body = await readBody(req, 128 * 1024) } catch { body = {} }
    const cardId = String(body?.card_id ?? body?.cardId ?? '').trim()
    if (!cardId) return sendJson(res, 400, { ok: false, error: 'missing card_id' })

    const resolved = cardStore.resolve(cardId, {
      actionId: body?.action_id ?? body?.actionId,
      label: body?.label,
      values: body?.values,
      summary: body?.summary,
    })
    if (!resolved.ok) {
      return sendJson(res, resolved.alreadySettled ? 409 : 404, resolved)
    }
    const card = resolved.card
    ctx?.emit?.('card/action', { card, actionId: body?.action_id ?? body?.actionId, values: body?.values })
    const payload = {
      id: card.card_id,
      title: card.title,
      action: card.resolved_summary || body?.action_id || body?.actionId || 'submitted',
      ...(body?.values && typeof body.values === 'object' && Object.keys(body.values).length > 0 ? { values: body.values } : {}),
    }
    const targetSession = getTargetSession?.()
    if (targetSession) void injectInternalEvent?.(targetSession, JSON.stringify(payload), 'card_action')
    debugBus?.push?.({
      source: 'client',
      domain: 'gateway',
      event: 'card:action',
      summary: `${card.title} -> ${card.resolved_summary || card.status}`,
      data: { cardId: card.card_id, actionId: body?.action_id ?? body?.actionId, values: body?.values },
    })
    return sendJson(res, 200, { ok: true, card })
  }

  return false
}
