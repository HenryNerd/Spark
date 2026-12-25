import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteScheduleItems, fieldRemovalBlocker, matchesAffectedByFieldRemoval, removeField, setFieldDisplayMode } from '../src/event-state.mjs';
import { applyMatchEdit, matchEditPatch, matchTbdBlocker } from '../src/event-state.mjs';
import { tbdTeam } from '../src/schedule-state.mjs';
import { hideMatch, matchVisibility, matchVisibilityBlocker, onDeckScheduleItem, startScheduleItemCountdown, dismissScheduleItem, scheduleItemStatus, setScheduleItemStatus, matchReadyBlockers, matchStartWarnings, setAnnouncerReady, isActiveField, abortMatch, discardMatch, currentMatch, nextUpMatch, unreadyMatch, enterAwardsMode, onDeckBreak, completeBreak, editMatchState, loadBreak, setBreakStatus, audienceField, loadMatch, readyMatch, startMatch, advanceCountdown, completeExpiredMatches, transitionError } from '../src/event-state.mjs';

const event = () => ({
  schema: 3, event: { startCountdown: 5, matchLength: 150 },
  audience: { mode: 'awards', presenterField: 'f2' },
  fields: [
    { id: 'f1', name: 'Field 1', currentMatch: 'm1', status: 'loaded', startAt: null },
    { id: 'f2', name: 'Field 2', currentMatch: 'm2', status: 'loaded', startAt: null }
  ],
  matches: [
    { id: 'm1', fieldId: 'f1', status: 'loaded' },
    { id: 'm2', fieldId: 'f2', status: 'loaded' },
    { id: 'm3', fieldId: 'f1', status: 'scheduled' }
  ]
});

test('bulk schedule deletion clears loaded references and preserves unselected items', () => {
  const state = event();
  state.matches.push({ id: 'event-item', type: 'Non Break Item' });
  state.breaks = [{ id: 'break-1' }, { id: 'm1', afterMatchId: 'm1' }];
  state.fields[0] = { ...state.fields[0], loadedBreakId: 'break-1', mode: 'break' };
  state.audience = { mode: 'prematch', currentFieldId: 'f1', activeFieldId: 'f1' };
  const next = deleteScheduleItems(state, { matchIds: ['m1', 'event-item'], breakIds: ['break-1'] });
  assert.deepEqual(next.matches.map(item => item.id), ['m2', 'm3']);
  assert.deepEqual(next.breaks, [state.breaks[1]]);
  assert.deepEqual(next.fields[0], { ...state.fields[0], currentMatch: null, loadedBreakId: null, mode: 'matches', status: 'empty', notReady: false, startAt: null, countdownUntil: null });
  assert.deepEqual(next.audience, { mode: 'blank', currentFieldId: null, activeFieldId: null, awardPresentation: 'hidden' });
  assert.equal(next.fields[1], state.fields[1]);
  assert.equal(transitionError(state, next), null);
  assert.equal(deleteScheduleItems(next, { matchIds: ['m1'] }), next);
});

test('bulk schedule deletion blocks active items without deleting the rest of the selection', () => {
  const state = startMatch(readyMatch(event(), 'f1'), 'f1', 1000);
  state.breaks = [{ id: 'running-break', status: 'running', startedAt: 1000 }];
  state.matches.push({ id: 'countdown-item', type: 'Non Break Item', countdownStartedAt: 1000 });
  const before = structuredClone(state);
  assert.throws(() => deleteScheduleItems(state, { matchIds: ['m3', 'm1'] }), /Stop the match/);
  assert.throws(() => deleteScheduleItems(state, { matchIds: ['m3'], breakIds: ['running-break'] }), /Stop the break/);
  assert.throws(() => deleteScheduleItems(state, { matchIds: ['m3', 'countdown-item'] }), /Dismiss the countdown/);
  assert.deepEqual(state, before);
});

test('running and counting down fields reject replacement loads without changing the event', () => {
  const countdown = startMatch(readyMatch(event(), 'f1'), 'f1', 1000);
  for (const state of [countdown, advanceCountdown(countdown, 6000)]) {
    const before = structuredClone(state);
    assert.equal(loadMatch(state, 'm3', 'f1'), state);
    assert.equal(loadMatch(state, 'm1', 'f2'), state);
    assert.deepEqual(state, before);
  }
});

test('a different field can be prepared while the first runs', () => {
  const state = advanceCountdown(startMatch(readyMatch(event(), 'f1'), 'f1', 1000), 6000);
  const next = loadMatch(state, 'm3', 'f2');
  assert.equal(next.fields[0].currentMatch, 'm1');
  assert.equal(next.fields[0].status, 'running');
  assert.equal(next.fields[1].currentMatch, 'm3');
  assert.equal(transitionError(state, next), null);
});

test('countdown reserves the only active field and prevents another start', () => {
  const state = startMatch(readyMatch(event(), 'f1'), 'f1', 1000);
  assert.equal(startMatch(state, 'f2', 2000), state);
  const running = advanceCountdown(state, 6500);
  assert.equal(startMatch(running, 'f2', 7000), running);
  assert.equal(running.fields.filter(isActiveField).length, 1);
  assert.equal(running.fields[0].startAt, 6000);
});

test('starting with or without a countdown switches the audience to that field and retains it after stopping', () => {
  for (const seconds of [0, 5]) {
    const state = event(); state.event.startCountdown = seconds;
    const next = startMatch(readyMatch(state, 'f1'), 'f1', 1000);
    assert.equal(next.audience.mode, 'live');
    assert.equal(audienceField(next).id, 'f1');
    next.fields[0].status = 'ready';
    assert.equal(audienceField(next).id, 'f1');
  }
});

