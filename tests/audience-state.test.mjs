import test from 'node:test';
import assert from 'node:assert/strict';
import { awardPresentation, awardTitleRank, moveAward, normalizeAwardPresentation, presentAward, rankedAwardError, revealedAwardRecipient } from '../src/award-state.mjs';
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

test('operators can switch between the break timer and sponsor reel during a break', () => {
  const lunch = { id: 'lunch' };
  const state = { audience: { mode: 'break' }, sponsors: [{ id: 's1' }] };
  assert.match(audienceSourceBlocker({ ...state, sponsors: [] }, 'sponsors', null, null, lunch), /Add a sponsor/);
  assert.equal(audienceSourceBlocker(state, 'sponsors', null, null, lunch), undefined);
  const reel = selectAudienceSource(state, 'sponsors', 1000);
  assert.equal(audienceDisplayMode(reel, null, lunch), 'sponsors');
  assert.equal(audienceDisplayMode(reel, { status: 'running' }, lunch), 'live');
  assert.equal(audienceSourceBlocker(reel, 'break', null, null, lunch), undefined);
  assert.equal(audienceDisplayMode(selectAudienceSource(reel, 'break'), null, lunch), 'break');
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

test('reordering awards preserves the selected award and its reveal', () => {
  const design = { id: 'design', name: 'Robot Design' };
  const inspire = { id: 'inspire', name: 'Inspire', team: '0012' };
  const connect = { id: 'connect', name: 'Connect' };
  const state = { awards: [design, inspire, connect], audience: { mode: 'awards', awardId: 'inspire', awardPresentation: 'recipient' } };

  const earlier = moveAward(state, 'inspire', -1);
  assert.deepEqual(earlier.awards, [inspire, design, connect]);
  assert.equal(earlier.audience, state.audience);
  assert.equal(moveAward(earlier, 'inspire', -1), earlier);
  assert.equal(moveAward(earlier, 'connect', 1), earlier);
  assert.equal(moveAward(earlier, 'missing', 1), earlier);
  assert.deepEqual(moveAward(earlier, 'inspire', 1), state);
  const last = moveAward(earlier, 'inspire', 2);
  assert.deepEqual(last.awards, [design, connect, inspire]);
  assert.equal(last.audience, state.audience);
  assert.deepEqual(moveAward(last, 'inspire', -2), earlier);
  assert.equal(moveAward(last, 'inspire', 0), last);
  assert.equal(moveAward(last, 'inspire', -3), last);
  assert.deepEqual(state.awards, [design, inspire, connect]);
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


test('ranked awards require separate cues for second and first place', () => {
  const award = { id: 'design', team: '001', secondTeam: '002' };
  const state = { teams: ['001', '002'].map(number => ({ number })), awards: [award], audience: { mode: 'awards', awardId: 'design', awardPresentation: 'title' } };
  const title = presentAward(state, 'title');
  assert.equal(awardTitleRank(award, title.audience), 'second');
  const staged = { ...title, audience: { ...title.audience, awardRank: 'first' } };
  assert.equal(awardTitleRank(award, staged.audience), 'second');
  const winnerTitle = presentAward(staged, 'title');
  assert.equal(awardTitleRank(award, winnerTitle.audience), 'first');
  assert.equal(awardTitleRank({ titleRank: 'first' }, winnerTitle.audience), 'first');
  assert.equal(awardTitleRank({ name: 'Unranked' }, winnerTitle.audience), '');
  assert.equal(presentAward(winnerTitle, 'first'), winnerTitle);
  assert.equal(presentAward(state, 'first'), state);
  assert.equal(presentAward(state, 'recipient'), state);
  const second = presentAward(state, 'second');
  const first = presentAward(second, 'first');
  assert.equal(rankedAwardError(state, second), null);
  assert.equal(rankedAwardError(second, first), null);
  const offAir = { ...first, audience: { ...first.audience, mode: 'blank' } };
  assert.equal(rankedAwardError(offAir, offAir), null);
  assert.match(rankedAwardError(state, first), /second place before first/);
  assert.deepEqual(revealedAwardRecipient(award, awardPresentation(second.audience)), { team: '002', person: '', place: 'Finalist' });
  assert.deepEqual(revealedAwardRecipient(award, awardPresentation(first.audience)), { team: '001', person: '', place: 'Winner' });
  for (const stage of ['hidden', 'title']) {
    const reset = presentAward(first, stage);
    assert.equal(presentAward(reset, 'first'), reset);
    assert.equal(revealedAwardRecipient(award, stage), null);
  }
  for (const changes of [{ secondTeam: '001' }, { team: '' }, { secondTeam: '099' }, { person: 'A person' }]) {
    assert.match(rankedAwardError(state, { ...state, awards: [{ ...award, ...changes }] }), /different roster teams/);
  }
});
