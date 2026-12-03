/**
 * The SuperAgent tool surface (M2): plan submission with a human gate, the
 * ledger read view, and the four task tools. All state changes go through the
 * durable ledger store and are mirrored into `tool/result.meta.superagent`
 * so the session projection can rebuild the ledger after a restart.
 */

import { appendTask, importGate, importPlan, patchTask, transitionTask, validateTaskSpec, viewLedger } from './ledger.js'
import { buildGateDetail, validatePlan } from './schema.js'
import { askPlanGate } from './gate.js'
import { presenceSnapshot } from './presence.js'
import { doctorReport } from './doctor.js'
import { dispatchTask } from './dispatch.js'
import { runOrchestration } from './planner.js'

const text = content => [{ type: 'text', text: content }]

/** @returns {string} the last 8 characters of an id, for compact display. */
const shortId = id => (typeof id === 'string' && id.length > 8 ? id.slice(-8) : String(id ?? ''))

const PLAN_TASK_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,31}$', description: '稳定唯一 id（小写字母/数字/连字符）' },
    title: { type: 'string', description: '一句话任务标题' },
    role: { type: 'string', enum: ['worker', 'integrator', 'reviewer'] },
    writePaths: { type: 'array', items: { type: 'string' }, description: 'worker 必填；integrator 可选（合并目标）；reviewer 必须为空' },
    deps: { type: 'array', items: { type: 'string' }, description: '前置任务 id 列表（DAG）' },
    acceptance: { type: 'string', description: '验收标准（给人工与 reviewer 看）' },
  },
  required: ['id', 'title', 'role', 'writePaths'],
  additionalProperties: false,
}

const WORKER_RESULT_SCHEMA = {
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
const scopesOverlap = (a, b) => a.some(x => b.some(y => x === y || x.startsWith(y) || y.startsWith(x)))

/** @returns {string[]} textual blocks of a subagent result. */
const outputText = output => (Array.isArray(output) ? output : [])
  .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)

/** @returns {string} the worker prompt for one task record. */
const ROLE_LABEL = { worker: 'worker（执行者）', integrator: 'integrator（集成者）', reviewer: 'reviewer（只读评审）' }

