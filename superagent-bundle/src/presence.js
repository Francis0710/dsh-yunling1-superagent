/**
 * Live presence snapshot for the web rail (§19.8): who is working, on what and
 * for how long. This is deliberately in-memory: it is derived on demand from
 * live sessions, never folded into a projection and never persisted.
 * Restarting the app legitimately clears the rail.
 */

const TAIL_LIMIT = 400
const MAX_TREE_DEPTH = 8

const shortId = id => (typeof id === 'string' && id.length > 8 ? id.slice(-8) : String(id ?? ''))

/** @returns {object | undefined} one Cordis service, read through the inject-safe accessor. */
const service = (ctx, name) => (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function' ? ctx.get(name) : undefined)

function eventsOf(session) {
  try {
    if (typeof session.snapshotEvents !== 'function') return []
    return session.snapshotEvents()
  } catch {
    return []
  }
}

/**
 * Extract the most relevant path a tool call is touching, for the cursor label.
 * Reads both structured arguments and JSON-string arguments.
 * @param {object} data - `tool/call` event data.
 * @returns {string | null} a path-like string, or null.
 */
function extractFilePath(data) {
  if (data === null || typeof data !== 'object') return null
  let args = data.arguments
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args)
    } catch {
      return null
    }
  }
  if (args === null || typeof args !== 'object') return null
  const candidates = [args.path, args.file, args.file_path, args.filePath]
  if (Array.isArray(args.writePaths)) candidates.push(...args.writePaths)
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return null
}

/**
 * Derive the current activity label from the tail of a session event log.
 * @param {readonly object[]} events - session events, oldest first.
 * @returns {{status: string, action: string, timestamp: number}}
 */
function activityOf(events) {
  let action = '待命'
  let status = 'idle'
  let timestamp = 0
  for (let index = events.length - 1, seen = 0; index >= 0 && seen < TAIL_LIMIT; index--, seen++) {
    const event = events[index]
    if (event === null || typeof event !== 'object') continue
    const type = event.type
    if (type === 'turn/start') {
      status = 'thinking'
      action = '思考中'
      timestamp = typeof event.time === 'number' ? event.time : 0
      break
    }
    if (type === 'step/start') {
      status = 'thinking'
      action = '推理中'
      timestamp = typeof event.time === 'number' ? event.time : 0
      break
    }
    if (type === 'tool/call') {
      const name = event.data !== null && typeof event.data === 'object' ? event.data.name : undefined
      const file = extractFilePath(event.data)
      status = 'tool'
      action = typeof name === 'string' ? (file === null ? name : `${name} · ${file}`) : '工具调用'
      timestamp = typeof event.time === 'number' ? event.time : 0
      break
    }
    if (type === 'tool/result') {
      status = 'tool'
      action = '处理结果'
      timestamp = typeof event.time === 'number' ? event.time : 0
      break
    }
    if (type === 'turn/end') {
      status = 'settled'
      action = '已结束'
      timestamp = typeof event.time === 'number' ? event.time : 0
      break
    }
  }
  return { status, action, timestamp }
}

/**
 * Build one snapshot payload from live sessions.
 * @param {{ ctx: object, store: object }} deps
 * @returns {Promise<object>} JSON payload for the presence endpoint.
 */