test('two desks starting different fields from the same snapshot cannot overwrite one another', () => {
  const initial = event();
  const ready = readyMatch(initial, 'f1');
  const first = startMatch(ready, 'f1', 1000);
  const second = startMatch(readyMatch(initial, 'f2'), 'f2', 1001);
  assert.equal(transitionError(ready, first), null);
  assert.match(transitionError(initial, first), /Ready before starting/);
  assert.match(transitionError(first, second), /Stop the match on Field 1/);
});

test('server guard rejects replacing or unloading an active match even when the submitted snapshot also stops it', () => {
  const active = startMatch(readyMatch(event(), 'f1'), 'f1', 1000);
  for (const replacement of ['m3', null]) {
    const stale = structuredClone(active);
    Object.assign(stale.fields[0], { currentMatch: replacement, status: replacement ? 'ready' : 'empty' });
    assert.match(transitionError(active, stale), /before loading, unloading/);
  }
});

test('the active field can be stopped, then another field can start', () => {
  const active = startMatch(readyMatch(event(), 'f1'), 'f1', 1000);
  const stopped = { ...active, fields: active.fields.map(f => ({ ...f, status: 'loaded', countdownUntil: null })) };
  assert.equal(transitionError(active, stopped), null);
  const staged = readyMatch(stopped, 'f2');
  const next = startMatch(staged, 'f2', 2000);
  assert.equal(transitionError(staged, next), null);
  assert.equal(audienceField(next).id, 'f2');
});

test('an expired match is completed, then unloaded from its field', () => {
  const eventState = event(); eventState.event.startCountdown = 0;
  const running = startMatch(readyMatch(currentMatch(eventState, 'f1'), 'f1'), 'f1', 1000);
  const completed = completeExpiredMatches(running, 151000);
  assert.equal(completed.matches.find(match => match.id === 'm1').status, 'done');
  assert.equal(completed.fields[0].status, 'loaded');
  assert.equal(completed.fields[0].currentMatch, 'm1');
  assert.equal(completed.audience.mode, 'blank');
  assert.equal(transitionError(running, completed), null);

  const unloaded = completeExpiredMatches(completed, 151001);
  assert.equal(unloaded.fields[0].status, 'empty');
  assert.equal(unloaded.fields[0].currentMatch, null);
  assert.equal(transitionError(completed, unloaded), null);
  assert.equal(unloaded.audience.currentFieldId, null);
  assert.deepEqual(matchReadyBlockers(unloaded, 'f2'), []);
  const sponsors = { ...unloaded, audience: { ...unloaded.audience, mode: 'sponsors' } };
  assert.deepEqual(loadMatch(sponsors, 'm3', 'f1').audience, sponsors.audience);
});

test('controller runs hold the completed match through later ticks until Clear', () => {
  const staged = readyMatch(currentMatch(event(), 'f1'), 'f1');
  const countdown = startMatch(staged, 'f1', 1000, { holdFinished: true });
  const running = advanceCountdown(countdown, 6500);
  const finished = completeExpiredMatches(running, 156000);
  assert.equal(finished.matches[0].status, 'done');
  assert.equal(finished.fields[0].currentMatch, 'm1');
  assert.equal(completeExpiredMatches(finished, 157000), finished);
  const cleared = discardMatch(finished, 'f1');
  assert.equal(cleared.fields[0].currentMatch, null);
  assert.equal(cleared.matches[0].status, 'done');
  assert.equal(cleared.fields[0].holdFinished, undefined);
  assert.equal(loadMatch(finished, 'm3', 'f1').fields[0].holdFinished, undefined);
  assert.equal(abortMatch(countdown, 'f1').fields[0].holdFinished, undefined);
});

test('server rejects competing Ready writes during staging, countdown and running', () => {
  const upNext = currentMatch(event(), 'f1');
  const staged = readyMatch(upNext, 'f1');
  const countdown = startMatch(staged, 'f1', 1000);
  const other = readyMatch(currentMatch(event(), 'f2'), 'f2');
  assert.match(transitionError(event(), staged), /Up Next/);
  assert.match(transitionError(upNext, other), /Up Next/);
  assert.match(transitionError(staged, other), /Only one match can be ready/);
  for (const active of [countdown, advanceCountdown(countdown, 6000)]) {
    const conflict = structuredClone(active);
    conflict.fields[1].status = conflict.matches[1].status = 'ready';
    assert.equal(readyMatch(active, 'f2'), active);
    assert.match(transitionError(active, conflict), /Stop the active match/);
    assert.match(transitionError(null, conflict), /Stop the active match/);
    assert.match(transitionError(active, other), /Stop the active match/);
  }
});

test('server guard rejects multiple active fields and starting an empty field', () => {
  const state = event(); state.fields.forEach(f => { f.status = 'running'; });
  assert.match(transitionError(null, state), /Only one field/);
  state.fields[1].status = 'ready'; state.fields[0].currentMatch = null;
  assert.match(transitionError(null, state), /Load a match/);
});

for (const countdown of [0, 5]) {
  test(`aborting with countdown ${countdown} retains the match and allows Ready or Discard`, () => {
    const initial = currentMatch(event(), 'f1'); initial.event.startCountdown = countdown;
    const active = startMatch(readyMatch(initial, 'f1'), 'f1', 1000);
    const aborted = abortMatch(active, 'f1');
    assert.equal(transitionError(active, aborted), null);
    assert.equal(aborted.fields[0].status, 'stopped');
    assert.equal(aborted.fields[0].currentMatch, 'm1');
    assert.equal(aborted.fields[0].startAt, null);
    assert.equal(aborted.fields[0].countdownUntil, null);
    assert.equal(aborted.matches[0].status, 'stopped');
    assert.equal(startMatch(aborted, 'f1'), aborted);
    const ready = readyMatch(aborted, 'f1');
    assert.equal(ready.fields[0].status, 'ready');
    assert.equal(ready.matches[0].status, 'ready');
    assert.equal(transitionError(aborted, ready), null);
    const discarded = discardMatch(aborted, 'f1');
    assert.equal(discarded.fields[0].status, 'empty');
    assert.equal(discarded.fields[0].currentMatch, null);
    assert.equal(discarded.matches[0].status, 'scheduled');
    assert.equal(transitionError(aborted, discarded), null);
    assert.equal(discardMatch(active, 'f1'), active);
  });
}

