import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudPlanFor, eventFromCloudPlan, validateCloudPlan } from '../src/cloud-state.mjs';
import { freshEvent } from '../src/event-state.mjs';
import { saveTeam } from '../src/roster-state.mjs';

function sampleEvent() {
  const state = freshEvent();
  state.event = { ...state.event, name: 'Robot Rally', date: '2027-01-17', timeZone: 'America/Chicago' };
  state.fields = [{ id: 'blue', name: 'Blue', color: '#2860cc', status: 'empty', mode: 'matches', currentMatch: null }];
  state.teams = [{ number: '0123', name: 'Gearcats' }, { number: '456', name: 'Robo Owls' }];
  state.matches = [{
    id: 'm1', name: 'Robot Round 1', type: 'Robot Round', time: '9:00 AM',
    teamA: '0123', teamB: '456', fieldId: 'blue', status: 'scheduled',
  }];
  return state;
}

test('cloud projection selects event planning data and keeps live control data on the local server', () => {
  const state = sampleEvent();
  state.event.soundEnabled = true;
  state.event.seasonLogo = '/api/event-logos/example.png';
  state.teams[0].internalNote = 'Desk only';
  state.matches[0].status = 'running';
  state.matches[0].startedAt = 12345;
  state.matches.push({ id: 'test', type: 'Test Match' });
  const plan = cloudPlanFor(state);
  assert.deepEqual(Object.keys(plan).sort(), ['breaks', 'event', 'fields', 'matches', 'teams']);
  assert.equal(plan.event.seasonLogo, undefined);
  assert.equal(plan.teams[0].internalNote, undefined);
  assert.equal(plan.matches.length, 1);
  assert.equal(plan.matches[0].status, undefined);
  assert.equal(plan.matches[0].startedAt, undefined);
  const downloaded = eventFromCloudPlan(plan);
  assert.equal(downloaded.event.name, 'Robot Rally');
  assert.equal(downloaded.matches[0].status, 'scheduled');
  assert.equal(downloaded.fields[0].status, 'empty');
  assert.ok(!downloaded.setup);
});

test('local team renumbering changes the roster and assignments in one cloud projection', () => {
  const state = sampleEvent();
  const plan = validateCloudPlan(cloudPlanFor(saveTeam(state, { number: '321', name: 'Gearcats' }, '0123')));
  assert.equal(plan.teams[0].number, '321');
  assert.equal(plan.matches[0].teamA, '321');
  assert.equal(plan.matches[0].teamB, '456');
});

test('cloud handoff rejects a match referencing a team outside the roster', () => {
  const plan = cloudPlanFor(sampleEvent());
  plan.matches[0].teamA = '789';
  assert.throws(() => eventFromCloudPlan(plan), /Team A/);
});
