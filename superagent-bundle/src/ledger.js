/**
 * Pure SuperAgent ledger model: phase machine, task DAG bookkeeping and the
 * transition table for `superagent_task_update`.
 *
 * Every function is pure: it receives a ledger and returns a new one, so the
 * projection, the in-memory store and tests all fold the same rules.
 */

export const LEDGER_VERSION = 1

export const PHASES = ['Draft', 'Planning', 'PlanReady', 'Executing', 'Completed', 'Failed', 'Aborted']

/** Task states that no longer accept transitions. */
const TERMINAL = new Set(['completed', 'failed'])

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/

/** @returns {object} an empty ledger. */
export function emptyLedger() {
  return {
    phase: 'Draft',
    planVersion: 0,
    planHash: null,
    order: [],
    tasks: {},
    gates: {},
    pendingGates: {},
    updatedAt: 0,
  }
}

/**
 * Import the plan part of a `superagent_plan_submit` meta payload.
 * @param {object} ledger - previous ledger.
 * @param {object} plan - `{version, hash, taskIds, tasks?}`.
 * @param {boolean} approved - whether the gate approved this submission.
 * @param {number} now - event time.
 * @returns {object} next ledger.
 */
export function importPlan(ledger, plan, approved, now) {
  const specs = Array.isArray(plan.tasks) ? plan.tasks : []
  const ids = Array.isArray(plan.taskIds)
    ? plan.taskIds.filter(id => typeof id === 'string')
    : specs.map(spec => (typeof spec.id === 'string' ? spec.id : '')).filter(id => id.length > 0)
  const tasks = {}
  const order = []
  for (const id of ids) {
    if (order.includes(id)) continue
    order.push(id)
    const spec = specs.find(entry => entry !== null && typeof entry === 'object' && entry.id === id)
    const previous = ledger.tasks[id]
    const state = previous !== undefined ? previous.state : approved ? 'pending' : 'proposed'
    tasks[id] = {
      id,
      title: spec !== undefined && typeof spec.title === 'string' ? spec.title : previous !== undefined ? previous.title : id,
      role: spec !== undefined && typeof spec.role === 'string' ? spec.role : previous !== undefined ? previous.role : 'worker',
      writePaths: spec !== undefined && Array.isArray(spec.writePaths) ? [...spec.writePaths] : previous !== undefined ? [...previous.writePaths] : [],
      deps: spec !== undefined && Array.isArray(spec.deps) ? [...spec.deps] : previous !== undefined ? [...previous.deps] : [],
      acceptance: spec !== undefined && typeof spec.acceptance === 'string' ? spec.acceptance : previous !== undefined ? previous.acceptance : '',
      state,
      owner: state === 'pending' || state === 'proposed' ? null : previous.owner ?? null,
      note: previous === undefined ? null : previous.note,
    }
  }
  return {
    ...ledger,
    phase: approved ? 'Executing' : 'PlanReady',
    planVersion: typeof plan.version === 'number' ? plan.version : 1,
    planHash: typeof plan.hash === 'string' ? plan.hash : null,
    order,
    tasks,
    updatedAt: now,
  }
}

/**
 * Record one human gate outcome.
 * @param {object} ledger - previous ledger.
 * @param {string|null} callId - the gate call id.
 * @param {object} gate - `{questionId, kind, outcome, code}`.
 * @param {number} now - event time.
 * @returns {object} next ledger.
 */
export function importGate(ledger, callId, gate, now) {
  const outcome = typeof gate.outcome === 'string' ? gate.outcome : 'unknown'
  const id = callId === null ? `gate-${Object.keys(ledger.gates).length}` : callId
  const next = {
    ...ledger,
    gates: {
      ...ledger.gates,
      [id]: {
        questionId: typeof gate.questionId === 'string' ? gate.questionId : null,
        kind: typeof gate.kind === 'string' ? gate.kind : 'plan-review',
        outcome,
        code: typeof gate.code === 'string' ? gate.code : null,
        at: now,
      },
    },
    updatedAt: now,
  }
  if (outcome === 'approved') next.phase = 'Executing'
  else if (outcome === 'denied') next.phase = 'Planning'
  else if (outcome === 'pending' || outcome === 'failed') next.phase = 'PlanReady'
  return next
}