test('Next Up is exclusive, can become Ready, and can be discarded', () => {
  const first = nextUpMatch(event(), 'f1');
  assert.equal(first.fields[0].status, 'next');
  assert.equal(first.matches[0].status, 'next');
  assert.equal(nextUpMatch(first, 'f2'), first);
  const second = nextUpMatch(hideMatch(first, 'f1'), 'f2');
  assert.equal(second.fields[0].status, 'loaded');
  assert.equal(second.matches[0].status, 'loaded');
  assert.equal(second.fields[1].status, 'next');
  assert.equal(transitionError(first, second), null);
  const ready = readyMatch(second, 'f2');
  assert.equal(ready.fields[1].status, 'ready');
  assert.equal(ready.matches[1].status, 'ready');
  assert.equal(nextUpMatch(ready, 'f2').fields[1].status, 'next');
  assert.equal(discardMatch(second, 'f2').matches[1].status, 'scheduled');
  const active = startMatch(ready, 'f2', 1000);
  assert.equal(nextUpMatch(active, 'f2'), active);
  assert.equal(nextUpMatch(active, 'f1').fields[0].status, 'next');
});

test('Current chooses the audience match and limits Ready to that field', () => {
  const selected = currentMatch(nextUpMatch(event(), 'f2'), 'f1');
  assert.equal(selected.fields[0].status, 'current');
  assert.equal(audienceField(selected).id, 'f1');
  assert.equal(selected.audience.mode, 'awards');
  assert.equal(readyMatch(selected, 'f2'), selected);
  const ready = readyMatch(selected, 'f1');
  assert.equal(ready.fields[0].status, 'ready');
  assert.equal(currentMatch(ready, 'f2'), ready);
  const switched = currentMatch(hideMatch(ready, 'f1'), 'f2');
  assert.equal(switched.fields[0].status, 'loaded');
  assert.equal(switched.matches[0].status, 'loaded');
  assert.equal(switched.fields[1].status, 'current');
  assert.equal(audienceField(switched).id, 'f2');
  assert.equal(transitionError(ready, switched), null);
  const running = startMatch(ready, 'f1', 1000);
  assert.equal(currentMatch(running, 'f2'), running);
});

test('Un-Ready returns both states to Loaded and requires Ready before starting', () => {
  const ready = readyMatch(currentMatch(event(), 'f1'), 'f1');
  const loaded = unreadyMatch(ready, 'f1');
  assert.equal(loaded.fields[0].status, 'loaded');
  assert.equal(loaded.fields[0].notReady, true);
  assert.equal(loaded.matches[0].status, 'loaded');
  assert.equal(loaded.fields[0].currentMatch, 'm1');
  assert.equal(loaded.audience.currentFieldId, 'f1');
  assert.equal(transitionError(ready, loaded), null);
  assert.equal(startMatch(loaded, 'f1'), loaded);
  assert.equal(readyMatch(loaded, 'f1').fields[0].notReady, false);
  assert.equal(loadMatch(loaded, 'm3', 'f1').fields[0].notReady, false);
  assert.equal(unreadyMatch(startMatch(ready, 'f1', 1000), 'f1').fields[0].status, 'countdown');
});

test('visibility switches are single-choice and Hidden releases queue slots without unloading', () => {
  let state = currentMatch(event(), 'f1');
  assert.equal(matchVisibility(state, 'f1'), 'current');
  assert.match(matchVisibilityBlocker(state, 'f2', 'current'), /Field 1/);
  state = nextUpMatch(state, 'f1');
  assert.equal(matchVisibility(state, 'f1'), 'next');
  assert.equal(state.audience.currentFieldId, null);
  assert.equal(state.audience.activeFieldId, null);
  assert.equal(state.audience.mode, 'blank');
  assert.equal(state.matches[0].status, 'next');
  assert.match(matchVisibilityBlocker(state, 'f2', 'next'), /already On Deck/);
  state = currentMatch(state, 'f2');
  state = hideMatch(state, 'f1');
  assert.equal(matchVisibility(state, 'f1'), 'loaded');
  assert.equal(state.fields[0].currentMatch, 'm1');
  assert.equal(state.matches[0].status, 'loaded');
  assert.equal(state.audience.currentFieldId, 'f2');
  assert.equal(matchVisibilityBlocker(state, 'f1', 'next'), null);
  state = hideMatch(state, 'f2');
  assert.equal(matchVisibility(state, 'f2'), 'loaded');
  assert.equal(state.audience.mode, 'blank');
  assert.equal(matchVisibilityBlocker(state, 'f1', 'current'), null);
});

test('hiding a ready match clears approval, and active matches lock all visibility choices', () => {
  const state = readyMatch(currentMatch(event(), 'f1'), 'f1');
  state.matches[0].announcerReady = true;
  const hidden = hideMatch(state, 'f1');
  assert.equal(hidden.fields[0].status, 'loaded');
  assert.equal(hidden.matches[0].announcerReady, false);
  assert.equal(startMatch(hidden, 'f1'), hidden);
  const active = startMatch(state, 'f1', 1000);
  assert.equal(hideMatch(active, 'f1'), active);
  for (const status of ['current', 'next', 'loaded']) assert.ok(matchVisibilityBlocker(active, 'f1', status));
});

