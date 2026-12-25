import { freshEvent } from './event-state.mjs';
import { parseScheduleTime, validateScheduleMatch } from './schedule-state.mjs';
import { validMatchDuration } from './timing-state.mjs';

const acceptedMatchTypes = new Set(['Robot Round', 'Practice', 'Non Break Item']);
const eventPlanKeys = ['name', 'date', 'timeZone', 'matchLength'];
const fieldPlanKeys = ['id', 'name', 'color'];
const teamPlanKeys = ['number', 'name'];
const matchPlanKeys = ['id', 'name', 'type', 'time', 'fieldId', 'teamA', 'teamB'];
const breakPlanKeys = ['id', 'title', 'meal', 'startTime', 'endTime', 'afterMatchId'];
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function cloudPlanFor(state) {
  const matches = state.matches.filter(match => acceptedMatchTypes.has(match.type));
  const matchIds = new Set(matches.map(match => match.id));
  return {
    event: { ...pick(freshEvent().event, eventPlanKeys), timeZone: '', ...pick(state.event, eventPlanKeys) },
    fields: state.fields.map(field => pick(field, fieldPlanKeys)),
    teams: state.teams.map(team => pick(team, teamPlanKeys)),
    matches: matches.map(match => pick(match, matchPlanKeys)),
    breaks: (state.breaks || []).filter(item => !item.afterMatchId || matchIds.has(item.afterMatchId))
      .map(item => ({ meal: false, startTime: '', endTime: '', ...pick(item, breakPlanKeys) }))
  };
}

function readList(value, key, limit, keys) {
  const items = value[key];
  if (!Array.isArray(items) || items.length > limit || items.some(item => !isObject(item))) {
    throw new Error(`Provide a valid list of ${key}.`);
  }
  return items.map(item => pick(item, keys));
}

const validText = (value, max, required = false) => typeof value === 'string' && value.length <= max && (!required || !!value.trim());
const validId = value => validText(value, 128, true) && !/[\x00-\x1f\x7f]/.test(value);
const blankOrId = value => value == null || value === '' || validId(value);
const unique = (items, key) => new Set(items.map(item => item[key])).size === items.length;
const validZone = zone => {
  if (!validText(zone, 128)) return false;
  if (!zone) return true;
  try { Intl.DateTimeFormat('en', { timeZone: zone }); return true; }
  catch { return false; }
};
const validDate = date => {
  if (date === '') return true;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
};

export function validateCloudPlan(plan, { live = false } = {}) {
  if (!isObject(plan) || !isObject(plan.event)) throw new Error('Choose a valid Spark event plan.');
  const event = pick(plan.event, eventPlanKeys);
  if (!validText(event.name, 160, true) || !validDate(event.date) || !validZone(event.timeZone)
      || !validMatchDuration(event.matchLength)) {
    throw new Error('Enter an event name, date, time zone, and match length from 30 to 600 seconds.');
  }
  const fields = readList(plan, 'fields', 100, fieldPlanKeys);
  const teams = readList(plan, 'teams', 2000, teamPlanKeys);
  const matches = readList(plan, 'matches', 5000, matchPlanKeys);
  const breaks = readList(plan, 'breaks', 500, breakPlanKeys);
  if (!unique(fields, 'id') || fields.some(field =>
    !validId(field.id) || !validText(field.name, 120, true) || (field.color !== undefined && !/^#[\da-f]{6}$/i.test(field.color)))) {
    throw new Error('Give each field its own ID, name, and valid color.');
  }
  if (!unique(teams, 'number') || teams.some(team =>
    !validId(team.number) || (!live && !/^\d+$/.test(team.number)) || !validText(team.name, 160, true))) {
    throw new Error('Give each team a name and a unique team number.');
  }
  if (!unique(matches, 'id') || matches.some(match =>
    !validId(match.id) || !validText(match.name, 160, true) || !acceptedMatchTypes.has(match.type) ||
    !validText(match.time, 20) || ![match.fieldId, match.teamA, match.teamB].every(blankOrId))) {
    throw new Error('Each match needs a unique ID, a name, and a supported type.');
  }
  if (!live) {
    for (const match of matches) {
      try {
        Object.assign(match, validateScheduleMatch({ fields, teams }, {
          ...match, fieldId: match.fieldId || '', teamA: match.teamA || '', teamB: match.teamB || ''
        }));
      } catch (error) { throw new Error(`${match.name}. ${error.message}`); }
    }
  }
  const matchIds = new Set(matches.map(match => match.id));
  if (!unique(breaks, 'id') || breaks.some(item =>
    !validId(item.id) || !validText(item.title, 160, true) || typeof item.meal !== 'boolean' ||
    !validText(item.startTime, 20) || !validText(item.endTime, 20) || !blankOrId(item.afterMatchId)
    || !live && (parseScheduleTime(item.endTime) === null ||
      (item.afterMatchId ? !matchIds.has(item.afterMatchId) : parseScheduleTime(item.startTime) === null)))) {
    throw new Error('Give each break a start or linked match and an end time.');
  }
  return { event, fields, teams, matches, breaks };
}

export function eventFromCloudPlan(value) {
  const plan = validateCloudPlan(value);
  const state = freshEvent();
  return {
    ...state,
    event: { ...state.event, ...plan.event },
    fields: plan.fields.map(field => ({ color: '#1c6aa3', ...field, status: 'empty', mode: 'matches', currentMatch: null })),
    teams: plan.teams,
    matches: plan.matches.map(match => ({ ...match, status: 'scheduled' })),
    breaks: plan.breaks.map(item => ({ ...item, status: 'scheduled' }))
  };
}
