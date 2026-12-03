import test from 'node:test';
import assert from 'node:assert/strict';
import { heartbeatTimeoutMs, snapshotUpdate, streamIsHealthy } from '../src/event-sync-state.mjs';

test('switching events accepts a lower revision and ignores a delayed response from the old generation', () => {
  const a = { generation: 'event-a', revision: 80, state: {} };
  const b = { generation: 'event-b', revision: 1, state: {} };
  assert.equal(snapshotUpdate(a, b), 'replace');
  assert.equal(snapshotUpdate(b, a, a.generation), 'ignore');
  assert.equal(snapshotUpdate(b, { ...b, revision: 0 }), 'ignore');
  assert.equal(snapshotUpdate(b, { ...b, revision: 2 }), 'update');
});

test('the event stream degrades after missed heartbeats and recovers on an observed frame', () => {
  assert.equal(streamIsHealthy(null, 0), false);
  assert.equal(streamIsHealthy(0, heartbeatTimeoutMs - 1), true);
  assert.equal(streamIsHealthy(0, heartbeatTimeoutMs), false);
  assert.equal(streamIsHealthy(heartbeatTimeoutMs, heartbeatTimeoutMs + 1), true);
});
