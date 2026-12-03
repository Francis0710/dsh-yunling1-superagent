/**
 * Durable SuperAgent ledger store.
 *
 * The live ledger is kept per root session in memory; the projection provides
 * a rebuild path from committed session events, and `.superagent/ledger-*.json`
 * keeps cross-session facts (worker claims) alive across a restart.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { emptyLedger } from './ledger.js'

const SNAPSHOT_VERSION = 1

/**
 * @param {object} options
 * @param {object} options.ctx - host plugin context.
 * @param {Promise<{stateOf: Function}>} options.projectionReady - projection handle promise.
 * @returns {object} the store service used by the tools.
 */
export function createStore({ ctx, projectionReady }) {
  /** @type {Map<string, {id: string, ledger: object}>} */
  const cache = new Map()

  const getAgent = id => {
    try {
      const agents = ctx.agents ?? ctx.get?.('agents')
      return typeof agents?.get === 'function' ? agents.get(id) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Resolve the root (top-level) session of the calling session.
   * @param {object} session - the calling agent session.
   * @returns {{rootId: string, rootSession: object, cwd: string}}
   */
  function rootInfo(session) {
    const header = session.header
    let rootId = header.id
    let rootSession = session
    if (header.origin === 'subagent' && typeof header.parentSession === 'string') {
      let parentId = header.parentSession
      for (let hop = 0; hop < 8; hop += 1) {
        const parentAgent = getAgent(parentId)
        const parentHeader = parentAgent?.session?.header
        if (parentHeader === undefined) break
        rootSession = parentAgent.session
        rootId = parentHeader.id
        if (parentHeader.origin !== 'subagent' || typeof parentHeader.parentSession !== 'string') break
        parentId = parentHeader.parentSession
      }
    }
    const cwd = rootSession.header.cwd ?? session.header.cwd ?? process.cwd()
    return { rootId, rootSession, cwd }
  }

  /** @returns {string} the snapshot file path for one root session. */
  function snapshotPath(cwd, rootId) {
    return join(cwd, '.superagent', `ledger-${rootId}.json`)
  }

  /** @returns {object | null} a validated snapshot ledger, when present. */
  function loadSnapshot(path) {
    if (!existsSync(path)) return null
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (parsed === null || typeof parsed !== 'object' || parsed.version !== SNAPSHOT_VERSION) return null
      const ledger = parsed.ledger
      if (ledger === null || typeof ledger !== 'object' || typeof ledger.phase !== 'string') return null
      return {
        ...emptyLedger(),
        ...ledger,
        order: Array.isArray(ledger.order) ? ledger.order.filter(id => typeof id === 'string') : [],
        tasks: ledger.tasks !== null && typeof ledger.tasks === 'object' ? ledger.tasks : {},
        gates: ledger.gates !== null && typeof ledger.gates === 'object' ? ledger.gates : {},
      }
    } catch {
      return null
    }
  }

  /** Persist the ledger atomically; failure is reported but never fatal. */
  function saveSnapshot(path, ledger) {
    try {
      mkdirSync(dirname(path), { recursive: true })
      const body = `${JSON.stringify({ version: SNAPSHOT_VERSION, savedAt: Date.now(), ledger }, null, 0)}\n`
      const temp = `${path}.${process.pid}.tmp`
      writeFileSync(temp, body, 'utf8')
      renameSync(temp, path)
      return { ok: true }
    } catch (error) {
      return { ok: false, code: 'SNAPSHOT_WRITE_FAILED', message: String(error?.message ?? error) }
    }
  }

  /** Rebuild a ledger from the session projection (the durable event fold). */
  async function loadFromProjection(rootSession) {
    try {
      const handle = await projectionReady
      const state = handle.stateOf(rootSession)
      if (state === null || typeof state !== 'object') return null
      if (typeof state.phase !== 'string' || (state.planVersion ?? 0) === 0) return null
      /* A stateVersion bump may leave an older projection shape behind (no task
         specs). Such a session is honestly rebuilt from the snapshot instead of
         rendering half-populated tasks. */
      const tasks = state.tasks !== null && typeof state.tasks === 'object' ? state.tasks : {}
      for (const task of Object.values(tasks)) {
        if (task === null || typeof task !== 'object') return null
        if (typeof task.title !== 'string' || !Array.isArray(task.writePaths)) return null
      }
      return {
        ...emptyLedger(),
        ...state,
        order: Array.isArray(state.order) ? state.order.filter(id => typeof id === 'string') : [],
        tasks,
        gates: state.gates !== null && typeof state.gates === 'object' ? state.gates : {},
        pendingGates: {},
      }
    } catch {
      return null
    }
  }

  /**
   * Load (or reuse) the ledger of the calling session's root.
   * @param {object} session - calling agent session.
   * @returns {Promise<{id: string, cwd: string, path: string, ledger: object}>}
   */
  async function resolve(session) {
    const { rootId, rootSession, cwd } = rootInfo(session)
    const cached = cache.get(rootId)
    if (cached !== undefined) return cached
    const path = snapshotPath(cwd, rootId)
    const ledger = loadSnapshot(path) ?? (await loadFromProjection(rootSession)) ?? emptyLedger()
    const entry = { id: rootId, cwd, path, ledger }
    cache.set(rootId, entry)
    return entry
  }

  /**
   * Apply one pure ledger transition and persist the result.
   * @param {object} session - calling agent session.
   * @param {(ledger: object) => {ledger?: object, result?: object}} mutate - pure transition.
   * @returns {Promise<object>} the mutation result (with `snapshot` status).
   */
  async function applyNow(session, mutate) {
    const entry = await resolve(session)
    const outcome = mutate(entry.ledger)
    if (outcome !== null && typeof outcome === 'object' && outcome.ledger !== undefined && outcome.ledger !== entry.ledger) {
      entry.ledger = outcome.ledger
      const saved = saveSnapshot(entry.path, entry.ledger)
      return { ...outcome.result, snapshot: saved }
    }
    return { ...(outcome?.result ?? {}), snapshot: { ok: true } }
  }

  /* Serialize writes: the background dispatcher and tool calls can apply at
     the same time; a lost update would silently drop a task transition. */
  let chain = Promise.resolve()
  function apply(session, mutate) {
    const run = chain.then(() => applyNow(session, mutate), () => applyNow(session, mutate))
    chain = run.then(() => undefined, () => undefined)
    return run
  }

  /** @returns {Promise<object>} the reconciled read view of the calling session's ledger. */
  async function view(session) {
    const entry = await resolve(session)
    return { ledger: entry.ledger, path: entry.path, isLive: id => getAgent(id) !== undefined }
  }

  return { resolve, apply, view, rootInfo }
}