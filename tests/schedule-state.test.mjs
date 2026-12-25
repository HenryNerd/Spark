import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSchedule, hasTbdTeam, importScheduleCsv, matchSideIsWildcard, nextItemAfterBreak, tbdTeam, unplacedScheduleBreaks, validateScheduleMatch } from '../src/schedule-state.mjs';

test('break lookup keeps its completed anchor and selects the next chronological item', () => {
  const matches = [
    { id: 'earlier', status: 'loaded' },
    { id: 'anchor', status: 'done' },
    { id: 'next', status: 'scheduled' }
  ];
  assert.equal(nextItemAfterBreak(matches, { afterMatchId: 'anchor' }), matches[2]);
});

test('prepared matches and non-match schedule items can follow a break', () => {
  for (const status of ['scheduled', 'loaded', 'next', 'current', 'ready', 'stopped', 'error']) {
    const matches = [{ id: 'anchor', status: 'done' }, { id: 'next', status, type: 'Non Break Item', name: 'Awards ceremony' }];
    assert.equal(nextItemAfterBreak(matches, { afterMatchId: 'anchor' }), matches[1]);
  }
});

test('lookup skips finished, cancelled and test matches', () => {
  const matches = [{ id: 'anchor', status: 'done' }, { id: 'done', status: 'done' }, { id: 'cancelled', status: 'cancelled' }, { id: 'test', status: 'loaded', type: 'Test Match' }, { id: 'next', status: 'ready' }];
  assert.equal(nextItemAfterBreak(matches, { afterMatchId: 'anchor' }), matches[4]);
  assert.equal(nextItemAfterBreak(matches.slice(0, 4), { afterMatchId: 'anchor' }), null);
});

test('when no linked break is available, lookup returns the next pending item', () => {
  const matches = [{ id: 'done', status: 'done' }, { id: 'next', status: 'next' }];
  assert.equal(nextItemAfterBreak(matches, null), matches[1]);
  assert.equal(nextItemAfterBreak(matches, { afterMatchId: 'missing' }), matches[1]);
});

test('schedule generation preserves existing matches and fits new matches around matches and breaks', () => {
  const lunchAnchor = { id: 'lunch-anchor', name: 'Robot Round 1', time: '11:52 AM', status: 'scheduled' };
  const afternoonAnchor = { id: 'afternoon-anchor', name: 'Robot Round 2', time: '12:40 PM', status: 'scheduled' };
  const existing = { id: 'existing', name: 'Robot Round 3', time: '12:35 PM', status: 'scheduled', fieldId: 'blue', teamA: '1', teamB: '4' };
  const state = {
    event: { matchLength: 300 },
    teams: ['1', '2', '3', '4'].map(number => ({ number })),
    fields: [{ id: 'blue' }, { id: 'red' }],
    matches: [lunchAnchor, afternoonAnchor, existing],
    breaks: [{ afterMatchId: lunchAnchor.id, endTime: '12:30 PM' }, { afterMatchId: afternoonAnchor.id, endTime: '1:00 PM' }],
  };
  let serial = 0;
  const { matches, addedCount } = generateSchedule(state, { startMinutes: 11 * 60 + 39, practiceCount: 0, roundCount: 4, gap: 12 }, () => `generated-${++serial}`);
  assert.deepEqual(matches.slice(0, 3), [lunchAnchor, afternoonAnchor, existing]);
  assert.equal(addedCount, 8);
  assert.deepEqual(matches.slice(3).map(match => match.time), [
    '11:39 AM', '12:30 PM', '1:00 PM', '1:12 PM', '1:24 PM', '1:36 PM', '1:48 PM', '2:00 PM',
  ]);
  assert.deepEqual(matches.slice(3).map(match => match.fieldId), ['blue', 'red', 'blue', 'red', 'blue', 'red', 'blue', 'red']);
  const firstCycle = matches.slice(3, 9).map(({ teamA, teamB }) => [teamA, teamB].sort().join('-'));
  assert.equal(new Set(firstCycle).size, 6);
  assert.equal(new Set(matches.map(match => match.name)).size, matches.length);
  assert.deepEqual(state.breaks.map(item => item.afterMatchId), ['lunch-anchor', 'afternoon-anchor']);
  const again = generateSchedule({ ...state, matches }, { startMinutes: 12 * 60 + 35, practiceCount: 0, roundCount: 1, gap: 10 }, () => `generated-${++serial}`);
  assert.deepEqual(again.matches.slice(0, matches.length), matches);
  assert.deepEqual(again.matches.slice(matches.length).map(match => match.time), ['1:05 PM', '1:17 PM']);
  assert.equal(new Set(again.matches.map(match => match.name)).size, again.matches.length);
});

