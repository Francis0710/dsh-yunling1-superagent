import { createHash } from 'node:crypto'

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const ROLES = new Set(['worker', 'integrator', 'reviewer'])
const MAX_TASKS = 24
const MAX_SUMMARY = 400
const MAX_DETAIL = 20000
const MAX_TITLE = 120
const MAX_PATH = 200

function fail(code, message) {
  return { ok: false, code, message }
}

/**
 * Validate one plan_submit argument object and derive its version-1 identity.
 * Pure: no I/O, no knowledge of sessions or gates.
 * @param {unknown} raw - model arguments.
 * @returns {{ok: true, plan: object} | {ok: false, code: string, message: string}}
 */
export function validatePlan(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail('BAD_ARGUMENTS', 'arguments must be an object')
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
  if (summary.length === 0) return fail('BAD_SUMMARY', 'summary must be a non-empty string')
  if (summary.length > MAX_SUMMARY) return fail('BAD_SUMMARY', `summary must be at most ${MAX_SUMMARY} characters`)
  if (raw.detail !== undefined && (typeof raw.detail !== 'string' || raw.detail.length > MAX_DETAIL)) {
    return fail('BAD_DETAIL', `detail must be a string of at most ${MAX_DETAIL} characters`)
  }
  const rawTasks = raw.tasks
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) return fail('BAD_TASKS', 'tasks must be a non-empty array')
  if (rawTasks.length > MAX_TASKS) return fail('BAD_TASKS', `tasks must contain at most ${MAX_TASKS} entries`)
  const tasks = []
  const byId = new Map()
  for (const item of rawTasks) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return fail('BAD_TASK', 'each task must be an object')
    const id = typeof item.id === 'string' ? item.id : ''
    if (!ID_RE.test(id)) return fail('BAD_TASK_ID', `task id ${JSON.stringify(id)} must match ${ID_RE}`)
    if (byId.has(id)) return fail('DUPLICATE_TASK_ID', `duplicate task id ${JSON.stringify(id)}`)
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (title.length === 0 || title.length > MAX_TITLE) return fail('BAD_TASK_TITLE', `task ${JSON.stringify(id)} title must be 1..${MAX_TITLE} characters`)
    if (!ROLES.has(item.role)) return fail('BAD_TASK_ROLE', `task ${JSON.stringify(id)} role must be one of ${[...ROLES].join(', ')}`)
    if (!Array.isArray(item.writePaths)) return fail('BAD_TASK_PATHS', `task ${JSON.stringify(id)} writePaths must be an array`)
    const writePaths = []
    for (const candidate of item.writePaths) {
      if (typeof candidate !== 'string') return fail('BAD_TASK_PATHS', `task ${JSON.stringify(id)} has a non-string write path`)
      const path = candidate.trim()
      if (path.length === 0 || path.length > MAX_PATH) return fail('BAD_TASK_PATHS', `task ${JSON.stringify(id)} has an invalid write path`)
      writePaths.push(path)
    }
    if (item.role === 'reviewer' && writePaths.length > 0) return fail('BAD_TASK_PATHS', `reviewer task ${JSON.stringify(id)} must not declare write paths`)
    if (item.role === 'worker' && writePaths.length === 0) return fail('BAD_TASK_PATHS', `worker task ${JSON.stringify(id)} must declare at least one write path`)
    const rawDeps = item.deps === undefined ? [] : item.deps
    if (!Array.isArray(rawDeps)) return fail('BAD_TASK_DEPS', `task ${JSON.stringify(id)} deps must be an array`)
    const deps = []
    for (const dep of rawDeps) {
      if (typeof dep !== 'string' || !ID_RE.test(dep)) return fail('BAD_TASK_DEPS', `task ${JSON.stringify(id)} has an invalid dependency id`)
      deps.push(dep)
    }
    const task = {
      id,
      title,
      role: item.role,
      writePaths,
      deps,
      acceptance: typeof item.acceptance === 'string' ? item.acceptance.slice(0, 500) : '',
    }
    tasks.push(task)
    byId.set(id, task)
  }
  for (const task of tasks) {
    for (const dep of task.deps) {
      if (dep === task.id) return fail('CYCLIC_DEPENDENCY', `task ${JSON.stringify(task.id)} depends on itself`)
      if (!byId.has(dep)) return fail('UNKNOWN_DEPENDENCY', `task ${JSON.stringify(task.id)} depends on unknown task ${JSON.stringify(dep)}`)
    }
  }
  const visiting = new Set()
  const settled = new Set()
  const visit = (id) => {
    if (settled.has(id)) return true
    if (visiting.has(id)) return false
    visiting.add(id)
    for (const dep of byId.get(id).deps) {
      if (!visit(dep)) return false
    }
    visiting.delete(id)
    settled.add(id)
    return true
  }
  for (const task of tasks) {
    if (!visit(task.id)) return fail('CYCLIC_DEPENDENCY', 'task dependencies must be acyclic')
  }
  const integrators = tasks.filter(task => task.role === 'integrator')
  if (integrators.length > 1) return fail('TOO_MANY_INTEGRATORS', 'at most one integrator task is allowed')
  const canonical = JSON.stringify({ summary, detail: raw.detail ?? '', tasks })
  const hash = createHash('sha256').update(canonical, 'utf8').digest('hex')
  return { ok: true, plan: { version: 1, hash, taskIds: tasks.map(task => task.id), tasks, summary } }
}

/**
 * Render the model-facing plan-review card detail from a validated plan.
 * @param {object} plan - validated plan.
 * @returns {string} human-readable detail text.
 */
export function buildGateDetail(plan) {
  const lines = [`计划摘要：${plan.summary}`, '', '任务：']
  for (const task of plan.tasks) {
    const deps = task.deps.length > 0 ? `（依赖 ${task.deps.join(', ')}）` : ''
    lines.push(`- [${task.role}] ${task.id} ${task.title}${deps}`)
    if (task.writePaths.length > 0) lines.push(`  写入：${task.writePaths.join(', ')}`)
  }
  return lines.join('\n')
}

/**
 * Recompute the stable identity hash of a plan object.
 * @param {object} plan - plan with summary/detail/tasks.
 * @returns {string} sha256 hex.
 */
export function hashPlan(plan) {
  const canonical = JSON.stringify({ summary: plan.summary, detail: plan.detail ?? '', tasks: plan.tasks })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}