/** @returns {{ok: boolean, code?: string, message?: string, task?: object}} validation result. */
export function validateTaskSpec(ledger, spec) {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, code: 'INVALID_TASK', message: 'task must be an object' }
  }
  const id = spec.id
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return { ok: false, code: 'INVALID_TASK_ID', message: 'task id must match ^[a-z0-9][a-z0-9-]{0,31}$' }
  }
  if (ledger.tasks[id] !== undefined) {
    return { ok: false, code: 'TASK_EXISTS', message: `task ${id} already exists` }
  }
  const title = typeof spec.title === 'string' ? spec.title.trim() : ''
  if (title.length === 0) return { ok: false, code: 'INVALID_TITLE', message: 'task title is required' }
  const role = spec.role ?? 'worker'
  if (!['worker', 'integrator', 'reviewer'].includes(role)) {
    return { ok: false, code: 'INVALID_ROLE', message: 'role must be worker | integrator | reviewer' }
  }
  const writePaths = Array.isArray(spec.writePaths) ? spec.writePaths.filter(path => typeof path === 'string' && path.length > 0) : []
  if (role === 'worker' && writePaths.length === 0) {
    return { ok: false, code: 'INVALID_WRITE_SCOPE', message: 'worker tasks must declare writePaths' }
  }
  if (role === 'reviewer' && writePaths.length > 0) {
    return { ok: false, code: 'INVALID_WRITE_SCOPE', message: 'reviewer tasks must not declare writePaths' }
  }
  const deps = Array.isArray(spec.deps) ? spec.deps.filter(dep => typeof dep === 'string') : []
  for (const dep of deps) {
    if (dep === id) return { ok: false, code: 'CYCLIC_DEPENDENCY', message: 'a task cannot depend on itself' }
    if (ledger.tasks[dep] === undefined) {
      return { ok: false, code: 'UNKNOWN_DEPENDENCY', message: `dependency ${dep} does not exist` }
    }
  }
  return {
    ok: true,
    task: {
      id,
      title,
      role,
      writePaths,
      deps,
      acceptance: typeof spec.acceptance === 'string' ? spec.acceptance : '',
      state: 'pending',
      owner: null,
      note: null,
      files: [],
    },
  }
}

/**
 * Append one task to the ledger.
 * @param {object} ledger - previous ledger.
 * @param {object} spec - validated task spec.
 * @param {number} now - event time.
 * @returns {object} next ledger.
 */
export function appendTask(ledger, spec, now) {
  const phase = ledger.phase === 'Draft' ? 'PlanReady' : ledger.phase
  return {
    ...ledger,
    phase,
    order: [...ledger.order, spec.id],
    tasks: { ...ledger.tasks, [spec.id]: { ...spec, state: phase === 'Executing' ? 'pending' : spec.state } },
    updatedAt: now,
  }
}

/**
 * Apply one `superagent_task_update` transition.
 * @param {object} ledger - previous ledger.
 * @param {{taskId: string, action: string, owner?: string|null, note?: string|null}} input - update request.
 * @param {number} now - event time.
 * @returns {{ok: boolean, code?: string, message?: string, ledger?: object, task?: object}}
 */