test('loading a third field does not steal an occupied On Deck slot', () => {
  const state = nextUpMatch(currentMatch(event(), 'f1'), 'f2');
  state.fields.push({ id: 'f3', name: 'Field 3', status: 'empty' });
  const loaded = loadMatch(state, 'm3', 'f3');
  assert.equal(loaded.fields[1].status, 'next');
  assert.equal(loaded.fields[2].status, 'loaded');
  assert.equal(loaded.matches[1].status, 'next');
  assert.equal(transitionError(state, loaded), null);
  const unloaded = discardMatch(loaded, 'f1');
  assert.equal(unloaded.audience.currentFieldId, null);
  assert.equal(matchVisibilityBlocker(unloaded, 'f3', 'current'), null);
});

test('server guard rejects duplicate Up Next assignments', () => {
  const state = event();
  state.fields.forEach(field => { field.status = 'current'; });
  assert.match(transitionError(null, state), /Only one match can be Up Next/);
});

test('awards mode requires a separate Stop before switching every field and the audience', () => {
  const initial = event(); initial.awards = [{ id: 'award1', name: 'Champion' }];
  const active = startMatch(readyMatch(currentMatch(initial, 'f1'), 'f1'), 'f1', 1000);
  assert.equal(enterAwardsMode(active), active);
  assert.equal(setFieldDisplayMode(active, 'awards'), active);
  const stopped = abortMatch(active, 'f1');
  const awards = enterAwardsMode(stopped);
  assert.ok(awards.fields.every(field => field.mode === 'awards'));
  assert.equal(awards.fields[0].status, 'stopped');
  assert.equal(awards.audience.mode, 'awards');
  assert.equal(awards.audience.awardsMode, true);
  assert.equal(awards.audience.awardId, 'award1');
  assert.match(transitionError(active, awards), /before switching fields to Awards/);
  assert.equal(transitionError(stopped, awards), null);
  assert.equal(enterAwardsMode({ ...initial, awards: [] }).audience.awardId, '');
});

test('breaks replace the On Deck match and completion clears the break display', () => {
  const initial = event();
  initial.breaks = [{ id: 'b1', title: 'Lunch', afterMatchId: 'm1' }, { id: 'b2', title: 'Reset' }];
  const selected = onDeckBreak(nextUpMatch(initial, 'f1'), 'b1');
  assert.equal(selected.fields[0].status, 'loaded');
  assert.equal(selected.matches[0].status, 'loaded');
  assert.equal(selected.breaks[0].status, 'next');
  assert.equal(transitionError(initial, selected), null);
  const switched = onDeckBreak(selected, 'b2');
  assert.equal(switched.breaks[0].status, 'scheduled');
  assert.equal(switched.breaks[1].status, 'next');
  assert.equal(nextUpMatch(switched, 'f1'), switched);
  const running = { ...selected, audience: { mode: 'break' }, breaks: [{ ...selected.breaks[0], startedAt: 1000, status: 'running' }] };
  const completed = completeBreak(running, 'b1', 2000);
  assert.equal(completed.breaks[0].status, 'done');
  assert.equal(completed.breaks[0].endedAt, 2000);
  assert.equal(completed.audience.mode, 'blank');
  assert.equal(onDeckBreak(completed, 'b1'), completed);
});

test('editor status changes use the field queue, Ready, countdown, and Stop transitions', () => {
  const initial = event();
  const scheduled = editMatchState(initial, 'm1', { status: 'scheduled' }, 1000);
  assert.equal(scheduled.fields[0].currentMatch, null);
  const loaded = editMatchState(scheduled, 'm1', { status: 'loaded' }, 1000);
  assert.equal(loaded.fields[0].currentMatch, 'm1');
  const current = editMatchState(loaded, 'm1', { status: 'current' }, 1000);
  assert.equal(current.audience.currentFieldId, 'f1');
  assert.throws(() => editMatchState(current, 'm1', { status: 'countdown' }, 1000), /Mark this match Ready/);
  const staged = editMatchState(current, 'm1', { status: 'ready' }, 1000);
  assert.throws(() => editMatchState(staged, 'm1', { status: 'running' }, 1000), /Select Starting/);
  const countdown = editMatchState(staged, 'm1', { status: 'countdown' }, 1000);
  assert.equal(countdown.fields[0].countdownUntil, 6000);
  assert.equal(transitionError(staged, countdown), null);
  const running = advanceCountdown(countdown, 6001);
  assert.throws(() => editMatchState(running, 'm1', { status: 'done' }), /Stop the match/);
  assert.equal(editMatchState(running, 'm1', { status: 'stopped' }).fields[0].status, 'stopped');
});

function realTeamMatch(teamB = '2') {
  const state = event();
  state.teams = [{ number: '1', name: 'One' }, { number: '2', name: 'Two' }, { number: '3', name: 'Three' }];
  state.matches[0] = {
    ...state.matches[0], type: 'Robot Round', name: 'Match 1', time: '9:00 AM', teamA: '1', teamB,
  };
  return state;
}

