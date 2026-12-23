import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SyncClock } from '../src/syncClock.ts'

const time = (min) => (540 + min) * 60000
const config = { idle: 5, interval: 30, paused: false }
test('09:15 stop, 09:20 sync, 09:50 continuous writing, 10:05 idle, 10:35 check only', () => {
  const clock = new SyncClock()
  assert.equal(clock.due(time(0), config), 'sync')
  clock.success(time(0), 0)
  clock.edit(time(15))
  assert.equal(clock.due(time(19.99), config), undefined)
  assert.equal(clock.due(time(20), config), 'idle')
  clock.success(time(20), clock.revision)
  assert.equal(clock.due(time(30), config), undefined)
  for (let t = 35; t <= 50; t++) {
    clock.edit(time(t))
    if (t === 45) {
      assert.equal(clock.due(time(t), config), 'checkpoint')
      clock.saved(clock.revision)
    }
  }
  assert.equal(clock.due(time(50), config), 'sync')
  clock.success(time(50), clock.revision)
  clock.edit(time(60))
  assert.equal(clock.due(time(65), config), 'idle')
  clock.success(time(65), clock.revision)
  assert.equal(clock.due(time(80), config), undefined)
  assert.equal(clock.due(time(95), config), 'sync')
  assert.equal(clock.edited, 0)
})
test('09:28 stop, 09:30 sync, no 09:33 duplicate even if deadlines coincide', () => {
  const clock = new SyncClock()
  for (const when of [25, 28]) {
    clock.success(time(0), clock.revision)
    clock.edit(time(when))
    assert.equal(clock.due(time(30), config), 'sync')
    clock.success(time(30), clock.revision)
    assert.equal(clock.due(time(33), config), undefined)
  }
})
test('edits during push remain pending, pause overrides retries and both periods can be changed', () => {
  const c = new SyncClock()
  c.edit(time(1))
  const before = c.revision
  c.edit(time(2))
  c.success(time(3), before)
  assert.equal(c.due(time(7), config), 'idle')
  assert.equal(c.due(time(7), { ...config, idle: 10 }), undefined)
  c.failed(time(7))
  assert.equal(c.due(time(7.5), config), undefined)
  assert.equal(c.due(time(8), config), 'sync')
  assert.equal(c.due(time(99), { ...config, paused: true }), undefined)
  c.success(time(10), c.revision)
  assert.equal(c.due(time(25), { ...config, interval: 15 }), 'sync')
})
