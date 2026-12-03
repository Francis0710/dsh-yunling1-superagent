// Smoke test for the M5 presence snapshot (pure logic; no host runtime).
import assert from 'node:assert/strict'
import { presenceSnapshot } from '../superagent-bundle/src/presence.js'

function makeSession(id, { origin = 'subagent', parent, createdAt = 1000, events = [] } = {}) {
  return {
    id,
    header: { id, origin, parentSession: parent, createdAt },
    snapshotEvents: () => events,
  }
}

const childEvents = [
  { type: 'turn/start', time: 2000, seq: 1 },
  { type: 'tool/call', time: 2500, seq: 2, data: { name: 'read' } },
]
const otherEvents = [
  { type: 'turn/start', time: 2100, seq: 1 },
  { type: 'turn/end', time: 2600, seq: 2, data: { reason: 'completed' } },
]

const root = makeSession('session-root-11111111', { origin: undefined, parent: undefined })
const childA = makeSession('session-child-aaaaaaaa', { parent: root.id, createdAt: 1500, events: childEvents })
const childB = makeSession('session-child-bbbbbbbb', { parent: root.id, createdAt: 1600, events: otherEvents })
const grandchild = makeSession('session-grand-cccccccc', { parent: childA.id, createdAt: 1700, events: childEvents })

const sessions = { list: () => [root, childA, childB, grandchild] }
const ctx = { get: name => (name === 'sessions' ? sessions : undefined) }
const store = {
  view: async () => ({
    ledger: {
      order: ['task-a'],
      tasks: {
        'task-a': { id: 'task-a', owner: childA.id, title: '任务 A', state: 'in_progress', files: [] },
      },
    },
  }),
}

const payload = await presenceSnapshot({ ctx, store })
assert.equal(payload.ok, true)
const roots = payload.roots
assert.equal(roots.length, 1)
assert.equal(roots[0].rootSessionId, root.id)
const [first, second, third] = roots[0].children
assert.equal(first.sessionId, childA.id)
assert.equal(first.taskId, 'task-a')
assert.equal(first.name, 'task-a')
assert.equal(first.status, 'tool')
assert.equal(first.action, 'read')
assert.equal(second.status, 'settled')
assert.equal(third.sessionId, grandchild.id)
assert.equal(roots[0].children.length, 3)
for (const child of roots[0].children) {
  assert.ok(Number.isInteger(child.colorIndex) && child.colorIndex >= 0 && child.colorIndex < 8)
}

// Empty sessions service degrades honestly.
const empty = await presenceSnapshot({ ctx: { get: () => undefined }, store: undefined })
assert.equal(empty.ok, false)
assert.equal(empty.error.code, 'NO_SESSIONS')

console.log('m5 presence smoke: PASS')