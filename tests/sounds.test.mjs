import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldSoundEvents, matchSoundDeadlines, SoundFileError } from '../src/sounds.mjs';
const field = overrides => ({ id: 'f1', status: 'running', startAt: 1000, observedAt: 1000, ...overrides });
test('sound events follow start, finish, abort, and error without repeating', () => {
  assert.deepEqual(fieldSoundEvents(null, field(), 150, 1000), []);
  assert.deepEqual(fieldSoundEvents(field({ status: 'countdown' }), field(), 150, 1000), ['start']);
  assert.deepEqual(fieldSoundEvents(field({ observedAt: 120000 }), field(), 150, 121000), [], 'the scheduled warning is never replayed by a clock tick');
  assert.deepEqual(fieldSoundEvents(field({ observedAt: 120000 }), field(), 150, 131000), [], 'a delayed tick at 0:20 stays silent');
  assert.deepEqual(fieldSoundEvents(field({ observedAt: 121000 }), field(), 150, 121250), []);
  assert.deepEqual(fieldSoundEvents(field({ observedAt: 150750 }), field(), 150, 151000), ['end']);
  assert.deepEqual(fieldSoundEvents(field({ observedAt: 151000 }), field({ status: 'loaded', matchStatus: 'done' }), 150, 151250), []);
  assert.deepEqual(fieldSoundEvents(field({ observedAt: 150750 }), field({ status: 'loaded', matchStatus: 'done' }), 150, 151000), ['end']);
  assert.deepEqual(fieldSoundEvents(field(), field({ status: 'stopped' }), 150, 2000), ['stop']);
  assert.deepEqual(fieldSoundEvents(field(), field({ status: 'error' }), 150, 2000), ['error']);
  assert.deepEqual(fieldSoundEvents(field(), field({ id: 'f2' }), 150, 2000), []);
});

test('the warning and buzzer keep their deadlines when the countdown becomes a running match', () => {
  const deadlines = { warning: 121000, end: 151000 };
  assert.deepEqual(matchSoundDeadlines(field({ status: 'countdown', countdownUntil: 1000 }), 150), deadlines);
  assert.deepEqual(matchSoundDeadlines(field(), 150), deadlines);
  assert.deepEqual(matchSoundDeadlines(field(), 100), { warning: 71000, end: 101000 });
  assert.deepEqual(matchSoundDeadlines(field(), 30), { warning: null, end: 31000 });
  assert.deepEqual(matchSoundDeadlines(field({ status: 'stopped' }), 150), { warning: null, end: null });
});

test('end audio is prepared ahead of its deadline and can be cancelled', async t => {
  const sources = [];
  let loads = 0;
  t.mock.method(Date, 'now', () => 1000);
  t.mock.method(globalThis, 'fetch', async () => {
    loads++;
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
  });
  const node = () => ({ connect() { return this; }, gain: { value: 0 },
    start(at) { this.at = at; }, stop() { this.stopped = true; } });
  const originalContext = globalThis.AudioContext;
  t.after(() => { if (originalContext) globalThis.AudioContext = originalContext; else delete globalThis.AudioContext; });
  globalThis.AudioContext = class {
    currentTime = 10;
    state = 'running';
    async resume() {}
    async decodeAudioData() { return {}; }
    createBufferSource() { const source = node(); sources.push(source); return source; }
    createGain() { return node(); }
  };
  const { playSound } = await import('../src/sounds.mjs');
  const controller = new AbortController();
  await playSound({ url: '/end.wav' }, 80, { deadline: 151000, signal: controller.signal });
  assert.equal(loads, 1);
  assert.equal(sources[0].at, 160);
  controller.abort();
  assert.equal(sources[0].stopped, true);
  await playSound({ url: '/end.wav' }, 80, { deadline: 151000 });
  assert.equal(loads, 1, 'decoded audio is reused');
  const cancelled = new AbortController();
  cancelled.abort();
  await playSound({ url: '/end.wav' }, 80, { deadline: 151000, signal: cancelled.signal });
  assert.equal(sources.length, 2);
  let now = 150999;
  t.mock.method(globalThis, 'fetch', async () => {
    now = 151001;
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
  });
  await playSound({ url: '/slow-end.wav' }, 80, { deadline: 151000, now: () => now });
  assert.equal(sources.length, 2, 'an end cue that finishes loading after its deadline is skipped');

  let missing = true;
  t.mock.method(globalThis, 'fetch', async () => missing
    ? { ok: false, status: 404 }
    : { ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  await assert.rejects(playSound({ url: '/missing-end.wav' }), SoundFileError);
  await playSound({ url: '/end.wav' });
  assert.equal(sources.length, 3, 'another cue can still play after an upload fails');
  missing = false;
  await playSound({ url: '/missing-end.wav' });
  assert.equal(sources.length, 4, 'failed audio downloads can be retried');

  const requested = Promise.withResolvers();
  const download = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => {
    requested.resolve();
    return download.promise;
  });
  const run = new AbortController();
  const startCue = playSound({ url: '/start.wav' }, 80, { signal: run.signal });
  await requested.promise;
  run.abort();
  download.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  await startCue;
  assert.equal(sources.length, 4, 'a start horn downloaded after its run was aborted stays silent');
});