test('an explicit TBD match can be staged but waits for team assignment before Ready and Start', () => {
  const initial = realTeamMatch(tbdTeam);
  const staged = currentMatch(initial, 'f1');
  assert.equal(transitionError(initial, staged), null);
  assert.equal(staged.matches[0].status, 'current');
  assert.match(matchTbdBlocker(staged.matches[0]), /TBD/);
  assert.match(matchReadyBlockers(staged, 'f1').join(' '), /Assign a team to each TBD slot/);
  assert.equal(readyMatch(staged, 'f1'), staged);
  assert.throws(() => editMatchState(staged, 'm1', { status: 'ready' }), /TBD/);
  const forcedReady = {
    ...staged,
    fields: staged.fields.map(item => item.id === 'f1' ? { ...item, status: 'ready' } : item),
    matches: staged.matches.map(item => item.id === 'm1' ? { ...item, status: 'ready' } : item),
  };
  assert.match(transitionError(staged, forcedReady), /TBD/);
  assert.equal(startMatch(forcedReady, 'f1'), forcedReady);
  const filled = editMatchState(staged, 'm1', { teamB: '2' });
  const ready = readyMatch(filled, 'f1');
  assert.equal(transitionError(filled, ready), null);
  const started = startMatch(ready, 'f1', 1000);
  assert.equal(transitionError(ready, started), null);
  assert.equal(started.fields[0].status, 'countdown');
  assert.throws(() => editMatchState(ready, 'm1', { teamB: tbdTeam }), /Stop or Un-Ready/);
  assert.throws(() => editMatchState(started, 'm1', { status: 'stopped', teamB: tbdTeam }), /Stop or Un-Ready/);
  const unstaged = unreadyMatch(ready, 'f1');
  const returnedToTbd = editMatchState(unstaged, 'm1', { teamB: tbdTeam });
  assert.equal(transitionError(unstaged, returnedToTbd), null);
  assert.match(transitionError(ready, returnedToTbd), /Stop or Un-Ready/);
});

test('wildcard flags belong to real teams and can be set or cleared only before or after a run', () => {
  const initial = realTeamMatch();
  const wildcard = editMatchState(initial, 'm1', { wildcardA: true });
  assert.equal(transitionError(initial, wildcard), null);
  const staged = currentMatch(wildcard, 'f1');
  const ready = readyMatch(staged, 'f1');
  const active = startMatch(ready, 'f1', 1000);
  assert.equal(active.matches[0].wildcardA, true);
  assert.equal(transitionError(ready, active), null);
  assert.throws(() => editMatchState(active, 'm1', { wildcardA: false }), /Stop this match/);
  const forcedEdit = { ...active, matches: [{ ...active.matches[0], wildcardA: false }, ...active.matches.slice(1)] };
  assert.match(transitionError(active, forcedEdit), /Stop this match/);
  const revised = editMatchState(wildcard, 'm1', { teamA: tbdTeam });
  assert.equal(revised.matches[0].wildcardA, false);
  assert.equal(transitionError(wildcard, revised), null);
  assert.throws(() => editMatchState(revised, 'm1', { wildcardA: true }), /Assign Team A/);
  assert.throws(() => editMatchState(initial, 'm1', { teamA: '', wildcardA: true }), /Assign Team A/);
  const testMatch = editMatchState(wildcard, 'm1', { type: 'Test Match', teamA: '', teamB: '' });
  assert.equal(testMatch.matches[0].wildcardA, false);
  assert.equal(startMatch(readyMatch(testMatch, 'f1'), 'f1', 1000).fields[0].status, 'countdown');
});

test('match-edit wildcard changes keep the original team assignment in the optimistic check', () => {
  const before = realTeamMatch();
  const draft = matchEditPatch(before.matches[0], { wildcardA: true });
  assert.deepEqual(draft, {
    originals: { wildcardA: false, teamA: '1' },
    changes: { wildcardA: true, teamA: '1' },
  });
  assert.equal(applyMatchEdit(before, { matchId: 'm1', ...draft }).matches[0].wildcardA, true);
  const concurrent = editMatchState(before, 'm1', { teamA: '3' });
  assert.throws(() => applyMatchEdit(concurrent, { matchId: 'm1', ...draft }), /Another desk changed this match/);
});

test('one running break blocks Ready and Start through shared transitions', () => {
  const initial = event();
  initial.breaks = [{ id: 'lunch', title: 'Lunch', status: 'running', startedAt: 1000 }];
  assert.equal(readyMatch(initial, 'f1'), initial);
  assert.throws(() => editMatchState(initial, 'm1', { status: 'ready' }), /End Lunch/);
  const withoutBreak = { ...initial, breaks: [] };
  const staged = readyMatch(withoutBreak, 'f1');
  assert.match(transitionError(initial, { ...staged, breaks: initial.breaks }), /End Lunch/);
  const oldConflict = { ...staged, breaks: initial.breaks };
  assert.equal(startMatch(oldConflict, 'f1', 2000), oldConflict);
  assert.throws(() => editMatchState(oldConflict, 'm1', { status: 'countdown' }), /End Lunch/);
  assert.match(transitionError(staged, oldConflict), /un-ready/);
  assert.equal(transitionError(oldConflict, oldConflict), null);
  const ended = completeBreak(oldConflict, 'lunch', 2000);
  assert.equal(startMatch(ended, 'f1', 2001).fields[0].status, 'countdown');
});

test('field menu actions affect the selected field and respect its active match', () => {
  const state = event();
  const loaded = loadMatch(state, 'm3', 'f2');
  assert.equal(loaded.fields[0], state.fields[0]);
  assert.equal(loaded.fields[1].currentMatch, 'm3');
  const visible = currentMatch(loaded, 'f2');
  assert.equal(visible.audience.currentFieldId, 'f2');
  const active = startMatch(readyMatch(visible, 'f2'), 'f2', 1000);
  assert.equal(loadMatch(active, 'm2', 'f2'), active);
  assert.equal(discardMatch(active, 'f2'), active);
  assert.equal(hideMatch(active, 'f2'), active);
  const unloaded = discardMatch(abortMatch(active, 'f2'), 'f2');
  assert.equal(unloaded.fields[0], state.fields[0]);
  assert.equal(unloaded.fields[1].currentMatch, null);
  assert.equal(unloaded.audience.currentFieldId, null);
});

