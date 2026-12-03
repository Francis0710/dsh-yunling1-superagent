import { draftPlan } from '../superagent-bundle/src/planner.js'

const plan = { summary: '自动拆分', detail: 'd', tasks: [
  { id: 't1', title: '前端', role: 'worker', writePaths: ['web/'], deps: [], acceptance: '页面可开' },
  { id: 't2', title: '汇总', role: 'integrator', writePaths: ['web/'], deps: ['t1'], acceptance: '汇总' },
] }
const ctx = {
  get(name) {
    if (name !== 'llm') return undefined
    return { stream: () => (async function* () { yield { type: 'text-delta', text: '```json\n' + JSON.stringify(plan) + '\n```' } })() }
  },
}
const agent = { options: { provider: 'p', model: 'm' } }
const draft = await draftPlan({ ctx, agent, requirement: '做个网页' })
console.log(draft.ok ? 'DRAFT OK tasks=' + draft.plan.tasks.length : 'DRAFT FAIL ' + draft.code + ' ' + draft.message)
const bad = await draftPlan({ ctx: { get: () => ({ stream: () => (async function* () { yield { type: 'text-delta', text: 'no json here' } })() }) }, agent, requirement: 'x' })
console.log(bad.ok === false && bad.code === 'BAD_MODEL_OUTPUT' ? 'BAD OUTPUT OK' : 'BAD OUTPUT FAIL')
process.exit(draft.ok && bad.code === 'BAD_MODEL_OUTPUT' ? 0 : 1)
