/**
 * The host-side human gate: one plan-review question raised through
 * `ctx.userQuestions`, timed so a missing answer never wedges a tool call.
 * Pending and transport failures are normalized to an explicit outcome; the
 * caller decides what an unapproved gate means (it is never "approved").
 *
 * Wire facts this file depends on (verified against the installed 0.2.2-rc.5):
 * - `intent` is a per-question field, not a request field.
 * - `askTimed(request, callId, timeoutMs)` resolves to `{ answers }`, or to
 *   `{ pending: true, callId }` when the wait timed out.
 * - a plan-review intent needs `approve` naming the approving option.
 */

export const PLAN_GATE_QUESTION_ID = 'superagent-plan-review'
export const PLAN_GATE_APPROVE = '批准'
export const PLAN_GATE_REJECT = '退回修改'
export const PLAN_GATE_OPTION_APPROVE_ID = 'approve'
export const PLAN_GATE_OPTION_REJECT_ID = 'reject'

/**
 * Raise the plan-review gate for one validated plan.
 * @param {object} ctx - host plugin context (root scope).
 * @param {object} exec - tool execution (needs `exec.agent`, `exec.callId`, `exec.signal`).
 * @param {string} detail - full plan description for the card.
 * @param {number} timeoutMs - how long to wait for the human.
 * @returns {Promise<{questionId: string, kind: string, outcome: 'approved'|'denied'|'pending'|'failed', code: string|null}>}
 */
export async function askPlanGate(ctx, exec, detail, timeoutMs) {
  const agent = exec.agent
  if (agent === undefined) {
    return { questionId: PLAN_GATE_QUESTION_ID, kind: 'plan-review', outcome: 'failed', code: 'NO_AGENT' }
  }
  const question = {
    id: PLAN_GATE_QUESTION_ID,
    header: 'SuperAgent 计划审批',
    question: '批准执行这份计划吗？批准后才会派发子代理与写入。',
    detail,
    options: [
      { id: PLAN_GATE_OPTION_APPROVE_ID, label: PLAN_GATE_APPROVE, description: '批准：按计划派发执行' },
      { id: PLAN_GATE_OPTION_REJECT_ID, label: PLAN_GATE_REJECT, description: '退回：调整计划后重新提交' },
    ],
    multiSelect: false,
    intent: { kind: 'plan-review', approve: PLAN_GATE_APPROVE },
  }
  let result
  try {
    result = await ctx.userQuestions.askTimed({ agent, signal: exec.signal, questions: [question] }, exec.callId, timeoutMs)
  } catch (error) {
    const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : 'ASK_FAILED'
    return { questionId: PLAN_GATE_QUESTION_ID, kind: 'plan-review', outcome: 'failed', code }
  }
  if (result !== null && typeof result === 'object' && result.pending === true) {
    return { questionId: PLAN_GATE_QUESTION_ID, kind: 'plan-review', outcome: 'pending', code: null }
  }
  const answers = result !== null && typeof result === 'object' && Array.isArray(result.answers)
    ? result.answers
    : Array.isArray(result) ? result : []
  if (answers.some(item => item !== null && typeof item === 'object' && item.pending === true)) {
    return { questionId: PLAN_GATE_QUESTION_ID, kind: 'plan-review', outcome: 'pending', code: null }
  }
  const answer = answers.find(item => item !== null && typeof item === 'object' && item.id === PLAN_GATE_QUESTION_ID)
  const selected = answer !== undefined && Array.isArray(answer.selected) ? answer.selected.map(value => String(value)) : []
  const approved = selected.some(value => value === PLAN_GATE_APPROVE || value === PLAN_GATE_OPTION_APPROVE_ID)
  return {
    questionId: PLAN_GATE_QUESTION_ID,
    kind: 'plan-review',
    outcome: approved ? 'approved' : 'denied',
    code: null,
  }
}