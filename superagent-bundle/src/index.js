/**
 * SuperAgent host plugin: registers the durable ledger projection, the ledger
 * store (snapshot + projection rebuild), the tool surface and the presence
 * route used by the web rail.
 *
 * Entry point loaded by Cordis from the `superagent` bundle patch.
 */
import { createProjection } from './projection.js'
import { createStore } from './store.js'
import { createTools } from './tools.js'
import { installPresenceRoute } from './presence.js'
import { startAutoDispatch } from './dispatch.js'
import { runOrchestration } from './planner.js'

export const name = 'superagent'
export const inject = ['sessionProjections', 'tools', 'userQuestions', 'agents', 'subagents', 'sessions']

export const DEFAULTS = {
  gateTimeoutMs: 180000,
}

/**
 * Register projection, store, tools and the presence route on the root host context.
 * @param {object} ctx - root host context.
 */
export function apply(ctx) {
  const config = { ...DEFAULTS }

  const projectionReady = ctx.sessionProjections.register(createProjection()).then(
    handle => handle,
    error => {
      console.error('[superagent] projection registration failed:', error)
      throw error
    },
  )
  let projectionHandle = null
  projectionReady.then(
    handle => {
      projectionHandle = handle
    },
    () => {},
  )
  ctx.effect(
    () => () => {
      if (projectionHandle !== null) projectionHandle.dispose().catch(() => {})
    },
    'superagent: projection teardown',
  )

  const store = createStore({ ctx, projectionReady })
  const tools = createTools({ ctx, store, config })
  ctx.effect(
    () => {
      const disposers = tools.map(tool => ctx.tools.register(tool))
      return () => {
        for (const dispose of disposers) if (typeof dispose === 'function') dispose()
      }
    },
    'superagent: tools',
  )

  installPresenceRoute({ ctx, store })

  /* M8-D: tell the model when a request is worth splitting, without asking the
     human to remember a tool name. */
  const systemPrompt = service(ctx, 'systemPrompt')
  if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
    ctx.effect(
      () => systemPrompt.section({ name: 'superagent-usage', order: 72, text: USAGE_GUIDANCE }),
      'superagent: usage guidance',
    )
  }

  /* M8-D: `/superagent <requirement>` runs draft → gate → parallel dispatch. */
  const commands = service(ctx, 'commands')
  if (commands !== undefined && typeof commands.register === 'function') {
    ctx.effect(
      () => commands.register({
        name: 'superagent',
        description: '拆解当前需求为子任务并并行执行（自动草拟计划 + 人工审批 + 并行派发）',
        handler: async invocation => {
          const agent = invocation.agent
          const session = agent === null || agent === undefined ? null : agent.session
          if (session === null || session === undefined) return { kind: 'error', text: '当前没有可用的会话' }
          const requirement = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
          if (requirement.length === 0) return { kind: 'error', text: '用法：/superagent <一句话需求>' }
          const result = await runOrchestration({
            ctx,
            store,
            session,
            agent,
            requirement,
            exec: { agent, callId: `cmd_${Date.now().toString(36)}`, signal: undefined },
          })
          if (result.ok !== true) return { kind: 'error', text: `SuperAgent：${result.error.code}（${result.error.message}）` }
          const lines = [`计划 v${result.plan.version} 已提交（闸门=${result.gate.outcome}）`]
          for (const item of result.dispatched) {
            lines.push(item.error === undefined ? `已派发 ${item.taskId} → 子代理 ${item.childId}` : `${item.taskId ?? '?'}：${item.error.code}（${item.error.message}）`)
          }
          return { kind: 'success', text: lines.join('\n') }
        },
      }),
      'superagent: command',
    )
  }

  /* M8-A/D: ready tasks start as soon as dependencies settle, no manual tool call per task. */
  startAutoDispatch({ ctx, store })
}

const USAGE_GUIDANCE = `你有一个名为 SuperAgent 的子代理编排能力（工具：superagent_run、superagent_plan_submit、superagent_task_list、superagent_ledger_view 等）。
当用户请求能拆成 2 个以上互相独立、可并行或可顺序执行、且有明确写入范围的工作时：
1. 优先直接调用 superagent_run（传用户原话）：它会自动草拟计划、弹出人工审批卡，批准后并行派发并自动推进依赖。
2. 如果用户已经给出明确任务清单，改用 superagent_plan_submit 手工提交计划。
3. 计划批准后系统会自动并行派发就绪任务；不要为每个任务手工重复派发。
4. 计划中不要包含需要用户交互的任务（子代理无法向用户提问），也不要包含提交/推送/发布/安装依赖的动作。
5. 单任务就能完成、或拆分没有收益时，不要强行使用 SuperAgent。`

/** @returns {object | undefined} one service read through the inject-safe accessor. */
function service(ctx, name) {
  return ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function' ? ctx.get(name) : undefined
}
