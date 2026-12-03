// M6: projection-shape upgrade replay + snapshot fallback (no host runtime).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../superagent-bundle/src/store.js'

const dir = mkdtempSync(join(tmpdir(), 'superagent-m6-'))
const rootSession = { id: 'session-root-00000001', header: { id: 'session-root-00000001', cwd: dir } }
const ctx = { agents: { get: () => undefined }, get: () => undefined }

function storeWith(stateOf) {
  return createStore({ ctx, projectionReady: Promise.resolve({ stateOf }) })
}

// 1) v2 projection state rebuilds the full ledger.
const v2State = {
  phase: 'Executing',
  planVersion: 2,
  planHash: 'deadbeef',
  order: ['t1'],
  tasks: { t1: { id: 't1', title: '标题', role: 'worker', writePaths: ['docs/'], deps: [], acceptance: '', state: 'pending', owner: null, note: null } },
  gates: { g1: { outcome: 'approved' } },
  pendingGates: { stale: { questionId: 'q' } },
}
const rebuilt = await storeWith(() => v2State).view(rootSession)
assert.equal(rebuilt.ledger.phase, 'Executing')
assert.equal(rebuilt.ledger.planVersion, 2)
assert.equal(rebuilt.ledger.tasks.t1.title, '标题')
assert.deepEqual(rebuilt.ledger.pendingGates, {})

// 2) legacy v1 shape (tasks without specs) must not render half-populated.
const legacy = {
  phase: 'Executing',
  planVersion: 1,
  order: ['t1'],
  tasks: { t1: { id: 't1', state: 'completed', planVersion: 1 } },
  gates: {},
}
const fallback = await storeWith(() => legacy).view(rootSession)
assert.equal(fallback.ledger.phase, 'Draft')
assert.deepEqual(fallback.ledger.tasks, {})

// 3) a snapshot written by an older snapshot version is ignored.
const snapshotPath = join(dir, '.superagent', 'ledger-session-root-00000001.json')
mkdirSync(join(dir, '.superagent'), { recursive: true })
writeFileSync(snapshotPath, JSON.stringify({ version: 0, ledger: { phase: 'Completed', planVersion: 9 } }), 'utf8')
const ignored = await storeWith(() => null).view(rootSession)
assert.equal(ignored.ledger.phase, 'Draft')

// 4) a valid snapshot survives and takes precedence over projection.
const old = JSON.parse(readFileSync(snapshotPath, 'utf8'))
void old

const ledgerToSave = {
  phase: 'Executing',
  planVersion: 3,
  planHash: 'cafe',
  order: ['t2'],
  tasks: { t2: { id: 't2', title: '快照任务', role: 'worker', writePaths: ['x/'], deps: [], acceptance: '', state: 'in_progress', owner: 'agent-1', note: null } },
  gates: {},
  pendingGates: {},
  updatedAt: 1,
}
writeFileSync(snapshotPath, JSON.stringify({ version: 1, savedAt: Date.now(), ledger: ledgerToSave }), 'utf8')
const fromSnapshot = await storeWith(() => null).view(rootSession)
assert.equal(fromSnapshot.ledger.planVersion, 3)
assert.equal(fromSnapshot.ledger.tasks.t2.owner, 'agent-1')

rmSync(dir, { recursive: true, force: true })
console.log('m6 replay/fallback smoke: PASS')