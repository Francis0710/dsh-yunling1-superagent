/**
 * One-shot orchestration (M8-D/E).
 *
 * `draftPlan` asks the running model for a plan in the same shape
 * `superagent_plan_submit` accepts; `runOrchestration` then reuses the existing
 * validator + human gate, imports the approved plan into the durable ledger and
 * lets the background dispatcher start the ready tasks.
 *
 * The model's output is never trusted: it goes through `validatePlan`, and the
 * human gate is the same plan-review card a manual submission raises.
 */
import { validatePlan, buildGateDetail, hashPlan } from './schema.js'
import { askPlanGate } from './gate.js'
import { importGate, importPlan } from './ledger.js'
import { autoDispatchTick } from './dispatch.js'

const service = (ctx, name) => (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function' ? ctx.get(name) : undefined)

const DRAFT_SYSTEM = `你是 SuperAgent 的计划草拟器。把用户需求拆成 1..6 个可并行或可顺序执行的子任务，只输出一个 JSON 对象，不要输出任何其他文字。

JSON 结构：
{
  "summary": "≤400 字的中文摘要",
  "detail": "给审批人看的中文计划说明（目标、边界、验收方式）",
  "tasks": [
    {
      "id": "小写字母/数字/连字符，≤32 字符",
      "title": "一句话中文标题",
      "role": "worker | integrator | reviewer",
      "writePaths": ["相对路径前缀，必须是该任务唯一可写的范围"],
      "deps": ["其他任务 id"],
      "acceptance": "可验证的验收标准"
    }
  ]
}

硬约束：
- 子任务之间不要有循环依赖。
- worker 必须至少声明一个 writePaths；reviewer 不得声明 writePaths；integrator 可以声明 writePaths（写合并产物）也可以为空（只做客观核对）。
- 写域尽量互不重叠，能并行的任务用同写域会导致派发冲突。
- 不要拆出需要用户交互的任务；子代理无法向用户提问。
- 不要包含安装依赖、发布、提交、推送、删库一类的动作。
- 只在确有收益时拆成多个任务；一个任务能完成就只给一个。`

const textHint = requirement => `用户需求：\n${requirement}`

/** @returns {string} the first balanced-looking JSON object found in a model answer. */
export function extractJson(text) {
  if (typeof text !== 'string') return null
  const withoutFence = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = withoutFence.indexOf('{')
  const end = withoutFence.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(withoutFence.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * Ask the running model for a plan draft.
 * @param {{ctx: object, agent: object, requirement: string}} options
 * @returns {Promise<{ok: true, plan: object} | {ok: false, code: string, message: string}>}
 */
export async function draftPlan({ ctx, agent, requirement }) {
  const llm = service(ctx, 'llm') ?? (typeof ctx?.llm === 'object' ? ctx.llm : undefined)
  if (llm === undefined || typeof llm.stream !== 'function') return { ok: false, code: 'NO_LLM', message: 'the llm service is unavailable' }
  const provider = typeof agent?.options?.provider === 'string' ? agent.options.provider : undefined
  const model = typeof agent?.options?.model === 'string' ? agent.options.model : undefined
  if (provider === undefined || model === undefined) return { ok: false, code: 'NO_MODEL', message: 'the calling agent has no provider/model route' }
  let text = ''
  try {
    const chunks = llm.stream({
      provider,
      model,
      reasoningEffort: agent.options.reasoningEffort,
      system: DRAFT_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: textHint(requirement) }] }],
      maxTokens: 1600,
    })
    for await (const chunk of chunks) {
      if (chunk !== null && typeof chunk === 'object' && chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    }
  } catch (error) {
    return { ok: false, code: 'LLM_FAILED', message: String(error?.message ?? error) }
  }
  const raw = extractJson(text)
  if (raw === null) return { ok: false, code: 'BAD_MODEL_OUTPUT', message: '模型没有返回可解析的 JSON 计划' }
  const normalized = {
    summary: typeof raw.summary === 'string' && raw.summary.trim().length > 0 ? raw.summary : requirement.slice(0, 400),
    detail: typeof raw.detail === 'string' ? raw.detail : undefined,
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
  }
  const validation = validatePlan(normalized)
  if (validation.ok !== true) return { ok: false, code: `MODEL_PLAN_INVALID:${validation.code}`, message: validation.message }
  return { ok: true, plan: validation.plan }
}

/**
 * Persist an approved plan, then run one immediate dispatch pass.
 * @returns {Promise<{ok: boolean, plan?: object, gate?: object, dispatched?: Array<object>, error?: object}>}
 */
async function importApprovedPlan({ ctx, store, session, plan, gate }) {
  plan.version = (await store.view(session)).ledger.planVersion + 1
  plan.hash = hashPlan(plan)
  await store.apply(session, ledger => {
    const withGate = importGate(ledger, 'superagent-plan-review', gate, Date.now())
    const withPlan = importPlan(withGate, plan, gate.outcome === 'approved', Date.now())
    return { ledger: withPlan, result: {} }
  })
  const dispatched = gate.outcome === 'approved' ? await autoDispatchTick({ ctx, store }) : []
  return {
    ok: true,
    plan: { version: plan.version, hash: plan.hash, taskIds: plan.taskIds, summary: plan.summary, tasks: plan.tasks },
    gate,
    dispatched,
  }
}

/**
 * Draft, gate and (when approved) dispatch one requirement end to end.
 * @param {{ctx: object, store: object, session: object, agent: object, requirement: string}} options
 * @returns {Promise<object>} tool-shaped result.
 */
export async function runOrchestration({ ctx, store, session, agent, requirement, exec }) {
  const draft = await draftPlan({ ctx, agent, requirement })
  if (draft.ok !== true) return { ok: false, error: { code: draft.code, message: draft.message } }
  const plan = draft.plan
  const detail = buildGateDetail(plan)
  const gate = await askPlanGate(ctx, exec, detail, 180000)
  if (gate.outcome !== 'approved' && gate.outcome !== 'pending') {
    return { ok: false, error: { code: 'GATE_NOT_APPROVED', message: `人工闸门结果：${gate.outcome}${gate.code === null ? '' : `（${gate.code}）`}` }, plan: { hash: plan.hash, taskIds: plan.taskIds }, gate }
  }
  const imported = await importApprovedPlan({ ctx, store, session, plan, gate })
  return {
    ok: true,
    plan: imported.plan,
    gate: imported.gate,
    dispatched: imported.dispatched.map(entry => (entry.ok === true ? { taskId: entry.taskId, childId: entry.childId } : { taskId: entry.taskId ?? null, error: entry.error })),
  }
}