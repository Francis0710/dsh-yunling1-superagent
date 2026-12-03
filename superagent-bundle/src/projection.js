/**
 * The `superagent` session projection: a pure, ordered fold from committed
 * session events to the orchestration ledger. The projection state has the same
 * shape as the in-memory ledger, so a restart can rebuild it from the log.
 */

import { appendTask, patchTask, emptyLedger, importGate, importPlan, transitionTask } from './ledger.js'

export const KEY = 'superagent'

/** Bumped from 1 (M1) to 2: the ledger now carries full task records. */
export const STATE_VERSION = 2

const stateSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError('superagent projection state must be an object')
    }
    return value
  },
}

/**
 * Whether one event carries a SuperAgent result meta payload.
 * @param {object} event - committed session event.
 * @returns {object | undefined} the `meta.superagent` payload.
 */
function superagentMeta(event) {
  const data = event.data
  if (data === null || typeof data !== 'object') return undefined
  const meta = data.meta !== undefined ? data.meta : data.message === undefined ? undefined : data.message.meta
  if (meta === null || typeof meta !== 'object') return undefined
  const payload = meta.superagent
  if (payload === null || typeof payload !== 'object') return undefined
  return payload
}

/** @returns {string | null} the tool call id carried by a tool/result event. */
function callIdOf(data) {
  if (data.message !== undefined && data.message.source !== undefined && typeof data.message.source.callId === 'string') {
    return data.message.source.callId
  }
  return typeof data.callId === 'string' ? data.callId : null
}

/** Fold one task meta payload (`task_create` / `task_update`) into the ledger. */
function foldTask(state, taskMeta, time) {
  if (taskMeta.op === 'patch' && typeof taskMeta.id === 'string') {
    const outcome = patchTask(state, {
      taskId: taskMeta.id,
      state: typeof taskMeta.state === 'string' ? taskMeta.state : 'blocked',
      owner: typeof taskMeta.owner === 'string' ? taskMeta.owner : null,
      note: typeof taskMeta.note === 'string' ? taskMeta.note : null,
    }, time)
    return outcome.ok === true ? outcome.ledger : state
  }
  if (taskMeta.op === 'create' && taskMeta.task !== null && typeof taskMeta.task === 'object') {
    const spec = taskMeta.task
    if (typeof spec.id !== 'string' || state.tasks[spec.id] !== undefined) return state
    return appendTask(
      state,
      {
        id: spec.id,
        title: typeof spec.title === 'string' ? spec.title : spec.id,
        role: typeof spec.role === 'string' ? spec.role : 'worker',
        writePaths: Array.isArray(spec.writePaths) ? [...spec.writePaths] : [],
        deps: Array.isArray(spec.deps) ? [...spec.deps] : [],
        acceptance: typeof spec.acceptance === 'string' ? spec.acceptance : '',
        state: 'pending',
        owner: null,
        note: null,
      },
      time,
    )
  }
  if (typeof taskMeta.taskId === 'string' && typeof taskMeta.action === 'string') {
    const outcome = transitionTask(
      state,
      {
        taskId: taskMeta.taskId,
        action: taskMeta.action,
        owner: typeof taskMeta.owner === 'string' ? taskMeta.owner : null,
        note: typeof taskMeta.note === 'string' ? taskMeta.note : null,
      },
      time,
    )
    return outcome.ok === true ? outcome.ledger : state
  }
  return state
}

/**
 * Fold one committed event into the ledger.
 * @param {object} state - previous state.
 * @param {object} event - committed session event.
 * @returns {object} next state (same reference for unrelated events).
 */
function apply(state, event) {
  const data = event.data
  if (data === null || typeof data !== 'object') return state
  const time = typeof event.time === 'number' ? event.time : state.updatedAt

  if (event.type === 'tool/call' && data.name === 'superagent_plan_submit' && typeof data.callId === 'string') {
    return { ...state, pendingGates: { ...state.pendingGates, [data.callId]: time } }
  }
  if (event.type !== 'tool/result') return state

  const payload = superagentMeta(event)
  if (payload === undefined) return state
  const callId = callIdOf(data)
  let next = state
  if (callId !== null && next.pendingGates[callId] !== undefined) {
    const pendingGates = { ...next.pendingGates }
    delete pendingGates[callId]
    next = { ...next, pendingGates }
  }
  next = { ...next, updatedAt: time }

  const plan = payload.plan !== null && typeof payload.plan === 'object' ? payload.plan : null
  const gate = payload.gate !== null && typeof payload.gate === 'object' ? payload.gate : null
  if (plan !== null) next = importPlan(next, plan, gate !== null && gate.outcome === 'approved', time)
  if (gate !== null) next = importGate(next, callId, gate, time)
  if (payload.task !== null && typeof payload.task === 'object') next = foldTask(next, payload.task, time)
  return next
}

/** @returns {object} the ProjectionDefinition registered under {@link KEY}. */
export function createProjection() {
  return {
    key: KEY,
    stateVersion: STATE_VERSION,
    stateSchema,
    init(header, inheritedEventCount) {
      return emptyLedger()
    },
    apply,
  }
}