test('field removal clears staging and display references without deleting completed results', () => {
  const original = currentMatch(event(), 'f1');
  original.audience.presenterField = 'f1';
  original.matches.push({ id: 'final', status: 'done', fieldId: 'f1', score: 93 });
  assert.deepEqual(matchesAffectedByFieldRemoval(original, 'f1').map(item => item.id), ['m1', 'm3', 'final']);
  const removed = removeField(original, 'f1');
  assert.deepEqual(removed.fields.map(item => item.id), ['f2']);
  assert.deepEqual(removed.matches.find(item => item.id === 'final'), { id: 'final', status: 'done', fieldId: null, score: 93 });
  assert.equal(removed.matches[0].status, 'scheduled');
  assert.equal(removed.matches[0].fieldId, null);
  for (const key of ['currentFieldId', 'activeFieldId', 'presenterField']) assert.equal(removed.audience[key], null);
  assert.equal(transitionError(original, removed), null);
  assert.match(transitionError(original, { ...original, fields: removed.fields }), /Clear match assignments/);
  assert.match(fieldRemovalBlocker(removed, 'f2'), /at least one/);
  assert.throws(() => removeField(removed, 'f2'), /at least one/);
  const active = startMatch(readyMatch(original, 'f1'), 'f1', 1000);
  assert.throws(() => removeField(active, 'f1'), /Stop the match/);
});

test('loading breaks selects a field without interrupting an active match', () => {
  const initial = event(); initial.breaks = [{ id: 'b1', title: 'Lunch' }];
  const loaded = loadBreak(initial, 'b1', 'f2');
  assert.equal(loaded.fields[1].loadedBreakId, 'b1');
  assert.equal(loaded.fields[1].mode, 'break');
  assert.equal(loadMatch(loaded, 'm3', 'f2').fields[1].loadedBreakId, null);
  const active = startMatch(readyMatch(initial, 'f1'), 'f1', 1000);
  assert.equal(loadBreak(active, 'b1', 'f1'), active);
});

test('break statuses support starting, cancellation, completion and rescheduling', () => {
  const initial = event(); initial.breaks = [{ id: 'b1', status: 'scheduled' }];
  const deck = setBreakStatus(initial, 'b1', 'next', 1000);
  assert.equal(deck.breaks[0].status, 'next');
  const running = setBreakStatus(deck, 'b1', 'running', 2000);
  assert.equal(running.audience.mode, 'break');
  assert.equal(running.breaks[0].startedAt, 2000);
  const cancelled = setBreakStatus(running, 'b1', 'cancelled', 3000);
  assert.equal(cancelled.breaks[0].endedAt, 3000);
  assert.equal(cancelled.audience.mode, 'blank');
  const reset = setBreakStatus(cancelled, 'b1', 'scheduled', 4000);
  assert.equal(reset.breaks[0].endedAt, null);
  assert.equal(reset.breaks[0].startedAt, null);
  assert.equal(setBreakStatus(reset, 'b1', 'done', 5000).breaks[0].status, 'done');
  assert.throws(() => setBreakStatus(readyMatch(initial, 'f1'), 'b1', 'running'), /un-ready/);
});


test('announcer OK is optional, scoped to a ready match, and resets for each readiness cycle', () => {
  const initial = event();
  initial.event.announcerOK = true;
  assert.equal(setAnnouncerReady(initial, 'm1', true), initial);
  const ready = readyMatch(initial, 'f1');
  assert.equal(ready.matches[0].announcerReady, false);
  const confirmed = setAnnouncerReady(ready, 'm1', true);
  assert.equal(confirmed.matches[0].announcerReady, true);
  assert.equal(confirmed.matches[1].announcerReady, undefined);
  assert.equal(setAnnouncerReady(confirmed, 'm1', false).matches[0].announcerReady, false);
  const again = readyMatch(unreadyMatch(confirmed, 'f1'), 'f1');
  assert.equal(again.matches[0].announcerReady, false);
  const disabled = { ...ready, event: { ...ready.event, announcerOK: false } };
  assert.equal(setAnnouncerReady(disabled, 'm1', true), disabled);
  assert.equal(startMatch(again, 'f1', 1000).fields[0].status, 'countdown');
});


test('announcer can confirm Up Next and keep the confirmation when the field becomes Ready', () => {
  const initial = event();
  initial.event.announcerOK = true;
  const upcoming = currentMatch(initial, 'f1');
  const confirmed = setAnnouncerReady(upcoming, 'm1', true);
  assert.equal(confirmed.matches[0].announcerReady, true);
  const ready = readyMatch(confirmed, 'f1');
  assert.equal(ready.matches[0].announcerReady, true);
  const running = startMatch(ready, 'f1', 1000);
  assert.equal(running.matches[0].announcerReady, false);
  assert.equal(setAnnouncerReady(running, 'm1', true), running);
});


test('selecting Up Next defaults the announcer to not ready even with an old confirmation', () => {
  const initial = event();
  initial.matches[0].announcerReady = true;
  assert.equal(currentMatch(initial, 'f1').matches[0].announcerReady, false);
  assert.equal(readyMatch(initial, 'f1').matches[0].announcerReady, false);
});

 test('test matches disappear when unloaded or replaced', () => {
  const state = event();
  state.matches[0].type = 'Test Match';
  const unloaded = discardMatch(state, 'f1');
  assert.equal(unloaded.fields[0].currentMatch, null);
  assert.equal(unloaded.matches.some(m => m.id === 'm1'), false);
  const replaced = loadMatch(state, 'm3', 'f1');
  assert.equal(replaced.fields[0].currentMatch, 'm3');
  assert.equal(replaced.matches.some(m => m.id === 'm1'), false);
  const running = { ...state, fields: state.fields.map(f => f.id === 'f1' ? { ...f, status: 'running' } : f) };
  assert.equal(discardMatch(running, 'f1'), running);
});

