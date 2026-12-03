// Smoke test for M2/M3 ledger, projection fold and store (runs outside DSH).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjection } from '../superagent-bundle/src/projection.js'
import { appendTask, emptyLedger, transitionTask, validateTaskSpec, viewLedger } from '../superagent-bundle/src/ledger.js'
import { createStore } from '../superagent-bundle/src/store.js'
import { validatePlan } from '../superagent-bundle/src/schema.js'

const failures = []
const check = (label, condition, detail) => {
  if (condition) console.log(`ok   ${label}`)
  else {
    console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`)
    failures.push(label)
  }
}

// 1. plan validation
const plan = validatePlan({
  summary: 'M2 smoke',
  tasks: [
    { id: 'task-a', title: 'A', role: 'worker', writePaths: ['src/'], deps: [] },
    { id: 'task-b', title: 'B', role: 'worker', writePaths: ['docs/'], deps: ['task-a'] },
  ],
})
check('validatePlan ok', plan.ok === true && plan.plan.taskIds.length === 2)

// 2. projection fold of plan_submit + approved gate
const projection = createProjection()
const time = 1000
let state = projection.init({}, 0)
state = projection.apply(state, { type: 'tool/call', time, data: { name: 'superagent_plan_submit', callId: 'call-1' } })
state = projection.apply(state, {
  type: 'tool/result',
  time: time + 1,
  data: {
    meta: {
      superagent: {
        plan: { version: 1, hash: 'abc', taskIds: ['task-a', 'task-b'], tasks: plan.plan.tasks },
        gate: { questionId: 'superagent-plan-review', kind: 'plan-review', outcome: 'approved', code: null },
      },
    },
    message: { source: { kind: 'tool', callId: 'call-1' } },
  },
})
check('projection phase Executing', state.phase === 'Executing', state.phase)
check('projection tasks pending', state.tasks['task-a']?.state === 'pending' && state.tasks['task-b']?.state === 'pending')
check('projection pendingGates cleared', Object.keys(state.pendingGates).length === 0)

// 3. transitions
let ledger = state
let outcome = transitionTask(ledger, { taskId: 'task-b', action: 'claim', owner: 's-b' }, 2)
check('claim blocked by deps', outcome.ok === false && outcome.code === 'DEPENDENCIES_PENDING', outcome.code)
outcome = transitionTask(ledger, { taskId: 'task-a', action: 'claim', owner: 's-a' }, 3)
check('claim task-a ok', outcome.ok === true && outcome.task.state === 'in_progress')
if (outcome.ok) ledger = outcome.ledger
outcome = transitionTask(ledger, { taskId: 'task-a', action: 'complete', owner: 's-a' }, 4)
check('complete task-a ok', outcome.ok === true && outcome.task.state === 'completed')
if (outcome.ok) ledger = outcome.ledger
outcome = transitionTask(ledger, { taskId: 'task-b', action: 'claim', owner: 's-b' }, 5)
check('claim task-b after dep ok', outcome.ok === true)
if (outcome.ok) ledger = outcome.ledger

// 4. interrupted reconciliation
const view = viewLedger(ledger, id => false)
check('view marks interrupted blocked', view.tasks.find(t => t.id === 'task-b')?.interrupted === true)
const viewLive = viewLedger(ledger, id => id === 's-b')
check('view live owner stays in_progress', viewLive.tasks.find(t => t.id === 'task-b')?.state === 'in_progress')

// 5. task creation into a draft ledger
let draft = emptyLedger()
const spec = validateTaskSpec(draft, { id: 'task-c', title: 'C', role: 'worker', writePaths: ['x/'], deps: [] })
check('validateTaskSpec ok', spec.ok === true)
check('duplicate rejected', validateTaskSpec(appendTask(draft, spec.task, 1), spec).ok === false)

// 6. store: snapshot save + reload
const dir = mkdtempSync(join(tmpdir(), 'superagent-'))
const handle = { stateOf: () => emptyLedger() }
const session = { header: { id: 'root-1', cwd: dir, version: 4 } }
const ctxA = { agents: { get: () => undefined } }
const storeA = createStore({ ctx: ctxA, projectionReady: Promise.resolve(handle) })
const created = await storeA.apply(session, current => {
  const validation = validateTaskSpec(current, { id: 'task-d', title: 'D', role: 'worker', writePaths: ['y/'], deps: [] })
  return { ledger: appendTask(current, validation.task, 10), result: { task: validation.task } }
})
check('store create task', created.task?.id === 'task-d' && created.snapshot.ok === true, created.snapshot)
const storeB = createStore({ ctx: ctxA, projectionReady: Promise.resolve(handle) })
const reloaded = await storeB.view(session)
check('store reloads snapshot', reloaded.ledger.tasks['task-d'] !== undefined, reloaded.ledger.tasks)

console.log(failures.length === 0 ? 'ALL PASS' : `FAILURES: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)