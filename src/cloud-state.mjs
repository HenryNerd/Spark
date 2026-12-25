import { parseCsv } from './csv-state.mjs';
import { freshEvent } from './event-state.mjs';
import { parseScheduleTime, tbdTeam, validateScheduleCsvRow, validateScheduleMatch } from './schedule-state.mjs';
import { validMatchDuration } from './timing-state.mjs';

const teamLimit = 2000;
const matchLimit = 5000;
const acceptedMatchTypes = new Set(['Robot Round', 'Practice', 'Non Break Item']);
const eventPlanKeys = ['name', 'date', 'timeZone', 'matchLength'];
const fieldPlanKeys = ['id', 'name', 'color'];
const teamPlanKeys = ['number', 'name'];
const matchPlanKeys = ['id', 'name', 'type', 'time', 'fieldId', 'teamA', 'teamB', 'wildcardA', 'wildcardB'];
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
  const teams = readList(plan, 'teams', teamLimit, teamPlanKeys);
  const matches = readList(plan, 'matches', matchLimit, matchPlanKeys);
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
  const roster = new Set(teams.map(team => team.number));
  if (matches.some(match => ['A', 'B'].some(side => {
    const wildcard = match['wildcard' + side];
    const team = match['team' + side];
    return wildcard !== undefined && typeof wildcard !== 'boolean' ||
      wildcard === true && (match.type === 'Non Break Item' || team === tbdTeam || !roster.has(team));
  }))) throw new Error('A Wildcard slot needs an assigned team.');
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

const csvHeaders = {
  teams: [['number', 'team', 'teamnumber'], ['name', 'teamname']],
  schedule: [
    ['name', 'match', 'matchname', 'item', 'itemname'],
    ['type', 'matchtype', 'itemtype'],
    ['time', 'matchtime', 'starttime'],
    ['field', 'fieldname'],
    ['teama', 'teamanumber', 'team1', 'team1number'],
    ['teamb', 'teambnumber', 'team2', 'team2number']
  ]
};

function cloudCsvRows(kind, csv) {
  const columns = csvHeaders[kind];
  const rows = parseCsv(csv);
  const first = rows[0]?.cells;
  if (first?.length === columns.length && first.every((cell, index) =>
    columns[index].includes(cell.toLowerCase().replace(/[^a-z0-9]/g, '')))) rows.shift();
  if (!rows.length) throw new Error(kind === 'teams' ? 'Enter at least one team row.' : 'Enter at least one schedule row.');
  return rows;
}

export function importCloudCsv(plan, kind, csv, makeId) {
  if (kind !== 'teams' && kind !== 'schedule') throw new Error('Choose teams or schedule for this CSV import.');
  const rows = cloudCsvRows(kind, csv);
  if (kind === 'teams') {
    const teams = new Map(plan.teams.map(team => [team.number, team]));
    const numbers = new Set();
    for (const { row, cells } of rows) {
      const [number, name] = cells;
      if (cells.length !== 2) throw new Error(`Row ${row}: Enter two columns for team number and name. Quote names with commas.`);
      if (!/^\d+$/.test(number) || !validId(number)) throw new Error(`Row ${row}: Enter a team number using digits.`);
      if (!validText(name, 160, true)) throw new Error(`Row ${row}: Enter a team name up to 160 characters.`);
      if (numbers.has(number)) throw new Error(`Row ${row}: Team ${number} is already listed in this CSV.`);
      numbers.add(number);
      teams.set(number, { number, name });
      if (teams.size > teamLimit) throw new Error(`Row ${row}: This event can contain up to ${teamLimit} teams.`);
    }
    return { plan: { ...plan, teams: [...teams.values()] }, imported: rows.length };
  }
  const matches = rows.map(({ row, cells }, index) => {
    try {
      const match = validateScheduleCsvRow(plan, cells);
      if (!acceptedMatchTypes.has(match.type)) throw new Error('Use Robot Round, Practice, or Non Break Item.');
      if (!validText(match.name, 160, true)) throw new Error('Enter a name up to 160 characters.');
      if (plan.matches.length + index >= matchLimit) throw new Error(`This event can contain up to ${matchLimit} schedule items.`);
      return { id: makeId(), ...match };
    } catch (error) { throw new Error(`Row ${row}: ${error.message}`); }
  });
  return { plan: { ...plan, matches: [...plan.matches, ...matches] }, imported: rows.length };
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
