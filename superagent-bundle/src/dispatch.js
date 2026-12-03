/**
 * Non-blocking task dispatch (M8-A).
 *
 * `dispatchTask` claims a pending task, starts a `spawn` child and returns as
 * soon as the child exists; the child's terminal outcome is folded into the
 * durable ledger from a background continuation. Multiple tasks therefore run
 * concurrently, which is what the presence view needs in order to show several
 * cursors at once.
 *
 * The task itself starts in `in_progress` with the child session id as owner,
 * so a crash leaves an owner that is no longer live; `viewLedger` surfaces that
 * as `blocked` + `interrupted` (never silently retried).
 */
import { patchTask, transitionTask, viewLedger } from './ledger.js'

export const ROLE_LABEL = { worker: 'worker（执行者）', integrator: 'integrator（集成者）', reviewer: 'reviewer（只读评审）' }

export const WORKER_RESULT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: '是否完成' },
    summary: { type: 'string', description: '完成情况/阻塞原因（中文、简洁）' },
    files: { type: 'array', items: { type: 'string' }, description: '改动的文件路径' },
  },
  required: ['ok'],
  additionalProperties: false,
}

/** @returns {boolean} whether two path-prefix lists overlap. */
export const scopesOverlap = (a, b) => a.some(x => b.some(y => x === y || x.startsWith(y) || y.startsWith(x)))

/** @returns {string[]} textual blocks of a subagent result. */
const outputText = output => (Array.isArray(output) ? output : [])
  .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)

/** @returns {string} the subagent prompt for one task record. */
export const buildTaskPrompt = task => `你是 SuperAgent 的执行子代理（${ROLE_LABEL[task.role] ?? task.role}）。
任务 id：${task.id}
标题：${task.title}
${task.acceptance.length > 0 ? `验收标准：${task.acceptance}` : '验收标准：未提供（按标题与依赖上下文判断完成）'}
${task.role === 'reviewer' ? '写入范围：无（本任务只读，不得修改任何文件）' : `写入范围（只能写这些前缀下的文件，不得越界）：${task.writePaths.length > 0 ? task.writePaths.join(', ') : '（无：本任务不写文件，只做客观核对）'}`}
依赖（均已完成）：${task.deps.length > 0 ? task.deps.join(', ') : '无'}

要求：
1. 只完成这一个任务，不要扩大范围；不要修改写入范围之外的任何文件；不要执行提交、推送、发布或安装依赖。
2. 完成后必须调用 structured_output 工具提交 {ok:true, summary:"做了什么（中文、简洁）", files:["改动的文件路径"]}。
3. 无法完成时提交 {ok:false, summary:"阻塞原因", files:[]}，不得假装完成。
4. 不要向用户提问（你无法与用户交互）；所需信息从工作区读取，缺信息就按阻塞返回。`

/** In-flight task keys, so a slow settle cannot be dispatched twice. */
const inflight = new Set()

