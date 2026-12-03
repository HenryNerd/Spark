import test from 'node:test';
import assert from 'node:assert/strict';
import { awardPresentation, normalizeAwardPresentation, presentAward } from '../src/award-state.mjs';
import { audienceCountdownItem, audienceDisplayMode, audienceSourceBlocker, selectAudienceSource } from '../src/audience-state.mjs';

test('a match countdown or running match takes priority over break and award graphics', () => {
  const activeBreak = { id: 'lunch' };
  for (const status of ['countdown', 'running']) {
    const field = { name: 'Blue Field', status };
    const breakState = { audience: { mode: 'break' } };
    assert.equal(audienceDisplayMode(breakState, field, activeBreak), 'live');
    assert.equal(audienceSourceBlocker(breakState, 'break', {}, field, activeBreak), 'Audience follows Blue Field');
    assert.equal(audienceDisplayMode({ audience: { mode: 'awards', awardsMode: true } }, field, null), 'live');
  }
  assert.equal(audienceDisplayMode({ audience: { mode: 'break' } }, null, activeBreak), 'break');
});

test('Schedule is available between matches and yields to match countdowns and live matches', () => {
  const data = { audience: { mode: 'schedule', scheduleView: true } };
  assert.equal(audienceDisplayMode(data, null, null), 'schedule');
  assert.equal(audienceSourceBlocker(data, 'schedule', {}, null, null), undefined);
  for (const status of ['countdown', 'running']) {
    const field = { name: 'Blue Field', status };
    assert.equal(audienceDisplayMode(data, field, null), 'live');
    assert.equal(audienceSourceBlocker(data, 'schedule', {}, field, null), 'Audience follows Blue Field');
    assert.equal(audienceSourceBlocker(data, 'live', {}, field, null), undefined);
  }
});

test('Countdown is available for a started schedule item and yields to live matches and breaks', () => {
  const item = { type: 'Non Break Item', time: '9:00 AM', status: 'scheduled' };
  const state = { audience: { mode: 'schedule', scheduleView: true }, matches: [item] };
  assert.match(audienceSourceBlocker(state, 'countdown'), /Start a countdown/);
  state.matches = [{ ...item, status: 'done', countdownStartedAt: 1 }, { ...item, time: '10:00 AM', countdownStartedAt: 1 }, { ...item, countdownStartedAt: 1 }];
  assert.equal(audienceCountdownItem(state), state.matches[2]);
  assert.equal(audienceSourceBlocker(state, 'countdown'), undefined);
  const next = selectAudienceSource(state, 'countdown');
  assert.equal(next.audience.scheduleView, false);
  assert.equal(audienceDisplayMode(next), 'countdown');
  assert.equal(audienceDisplayMode(next, { name: 'Blue Field' }), 'live');
  assert.equal(audienceDisplayMode(next, null, { title: 'Lunch' }), 'break');
});

test('award presenter can hide a title before revealing its recipient', () => {
  const awards = [{ id: 'design', name: 'Robot Design', team: '0012' }];
  const event = { awards, audience: { awardId: 'design', mode: 'blank' } };
  const titled = presentAward(event, 'title');
  assert.equal(titled.audience.mode, 'awards');
  assert.equal(awardPresentation(titled.audience), 'title');
  const hidden = presentAward(titled, 'hidden');
  assert.equal(awardPresentation(hidden.audience), 'hidden');
  const revealed = presentAward(hidden, 'recipient');
  assert.equal(awardPresentation(revealed.audience), 'recipient');
  assert.equal(awardPresentation(presentAward(revealed, 'title').audience), 'title');
  const unassigned = { ...event, awards: [{ ...awards[0], team: '' }] };
  assert.equal(presentAward(unassigned, 'recipient'), unassigned);
});

test('legacy award settings restore the visible title or revealed recipient', () => {
  for (const [mode, revealed, presentation] of [
    ['awards', false, 'title'], ['awards', true, 'recipient'], ['blank', true, 'hidden'],
  ]) {
    const normalized = normalizeAwardPresentation({ mode, awardId: 'design', revealed });
    assert.deepEqual(normalized, { mode, awardId: 'design', awardPresentation: presentation });
    assert.equal(normalizeAwardPresentation(normalized), normalized);
  }
});