/** @returns {string} the subagent prompt for one task record. */
const buildTaskPrompt = task => `你是 SuperAgent 的执行子代理（${ROLE_LABEL[task.role] ?? task.role}）。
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

/** @returns {object | null} the calling session, or null outside a session. */
const sessionOf = exec => (exec.agent === undefined ? null : exec.agent.session ?? null)

/** @returns {object} the lossless meta payload for one task record. */
const taskMeta = (op, task) => ({
  task: {
    op,
    id: task.id,
    taskId: task.id,
    action: null,
    owner: task.owner ?? null,
    note: task.note ?? null,
    state: task.state,
    role: task.role,
    title: task.title,
    writePaths: [...task.writePaths],
    deps: [...task.deps],
    acceptance: task.acceptance ?? '',
  },
})

/**
 * Build the SuperAgent tool surface for the current plugin instance.
 * @param {object} options
 * @param {object} options.ctx - host plugin context.
 * @param {object} options.store - durable ledger store.
 * @param {{gateTimeoutMs: number}} options.config - plugin config.
 * @returns {object[]} tool definitions ready for `ctx.tools.register`.
 */
export function createTools({ ctx, store, config }) {
  return [
    {
      name: 'superagent_plan_submit',
      description:
        '提交 SuperAgent 执行计划并请求人工审批（plan-review 闸门）。计划 = 任务 DAG：每个任务有唯一 id、角色（worker/integrator/reviewer）、写入路径前缀与依赖。批准后进入执行；否决、超时或无人应答都视为未批准（不会派发）。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '计划摘要（≤400 字）' },
          detail: { type: 'string', description: '可选：给审批人的完整说明（任务细节、风险、验证方式）' },
          tasks: { type: 'array', minItems: 1, maxItems: 24, items: PLAN_TASK_SCHEMA },
        },
        required: ['summary', 'tasks'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok === true) {
            return text(`计划已提交：v${value.plan.version} ${value.plan.hash.slice(0, 12)}，${value.plan.taskIds.length} 个任务；人工闸门=${value.gate.outcome}。`)
          }
          const error = value.error
          return text(`计划未提交：${value.reason}${error === null ? '' : `（${error.code}: ${error.message}）`}`)
        },
        presentationMeta(args, value) {
          const plan = value.plan ?? null
          const gate = value.gate ?? null
          return {
            superagent: {
              plan: plan === null ? null : { version: plan.version, hash: plan.hash, taskIds: [...plan.taskIds], tasks: plan.tasks.map(spec => ({ ...spec })) },
              gate: gate === null ? null : { questionId: gate.questionId, kind: gate.kind, outcome: gate.outcome, code: gate.code },
              task: null,
              ledger: null,
            },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) {
          return { ok: false, reason: 'no_session', error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' }, plan: null, gate: null }
        }
        const validation = validatePlan(args)
        if (validation.ok !== true) {
          return {
            ok: false,
            reason: 'invalid_plan',
            error: { code: validation.code, message: validation.message },
            plan: null,
            gate: null,
          }
        }
        const plan = validation.plan
        try {
          const current = await store.view(session)
          plan.version = (current.ledger.planVersion ?? 0) + 1
        } catch {
          /* first submission keeps version 1 */
        }
        const detail = typeof args.detail === 'string' && args.detail.trim().length > 0 ? args.detail : buildGateDetail(plan)
        const gate = await askPlanGate(ctx, exec, detail, config.gateTimeoutMs)
        const approved = gate.outcome === 'approved'
        const now = Date.now()
        await store.apply(session, ledger => {
          let next = importPlan(ledger, plan, approved, now)
          next = importGate(next, typeof exec.callId === 'string' ? exec.callId : null, gate, now)
          return { ledger: next, result: {} }
        })
        return {
          ok: approved,
          reason: approved ? 'approved' : gate.outcome === 'denied' ? 'gate_denied' : gate.outcome === 'pending' ? 'gate_pending' : 'gate_unavailable',
          error: null,
          plan: { version: plan.version, hash: plan.hash, taskIds: plan.taskIds, tasks: plan.tasks },
          gate: { questionId: gate.questionId, kind: gate.kind, outcome: gate.outcome, code: gate.code },
        }
      },
    },
    {
      name: 'superagent_ledger_view',
      description: '读取当前会话的 SuperAgent 编排账本（阶段、计划版本与哈希、任务状态含中断标记、闸门记录）。只读，不改变任何状态。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) return text(`账本不可用：${value.error?.code ?? 'UNKNOWN'} ${value.error?.message ?? ''}`)
          const tasks = value.tasks.map(task => `${task.id}=${task.state}${task.interrupted === true ? '(中断)' : ''}`).join(', ')
          return text(`阶段=${value.phase} 计划=v${value.planVersion} 任务=[${tasks}] 阻塞=${value.blocked} 闸门=${value.gates.length} 条`)
        },
        presentationMeta(args, value) {
          return {
            superagent: {
              plan: null,
              gate: null,
              task: null,
              ledger: {
                phase: value.phase ?? 'unknown',
                planVersion: typeof value.planVersion === 'number' ? value.planVersion : 0,
                taskCount: Array.isArray(value.tasks) ? value.tasks.length : 0,
                blocked: typeof value.blocked === 'number' ? value.blocked : 0,
                gateCount: Array.isArray(value.gates) ? value.gates.length : 0,
              },
            },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        try {
          const { ledger, path, isLive } = await store.view(session)
          const view = viewLedger(ledger, isLive)
          return { ok: true, snapshotPath: path, ...view }
        } catch (error) {
          return { ok: false, error: { code: 'LEDGER_UNAVAILABLE', message: String(error?.message ?? error) } }
        }
      },
    },
    {
      name: 'superagent_task_create',
      description: '向当前计划追加一个任务（DAG 节点）。只允许在计划未进入执行前调用；id 必须唯一，依赖必须已存在。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,31}$', description: '任务 id（唯一）' },
          title: { type: 'string', description: '一句话任务标题' },
          role: { type: 'string', enum: ['worker', 'integrator', 'reviewer'], description: '默认 worker' },
          writePaths: { type: 'array', items: { type: 'string' }, description: 'worker 必填；integrator 可选（合并目标）；reviewer 必须为空' },
          deps: { type: 'array', items: { type: 'string' }, description: '前置任务 id' },
          acceptance: { type: 'string', description: '验收标准' },
        },
        required: ['id', 'title'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) return text(`任务未创建：${value.error.code}（${value.error.message}）`)
          return text(`任务已创建：${value.task.id} ${value.task.title}（${value.task.role}，状态=${value.task.state}）`)
        },
        presentationMeta(args, value) {
          return {
            superagent: {
              plan: null,
              gate: null,
              task: value.ok === true ? taskMeta('create', value.task) : null,
              ledger: null,
            },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        let failure = null
        const result = await store.apply(session, ledger => {
          const spec = {
            id: args.id,
            title: args.title,
            role: args.role,
            writePaths: args.writePaths,
            deps: args.deps,
            acceptance: args.acceptance,
          }
          if (ledger.phase === 'Executing' || ledger.phase === 'Completed' || ledger.phase === 'Failed') {
            failure = { code: 'PHASE_LOCKED', message: `cannot add tasks while phase is ${ledger.phase}` }
            return { result: {} }
          }
          const validation = validateTaskSpec(ledger, spec)
          if (validation.ok !== true) {
            failure = { code: validation.code, message: validation.message }
            return { result: {} }
          }
          return { ledger: appendTask(ledger, validation.task, Date.now()), result: { task: validation.task } }
        })
        if (failure !== null) return { ok: false, error: failure }
        return { ok: true, task: result.task }
      },
    },
    {
      name: 'superagent_task_list',
      description: '列出当前计划的任务状态（含依赖、负责人、是否因会话中断被标记为阻塞）。只读。',
      parameters: {
        type: 'object',
        properties: { status: { type: 'string', description: '可选：只列该状态的任务' } },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) return text(`任务不可用：${value.error.code} ${value.error.message}`)
          if (value.tasks.length === 0) return text('当前计划没有任务。')
          return text(value.tasks.map(task => `${task.id} [${task.state}]${task.owner === null ? '' : ` @${shortId(task.owner)}`} ${task.title}`).join('\n'))
        },
        presentationMeta(args, value) {
          return {
            superagent: {
              plan: null,
              gate: null,
              task: null,
              ledger: {
                phase: value.phase ?? 'unknown',
                planVersion: typeof value.planVersion === 'number' ? value.planVersion : 0,
                taskCount: Array.isArray(value.tasks) ? value.tasks.length : 0,
                blocked: typeof value.blocked === 'number' ? value.blocked : 0,
                gateCount: 0,
              },
            },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        try {
          const { ledger, isLive } = await store.view(session)
          const view = viewLedger(ledger, isLive)
          const status = typeof args.status === 'string' ? args.status : null
          return {
            ok: true,
            phase: view.phase,
            planVersion: view.planVersion,
            blocked: view.blocked,
            tasks: status === null ? view.tasks : view.tasks.filter(task => task.state === status),
          }
        } catch (error) {
          return { ok: false, error: { code: 'LEDGER_UNAVAILABLE', message: String(error?.message ?? error) } }
        }
      },
    },
    {
      name: 'superagent_task_get',
      description: '读取单个任务的完整记录（标题、角色、写入范围、依赖、状态、负责人、备注）。只读。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string', description: '任务 id' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) return text(`任务不可用：${value.error.code} ${value.error.message}`)
          const task = value.task
          const deps = task.deps.length > 0 ? ` 依赖=[${task.deps.join(', ')}]` : ''
          return text(`${task.id} [${task.state}] ${task.title}（${task.role}）${deps}${task.note === null ? '' : ` 备注=${task.note}`}`)
        },
        presentationMeta() {
          return { superagent: { plan: null, gate: null, task: null, ledger: null } }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        try {
          const { ledger, isLive } = await store.view(session)
          const view = viewLedger(ledger, isLive)
          const task = view.tasks.find(entry => entry.id === args.taskId)
          if (task === undefined) return { ok: false, error: { code: 'TASK_NOT_FOUND', message: `task ${args.taskId} does not exist` } }
          return { ok: true, task }
        } catch (error) {
          return { ok: false, error: { code: 'LEDGER_UNAVAILABLE', message: String(error?.message ?? error) } }
        }
      },
    },
    {
      name: 'superagent_task_update',
      description:
        '更新任务状态（claim=认领开工，complete=完成，block=阻塞，unblock=解除阻塞，release=释放认领，fail=失败）。claim 需要依赖全部完成且阶段为 Executing；owner 默认是调用方会话。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '任务 id' },
          action: { type: 'string', enum: ['claim', 'complete', 'block', 'unblock', 'release', 'fail'] },
          owner: { type: 'string', description: '可选：认领者会话 id（默认调用方）' },
          note: { type: 'string', description: '可选：备注（阻塞原因等）' },
        },
        required: ['taskId', 'action'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) return text(`任务未更新：${value.error.code}（${value.error.message}）`)
          return text(`任务已更新：${value.task.id} → ${value.task.state}${value.task.owner === null ? '' : ` @${shortId(value.task.owner)}`}`)
        },
        presentationMeta(args, value) {
          return {
            superagent: {
              plan: null,
              gate: null,
              task: value.ok === true ? taskMeta('update', value.task) : null,
              ledger: null,
            },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        const callerId = session.header.id
        let failure = null
        const result = await store.apply(session, ledger => {
          const outcome = transitionTask(
            ledger,
            {
              taskId: args.taskId,
              action: args.action,
              owner: typeof args.owner === 'string' && args.owner.length > 0 ? args.owner : callerId,
              note: typeof args.note === 'string' ? args.note : null,
            },
            Date.now(),
          )
          if (outcome.ok !== true) {
            failure = { code: outcome.code, message: outcome.message }
            return { result: {} }
          }
          return { ledger: outcome.ledger, result: { task: outcome.task } }
        })
        if (failure !== null) return { ok: false, error: failure }
        return { ok: true, task: result.task }
      },
    },
    {
      name: 'superagent_dispatch_task',
      description:
        '立即把一个 pending 任务派发为并行子代理（非阻塞：调用立刻返回，子代理在后台工作，完成后自动落账）。同一时刻可以有多个子代理并行，页面上的彩色光标会同时显示。派发前校验：阶段 Executing、依赖全部 completed、写域不与进行中任务重叠（除非 allowOverlap=true）。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '要派发的任务 id' },
          allowOverlap: { type: 'boolean', description: '允许与进行中任务写域重叠（默认 false，确认安全才用）' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok === true) {
            return text(`已派发任务 ${value.taskId}（子代理 ${shortId(value.childId)}），它在后台并行执行，完成后自动落账。`)
          }
          return text(`未派发：${value.error.code}（${value.error.message}）`)
        },
        presentationMeta(args, value) {
          return {
            superagent: {
              plan: null,
              gate: null,
              task: value.ok === true
                ? {
                  op: 'patch',
                  id: value.taskId,
                  taskId: value.taskId,
                  action: null,
                  owner: value.childId ?? null,
                  note: null,
                  state: 'in_progress',
                  role: null,
                  title: value.title ?? null,
                  writePaths: [],
                  deps: [],
                  acceptance: '',
                }
                : null,
              ledger: null,
            },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        if (session.header.origin === 'subagent') {
          return { ok: false, error: { code: 'NOT_ROOT', message: '子代理不能派发子代理；请在主会话派发' } }
        }
        return dispatchTask({ ctx, store, session, taskId: args.taskId, allowOverlap: args.allowOverlap === true })
      },
    },
    {
      name: 'superagent_run',
      description:
        '一句话需求 → 自动草拟计划 → 弹出人工审批卡 → 批准后并行派发全部就绪任务并自动推进依赖。用户说“帮我做个X / 自动安排一下 / 你来拆任务”时直接使用，不需要先手工写计划。',
      parameters: {
        type: 'object',
        properties: {
          requirement: { type: 'string', description: '用户的完整需求描述（会把原话交给计划草拟器）' },
        },
        required: ['requirement'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) {
            return text(`自动编排失败：${value.error.code}（${value.error.message}）`)
          }
          const lines = [`计划已提交：v${value.plan.version} ${String(value.plan.hash).slice(0, 12)}，${value.plan.taskIds.length} 个任务；人工闸门=${value.gate.outcome}`]
          for (const item of value.dispatched) {
            lines.push(item.error === undefined ? `- 已派发 ${item.taskId}（子代理 ${shortId(item.childId)}）` : `- ${item.taskId ?? '?'}：${item.error.code}（${item.error.message}）`)
          }
          if (value.dispatched.length === 0) lines.push('（暂时没有任务被立即派发：等待依赖或闸门未批准）')
          return text(lines.join('\n'))
        },
        presentationMeta(args, value) {
          return {
            superagent: value.ok === true
              ? { plan: value.plan, gate: value.gate, task: null, ledger: null }
              : { plan: null, gate: null, task: null, ledger: null },
          }
        },
      },
      async execute(args, exec) {
        const session = sessionOf(exec)
        if (session === null) return { ok: false, error: { code: 'NO_SESSION', message: 'this tool must run inside an agent session' } }
        if (session.header.origin === 'subagent') {
          return { ok: false, error: { code: 'NOT_ROOT', message: '子代理不能发起自动编排；请在主会话运行' } }
        }
        const requirement = typeof args.requirement === 'string' ? args.requirement.trim() : ''
        if (requirement.length === 0) return { ok: false, error: { code: 'BAD_REQUIREMENT', message: 'requirement 不能为空' } }
        return runOrchestration({ ctx, store, session, agent: exec.agent, requirement, exec })
      },
    },
    {
      name: 'superagent_selfcheck',
      description: '诊断：读取 presence 快照与 sessions 服务状态（排查在场视图时使用，不改变账本）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          if (value.ok !== true) return text(`自检失败：${value.error?.code ?? 'UNKNOWN'} ${value.error?.message ?? ''}`)
          return text(`sessions 服务=${value.sessions.available ? '可用' : '不可用'}（${value.sessions.total} 个会话），子代理 ${value.children} 个，root ${value.roots.length} 个`)
        },
      },
      async execute() {
        const payload = await presenceSnapshot({ ctx, store })
        const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
        const children = Array.isArray(payload.roots) ? payload.roots.reduce((n, r) => n + r.children.length, 0) : 0
        return {
          ok: payload.ok === true,
          error: payload.error ?? null,
          sessions: { available: typeof sessions?.list === 'function', total: typeof sessions?.list === 'function' ? sessions.list().length : -1 },
          connection: typeof ctx.get === 'function' && ctx.get('connection') !== undefined,
          children,
          roots: payload.roots ?? [],
        }
      },
    },
    {
      name: 'superagent_doctor',
      description: '环境与能力自检：运行时/服务/闸门/presence 路由/账本目录逐项体检（只读，不改状态）。陌生人上手第一步。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(args, value) {
          const lines = value.checks.map(check => `${check.ok ? '✓' : '✗'} ${check.label}：${check.detail}`)
          return text([`superagent_doctor ${value.ok ? '全绿' : '有红项'}（${value.platform} · node ${value.node}）`, ...lines].join('\n'))
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session ?? null
        try {
          return await doctorReport({ ctx, store, session })
        } catch (error) {
          return { ok: false, version: null, platform: process.platform, node: process.version, checks: [{ id: 'internal', label: '医生自身', ok: false, detail: String(error?.message ?? error) }] }
        }
      },
    },
  ]
}