export async function presenceSnapshot({ ctx, store }) {
  const sessions = service(ctx, 'sessions')
  if (sessions === undefined || typeof sessions.list !== 'function') {
    return { ok: false, error: { code: 'NO_SESSIONS', message: 'the sessions service is unavailable' }, roots: [] }
  }
  const live = sessions.list()
  const byId = new Map()
  for (const session of live) {
    if (session !== null && typeof session === 'object' && typeof session.id === 'string') byId.set(session.id, session)
  }
  const roots = new Map()
  for (const session of live) {
    const header = session.header
    if (header === undefined || header === null || header.origin !== 'subagent') continue
    let rootId = typeof header.parentSession === 'string' ? header.parentSession : null
    let cursor = rootId === null ? undefined : byId.get(rootId)
    let depth = 0
    while (cursor !== undefined && cursor.header !== undefined && cursor.header.origin === 'subagent' && depth < MAX_TREE_DEPTH) {
      rootId = typeof cursor.header.parentSession === 'string' ? cursor.header.parentSession : rootId
      cursor = rootId === null ? undefined : byId.get(rootId)
      depth += 1
    }
    if (rootId === null) continue
    const events = eventsOf(session)
    const activity = activityOf(events)
    const startedAt = typeof header.createdAt === 'number' ? header.createdAt : activity.timestamp
    const firstUserEvent = events.find(event => event !== null && typeof event === 'object' && event.type === 'turn/start')
    const entry = {
      sessionId: session.id,
      name: shortId(session.id),
      label: null,
      taskId: null,
      taskTitle: null,
      status: activity.status,
      action: activity.action,
      startedAt: startedAt === 0 ? (firstUserEvent?.time ?? 0) : startedAt,
      updatedAt: activity.timestamp,
    }
    const bucket = roots.get(rootId) ?? []
    bucket.push(entry)
    roots.set(rootId, bucket)
  }

  const recentByRoot = new Map()

  /* Join each child with the ledger task that owns it (owner === child session id). */
  for (const [rootId, children] of roots) {
    const rootSession = byId.get(rootId) ?? null
    if (rootSession === null || store === undefined) continue
    let ledger = null
    try {
      const view = await store.view(rootSession)
      ledger = view.ledger
    } catch {
      ledger = null
    }
    if (ledger === null) continue
    for (const child of children) {
      const taskId = Object.keys(ledger.tasks).find(id => ledger.tasks[id].owner === child.sessionId)
      if (taskId === undefined) continue
      child.taskId = taskId
      child.taskTitle = ledger.tasks[taskId].title
      const id = ledger.tasks[taskId].id
      if (typeof id === 'string' && id.length > 0) child.name = id
    }
    const recent = []
    for (const id of [...ledger.order].reverse()) {
      const task = ledger.tasks[id]
      if (task === undefined || task.state !== 'completed' || !Array.isArray(task.files) || task.files.length === 0) continue
      recent.push({ taskId: id, title: task.title, files: task.files.slice(0, 6) })
      if (recent.length >= 5) break
    }
    recentByRoot.set(rootId, recent)
  }

  const payload = {
    ok: true,
    time: Date.now(),
    roots: [...roots.entries()].map(([rootSessionId, children]) => ({
      rootSessionId,
      children: children.sort((a, b) => a.startedAt - b.startedAt || a.sessionId.localeCompare(b.sessionId)),
      recent: recentByRoot.get(rootSessionId) ?? [],
    })),
  }
  /* Deterministic color index per session id (client picks the palette). */
  for (const root of payload.roots) {
    for (const child of root.children) {
      let hash = 0
      for (let index = 0; index < child.sessionId.length; index++) {
        hash = (hash * 31 + child.sessionId.charCodeAt(index)) >>> 0
      }
      child.colorIndex = hash % 8
    }
  }
  return payload
}

/**
 * Register the presence endpoint on the shared authenticated connection channel.
 * Exact Fetch routes live below `/api` and are only reachable by the owner Peer,
 * so the browser half can poll them with plain `fetch()` under the app's cookie.
 * @param {{ ctx: object, store: object }} deps
 * @returns {void}
 */
export function installPresenceRoute({ ctx, store }) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], connectionCtx => {
    const connection = service(connectionCtx, 'connection')
    const fetchRoutes = connection === undefined || connection === null ? undefined : connection.fetch
    if (fetchRoutes === undefined || typeof fetchRoutes.register !== 'function') return
    const handler = async request => {
      try {
        const payload = await presenceSnapshot({ ctx, store })
        return Response.json(payload, { headers: { 'cache-control': 'no-store' } })
      } catch (error) {
        return Response.json(
          { ok: false, error: { code: 'PRESENCE_FAILED', message: String(error?.message ?? error) }, roots: [] },
          { status: 500, headers: { 'cache-control': 'no-store' } },
        )
      }
    }
    const dispose = fetchRoutes.register({
      path: '/api/superagent/presence',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: handler,
    })
    if (typeof dispose === 'function') connectionCtx.effect(() => dispose, 'superagent: presence endpoint')
  })
}
