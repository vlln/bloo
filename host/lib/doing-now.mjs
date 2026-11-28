// What she is doing right now, in one small record the web page turns into the line under her name.
// Fed from the room session's own events, so it says what the record says: a turn in flight, the tool
// call it is waiting on, and otherwise the Workers running for her or the cards waiting on him.
const TASK_STATUS = Object.freeze({
  PENDING: 'pending',
  DISPATCHED: 'dispatched',
  RUNNING: 'running',
  WAITING_INPUT: 'waiting_input',
  DELIVERED: 'delivered',
  DONE: 'done',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
})
const ISSUE_STATUS = Object.freeze({
  OPEN: 'open',
  IN_PROGRESS: 'in_progress',
  BLOCKED: 'blocked',
  IN_REVIEW: 'in_review',
  DONE: 'done',
  CANCELLED: 'cancelled',
})

const WAKE_HEAD = '\u200b\u200b[wg] '
const clip = (value, max = 80) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

// The one argument that names what a call is about. Only these travel to the page: a shell command,
// a message body or a file's content can carry anything, so those tools are named and nothing more.
const SUBJECT = {
  web_search: (a) => a.query,
  web_fetch: (a) => { try { return new URL(a.url).hostname } catch { return '' } },
  read: (a) => base(a.path ?? a.file_path),
  read_image: (a) => base(a.path ?? a.file_path),
  write: (a) => base(a.path ?? a.file_path),
  edit: (a) => base(a.path ?? a.file_path),
  note: (a) => base(a.path) || a.dir,
  skill: (a) => a.id ?? a.name,
  work_start: (a) => a.goal ?? a.title,
  issue_create: (a) => a.title ?? a.goal,
  trigger_register: (a) => a.name ?? a.id,
}
function base(path) {
  return typeof path === 'string' ? path.split(/[\\/]/).filter(Boolean).at(-1) ?? '' : ''
}
function subjectOf(name, raw) {
  const pick = SUBJECT[name]
  if (!pick) return ''
  try {
    const args = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw
    const value = args && typeof args === 'object' ? pick(args) : ''
    return typeof value === 'string' ? clip(value) : ''
  } catch {
    return ''
  }
}

/** Why a turn is running, read from the message that started it. */
export function turnCause(message) {
  const rpcId = String(message?.source?.rpcId ?? '')
  const text = (Array.isArray(message?.content) ? message.content : [])
    .filter((part) => part?.type === 'text').map((part) => part.text).join('\n')
  if (!text.startsWith(WAKE_HEAD)) return { cause: 'talk' }
  const trigger = /^trigger:(.+):\d+$/.exec(rpcId)?.[1]
  if (trigger && !trigger.endsWith(':invalid')) {
    const usage = /按用法「([^」\n]{1,80})」处理/.exec(text)?.[1]
    return { cause: 'trigger', trigger, ...(usage ? { usage } : {}) }
  }
  return { cause: /-wake-\d+$/.test(rpcId) ? 'check' : 'notice' }
}

export function createDoingNow({ room, now = Date.now } = {}) {
  let running = false
  let turn = null
  let pending = null
  const calls = new Map()
  const iso = (at) => new Date(at).toISOString()
  const begin = () => {
    if (!turn) turn = { since: now(), ...pending }
    pending = null
  }
  const end = () => { turn = null; calls.clear() }

  return {
    /** `agent/status` of any session; only the room's counts. */
    status(sessionId, status) {
      if (sessionId !== room) return
      running = status === 'running'
      if (running) begin()
      else end()
    },
    /** `session/event` of any session; only the room's counts. */
    event(sessionId, event) {
      if (sessionId !== room || !event?.type) return
      const data = event.data ?? {}
      if (event.type === 'agent/inbox/spliced' || event.type === 'user/message') {
        const messages = event.type === 'user/message' ? [data] : data.inserted ?? []
        const first = messages.find((message) => message?.source?.kind === 'user')
        if (!first) return
        const cause = turnCause(first)
        // The first message names why the turn runs; what he says outranks whatever woke her.
        const holder = turn ?? (pending ??= {})
        if (!holder.cause || cause.cause === 'talk') Object.assign(holder, { trigger: undefined, usage: undefined }, cause)
      } else if (event.type === 'turn/start') {
        begin()
      } else if (event.type === 'turn/end') {
        end()
      } else if (event.type === 'tool/call' && data.callId) {
        begin()
        const subject = subjectOf(data.name, data.arguments)
        calls.set(data.callId, { tool: String(data.name ?? ''), since: now(), ...(subject ? { subject } : {}) })
      } else if (event.type === 'tool/result') {
        calls.delete(data.message?.toolCallId ?? data.toolCallId ?? data.callId)
      }
    },
    /**
     * @param tasks her task records (plugins/task `list()`), for titles and what waits on him
     * @param works Worker runs (plugins/worker store `list()`), for what is running in the background
     */
    snapshot({ tasks = [], works = [] } = {}) {
      const open = tasks.filter((task) => ![ISSUE_STATUS.DONE, ISSUE_STATUS.CANCELLED].includes(task.status))
      const waiting = open.filter((task) => [ISSUE_STATUS.BLOCKED, ISSUE_STATUS.IN_REVIEW].includes(task.status))
        .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
      // "Background working" strictly tracks Workers that are actually running right now.
      // An active/open Task or Goal with a finished Worker (`running === false`) must never
      // keep the topbar stuck in `working`.
      const sent = [TASK_STATUS.DISPATCHED, TASK_STATUS.RUNNING]
      const isRunningWork = (work) => {
        if (!work?.active) return false
        if (work.running === true) return true
        if (work.running === false) return false
        return sent.includes(work.status)
      }
      const flying = works.filter(isRunningWork)
        .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
      const counts = { activeTasks: flying.length, waitingTasks: waiting.length }
      const titled = (id, fallback) => {
        const task = tasks.find((item) => item.id === id)
        const title = clip(task?.title ?? fallback)
        return title ? { task: { ...(task ? { id: task.id } : {}), title } } : {}
      }
      if (turn || running) {
        const current = turn ?? { since: now() }
        const call = [...calls.values()].at(-1)
        const why = { ...(current.cause ? { cause: current.cause } : {}), ...(current.usage ? { usage: current.usage } : {}),
          ...(current.trigger ? { trigger: current.trigger } : {}) }
        return call
          ? { state: 'tool', since: iso(call.since), ...why, tool: call.tool, ...(call.subject ? { subject: call.subject } : {}), ...counts }
          : { state: 'thinking', since: iso(current.since), ...why, ...counts }
      }
      if (flying.length) {
        const work = flying[0]
        return { state: 'working', since: iso(Date.parse(work.createdAt) || now()), ...titled(work.taskId, work.goal), ...counts }
      }
      if (waiting.length) {
        const task = waiting[0]
        return { state: 'waiting', since: iso(Date.parse(task.updatedAt) || now()), ...titled(task.id), ...counts }
      }
      return { state: 'idle', ...counts }
    },
  }
}