export function transitionTask(ledger, input, now) {
  const task = ledger.tasks[input.taskId]
  if (task === undefined) {
    return { ok: false, code: 'TASK_NOT_FOUND', message: `task ${input.taskId} does not exist` }
  }
  const action = input.action
  const note = typeof input.note === 'string' && input.note.length > 0 ? input.note : null
  const owner = typeof input.owner === 'string' && input.owner.length > 0 ? input.owner : null

  if (TERMINAL.has(task.state)) {
    return { ok: false, code: 'TASK_TERMINAL', message: `task ${task.id} is ${task.state}` }
  }

  let next
  if (action === 'claim') {
    if (task.state !== 'pending' && task.state !== 'proposed') {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: `cannot claim a ${task.state} task` }
    }
    if (ledger.phase !== 'Executing') {
      return { ok: false, code: 'PHASE_LOCKED', message: `cannot claim while phase is ${ledger.phase}` }
    }
    const pending = task.deps.filter(dep => (ledger.tasks[dep]?.state ?? 'missing') !== 'completed')
    if (pending.length > 0) {
      return { ok: false, code: 'DEPENDENCIES_PENDING', message: `waiting for ${pending.join(', ')}` }
    }
    next = { ...task, state: 'in_progress', owner: owner ?? task.owner, note }
  } else if (action === 'complete') {
    if (task.state !== 'in_progress') {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: `cannot complete a ${task.state} task` }
    }
    if (task.owner !== null && owner !== null && task.owner !== owner) {
      return { ok: false, code: 'OWNER_MISMATCH', message: `task ${task.id} is owned by ${task.owner}` }
    }
    next = { ...task, state: 'completed', note }
  } else if (action === 'block') {
    if (task.state === 'completed') {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: 'completed task cannot be blocked' }
    }
    next = { ...task, state: 'blocked', note: note ?? 'blocked' }
  } else if (action === 'unblock') {
    if (task.state !== 'blocked') {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: `cannot unblock a ${task.state} task` }
    }
    next = { ...task, state: 'pending', owner: null, note }
  } else if (action === 'release') {
    if (task.state !== 'in_progress') {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: `cannot release a ${task.state} task` }
    }
    next = { ...task, state: 'pending', owner: null, note }
  } else if (action === 'fail') {
    if (task.state === 'completed') {
      return { ok: false, code: 'ILLEGAL_TRANSITION', message: 'completed task cannot fail' }
    }
    next = { ...task, state: 'failed', note }
  } else {
    return { ok: false, code: 'UNKNOWN_ACTION', message: `unknown action ${String(action)}` }
  }

  const tasks = { ...ledger.tasks, [task.id]: next }
  const allCompleted = ledger.order.length > 0 && ledger.order.every(id => tasks[id]?.state === 'completed')
  return {
    ok: true,
    ledger: {
      ...ledger,
      tasks,
      phase: allCompleted ? 'Completed' : ledger.phase,
      updatedAt: now,
    },
    task: next,
  }
}

/**
 * Apply a worker's terminal outcome to one task (dispatch result).
 * @param {object} ledger - previous ledger.
 * @param {{taskId: string, state: string, owner: string|null, note: string|null}} patch - terminal patch.
 * @param {number} now - event time.
 * @returns {{ok: boolean, code?: string, message?: string, ledger?: object, task?: object}}
 */
export function patchTask(ledger, patch, now) {
  const task = ledger.tasks[patch.taskId]
  if (task === undefined) {
    return { ok: false, code: 'TASK_NOT_FOUND', message: `task ${patch.taskId} does not exist` }
  }
  const next = {
    ...task,
    state: patch.state,
    owner: patch.owner ?? task.owner,
    note: patch.note ?? task.note,
    files: Array.isArray(patch.files) ? patch.files : Array.isArray(task.files) ? [...task.files] : [],
  }
  const tasks = { ...ledger.tasks, [task.id]: next }
  const allCompleted = ledger.order.length > 0 && ledger.order.every(id => tasks[id]?.state === 'completed')
  return {
    ok: true,
    ledger: {
      ...ledger,
      tasks,
      phase: allCompleted ? 'Completed' : ledger.phase,
      updatedAt: now,
    },
    task: next,
  }
}

/**
 * Produce the read view of a ledger, reconciling in-progress tasks whose owner
 * session is no longer live (interrupted work) into `blocked` without mutating.
 * @param {object} ledger - current ledger.
 * @param {(sessionId: string) => boolean} isLive - whether a session id still has a live agent.
 * @returns {object} view consumed by tools.
 */
export function viewLedger(ledger, isLive) {
  const tasks = ledger.order.map(id => {
    const task = ledger.tasks[id]
    if (task === undefined) return { id, state: 'unknown', interrupted: false }
    const interrupted = task.state === 'in_progress' && task.owner !== null && !isLive(task.owner)
    return {
      id: task.id,
      title: task.title,
      role: task.role,
      state: interrupted ? 'blocked' : task.state,
      owner: task.owner,
      deps: [...task.deps],
      writePaths: [...task.writePaths],
      acceptance: task.acceptance ?? '',
      note: task.note ?? null,
      files: Array.isArray(task.files) ? [...task.files] : [],
      interrupted,
    }
  })
  const blocked = tasks.filter(task => task.state === 'blocked' || task.state === 'failed').length
  return {
    phase: ledger.phase,
    planVersion: ledger.planVersion,
    planHash: ledger.planHash,
    tasks,
    blocked,
    gates: Object.entries(ledger.gates).map(([callId, gate]) => ({
      callId,
      questionId: gate.questionId,
      kind: gate.kind,
      outcome: gate.outcome,
      code: gate.code,
    })),
  }
}