test('round generation rounds the duration up for the next pairing and rejects a second day', () => {
  const state = {
    event: { matchLength: 121 },
    teams: ['001', '2', '3', '4'].map(number => ({ number })),
    fields: [{ id: 'blue' }, { id: 'red' }, { id: 'green' }],
    matches: [],
  };
  const options = { startMinutes: 9 * 60, gap: 1, practiceCount: 1, roundCount: 1 };
  let serial = 0;
  const makeId = () => String(++serial);
  const { matches } = generateSchedule(state, options, makeId);
  assert.deepEqual(matches.map(({ fieldId, time }) => [fieldId, time]), [
    ['blue', '9:00 AM'], ['red', '9:03 AM'], ['green', '9:06 AM'], ['blue', '9:09 AM'],
  ]);
  assert.throws(() => generateSchedule(state, { ...options, startMinutes: 23 * 60 + 57 }, makeId), /before midnight/);
  assert.deepEqual(state.matches, []);
});

const roster = {
  fields: [{ id: 'blue', name: 'Blue, Stage' }],
  teams: [{ number: '0012' }, { number: '12' }],
};

test('schedule CSV accepts quoted names, fields, multiline cells, and leading-zero team numbers', () => {
  let serial = 0;
  const rows = importScheduleCsv(roster, '"Round, first", Practice, 9:00 am, "Blue, Stage", 0012, 12\r\n'
    + '"Opening\r\nby ""Spark""", Non Break Item, 9:20 AM,,,\n'
    + 'Field check, Test Match,, "Blue, Stage",,0012', () => `m${++serial}`);
  assert.deepEqual(rows, [
    { id: 'm1', status: 'scheduled', name: 'Round, first', type: 'Practice', time: '9:00 AM', fieldId: 'blue', teamA: '0012', teamB: '12' },
    { id: 'm2', status: 'scheduled', name: 'Opening\nby "Spark"', type: 'Non Break Item', time: '9:20 AM', fieldId: '', teamA: '', teamB: '' },
    { id: 'm3', status: 'scheduled', name: 'Field check', type: 'Test Match', time: '', fieldId: 'blue', teamA: '', teamB: '0012' },
  ]);
});

test('schedule imports normalize TBD while keeping both explicit placeholders and real team numbers', () => {
  let serial = 0;
  const rows = importScheduleCsv(roster, 'Round, Robot Round, 9:00 AM, "Blue, Stage", tbd, 0012\n'
    + 'Warmup, Practice, 9:10 AM, "Blue, Stage", TBD, Tbd', () => `m${++serial}`);
  assert.deepEqual(rows.map(({ teamA, teamB }) => [teamA, teamB]), [[tbdTeam, '0012'], [tbdTeam, tbdTeam]]);
  assert.ok(rows.every(hasTbdTeam));
  assert.throws(() => importScheduleCsv(roster, 'Field check, Test Match,, "Blue, Stage", TBD,', () => 'm'), /Row 1: Choose Team A/);
  assert.throws(() => importScheduleCsv(roster, 'Welcome, Non Break Item, 9:00 AM,, TBD,', () => 'm'), /Leave the field and both teams blank/);
});

test('schedule match validation accepts an assigned wildcard without creating it on a placeholder', () => {
  const match = { name: 'Round', type: 'Robot Round', time: '9:00 AM', fieldId: 'blue', teamA: '0012', teamB: tbdTeam };
  assert.deepEqual(validateScheduleMatch(roster, { ...match, wildcardA: true }), { ...match, wildcardA: true });
  assert.equal(matchSideIsWildcard({ ...match, wildcardA: true }, 'A'), true);
  assert.equal(matchSideIsWildcard({ ...match, wildcardB: true }, 'B'), false);
  assert.throws(() => validateScheduleMatch(roster, { ...match, wildcardB: true }), /Assign Team B from the roster/);
  assert.throws(() => validateScheduleMatch(roster, { ...match, type: 'Test Match', teamB: '', wildcardA: true }), /wildcard/);
  assert.throws(() => validateScheduleMatch(roster, { ...match, wildcardA: 'true' }), /wildcard setting/);
});

