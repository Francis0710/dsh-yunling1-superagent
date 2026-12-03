/**
 * M8 smoke test: non-blocking parallel dispatch + dependency hand-off + files.
 * Pure in-memory doubles; no host, no network.
 *
 * Run: node .probe/smoke-m8.mjs
 */
import { validatePlan } from '../superagent-bundle/src/schema.js'
import { emptyLedger, importGate, importPlan } from '../superagent-bundle/src/ledger.js'
import { autoDispatchTick } from '../superagent-bundle/src/dispatch.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let failures = 0
const check = (label, condition) => {
  if (condition) {
    console.log(`PASS ${label}`)
  } else {
    failures += 1
    console.log(`FAIL ${label}`)
  }
}

const session = { id: 'root-session', header: { origin: 'app', cwd: 'F:/TMP/superagent-smoke' } }

const validation = validatePlan({
  summary: 'M8 smoke',
  tasks: [
    { id: 'a', title: '独立任务 A', role: 'worker', writePaths: ['out/a/'], deps: [], acceptance: 'A' },
    { id: 'b', title: '独立任务 B', role: 'worker', writePaths: ['out/b/'], deps: [], acceptance: 'B' },
    { id: 'c', title: '汇总 C', role: 'integrator', writePaths: ['out/'], deps: ['a', 'b'], acceptance: 'C' },
  ],
})
if (validation.ok !== true) {
  console.error('FIXTURE INVALID', validation)
  process.exit(1)
}

let ledger = importPlan(importGate(emptyLedger(), 'call-1', { questionId: 'superagent-plan-review', kind: 'plan-review', outcome: 'approved', code: null }, 1), validation.plan, true, 1)
let applyCount = 0

const store = {
  async view() {
    return { ledger, isLive: () => true, path: 'memory' }
  },
  async apply(ignoredSession, mutate) {
    applyCount += 1
    const outcome = mutate(structuredClone(ledger))
    if (outcome !== undefined && outcome !== null && outcome.ledger !== undefined) ledger = outcome.ledger
    return outcome === undefined || outcome === null ? {} : (outcome.result ?? {})
  },
}

const resolvers = []
const activations = []
const subagents = {
  async startActivation(spec) {
    const childId = `child-${activations.length + 1}`
    let resolve
    const result = new Promise(done => {
      resolve = done
    })
    resolvers.push(resolve)
    activations.push({ childId, label: spec.label, prompt: spec.prompt[0].text })
    await sleep(2)
    return { childId, result }
  },
}

const ctx = {
  get(name) {
    if (name === 'sessions') return { list: () => [session] }
    if (name === 'agents') return { get: id => (id === session.id ? { session } : undefined) }
    if (name === 'subagents') return subagents
    return undefined
  },
}

/* 1) tick dispatches A and B in parallel, leaves C waiting on deps. */
const first = await autoDispatchTick({ ctx, store })
const dispatchedIds = first.filter(entry => entry.ok === true).map(entry => entry.taskId).sort()
check('tick dispatches both independent tasks', JSON.stringify(dispatchedIds) === JSON.stringify(['a', 'b']))
check('two children started before either settles (parallel)', activations.length === 2)
const viewDuring = (await store.view()).ledger
check('both tasks in_progress with child owners', viewDuring.tasks.a.state === 'in_progress' && viewDuring.tasks.b.state === 'in_progress' && viewDuring.tasks.a.owner === 'child-1')
check('dependent task stays pending', viewDuring.tasks.c.state === 'pending')

/* 2) resolve both children: completed + files are folded into the ledger. */
resolvers[0]({ stopReason: 'completed', structured: { ok: true, summary: 'A 完成', files: ['out/a/result.md'] }, output: [] })
resolvers[1]({ stopReason: 'completed', structured: { ok: true, summary: 'B 完成', files: ['out/b/result.md'] }, output: [] })
await sleep(30)
const afterSettle = (await store.view()).ledger
check('A settled completed with files', afterSettle.tasks.a.state === 'completed' && afterSettle.tasks.a.files[0] === 'out/a/result.md')
check('B settled completed with files', afterSettle.tasks.b.state === 'completed' && afterSettle.tasks.b.files[0] === 'out/b/result.md')

/* 3) next tick dispatches C once deps are completed. */
const second = await autoDispatchTick({ ctx, store })
check('tick dispatches dependents after deps complete', second.filter(entry => entry.ok === true).map(entry => entry.taskId).join(',') === 'c')
check('C prompt list includes role and deps', activations[2] !== undefined && activations[2].prompt.includes('integrator') && activations[2].prompt.includes('依赖'))
resolvers[2]({ stopReason: 'completed', structured: { ok: true, summary: 'C 完成', files: ['out/summary.md'] }, output: [] })
await sleep(30)

/* 4) a failed child blocks its task instead of pretending success. */
const failing = validatePlan({
  summary: 'fail case',
  tasks: [{ id: 'x', title: '会失败', role: 'worker', writePaths: ['out/x/'], deps: [], acceptance: 'x' }],
})
const failure = importPlan(importGate(ledger, 'call-2', { questionId: 'q2', kind: 'plan-review', outcome: 'approved', code: null }, 2), failing.plan, true, 2)
ledger = failure
const third = await autoDispatchTick({ ctx, store })
check('failed-case task dispatched', third.some(entry => entry.ok === true && entry.taskId === 'x'))
resolvers[3]({ stopReason: 'completed', structured: { ok: false, summary: '做不到' }, output: [] })
await sleep(30)
const afterFail = (await store.view()).ledger
check('ok:false child marks task blocked', afterFail.tasks.x.state === 'blocked' && afterFail.tasks.x.note === '做不到')
check('apply ran a reasonable number of times', applyCount >= 8)

console.log(failures === 0 ? 'M8 SMOKE PASS' : `M8 SMOKE FAIL (${failures})`)
process.exit(failures === 0 ? 0 : 1)