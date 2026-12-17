import test from 'node:test';
import assert from 'node:assert/strict';
import { matchDuration, matchSecondsRemaining, secondsRemaining } from '../src/timing-state.mjs';
import { activeScheduleBreak, scheduleBreakTimer, scheduleDeadline, scheduledSecondsRemaining } from '../src/schedule-state.mjs';
import { serverTimedState } from '../src/server-timing-state.mjs';
import { advanceCountdown, completeExpiredBreaks, completeExpiredMatches, freshEvent } from '../src/event-state.mjs';

test('match clocks clamp a future start and countdowns round exactly at second boundaries', () => {
  const start = 10_000;
  for (const [now, remaining] of [[0, 150], [9_900, 150], [10_999, 150], [11_000, 149], [159_999, 1], [160_000, 0], [160_001, 0]]) {
    assert.equal(matchSecondsRemaining(start, 150, now), remaining);
  }
  assert.equal(matchSecondsRemaining(start, 150, null), null);
  assert.equal(secondsRemaining(20_000, 19_000), 1);
  assert.equal(secondsRemaining(20_000, 20_000), 0);
});

test('schedule deadlines use the event date and time zone with explicit DST behavior', () => {
  const timeZone = 'America/Chicago';
  const reference = Date.parse('2026-11-01T05:00:00Z');
  assert.equal(scheduleDeadline('1:30 AM', { timeZone, date: '2026-11-01' }, reference), Date.parse('2026-11-01T06:30:00Z'));
  assert.throws(() => scheduleDeadline('2:30 AM', { timeZone, date: '2026-03-08' }, reference), /does not exist/);
  assert.equal(scheduleDeadline('1:00 AM', { timeZone }, Date.parse('2026-11-28T05:55:00Z')), Date.parse('2026-11-28T07:00:00Z'));
  const end = scheduleDeadline('12:15 AM', { timeZone, date: '2026-11-27' }, Date.parse('2026-11-28T05:55:00Z'), { breakEnd: true });
  assert.equal(end, Date.parse('2026-11-28T06:15:00Z'));
  assert.equal(scheduledSecondsRemaining({ countdownDeadlineAt: end }, end - 1000), 1);
  assert.equal(scheduledSecondsRemaining({ countdownDeadlineAt: end }, end), 0);
});

test('server stamps new timers once and preserves a running timestamp and deadlines on subsequent writes', () => {
  const now = Date.parse('2026-11-28T05:55:00Z');
  const initial = freshEvent();
  initial.event = { ...initial.event, timeZone: 'America/Chicago', startCountdown: 5 };
  initial.fields = [{ id: 'f', currentMatch: 'match', status: 'ready' }];
  const requested = { ...initial, fields: [{ ...initial.fields[0], status: 'countdown', countdownUntil: 1 }],
    matches: [{ id: 'item', type: 'Non Break Item', time: '12:10 AM', countdownStartedAt: 1 }],
    breaks: [{ id: 'break', status: 'running', startTime: '11:50 PM', endTime: '12:15 AM', startedAt: 1 }] };
  const saved = serverTimedState(initial, requested, now);
  assert.equal(saved.fields[0].countdownUntil, now + 5000);
  assert.equal(saved.matches[0].countdownStartedAt, now);
  assert.equal(saved.matches[0].countdownDeadlineAt, Date.parse('2026-11-28T06:10:00Z'));
  assert.equal(saved.breaks[0].endDeadlineAt, Date.parse('2026-11-28T06:15:00Z'));
  const running = advanceCountdown(saved, now + 5200);
  assert.equal(running.fields[0].startAt, now + 5000);
  const changed = serverTimedState(running, { ...running, event: { ...running.event, timeZone: 'UTC' },
    fields: [{ ...running.fields[0], startAt: 1 }], matches: requested.matches, breaks: requested.breaks }, now + 8000);
  assert.equal(changed.fields[0].startAt, running.fields[0].startAt);
  assert.deepEqual(changed.matches, saved.matches);
  assert.deepEqual(changed.breaks, saved.breaks);
  assert.equal(activeScheduleBreak(changed, changed.breaks[0].endDeadlineAt - 1)?.id, 'break');
  assert.equal(activeScheduleBreak(changed, changed.breaks[0].endDeadlineAt), undefined);
  assert.equal(serverTimedState(running, running, now, { restore: true }).fields[0].startAt, running.fields[0].startAt);
});


