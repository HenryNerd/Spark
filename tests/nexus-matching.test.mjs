import assert from 'node:assert/strict';
import test from 'node:test';
import { EventDatabase } from '../database.mjs';
import { freshEvent, startMatch } from '../src/event-state.mjs';
import { matchResults } from '../nexus-results.mjs';

const match = { id: 'm1', type: 'Robot Round', teamA: '10', teamB: '20', status: 'done', time: '09:00' };
const second = { ...match, id: 'm2', time: '09:10' };
const source = { scores: ['10', '20'].flatMap(team => [1, 2].map(round => ({ team, round, score: round * 100 }))) };
const rounds = (id, roundA, roundB) => [JSON.stringify([id, '10', '20']), { roundA, roundB }];

test('attempts are per team in schedule order, excluding test and practice matches', () => {
  const matches = [second, { ...match, type: 'Practice' }, { ...match, type: 'Test Match' }, { ...match, teamB: '30' }];
  const [latest, first] = matchResults({ matches }, source);
  assert.equal(first.ready, false);
  assert.equal(first.scoreB, null);
  assert.deepEqual([latest.matchId, latest.scoreA, latest.scoreB], ['m2', 200, 100]);
  assert.equal(latest.confirmed, false);
  assert.equal(latest.ready, false);
  assert.match(latest.reason, /Confirm both/);
});

test('incomplete earlier rounds require confirmation and duplicate assignments block both results', () => {
  const matches = [{ ...match, status: 'stopped' }, second];
  assert.equal(matchResults({ matches }, source)[0].ready, false);
  const map = new Map([rounds('m2', 1, 1)]);
  assert.equal(matchResults({ matches }, source, map)[0].ready, true);
  const [confirmed, suggested] = matchResults({ matches: [match, second] }, source, map);
  assert.equal(confirmed.ready, true);
  assert.equal(suggested.ready, false);
  map.set(...rounds('m1', 1, 1));
  const duplicates = matchResults({ matches: [match, second] }, source, map);
  assert.ok(duplicates.every(row => !row.ready && /appear twice/.test(row.reason)));
});

test('a one-sided confirmation or stale source blocks revealing a completed result', () => {
  const state = { matches: [match] };
  const [partial] = matchResults(state, source, new Map([rounds('m1', 2, null)]));
  assert.equal(partial.confirmed, false);
  assert.equal(partial.ready, false);
  assert.deepEqual([partial.roundA, partial.roundB], [2, 1]);
  const confirmed = new Map([rounds('m1', 1, 1)]);
  const [available] = matchResults(state, source, confirmed);
  const [stale] = matchResults(state, { ...source, stale: true }, confirmed);
  assert.equal(available.ready, true);
  assert.equal(stale.confirmed, true);
  assert.equal(stale.ready, false);
  assert.match(stale.reason, /stale/);
  assert.notEqual(available.version, stale.version);
});

test('starting the next field permanently clears the selected result for countdown and live starts', () => {
  for (const startCountdown of [0, 3]) {
    const db = new EventDatabase(':memory:');
    try {
      const state = freshEvent();
      state.event.startCountdown = startCountdown;
      state.event.nexusEnabled = true;
      state.fields = [{ id: 'f1', name: 'Field 1', currentMatch: 'm2', status: 'ready' }];
      state.matches = [match, { ...second, status: 'ready', fieldId: 'f1' }];
      state.audience = { ...state.audience, mode: 'results', result: matchResults(state, source, new Map([rounds('m1', 1, 1)]))[0] };
      const saved = db.write({ state, baseRevision: 0, clientId: 'desk' });
      assert.equal(saved.state.audience.result.matchId, 'm1');
      const next = db.write({ state: startMatch(saved.state, 'f1'), baseRevision: saved.revision, clientId: 'desk' });
      assert.equal(next.state.fields[0].status, startCountdown ? 'countdown' : 'running');
      assert.equal(next.state.audience.mode, 'live');
      assert.equal(next.state.audience.result, undefined);
    } finally { db.close(); }
  }
});

