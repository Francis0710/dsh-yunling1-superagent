// Module smoke for M4: replay a dispatch sequence through the projection.
import { createProjection } from '../superagent-bundle/src/projection.js'

const proj = createProjection()
const planTask = { id: 'w1', title: 'worker one', role: 'worker', writePaths: ['docs/'], deps: [], acceptance: 'ok' }
const base = { plan: { version: 1, hash: 'a'.repeat(64), taskIds: ['w1'], summary: 's', tasks: [planTask] }, gate: null, task: null, ledger: null }
const gate = { plan: { version: 1, hash: 'a'.repeat(64), taskIds: ['w1'], summary: 's', tasks: [planTask] }, gate: { questionId: 'superagent-plan-review', kind: 'plan-review', outcome: 'approved', code: null }, task: null, ledger: null }
const claim = { plan: null, gate: null, task: { op: 'update', id: 'w1', taskId: 'w1', action: 'claim', owner: null, note: null, state: 'in_progress', role: 'worker', title: 'worker one', writePaths: ['docs/'], deps: [], acceptance: 'ok' }, ledger: null }
const done = { plan: null, gate: null, task: { op: 'patch', id: 'w1', taskId: 'w1', action: null, owner: 'session-child', note: 'wrote docs/x.md', state: 'completed', role: null, title: null, writePaths: [], deps: [], acceptance: '' }, ledger: null }

const ev = (seq, type, data) => ({ seq, time: 1000 + seq, type, data })
let state = proj.init({ id: 'root', cwd: 'C:/w' }, 0)
const evs = [
  ev(1, 'tool/call', { name: 'superagent_plan_submit', callId: 'c1' }),
  ev(2, 'tool/result', { message: { role: 'tool', source: { kind: 'tool', callId: 'c1' } }, meta: { superagent: base } }),
  ev(3, 'tool/result', { message: { role: 'tool', source: { kind: 'tool', callId: 'c2' } }, meta: { superagent: gate } }),
  ev(4, 'tool/result', { message: { role: 'tool', source: { kind: 'tool', callId: 'c3' } }, meta: { superagent: claim } }),
  ev(5, 'tool/result', { message: { role: 'tool', source: { kind: 'tool', callId: 'c4' } }, meta: { superagent: done } }),
]
for (const event of evs) state = proj.apply(state, event)

const r = []
r.push(['phase Executing/Completed', state.phase, state.phase === 'Completed'])
r.push(['task completed', state.tasks.w1?.state, state.tasks.w1?.state === 'completed'])
r.push(['owner recorded', state.tasks.w1?.owner, state.tasks.w1?.owner === 'session-child'])
r.push(['note recorded', state.tasks.w1?.note, state.tasks.w1?.note === 'wrote docs/x.md'])
r.push(['pendingGates cleared', Object.keys(state.pendingGates).length, Object.keys(state.pendingGates).length === 0])
r.push(['gates[1]', state.gates.c2?.outcome, state.gates.c2?.outcome === 'approved'])
const unrelated = ev(6, 'tool/result', { message: { role: 'tool', source: { kind: 'tool', callId: 'c9' } }, meta: {} })
r.push(['unrelated same ref', proj.apply(state, unrelated) === state, proj.apply(state, unrelated) === state])
let pass = 0
for (const [name, value, ok] of r) {
  if (ok) pass += 1
  else console.log('FAIL', name, '=', value)
}
console.log(`M4 smoke: ${pass}/${r.length} pass`)
process.exit(pass === r.length ? 0 : 1)