test('countdown captures a duration that settings edits and a late tick cannot change', () => {
  const initial = freshEvent();
  initial.event.startCountdown = 5;
  initial.fields = [{ id: 'f', status: 'ready', currentMatch: 'm' }];
  initial.matches = [{ id: 'm', status: 'ready' }];
  const now = 100_000;
  const countdown = serverTimedState(initial, {
    ...initial, fields: [{ ...initial.fields[0], status: 'countdown', runDuration: 30 }]
  }, now);
  assert.equal(countdown.fields[0].runDuration, 150);
  const elapsed = serverTimedState(countdown, {
    ...countdown, event: { ...countdown.event, matchLength: 30 },
    fields: [{ ...countdown.fields[0], runDuration: 30 }]
  }, now + 1000);
  const running = advanceCountdown(elapsed, now + 5500);
  assert.throws(() => serverTimedState(elapsed, running, now + 4999), /finish the start countdown/);
  assert.equal(serverTimedState(elapsed, running, now + 5500).fields[0].startAt, now + 5000);
  assert.equal(running.fields[0].startAt, now + 5000);
  assert.equal(matchDuration(running.fields[0], running.event), 150);
  assert.equal(completeExpiredMatches(running, now + 154_999), running);
  assert.equal(completeExpiredMatches(running, now + 155_000).matches[0].status, 'done');
  const legacy = { ...running, fields: [{ ...running.fields[0], runDuration: undefined }] };
  const restored = serverTimedState(legacy, legacy, now + 6000, { restore: true });
  assert.equal(restored.fields[0].runDuration, 30);
});

test('changing either timer target recomputes its deadline while preserving its stamped start', () => {
  const now = Date.parse('2026-12-02T18:00:00Z');
  const initial = freshEvent();
  initial.event = { ...initial.event, date: '2026-12-02', timeZone: 'America/Chicago' };
  initial.fields = [{ id: 'f', status: 'empty', mode: 'break', loadedBreakId: 'lunch' }];
  const running = serverTimedState(initial, {
    ...initial, audience: { ...initial.audience, mode: 'break' },
    matches: [{ id: 'item', type: 'Non Break Item', time: '12:35 PM', countdownStartedAt: 1 }],
    breaks: [{ id: 'lunch', status: 'running', startTime: '12:00 PM', endTime: '12:30 PM', startedAt: 1 }],
  }, now);
  const extended = serverTimedState(running, {
    ...running,
    matches: [{ ...running.matches[0], time: '1:00 PM' }],
    breaks: [{ ...running.breaks[0], endTime: '12:45 PM' }],
  }, now + 1_500_000);
  const expiry = now + 45 * 60_000;
  assert.equal(extended.matches[0].countdownStartedAt, now);
  assert.equal(extended.matches[0].countdownDeadlineAt, now + 60 * 60_000);
  assert.equal(extended.breaks[0].startedAt, now);
  assert.equal(extended.breaks[0].endDeadlineAt, expiry);

  const restored = serverTimedState(extended, extended, expiry + 250, { restore: true });
  assert.equal(restored.breaks[0].endDeadlineAt, expiry);
  assert.equal(completeExpiredBreaks(restored, expiry - 1), restored);
  const completed = completeExpiredBreaks(restored, expiry);
  assert.equal(completed.breaks[0].status, 'done');
  assert.equal(completed.breaks[0].endedAt, expiry);
  assert.equal(completed.fields[0].loadedBreakId, null);
  assert.equal(completed.fields[0].mode, 'matches');
  assert.equal(completed.audience.mode, 'blank');
  assert.equal(completeExpiredBreaks(completed, expiry + 250), completed);
});

test('a late same-day break needs a new end while a planned overnight break retains its date', () => {
  const initial = freshEvent();
  initial.event = { ...initial.event, date: '2026-12-02', timeZone: 'America/Chicago' };
  const late = Date.parse('2026-12-02T18:31:00Z');
  const request = { ...initial, breaks: [{ id: 'lunch', status: 'running', startTime: '12:00 PM', endTime: '12:30 PM', startedAt: 1 }] };
  assert.throws(() => serverTimedState(initial, request, late), /Set a new end time/);
  const updated = serverTimedState(initial, { ...request, breaks: [{ ...request.breaks[0], endTime: '12:45 PM' }] }, late);
  assert.equal(updated.breaks[0].endDeadlineAt, Date.parse('2026-12-02T18:45:00Z'));

  const overnight = { startTime: '11:50 PM', endTime: '12:15 AM' };
  const beforeMidnight = Date.parse('2026-12-03T05:55:00Z');
  const afterMidnight = Date.parse('2026-12-03T06:05:00Z');
  const deadline = Date.parse('2026-12-03T06:15:00Z');
  for (const date of ['2026-12-02', '']) {
    const state = { ...initial, event: { ...initial.event, date } };
    assert.equal(scheduleBreakTimer(overnight, state, beforeMidnight).endDeadlineAt, deadline);
    assert.equal(scheduleBreakTimer(overnight, state, afterMidnight).endDeadlineAt, deadline);
  }
  const linked = { ...initial, matches: [{ id: 'anchor', time: '11:47 PM' }] };
  assert.equal(scheduleBreakTimer({ afterMatchId: 'anchor', endTime: '12:15 AM' }, linked, beforeMidnight).endDeadlineAt, deadline);
});