test('Non Break Items use On Deck and Dismiss without loading or starting a field', () => {
  const state = event();
  state.matches.push({ id: 'ceremony', name: 'Opening ceremony', type: 'Non Break Item', status: 'scheduled' });
  assert.equal(loadMatch(state, 'ceremony', 'f1'), state);
  const next = onDeckScheduleItem(state, 'ceremony');
  assert.equal(next.matches.find(m => m.id === 'ceremony').status, 'next');
  assert.deepEqual(next.fields, state.fields);
  assert.equal(transitionError(state, next), null);
  const dismissed = dismissScheduleItem(next, 'ceremony');
  assert.equal(dismissed.matches.find(m => m.id === 'ceremony').status, 'done');
  const legacy = { ...state, fields: [{ id: 'f1', currentMatch: 'ceremony', status: 'ready' }], matches: state.matches.map(m => m.id === 'ceremony' ? { ...m, status: 'ready' } : m) };
  assert.equal(startMatch(legacy, 'f1'), legacy);
});

test('a schedule item countdown and a separate On Deck item work in either order', () => {
  const state = event();
  state.breaks = [{ id: 'lunch', title: 'Lunch', status: 'scheduled' }];
  state.matches.push(
    { id: 'ceremony', type: 'Non Break Item', status: 'scheduled' },
    { id: 'meeting', type: 'Non Break Item', status: 'scheduled' },
  );
  const find = (state, id) => state.matches.find(item => item.id === id);
  const countdownFirst = onDeckScheduleItem(startScheduleItemCountdown(state, 'meeting', 1000), 'ceremony');
  const onDeckFirst = startScheduleItemCountdown(onDeckScheduleItem(state, 'ceremony'), 'meeting', 1000);
  assert.deepEqual(countdownFirst, onDeckFirst);
  assert.equal(scheduleItemStatus(find(onDeckFirst, 'meeting')), 'countingDown');
  assert.equal(find(onDeckFirst, 'meeting').countdownStartedAt, 1000);
  assert.equal(find(onDeckFirst, 'ceremony').status, 'next');
  assert.equal(transitionError(state, onDeckFirst), null);
  assert.equal(startScheduleItemCountdown(onDeckFirst, 'meeting', 2000), onDeckFirst);

  const breakOnDeck = onDeckBreak(onDeckFirst, 'lunch');
  assert.equal(find(breakOnDeck, 'ceremony').status, 'scheduled');
  assert.equal(find(breakOnDeck, 'meeting').countdownStartedAt, 1000);
  assert.equal(transitionError(onDeckFirst, breakOnDeck), null);

  const dismissed = dismissScheduleItem(onDeckFirst, 'meeting');
  assert.equal(find(dismissed, 'meeting').countdownStartedAt, null);
  assert.equal(find(dismissed, 'ceremony').status, 'next');
  assert.equal(startScheduleItemCountdown(dismissed, 'meeting', 2000), dismissed);

  const legacy = { ...state, matches: state.matches.map(item => item.id === 'meeting'
    ? { ...item, status: 'next', countdownStartedAt: 900 } : item) };
  const requeued = onDeckScheduleItem(legacy, 'ceremony');
  assert.equal(find(requeued, 'meeting').status, 'scheduled');
  assert.equal(find(requeued, 'meeting').countdownStartedAt, 900);
  assert.equal(find(requeued, 'ceremony').status, 'next');
});

test('editing a schedule item status starts, resets, and restores it without using a field', () => {
  const state = event();
  state.matches.push({ id: 'ceremony', type: 'Non Break Item', status: 'done' });
  state.matches.push({ id: 'meeting', type: 'Non Break Item', status: 'scheduled' });
  const ceremony = state => state.matches.find(item => item.id === 'ceremony');
  const queued = setScheduleItemStatus(state, 'ceremony', 'next');
  assert.equal(scheduleItemStatus(ceremony(queued)), 'next');
  const counting = setScheduleItemStatus(queued, 'ceremony', 'countingDown', 1000);
  assert.equal(scheduleItemStatus(ceremony(counting)), 'countingDown');
  assert.equal(ceremony(counting).status, 'scheduled');
  assert.deepEqual(counting.fields, state.fields);
  assert.equal(transitionError(queued, counting), null);
  const replacement = startScheduleItemCountdown(counting, 'meeting', 2000);
  assert.equal(scheduleItemStatus(ceremony(replacement)), 'scheduled');
  for (const status of ['scheduled', 'next', 'done', 'cancelled']) {
    const updated = setScheduleItemStatus(counting, 'ceremony', status);
    assert.equal(scheduleItemStatus(ceremony(updated)), status);
    assert.equal(ceremony(updated).countdownStartedAt, null);
  }
  assert.throws(() => setScheduleItemStatus(state, 'ceremony', 'running'), /valid schedule item status/);
});

test('Test Matches ignore Announcer OK and start without confirmation', () => {
  const state = event();
  state.event.announcerOK = true;
  state.matches[0].type = 'Test Match';
  const ready = readyMatch(currentMatch(state, 'f1'), 'f1');
  assert.equal(setAnnouncerReady(ready, 'm1', true), ready);
  assert.equal(startMatch(ready, 'f1', 1000).fields[0].status, 'countdown');
});