const service = (ctx, name) => (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function' ? ctx.get(name) : undefined)

/**
 * Fail one task with a message (used when the child cannot even be started).
 * @returns {Promise<void>}
 */
async function markBlocked(store, session, taskId, owner, note) {
  try {
    await store.apply(session, ledger => {
      const outcome = patchTask(ledger, { taskId, state: 'blocked', owner: owner ?? null, note }, Date.now())
      return outcome.ok === true ? { ledger: outcome.ledger, result: {} } : { result: {} }
    })
  } catch {
    /* the tool call is gone; the ledger stays as-is and the owner is not live */
  }
}

/**
 * Dispatch one pending task as a concurrent subagent.
 * @param {object} options
 * @param {object} options.ctx - host plugin context.
 * @param {object} options.store - durable ledger store.
 * @param {object} options.session - root agent session.
 * @param {string} options.taskId - task to dispatch.
 * @param {boolean} [options.allowOverlap] - bypass the write-scope conflict check.
 * @param {(task: object, childId: string) => void} [options.onSettled] - called once when the child settles.
 * @returns {Promise<object>} tool-shaped result: `{ok:true, dispatched, taskId, childId}` or `{ok:false, error}`.
 */
export async function dispatchTask({ ctx, store, session, taskId, allowOverlap = false, onSettled }) {
  const snapshot = await store.view(session)
  const view = viewLedger(snapshot.ledger, snapshot.isLive)
  const task = view.tasks.find(entry => entry.id === taskId)
  if (task === undefined) return { ok: false, error: { code: 'TASK_NOT_FOUND', message: `task ${taskId} does not exist` } }
  if (view.phase !== 'Executing') {
    return { ok: false, error: { code: 'PHASE_LOCKED', message: `当前阶段 ${view.phase} 不允许派发（先在 plan-review 中批准计划）` } }
  }
  if (task.state !== 'pending') {
    return { ok: false, error: { code: 'TASK_STATE', message: `任务 ${task.id} 状态是 ${task.state}，只有 pending 可以派发` } }
  }
  const pendingDeps = task.deps.filter(id => (view.tasks.find(entry => entry.id === id)?.state ?? 'missing') !== 'completed')
  if (pendingDeps.length > 0) {
    return { ok: false, error: { code: 'DEPENDENCIES_PENDING', message: `前置任务未完成：${pendingDeps.join(', ')}` } }
  }
  if (allowOverlap !== true) {
    const conflicts = view.tasks.filter(entry => entry.id !== task.id && (entry.state === 'in_progress' || entry.interrupted === true) && scopesOverlap(entry.writePaths, task.writePaths))
    if (conflicts.length > 0) {
      return { ok: false, error: { code: 'SCOPE_CONFLICT', message: `写域与进行中的任务重叠：${conflicts.map(entry => entry.id).join(', ')}（确认安全可传 allowOverlap:true）` } }
    }
  }
  const key = `${session.id}/${task.id}`
  if (inflight.has(key)) return { ok: false, error: { code: 'DISPATCH_INFLIGHT', message: `task ${task.id} is already dispatching` } }
  inflight.add(key)

  let claimFailure = null
  const claim = await store.apply(session, ledger => {
    const outcome = transitionTask(ledger, { taskId: task.id, action: 'claim', owner: null, note: null }, Date.now())
    if (outcome.ok !== true) {
      claimFailure = { code: outcome.code, message: outcome.message }
      return { result: {} }
    }
    return { ledger: outcome.ledger, result: { task: outcome.task } }
  })
  if (claimFailure !== null) {
    inflight.delete(key)
    return { ok: false, error: claimFailure }
  }

  const agents = service(ctx, 'agents') ?? (typeof ctx?.agents === 'object' ? ctx.agents : undefined)
  const parent = typeof agents?.get === 'function' ? agents.get(session.id) : undefined
  if (parent === undefined) {
    inflight.delete(key)
    await markBlocked(store, session, task.id, null, 'parent agent is no longer live')
    return { ok: false, error: { code: 'NO_PARENT', message: 'the root agent of this task is no longer live' } }
  }
  const subagents = service(ctx, 'subagents') ?? (typeof ctx?.subagents === 'object' ? ctx.subagents : undefined)
  if (subagents === undefined || typeof subagents.startActivation !== 'function') {
    inflight.delete(key)
    await markBlocked(store, session, task.id, null, 'the subagents service is unavailable')
    return { ok: false, error: { code: 'NO_SUBAGENTS', message: 'the subagents service is unavailable' } }
  }
  let activation
  try {
    activation = await subagents.startActivation({
      provider: 'spawn',
      label: `superagent:${task.id}`,
      parent,
      signal: new AbortController().signal,
      delivery: 'caller',
      prompt: [{ type: 'text', text: buildTaskPrompt(task) }],
      cwd: typeof session.header.cwd === 'string' ? session.header.cwd : undefined,
      maxDepth: 2,
      outputSchema: WORKER_RESULT_SCHEMA,
    })
  } catch (error) {
    const message = String(error?.message ?? error)
    inflight.delete(key)
    await markBlocked(store, session, task.id, null, message)
    return { ok: false, error: { code: 'SPAWN_FAILED', message } }
  }

  /* The child exists: record the owner immediately so the ledger and the
     presence view show it as running while it works. */
  try {
    await store.apply(session, ledger => {
      const outcome = patchTask(ledger, { taskId: task.id, state: 'in_progress', owner: activation.childId, note: null }, Date.now())
      return outcome.ok === true ? { ledger: outcome.ledger, result: {} } : { result: {} }
    })
  } catch {
    /* keep going: settlement will retry the patch */
  }

  const settle = async () => {
    let state = 'blocked'
    let summary = ''
    let files = []
    try {
      const result = await activation.result
      const structured = result !== null && typeof result === 'object' && result.structured !== null && typeof result.structured === 'object' ? result.structured : null
      summary = typeof structured?.summary === 'string' ? structured.summary : outputText(result?.output).join('\n').slice(0, 500)
      files = Array.isArray(structured?.files) ? structured.files.filter(file => typeof file === 'string') : []
      const ok = result?.stopReason === 'completed' && structured?.ok !== false
      state = ok ? 'completed' : 'blocked'
      if (ok !== true && summary.length === 0) summary = `${result?.stopReason ?? 'error'}`
    } catch (error) {
      summary = String(error?.message ?? error)
      state = 'blocked'
    }
    try {
      await store.apply(session, ledger => {
        const outcome = patchTask(
          ledger,
          { taskId: task.id, state, owner: activation.childId, note: summary.slice(0, 1000), files },
          Date.now(),
        )
        return outcome.ok === true ? { ledger: outcome.ledger, result: {} } : { result: {} }
      })
    } catch {
      /* session closed; durable tool/result.meta in the log remains authoritative */
    }
    inflight.delete(key)
    if (typeof onSettled === 'function') {
      try {
        onSettled(task, activation.childId, { state, summary, files })
      } catch {
        /* observer errors never affect the ledger */
      }
    }
  }
  void settle()

  return { ok: true, dispatched: true, taskId: task.id, childId: activation.childId, state: 'in_progress', title: task.title }
}

/**
 * Dispatch every ready task once (respecting dependencies and write scopes).
 * Called on a timer and right after a plan is approved; idempotent because a
 * claimed task is no longer `pending`.
 * @param {{ctx: object, store: object}} deps
 * @returns {Promise<Array<object>>} results of the dispatch attempts.
 */
export async function autoDispatchTick({ ctx, store }) {
  const sessions = service(ctx, 'sessions')
  if (sessions === undefined || typeof sessions.list !== 'function') return []
  const results = []
  for (const session of sessions.list()) {
    if (session === null || typeof session !== 'object') continue
    if (session.header?.origin === 'subagent') continue
    let view
    try {
      view = await store.view(session)
    } catch {
      continue
    }
    if (view.ledger.phase !== 'Executing') continue
    const tasks = viewLedger(view.ledger, view.isLive).tasks
    for (const task of tasks) {
      if (task.state !== 'pending') continue
      const depsCompleted = task.deps.every(id => tasks.find(entry => entry.id === id)?.state === 'completed')
      if (!depsCompleted) continue
      const overlap = tasks.some(entry => entry.id !== task.id && entry.state === 'in_progress' && scopesOverlap(entry.writePaths, task.writePaths))
      if (overlap) continue
      try {
        results.push(await dispatchTask({ ctx, store, session, taskId: task.id }))
      } catch (error) {
        results.push({ ok: false, error: { code: 'AUTO_DISPATCH_FAILED', message: String(error?.message ?? error) }, taskId: task.id })
      }
    }
  }
  return results
}

/**
 * Start the background auto-dispatch loop (M8-D/E): after a plan is approved a
 * human does not have to call a tool per task; ready tasks are dispatched as
 * their dependencies settle.
 * @param {{ctx: object, store: object, intervalMs?: number}} deps
 * @returns {void}
 */
export function startAutoDispatch({ ctx, store, intervalMs = 3000 }) {
  if (typeof ctx.effect !== 'function') return
  ctx.effect(
    () => {
      const timer = setInterval(() => {
        autoDispatchTick({ ctx, store }).catch(error => {
          console.warn('[superagent] auto dispatch tick failed:', error)
        })
      }, intervalMs)
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    },
    'superagent: auto dispatch',
  )
}