test('schedule import rejects the whole batch with a physical row number and a specific error', () => {
  const valid = 'Practice, Practice, 9:00 AM, "Blue, Stage", 0012, 12\n\n';
  for (const [bad, message] of [
    ['Missing, Practice, 9:20 AM, "Blue, Stage", 0012', /six columns/],
    ['Extra, Practice, 9:20 AM, "Blue, Stage", 0012, 12, x', /six columns/],
    [', Practice, 9:20 AM, "Blue, Stage", 0012, 12', /name/],
    ['Wrong, Tournament, 9:20 AM, "Blue, Stage", 0012, 12', /match type/],
    ['Wrong, Practice, 9:20, "Blue, Stage", 0012, 12', /valid time/],
    ['Wrong, Practice, 9:20 AM, Unknown Field, 0012, 12', /Unknown field/],
    ['Wrong, Practice, 9:20 AM, "Blue, Stage", 2, 12', /Team A/],
    ['Wrong, Practice, 9:20 AM, "Blue, Stage", 0012,', /Team B/],
    ['Wrong, Practice, 9:20 AM, "Blue, Stage", 0012, 0012', /different teams/],
    ['Wrong, Non Break Item, 9:20 AM, "Blue, Stage",,', /Leave the field/],
    ['"Wrong, Practice, 9:20 AM, Blue Stage, 0012, 12', /Close the quoted value/],
  ]) {
    assert.throws(() => importScheduleCsv(roster, valid + bad, () => assert.fail('allocated an ID before validating all rows')), error => {
      assert.match(error.message, /^Row 3:/);
      assert.match(error.message, message);
      return true;
    });
  }
});

test('existing Test Match edits use the same optional time and team validation as creation', () => {
  const testMatch = { name: 'Test Match', type: 'Test Match', time: '', fieldId: 'blue', teamA: '', teamB: '' };
  assert.deepEqual(validateScheduleMatch(roster, testMatch), testMatch);
  assert.deepEqual(validateScheduleMatch(roster, { ...testMatch, name: 'Sound check', time: '7:30 am', teamB: '0012' }, testMatch), {
    ...testMatch, name: 'Sound check', time: '7:30 AM', teamB: '0012',
  });
  assert.throws(() => validateScheduleMatch(roster, { ...testMatch, time: '7:30' }, testMatch), /valid time/);
  assert.throws(() => validateScheduleMatch(roster, { ...testMatch, teamA: '9' }, testMatch), /Team A/);
});

test('schedule generation honors overnight breaks and identifies older breaks missing a match', () => {
  const unlinked = { afterMatchId: 'missing', endTime: '12:30 PM' };
  const state = {
    event: { matchLength: 150 },
    teams: [{ number: '1' }, { number: '2' }],
    fields: [{ id: 'blue' }],
    matches: [{ id: 'anchor', name: 'Opening', time: '23:55', status: 'scheduled' }],
    breaks: [{ afterMatchId: 'anchor', endTime: '12:30 AM' }, unlinked],
  };
  const result = generateSchedule(state, { startMinutes: 15, practiceCount: 1, roundCount: 0, gap: 10 }, () => 'generated');
  assert.equal(result.matches[1].time, '12:30 AM');
  assert.deepEqual(unplacedScheduleBreaks(state), [unlinked]);
});

test('standalone breaks reserve time before any matches exist', () => {
  const state = {
    event: { matchLength: 150 },
    teams: [{ number: '1' }, { number: '2' }],
    fields: [{ id: 'blue' }],
    matches: [],
    breaks: [{ startTime: '12:00 PM', endTime: '12:30 PM' }, { startTime: '11:55 PM', endTime: '12:15 AM' }],
  };
  assert.deepEqual(unplacedScheduleBreaks(state), []);
  for (const [startMinutes, expected] of [[11 * 60 + 59, '12:30 PM'], [10, '12:15 AM']]) {
    const { matches } = generateSchedule(state, { startMinutes, practiceCount: 1, roundCount: 0, gap: 10 }, () => 'generated');
    assert.equal(matches[0].time, expected);
  }
  const before = { time: '11:00 AM', status: 'scheduled' };
  const after = { time: '12:30 PM', status: 'scheduled' };
  assert.equal(nextItemAfterBreak([before, after], state.breaks[0]), after);
});