test('event record considers all rounds, both sides, later ties and unassigned scores', () => {
  const confirmed = new Map([rounds('m1', 1, 1), rounds('m2', 2, 2)]);
  const badges = scores => matchResults({ matches: [second, match] }, { scores }, confirmed)
    .map(row => [row.highScoreA, row.highScoreB]);
  assert.deepEqual(badges(source.scores), [[true, true], [false, false]]);
  const earlier = source.scores.map(row => row.team === '10' && row.round === 1 ? { ...row, score: 200 } : row);
  assert.deepEqual(badges(earlier), [[false, false], [true, false]]);
  for (const score of [200, 300]) {
    assert.deepEqual(badges([...earlier, { team: '999', round: 1, score }]), [[false, false], [false, false]]);
  }
  assert.deepEqual(badges(source.scores.slice(0, 3)), [[false, false], [false, false]]);
});

test('reordering completed matches cannot swap confirmed attempts or authorize suggested scores', () => {
  const before = [match, second];
  const after = [{ ...match, time: '09:15' }, second];
  const mappings = new Map([rounds('m1', 1, 1), rounds('m2', 2, 2)]);
  for (const matches of [before, after]) {
    const rows = matchResults({ matches }, source, mappings);
    for (const row of rows) {
      assert.equal(row.ready, true);
      assert.equal(row.scoreA, row.matchId === 'm1' ? 100 : 200);
      assert.equal(row.scoreB, row.scoreA);
    }
    assert.ok(matchResults({ matches }, source).every(row => !row.ready));
  }
});

test('wildcard appearances leave the team visible without using an attempt or a score', () => {
  const matches = [
    { ...match, id: 'all-wildcards', time: '08:45', wildcardA: true, wildcardB: true },
    { ...match, wildcardA: true },
    second
  ];
  const previouslyConfirmed = new Map([rounds('m1', 2, 1)]);
  const [later, wildcard] = matchResults({ matches }, source, previouslyConfirmed);
  assert.deepEqual([later.matchId, wildcard.matchId], ['m2', 'm1']);
  assert.deepEqual([later.roundA, later.roundB], [1, 2]);
  assert.deepEqual([wildcard.teamA, wildcard.wildcardA, wildcard.roundA, wildcard.scoreA], ['10', true, null, null]);
  assert.equal(wildcard.mappedRoundB, null, 'Changing a lineup to a wildcard requires fresh confirmation');
  assert.equal(wildcard.scoreB, 100);
  assert.equal(wildcard.ready, false);
  assert.match(wildcard.reason, /Confirm the scoring round/);
});

test('the scoring opponent can confirm and publish a single score in a wildcard match', () => {
  const key = JSON.stringify([match.id, match.teamA, match.teamB, false, true]);
  const mappings = new Map([[key, { roundA: 1, roundB: null }]]);
  const [result] = matchResults({ matches: [{ ...match, wildcardB: true }] }, {
    scores: [{ team: '10', round: 1, score: 100 }, { team: '20', round: 1, score: 400 }]
  }, mappings);
  assert.equal(result.ready, true);
  assert.deepEqual([result.scoreA, result.scoreB], [100, null]);
  assert.deepEqual([result.highScoreA, result.highScoreB], [false, false], 'The higher unassigned score may belong to another match');

  const [restored] = matchResults({ matches: [match] }, source, mappings);
  assert.equal(restored.confirmed, false);
  assert.notEqual(result.version, restored.version);
});

test('a scheduled TBD match does not claim any inferred Nexus round', () => {
  const [result] = matchResults({ matches: [{ ...match, teamB: 'TBD', status: 'scheduled' }, second] }, source);
  assert.deepEqual([result.roundA, result.roundB], [1, 1]);
});