test('start warnings combine missing displays and announcer readiness, exempting Test Matches', () => {
  const state = event(); state.event.announcerOK = true;
  assert.equal(matchStartWarnings(state, 'f1', []).length, 2);
  assert.deepEqual(matchStartWarnings(state, 'f1', ['f1']), ['The announcer is not ready.']);
  state.matches[0].announcerReady = true;
  assert.deepEqual(matchStartWarnings(state, 'f1', ['f1']), []);
  state.matches[0].announcerReady = false; state.matches[0].type = 'Test Match';
  assert.deepEqual(matchStartWarnings(state, 'f1', ['f1']), []);
  assert.deepEqual(matchStartWarnings(state, 'f1', []), ['No Field Display is connected.']);
  state.matches[0].type = 'Practice'; state.event.announcerOK = false;
  assert.deepEqual(matchStartWarnings(state, 'f1', ['f1']), []);
});

test('loading a second match leaves visibility and the audience source under operator control', () => {
  const empty = discardMatch(discardMatch(event(), 'f1'), 'f2');
  const first = loadMatch(empty, 'm1', 'f1');
  for (const prepared of [first, currentMatch(first, 'f1')]) {
    const state = { ...prepared, audience: { ...prepared.audience, mode: 'sponsors' } };
    const loaded = loadMatch(state, 'm2', 'f2');
    assert.equal(matchVisibility(loaded, 'f2'), 'loaded');
    assert.equal(loaded.matches.find(match => match.id === 'm2').status, 'loaded');
    assert.equal(loaded.fields[0], state.fields[0]);
    assert.deepEqual(loaded.audience, state.audience);
    assert.equal(transitionError(state, loaded), null);
    assert.equal(matchVisibility(nextUpMatch(loaded, 'f2'), 'f2'), 'next');
  }
});

test('replacing the Up Next match keeps the audience scene and displayed field', () => {
  const staged = readyMatch(currentMatch(event(), 'f1'), 'f1');
  staged.matches[0].announcerReady = true;
  for (const mode of ['live', 'prematch', 'schedule', 'sponsors', 'awards', 'blank', 'countdown']) {
    const state = { ...staged, audience: { ...staged.audience, mode, scheduleView: mode === 'schedule',
      awardPresentation: mode === 'awards' ? 'recipient' : 'hidden', sponsorStartedAt: 1000 } };
    const loaded = loadMatch(state, 'm3', 'f1');
    assert.deepEqual(loaded.audience, { ...state.audience, currentFieldId: null }, mode);
    assert.equal(audienceField(loaded).id, 'f1');
    assert.equal(loaded.fields[0].currentMatch, 'm3');
    assert.equal(matchVisibility(loaded, 'f1'), 'loaded');
    assert.equal(loaded.matches[0].status, 'scheduled');
    assert.equal(loaded.matches[0].announcerReady, false);
    assert.equal(transitionError(state, loaded), null);
    assert.deepEqual(currentMatch(loaded, 'f1').audience, { ...loaded.audience, currentFieldId: 'f1' });
  }
});

test('moving an approved Up Next match releases the old field and requires fresh approval', () => {
  const state = currentMatch(event(), 'f1');
  state.event.announcerOK = true;
  state.audience.mode = 'sponsors';
  const approved = setAnnouncerReady(state, 'm1', true);
  const moved = loadMatch(approved, 'm1', 'f2');
  assert.equal(moved.fields[0].currentMatch, null);
  assert.equal(moved.fields[1].currentMatch, 'm1');
  assert.equal(moved.matches[0].announcerReady, false);
  assert.equal(moved.audience.currentFieldId, null);
  assert.equal(moved.audience.mode, 'sponsors');
  assert.deepEqual(matchReadyBlockers(moved, 'f2'), []);
  assert.equal(transitionError(approved, moved), null);
});


test('ready blockers explain field locks and reject stale match statuses', () => {
  const state = currentMatch(event(), 'f1');
  assert.deepEqual(matchReadyBlockers(state, 'f1'), []);
  assert.deepEqual(matchReadyBlockers(state, 'f2'), ['Select this match as Up Next first.']);
  const ready = readyMatch(state, 'f1');
  assert.ok(matchReadyBlockers(ready, 'f2').includes('Un-ready the match on Field 1 first.'));
  const active = startMatch(ready, 'f1', 1000);
  assert.ok(matchReadyBlockers(active, 'f2').includes('Stop the active match on Field 1 first.'));
  assert.deepEqual(matchReadyBlockers(state, 'missing'), ['Load a match before marking it ready.']);
  state.matches[0].status = 'done';
  assert.ok(matchReadyBlockers(state, 'f1').includes('This match cannot be marked ready in its current status.'));
});


test('selected Loaded match accepts announcer approval and keeps it when readied', () => {
  const state = event();
  state.event.announcerOK = true;
  state.audience.currentFieldId = 'f1';
  const approved = setAnnouncerReady(state, 'm1', true);
  assert.equal(approved.matches[0].announcerReady, true);
  assert.equal(readyMatch(approved, 'f1').matches[0].announcerReady, true);
  assert.equal(setAnnouncerReady(state, 'm2', true), state);
});


test('stopping a break ends its countdown and retains its schedule details', () => {
  const state = event();
  state.breaks = [{ id: 'b1', title: 'Lunch', afterMatchId: 'm1', endTime: '1:00 PM', meal: true, status: 'running', startedAt: 1000 }];
  state.fields[0] = { ...state.fields[0], loadedBreakId: 'b1', mode: 'break' };
  state.audience.mode = 'break';
  const ended = completeBreak(state, 'b1', 2000);
  assert.equal(ended.breaks.length, 1);
  assert.deepEqual(ended.breaks[0], { ...state.breaks[0], status: 'done', endedAt: 2000 });
  assert.equal(ended.fields[0].loadedBreakId, null);
  assert.equal(ended.fields[0].mode, 'matches');
  assert.equal(ended.audience.mode, 'blank');
  assert.equal(completeBreak(ended, 'b1', 3000), ended);
});
