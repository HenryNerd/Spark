import { matchDuration, secondsRemaining } from './timing-state.mjs';
import { parseCsv } from './csv-state.mjs';

export const scheduleMatchTypes = ['Robot Round', 'Practice', 'Test Match'];
export const tbdTeam = 'TBD';

const isTeamMatch = type => type === 'Robot Round' || type === 'Practice';

export function hasTbdTeam(match) {
  return isTeamMatch(match?.type) && (match.teamA === tbdTeam || match.teamB === tbdTeam);
}

export function matchSideCanBeWildcard(match, side) {
  const number = match?.[`team${side}`];
  return isTeamMatch(match?.type) && Boolean(number) && number !== tbdTeam;
}

export function matchSideIsWildcard(match, side) {
  return matchSideCanBeWildcard(match, side) && match[`wildcard${side}`] === true;
}

export function validateScheduleMatch(state, { name, type, time, fieldId, teamA, teamB, wildcardA, wildcardB }, previous = null) {
  const nonBreak = type === 'Non Break Item';
  const testMatch = type === 'Test Match';
  if (!name.trim()) throw new Error('Enter a match or schedule item name.');
  if (!nonBreak && !scheduleMatchTypes.includes(type)) throw new Error('Choose a valid match type.');
  const parsed = parseScheduleTime(time);
  if (parsed === null && !(testMatch && !time) && !(previous?.type === type && previous.time === time)) {
    throw new Error('Enter a valid time and include AM or PM.');
  }
  if (nonBreak) {
    if (fieldId || teamA || teamB) throw new Error('Leave the field and both teams blank for a Non Break Item.');
  } else {
    if (!state.fields.some(field => field.id === fieldId) && !(previous?.type === type && previous.fieldId === fieldId)) {
      throw new Error('Choose a field from this event.');
    }
    for (const [label, number, key] of [['Team A', teamA, 'teamA'], ['Team B', teamB, 'teamB']]) {
      if (isTeamMatch(type) && number === tbdTeam) continue;
      if (!(testMatch && !number) && !state.teams.some(team => team.number === number) && !(previous?.type === type && previous[key] === number)) {
        throw new Error(`Choose ${label} from the event roster.`);
      }
    }
    if (teamA && teamA === teamB && !(isTeamMatch(type) && teamA === tbdTeam)
      && !(previous?.teamA === teamA && previous?.teamB === teamB)) throw new Error('Choose different teams for Team A and Team B.');
  }
  const match = { name: name.trim(), type, time: parsed === null ? time : formatScheduleTime(parsed), fieldId, teamA, teamB };
  for (const [side, wildcard] of [['A', wildcardA], ['B', wildcardB]]) {
    if (wildcard === undefined) continue;
    if (typeof wildcard !== 'boolean') throw new Error(`Choose a valid wildcard setting for Team ${side}.`);
    if (wildcard && (!matchSideCanBeWildcard(match, side) || !state.teams.some(team => team.number === match[`team${side}`]))) {
      throw new Error(`Assign Team ${side} from the roster before marking it as a wildcard.`);
    }
    match[`wildcard${side}`] = wildcard;
  }
  return match;
}

export function validateScheduleCsvRow(state, cells) {
  if (cells.length !== 6) throw new Error('Enter exactly six columns.');
  const [name, type, time, fieldName, teamA, teamB] = cells;
  const fields = fieldName ? state.fields.filter(field => field.name.toLowerCase() === fieldName.toLowerCase()) : [];
  if (fields.length > 1) throw new Error(`More than one field is named “${fieldName}”. Give each field a distinct name before importing.`);
  if (fieldName && !fields.length) throw new Error(`Unknown field “${fieldName}”.`);
  const normalizeTeam = value => isTeamMatch(type) && value.toUpperCase() === tbdTeam ? tbdTeam : value;
  return validateScheduleMatch(state, {
    name, type, time, fieldId: fields[0]?.id || '', teamA: normalizeTeam(teamA), teamB: normalizeTeam(teamB)
  });
}

export function importScheduleCsv(state, csv, makeId) {
  const rows = parseCsv(csv);
  if (!rows.length) throw new Error('Enter at least one schedule row.');
  const matches = rows.map(({ row, cells }) => {
    try { return validateScheduleCsvRow(state, cells); }
    catch (error) { throw new Error(`Row ${row}: ${error.message}`); }
  });
  return matches.map(match => ({ ...match, id: makeId(), status: 'scheduled' }));
}

// Accept the full chronological schedule, including completed items, so a break's
// anchor remains in the sequence even after its linked match has finished.
export function nextItemAfterBreak(orderedMatches, scheduleBreak) {
  const anchor = orderedMatches.findIndex(item => item.id === scheduleBreak?.afterMatchId);
  const end = scheduleBreak && !scheduleBreak.afterMatchId && parseScheduleTime(scheduleBreak.startTime) !== null
    ? parseScheduleTime(scheduleBreak.endTime) : null;
  return orderedMatches.slice(anchor + 1).find(item => {
    if (!['scheduled', 'loaded', 'next', 'current', 'ready', 'stopped', 'error'].includes(item.status) || item.type === 'Test Match') return false;
    if (end === null) return true;
    const time = matchTimeOrder(item);
    return time >= end && time < 1440;
  }) || null;
}
export function parseScheduleTime(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):([0-5]\d)\s*(AM|PM)$/i);
  if (!match) return null;
  const hour = Number(match[1]);
  if (hour < 1 || hour > 12) return null;
  return (hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(match[2]);
}

export function formatScheduleTime(minutes) {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  const hour = Math.floor(wrapped / 60);
  return `${hour % 12 || 12}:${String(wrapped % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function matchTimeOrder(match) {
  const time = parseScheduleTime(match?.time);
  if (time !== null) return time;
  const legacy = String(match?.time || '').trim().match(/^(\d{1,2}):([0-5]\d)$/);
  return legacy && Number(legacy[1]) < 24 ? Number(legacy[1]) * 60 + Number(legacy[2]) : Number.MAX_SAFE_INTEGER;
}

export function unplacedScheduleBreaks(state) {
  const matchStarts = new Map(state.matches.map(match => [match.id, matchTimeOrder(match)]));
  return (state.breaks || []).filter(item => item.status !== 'cancelled' && !breakSlot(item, matchStarts, matchDuration(null, state.event) / 60));
}

function breakSlot(item, matchStarts, matchMinutes) {
  const start = item.afterMatchId ? matchStarts.get(item.afterMatchId) : parseScheduleTime(item.startTime);
  const endTime = parseScheduleTime(item.endTime);
  if (start == null || start >= 1440 || endTime === null) return null;
  // A linked break reserves the anchor's match slot as well.
  const breakStart = item.afterMatchId ? start + matchMinutes : start;
  if (breakStart === endTime || endTime + 1440 <= breakStart) return null;
  const end = endTime < breakStart ? endTime + 1440 : endTime;
  return { start, breakStart, end };
}

function roundRobinPairs(teams, round) {
  const ring = teams.map(team => team.number);
  if (ring.length % 2) ring.push(null);
  for (let step = 0; step < round; step++) ring.splice(1, 0, ring.pop());
  const pairs = [];
  for (let i = 0; i < ring.length / 2; i++) {
    const a = ring[i], b = ring[ring.length - 1 - i];
    if (a && b) pairs.push([a, b]);
  }
  return pairs;
}

function nextUnblockedSlot(minutes, matchMinutes, blocked) {
  for (const { start, end } of blocked) {
    if (minutes + matchMinutes <= start) break;
    if (minutes < end) minutes = Math.ceil(end);
  }
  return minutes;
}

export function generateSchedule(state, { startMinutes, practiceCount, roundCount, gap }, makeId) {
  if (state.teams.length < 2 || !state.fields.length) return { matches: state.matches, addedCount: 0 };
  if (!Number.isInteger(startMinutes) || startMinutes < 0 || startMinutes >= 1440) throw new Error('Choose a start time on the event day.');
  if (![practiceCount, roundCount, gap].every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('Enter whole numbers for the rounds and match gap.');
  }
  const matchStarts = new Map(state.matches.map(match => [match.id, matchTimeOrder(match)]));
  const matchMinutes = matchDuration(null, state.event) / 60;
  const step = Math.max(gap, Math.ceil(matchMinutes));
  const matchSlots = state.matches.flatMap(match => {
    const start = matchStarts.get(match.id);
    return start < 1440 && match.status !== 'cancelled' ? [{ start, end: start + matchMinutes }] : [];
  });
  const breakSlots = (state.breaks || []).filter(item => item.status !== 'cancelled')
    .map(item => breakSlot(item, matchStarts, matchMinutes)).filter(Boolean);
  const booked = [...matchSlots, ...breakSlots];
  const overnight = booked.flatMap(({ end }) => end > 1440 ? [{ start: 0, end: end - 1440 }] : []);
  const blocked = [...booked, ...overnight].sort((a, b) => a.start - b.start);

  const usedNames = new Set(state.matches.map(match => match.name));
  const added = [];
  let minutes = startMinutes;
  for (const [type, count, roundOffset] of [['Practice', practiceCount, 0], ['Robot Round', roundCount, practiceCount]]) {
    let matchNumber = 1;
    for (let round = 0; round < count; round++) {
      const pairs = roundRobinPairs(state.teams, round + roundOffset);
      for (const [teamA, teamB] of pairs) {
        minutes = nextUnblockedSlot(minutes, matchMinutes, blocked);
        if (minutes + matchMinutes > 1440) {
          throw new Error('The requested rounds do not fit before midnight on the event day.');
        }
        while (usedNames.has(`${type} ${matchNumber}`)) matchNumber++;
        added.push({
          id: makeId(), name: `${type} ${matchNumber++}`, type, time: formatScheduleTime(minutes),
          fieldId: state.fields[added.length % state.fields.length].id, teamA, teamB, status: 'scheduled',
        });
        minutes += step;
      }
    }
  }
  return { matches: added.length ? [...state.matches, ...added] : state.matches, addedCount: added.length };
}

const dayMs = 86_400_000;
const wallFormatters = new Map();

export function validEventDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function eventTimeZone(timeZone) {
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (typeof zone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(zone)) throw new RangeError('Enter a valid event time zone, such as America/Chicago.');
  if (!wallFormatters.has(zone)) {
    try {
      wallFormatters.set(zone, new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }));
    } catch { throw new RangeError('Enter a valid event time zone, such as America/Chicago.'); }
  }
  return zone;
}

function wallTime(instant, zone) {
  const parts = Object.fromEntries(wallFormatters.get(zone).formatToParts(instant).map(({ type, value }) => [type, value]));
  return Date.parse(`${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
}

function resolveWallTime(wall, zone) {
  // Sample both sides of a possible offset change, then keep only exact calendar matches.
  const candidates = [wall - dayMs, wall, wall + dayMs].map(instant => wall - (wallTime(instant, zone) - instant))
    .filter(instant => wallTime(instant, zone) === wall);
  if (!candidates.length) throw new RangeError('That time does not exist in the event time zone because the clocks change. Choose another time.');
  return Math.min(...candidates);
}

export function scheduleDeadline(time, event, reference, { breakEnd = false } = {}) {
  const minutes = parseScheduleTime(time);
  if (minutes === null || !Number.isFinite(reference)) return null;
  const zone = eventTimeZone(event.timeZone);
  const referenceWall = wallTime(reference, zone);
  const referenceDay = Math.floor(referenceWall / dayMs) * dayMs;
  const eventDay = validEventDate(event.date) ? Date.parse(`${event.date}T00:00:00Z`) : null;
  const day = breakEnd ? Math.max(eventDay ?? referenceDay, referenceDay) : eventDay ?? referenceDay;
  let wall = day + minutes * 60_000;
  if (breakEnd ? wall <= referenceWall : eventDay === null && wall - referenceWall < -dayMs / 2) wall += dayMs;
  const resolved = resolveWallTime(wall, zone);
  return breakEnd && resolved <= reference ? resolveWallTime(wall + dayMs, zone) : resolved;
}

export function scheduleBreakTimer(item, state, reference, { plannedDay, legacy = false } = {}) {
  const { event } = state;
  const matchStarts = new Map(state.matches.map(match => [match.id, matchTimeOrder(match)]));
  const slot = breakSlot(item, matchStarts, matchDuration(null, event) / 60);
  if (!slot) {
    if (!legacy) throw new RangeError('Set the planned start and end times before starting the break.');
    return { endDeadlineAt: item.endDeadlineAt ?? scheduleDeadline(item.endTime, event, reference, { breakEnd: true }) };
  }
  const zone = eventTimeZone(event.timeZone);
  const referenceWall = wallTime(reference, zone);
  const referenceDay = Math.floor(referenceWall / dayMs) * dayMs;
  const endOffset = slot.end * 60_000;
  const afterMidnight = endOffset >= dayMs && referenceWall - referenceDay <= endOffset - dayMs;
  const eventDay = validEventDate(event.date) ? Date.parse(`${event.date}T00:00:00Z`) : referenceDay - (afterMidnight ? dayMs : 0);
  const day = plannedDay ?? eventDay;
  return { plannedDay: day, endDeadlineAt: resolveWallTime(day + endOffset, zone) };
}

export function scheduledSecondsRemaining(item, now, event = {}) {
  if (!Number.isFinite(now)) return null;
  try {
    const deadline = item.countdownDeadlineAt ?? scheduleDeadline(item.time, event, item.countdownStartedAt || now);
    return secondsRemaining(deadline, now);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

export function breakSecondsRemaining(scheduleBreak, now, event = {}) {
  if (!scheduleBreak.startedAt || scheduleBreak.endedAt) return 0;
  if (!Number.isFinite(now)) return null;
  try {
    const deadline = scheduleBreak.endDeadlineAt ?? scheduleDeadline(scheduleBreak.endTime, event, scheduleBreak.startedAt, { breakEnd: true });
    return secondsRemaining(deadline, now);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

export function activeScheduleBreak(data, now) {
  return (data.breaks || []).find(item => item.startedAt && !item.endedAt &&
    (now === null || breakSecondsRemaining(item, now, data.event) > 0));
}
