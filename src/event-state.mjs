import { hasTbdTeam, matchSideCanBeWildcard, tbdTeam, validateScheduleMatch } from './schedule-state.mjs';
import { matchDuration } from './timing-state.mjs';
import { rankedAwardError } from './award-state.mjs';
import { rosterError } from './roster-state.mjs';

export const freshEvent = () => ({
  schema: 3,
  event: { name: 'New Event', date: '', matchLength: 150, startCountdown: 0, timeErrorLimit: 250, chroma: '#00b84e', volume: 80, switchToLive: true, announcerOK: false, seasonLogo: '', awardsLogo: '' },
  fields: [],
  teams: [],
  matches: [],
  breaks: [],
  sponsors: [],
  awards: [],
  audience: { mode: 'live', presenterField: 'f3', awardId: 'a2', awardPresentation: 'hidden', backgroundImage: '', accentColor: '' },
  sounds: { start: 'Start horn', warning: 'Chime', end: 'Buzzer', stop: 'Double beep', error: 'Alarm' }
});

export const newEvent = () => ({ ...freshEvent(), setup: { status: 'pending' } });

export const isActiveField = field => field?.status === 'running' || field?.status === 'countdown';

const matchSides = ['A', 'B'];
const lineupLocked = item => item?.status === 'ready' || isActiveField(item);
const tbdEditBlocker = 'Stop or Un-Ready this match before changing a team to TBD.';
const wildcardEditBlocker = 'Stop this match before changing its wildcard assignments.';
const addsTbdTeam = (prior, match) => hasTbdTeam(match)
  && (!hasTbdTeam(prior) || matchSides.some(side => match[`team${side}`] === tbdTeam && prior[`team${side}`] !== tbdTeam));
const changesWildcard = (prior, match) => matchSides.some(side => (prior?.[`wildcard${side}`] === true) !== (match[`wildcard${side}`] === true));

export function matchTbdBlocker(match) {
  return hasTbdTeam(match) ? 'Assign a team to each TBD slot before readying or starting this match.' : null;
}

function wildcardSlotError(teams, match) {
  for (const side of matchSides) {
    const flag = match[`wildcard${side}`];
    if (flag !== undefined && typeof flag !== 'boolean') return `Choose a valid wildcard setting for Team ${side}.`;
    if (flag && (!matchSideCanBeWildcard(match, side) || !teams.has(match[`team${side}`]))) {
      return `Assign Team ${side} from the roster before marking it as a wildcard.`;
    }
  }
  return null;
}

function matchLineupError(previous, next) {
  const hasLineupSettings = match => hasTbdTeam(match) || match.wildcardA === true || match.wildcardB === true
    || match.wildcardA !== undefined && typeof match.wildcardA !== 'boolean'
    || match.wildcardB !== undefined && typeof match.wildcardB !== 'boolean';
  if (!next.matches.some(hasLineupSettings) && !previous?.matches.some(hasLineupSettings)) return null;
  const previousMatches = new Map((previous?.matches || []).map(match => [match.id, match]));
  const lockedMatches = fields => new Set(fields.filter(lineupLocked).map(field => field.currentMatch));
  const activeMatches = fields => new Set(fields.filter(isActiveField).map(field => field.currentMatch));
  const priorLocked = lockedMatches(previous?.fields || []);
  const nextLocked = lockedMatches(next.fields);
  const priorActive = activeMatches(previous?.fields || []);
  const nextActive = activeMatches(next.fields);
  const teams = new Set(next.teams?.map(team => team.number));
  for (const match of next.matches) {
    const prior = previousMatches.get(match.id);
    const invalidWildcard = wildcardSlotError(teams, match);
    if (invalidWildcard) return invalidWildcard;
    if (changesWildcard(prior, match) && (isActiveField(prior) || isActiveField(match) ||
        priorActive.has(match.id) || nextActive.has(match.id))) return wildcardEditBlocker;
    if (addsTbdTeam(prior, match) && (lineupLocked(prior) || priorLocked.has(match.id))) return tbdEditBlocker;
    if (hasTbdTeam(match) && (lineupLocked(match) || nextLocked.has(match.id))) return matchTbdBlocker(match);
  }
  return null;
}

export const isRunningBreak = item => !item.endedAt && !['done', 'cancelled'].includes(item.status)
  && (item.startedAt != null || item.status === 'running');

export function matchBreakBlocker(state) {
  const running = state.breaks?.find(isRunningBreak);
  return running ? `End ${running.title || 'the running break'} before readying or starting a match.` : null;
}

export function fieldAwardsBlocker(state) {
  const field = state.fields.find(isActiveField);
  return field ? `Stop the match on ${field.name} before switching fields to Awards.` : null;
}

// Loaded matches stay prepared without occupying either audience queue slot.
export function matchVisibility(state, fieldId) {
  const field = state.fields.find(item => item.id === fieldId);
  const match = state.matches.find(item => item.id === field?.currentMatch);
  if (!match || match.status === 'done') return 'loaded';
  if (field.status === 'next') return 'next';
  return ['current', 'ready', 'running', 'countdown'].includes(field.status)
    || state.audience.currentFieldId === fieldId ? 'current' : 'loaded';
}

export function matchVisibilityBlocker(state, fieldId, status) {
  const field = state.fields.find(item => item.id === fieldId);
  const match = state.matches.find(item => item.id === field?.currentMatch);
  if (!field || !match || !['loaded', 'next', 'current', 'ready', 'stopped'].includes(field.status)
    || !['loaded', 'next', 'current', 'ready', 'stopped'].includes(match.status)) return 'Stop the match before changing its status.';
  if (status === 'current') {
    const owner = state.fields.find(item => item.id !== fieldId && item.currentMatch && matchVisibility(state, item.id) === 'current');
    if (owner) return `Up Next is already selected on ${owner.name}. Choose Hidden or On Deck there first.`;
    if (state.fields.some(isActiveField)) return 'Stop the active match first.';
  }
  if (status === 'next' && (state.matches.some(item => item.id !== match.id && item.status === 'next')
    || (state.breaks || []).some(item => item.status === 'next' && !item.endedAt))) return 'Another item is already On Deck. Clear its status first.';
  return null;
}

function clearAudienceSelection(state, fieldId) {
  if (state.audience.currentFieldId !== fieldId && state.audience.activeFieldId !== fieldId) return state.audience;
  const current = state.audience.currentFieldId === fieldId;
  return { ...state.audience,
    currentFieldId: current ? null : state.audience.currentFieldId,
    activeFieldId: state.audience.activeFieldId === fieldId ? null : state.audience.activeFieldId,
    ...(current ? { mode: 'blank', awardPresentation: 'hidden' } : {}) };
}

export function scheduleDeletionBlocker(state, item, kind) {
  if (kind === 'break') {
    if (!item.endedAt && !['done', 'cancelled'].includes(item.status) && (item.startedAt || item.status === 'running')) {
      return 'Stop the break before deleting it.';
    }
  } else if (isActiveField(item) || state.fields.some(field => field.currentMatch === item.id && isActiveField(field))) {
    return 'Stop the match before deleting it.';
  } else if (item.countdownStartedAt && !['done', 'cancelled'].includes(item.status)) {
    return 'Dismiss the countdown before deleting this item.';
  }
  return null;
}

export function deleteScheduleItems(state, { matchIds = [], breakIds = [] }) {
  const matchSet = new Set(matchIds);
  const breakSet = new Set(breakIds);
  const matches = state.matches.filter(item => !matchSet.has(item.id));
  const breaks = (state.breaks || []).filter(item => !breakSet.has(item.id));
  if (matches.length === state.matches.length && breaks.length === (state.breaks || []).length) return state;
  for (const [items, ids, kind] of [[state.matches, matchSet, 'match'], [state.breaks || [], breakSet, 'break']]) {
    for (const item of items) {
      if (!ids.has(item.id)) continue;
      const blocker = scheduleDeletionBlocker(state, item, kind);
      if (blocker) throw new Error(blocker);
    }
  }
  let audience = state.audience;
  const fields = state.fields.map(field => {
    let next = field;
    if (matchSet.has(field.currentMatch)) {
      audience = clearAudienceSelection({ audience }, field.id);
      next = { ...next, currentMatch: null, status: 'empty', notReady: false, startAt: null, countdownUntil: null };
    }
    if (breakSet.has(field.loadedBreakId)) {
      next = { ...next, loadedBreakId: null, mode: next.mode === 'break' ? 'matches' : next.mode };
    }
    return next;
  });
  return { ...state, matches, breaks, fields, audience };
}

export function fieldRemovalBlocker(state, fieldId) {
  const field = state.fields.find(item => item.id === fieldId);
  if (!field) return 'That field was already removed.';
  if (isActiveField(field)) return 'Stop the match before removing this field.';
  if (state.fields.length === 1) return 'Keep at least one field.';
  return null;
}

export function matchesAffectedByFieldRemoval(state, fieldId) {
  const loaded = state.fields.find(field => field.id === fieldId)?.currentMatch;
  return state.matches.filter(match => match.fieldId === fieldId || match.id === loaded);
}

export function removeField(state, fieldId) {
  const blocker = fieldRemovalBlocker(state, fieldId);
  if (blocker) throw new RangeError(blocker);
  const affected = new Set(matchesAffectedByFieldRemoval(state, fieldId).map(match => match.id));
  const audience = clearAudienceSelection(state, fieldId);
  return {
    ...state,
    fields: state.fields.filter(field => field.id !== fieldId),
    matches: state.matches.map(match => affected.has(match.id) ? {
      ...match, fieldId: null,
      ...(['loaded', 'next', 'current', 'ready', 'stopped', 'error'].includes(match.status)
        ? { status: 'scheduled', announcerReady: false } : {})
    } : match),
    audience: { ...audience, ...(audience.presenterField === fieldId ? { presenterField: null } : {}) }
  };
}

export function hideMatch(state, fieldId) {
  if (matchVisibilityBlocker(state, fieldId, 'loaded') || matchVisibility(state, fieldId) === 'loaded') return state;
  const field = state.fields.find(item => item.id === fieldId);
  return { ...state,
    fields: state.fields.map(item => item.id === fieldId ? { ...item, status: 'loaded', notReady: false } : item),
    matches: state.matches.map(item => item.id === field.currentMatch ? { ...item, status: 'loaded', announcerReady: false } : item),
    audience: clearAudienceSelection(state, fieldId) };
}

export function audienceField(state) {
  return state.fields.find(isActiveField)
    || state.fields.find(field => field.id === state.audience.currentFieldId && field.currentMatch)
    || state.fields.find(field => field.id === state.audience.activeFieldId)
    || state.fields.find(field => field.id === state.audience.presenterField)
    || state.fields[0];
}

// Shared by browsers and the server, including concurrent requests from different desks.
export function transitionError(previous, next) {
  const invalidRoster = rosterError(previous, next);
  if (invalidRoster) return invalidRoster;
  const invalidAward = rankedAwardError(previous, next);
  if (invalidAward) return invalidAward;
  const invalidLineup = matchLineupError(previous, next);
  if (invalidLineup) return invalidLineup;
  if (next.fields.filter(field => field.status === 'current').length > 1
    || next.matches.filter(match => match.status === 'current').length > 1) return 'Only one match can be Up Next at a time.';
  if (next.fields.filter(field => field.status === 'next').length > 1
    || next.matches.filter(match => match.status === 'next').length + (next.breaks || []).filter(item => item.status === 'next' && !item.endedAt).length > 1) return 'Only one match can be On Deck at a time.';
  if (next.fields.some(field => isActiveField(field) && next.matches.some(match => match.id === field.currentMatch && match.type === 'Non Break Item'))) return 'Non Break Items cannot be started as matches.';
  const active = next.fields.filter(isActiveField);
  const awardsBlocker = previous && fieldAwardsBlocker(previous);
  if ((awardsBlocker || active.length) && next.fields.some(field => field.mode === 'awards'
    && !previous?.fields.some(prior => prior.id === field.id && prior.mode === 'awards'))) {
    return awardsBlocker || 'Stop the active match before switching fields to Awards.';
  }
  if (active.length > 1) return 'Only one field can run at a time. Stop the active match first.';
  if (active.length && (next.audience.scheduleView || next.audience.mode === 'schedule')
    && !(previous?.audience.scheduleView || previous?.audience.mode === 'schedule')) {
    return `Audience follows ${active[0].name}`;
  }
  if (active.some(field => !field.currentMatch || !next.matches.some(match => match.id === field.currentMatch))) {
    return 'Load a match before starting a field.';
  }
  for (const field of previous?.fields.filter(isActiveField) || []) {
    const updated = next.fields.find(candidate => candidate.id === field.id);
    if (!updated || updated.currentMatch !== field.currentMatch) {
      return `Stop the match on ${field.name} before loading, unloading, or removing this field.`;
    }
    if (isActiveField(updated) && updated.status !== field.status && !(field.status === 'countdown' && updated.status === 'running')) {
      return 'Stop the match before restarting its timer.';
    }
    if (active.some(candidate => candidate.id !== field.id)) {
      return `Stop the match on ${field.name} before starting another field.`;
    }
    if (next.fields.some(candidate => candidate.id !== field.id && candidate.currentMatch === field.currentMatch)) {
      return `The match on ${field.name} is already running.`;
    }
  }
  const staged = next.fields.filter(field => field.status === 'ready'
    && next.matches.some(match => match.id === field.currentMatch && match.status === 'ready'));
  if (staged.length > 1) return 'Only one match can be ready at a time.';
  const previouslyStaged = previous?.fields.find(field => field.status === 'ready'
    && previous.matches.some(match => match.id === field.currentMatch && match.status === 'ready'));
  if (previouslyStaged && staged.some(field => field.id !== previouslyStaged.id)) return 'Only one match can be ready at a time.';
  const newActive = active.filter(field => !previous?.fields.some(prior => isActiveField(prior)
    && prior.id === field.id && prior.currentMatch === field.currentMatch));
  if (previous && newActive.some(field => !previouslyStaged || previouslyStaged.id !== field.id
    || previouslyStaged.currentMatch !== field.currentMatch)) return 'Mark the loaded match Ready before starting it.';
  const runningBreaks = (next.breaks || []).filter(isRunningBreak);
  if (runningBreaks.length > 1 && runningBreaks.some(item => !previous?.breaks?.some(prior => prior.id === item.id && isRunningBreak(prior)))) {
    return 'Complete the other break first.';
  }
  const newlyRunningBreak = runningBreaks.some(item => !previous?.breaks?.some(prior => prior.id === item.id && isRunningBreak(prior)));
  const newlyReady = staged.some(field => field.id !== previouslyStaged?.id || field.currentMatch !== previouslyStaged.currentMatch);
  if (staged.length && (active.length || (newlyReady && previous?.fields.some(isActiveField)))) {
    return 'Stop the active match before readying another.';
  }
  if (newlyReady || newActive.length) {
    const blocker = matchBreakBlocker(previous || next) || matchBreakBlocker(next);
    if (blocker) return blocker;
  }
  if (newlyReady && previous) {
    const target = staged[0];
    const prior = previous.fields.find(field => field.id === target.id);
    if (prior?.currentMatch !== target.currentMatch || matchVisibility(previous, target.id) !== 'current'
      || previous.audience.currentFieldId !== target.id || next.audience.currentFieldId !== target.id) {
      return 'Select this match as Up Next first.';
    }
  }
  if (newlyRunningBreak && (active.length || staged.length)) return 'Stop or un-ready the current match before starting a break.';
  if (previous) {
    if (previous.fields.length && !next.fields.length) return 'Keep at least one field.';
    const remaining = new Set(next.fields.map(field => field.id));
    const removed = new Set(previous.fields.filter(field => !remaining.has(field.id)).map(field => field.id));
    if (next.matches.some(match => removed.has(match.fieldId))
      || ['currentFieldId', 'activeFieldId', 'presenterField'].some(key => removed.has(next.audience[key]))) {
      return 'Clear match assignments and display selections before removing a field.';
    }
  }
  return null;
}

function clearFinishHold(field) {
  const { holdFinished, ...rest } = field;
  return rest;
}

export function loadMatch(state, matchId, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  const match = state.matches.find(candidate => candidate.id === matchId);
  if (!field || !match || match.type === 'Non Break Item' || isActiveField(field)
    || state.fields.some(candidate => candidate.currentMatch === matchId && isActiveField(candidate))) return state;
  const selectedField = state.fields.find(candidate => candidate.id === state.audience.currentFieldId);
  const releasesSelection = selectedField && (selectedField.id === fieldId || selectedField.currentMatch === matchId);
  const audience = releasesSelection
    ? { ...state.audience, currentFieldId: null, activeFieldId: selectedField.id }
    : state.audience;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === fieldId
      ? { ...clearFinishHold(candidate), currentMatch: matchId, loadedBreakId: null, status: 'loaded', notReady: false, startAt: null, countdownUntil: null, mode: 'matches' }
      : candidate.currentMatch === matchId
        ? { ...clearFinishHold(candidate), currentMatch: null, status: 'empty', startAt: null, countdownUntil: null }
        : candidate),
    audience,
    matches: state.matches.filter(candidate => candidate.id !== field.currentMatch || candidate.type !== 'Test Match' || candidate.id === matchId).map(candidate => candidate.id === matchId
      ? { ...candidate, status: 'loaded', fieldId, announcerReady: false }
      : candidate.id === field.currentMatch && candidate.status !== 'done' ? { ...candidate, status: 'scheduled', announcerReady: false } : candidate)
  };
}

export function abortMatch(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  if (!isActiveField(field)) return state;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === fieldId
      ? { ...clearFinishHold(candidate), status: 'stopped', startAt: null, countdownUntil: null } : candidate),
    matches: state.matches.map(match => match.id === field.currentMatch ? { ...match, status: 'stopped' } : match),
    audience: { ...state.audience, mode: 'blank' }
  };
}

export function discardMatch(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  if (!field || isActiveField(field)) return state;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === fieldId
      ? { ...clearFinishHold(candidate), status: 'empty', notReady: false, currentMatch: null, startAt: null, countdownUntil: null } : candidate),
    audience: clearAudienceSelection(state, fieldId),
    matches: state.matches.filter(match => match.id !== field.currentMatch || match.type !== 'Test Match').map(match => match.id === field.currentMatch && match.status !== 'done' ? { ...match, status: 'scheduled', announcerReady: false } : match)
  };
}

export function currentMatch(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  const match = state.matches.find(candidate => candidate.id === field?.currentMatch);
  if (matchVisibilityBlocker(state, fieldId, 'current') || matchVisibility(state, fieldId) === 'current') return state;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === fieldId ? { ...candidate, announcerReady: false, status: candidate.status === 'stopped' ? 'stopped' : 'current' }
      : candidate),
    matches: state.matches.map(candidate => candidate.id === match.id ? { ...candidate, announcerReady: false, status: candidate.status === 'stopped' ? 'stopped' : 'current' }
      : candidate),
    audience: { ...state.audience, currentFieldId: fieldId, activeFieldId: fieldId }
  };
}

export function nextUpMatch(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  if (matchVisibilityBlocker(state, fieldId, 'next') || field.status === 'next') return state;
  return {
    ...state,
    audience: clearAudienceSelection(state, fieldId),
    fields: state.fields.map(candidate => candidate.id === fieldId ? { ...candidate, status: 'next', notReady: false } : candidate),
    matches: state.matches.map(candidate => candidate.id === field.currentMatch ? { ...candidate, status: 'next', announcerReady: false } : candidate)
  };
}

export function canAnnouncerReady(state, matchId) {
  const match = state.matches.find(candidate => candidate.id === matchId);
  const field = state.fields.find(candidate => candidate.currentMatch === matchId);
  if (!state.event.announcerOK || !match || !field || hasTbdTeam(match) || ['Test Match', 'Non Break Item'].includes(match.type)) return false;
  const eligible = status => ['loaded', 'next', 'current', 'ready', 'stopped'].includes(status);
  return eligible(field.status) && eligible(match.status)
    && (['ready', 'current'].includes(match.status) || field.id === audienceField(state)?.id);
}

export function setAnnouncerReady(state, matchId, ready) {
  if (!canAnnouncerReady(state, matchId)) return state;
  return { ...state, matches: state.matches.map(match => match.id === matchId ? { ...match, announcerReady: !!ready } : match) };
}

export function matchReadyBlockers(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  const match = state.matches.find(candidate => candidate.id === field?.currentMatch);
  const blockers = [];
  if (!field || !match) return ['Load a match before marking it ready.'];
  const tbdBlocker = matchTbdBlocker(match);
  if (tbdBlocker) blockers.push(tbdBlocker);
  if (state.audience.currentFieldId && state.audience.currentFieldId !== fieldId) blockers.push('Select this match as Up Next first.');
  const breakBlocker = matchBreakBlocker(state);
  if (breakBlocker) blockers.push(breakBlocker);
  const active = state.fields.find(isActiveField);
  if (active) blockers.push(`Stop the active match on ${active.name} first.`);
  const ready = state.fields.find(candidate => candidate.status === 'ready' && state.matches.some(item => item.id === candidate.currentMatch && item.status === 'ready'));
  if (ready) blockers.push(`Un-ready the match on ${ready.name} first.`);
  if (!['loaded', 'ready', 'stopped', 'next', 'current'].includes(field.status) || !['loaded', 'stopped', 'next', 'current'].includes(match.status)) blockers.push('This match cannot be marked ready in its current status.');
  return blockers;
}

export function readyMatch(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  const match = state.matches.find(candidate => candidate.id === field?.currentMatch);
  if (match?.type === 'Non Break Item' || matchReadyBlockers(state, fieldId).length) return state;
  return {
    ...state,
    fields: state.fields.map(candidate => {
      if (candidate.id === fieldId) return { ...candidate, status: 'ready', notReady: false };
      const current = state.matches.find(loaded => loaded.id === candidate.currentMatch);
      return candidate.status === 'ready' && current?.status !== 'ready' ? { ...candidate, status: 'loaded' } : candidate;
    }),
    matches: state.matches.map(candidate => candidate.id === match.id ? { ...candidate, status: 'ready', announcerReady: canAnnouncerReady(state, candidate.id) && !!candidate.announcerReady } : candidate),
    audience: { ...state.audience, activeFieldId: fieldId, mode: 'prematch', awardPresentation: 'hidden' }
  };
}

export function unreadyMatch(state, fieldId) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  const match = state.matches.find(candidate => candidate.id === field?.currentMatch);
  if (field?.status !== 'ready' || match?.status !== 'ready') return state;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === fieldId
      ? { ...candidate, status: 'loaded', notReady: true, startAt: null, countdownUntil: null } : candidate),
    matches: state.matches.map(candidate => candidate.id === match.id ? { ...candidate, status: 'loaded', announcerReady: false } : candidate)
  };
}

export function startMatch(state, fieldId, now = Date.now(), { holdFinished = false } = {}) {
  const field = state.fields.find(candidate => candidate.id === fieldId);
  const match = state.matches.find(candidate => candidate.id === field?.currentMatch);
  if (match?.type === 'Non Break Item' || hasTbdTeam(match) || !field?.currentMatch || field.status !== 'ready'
    || match?.status !== 'ready' || state.fields.some(isActiveField) || matchBreakBlocker(state)) return state;
  const countdown = state.event.startCountdown > 0;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === fieldId ? {
      ...clearFinishHold(candidate), ...(holdFinished ? { holdFinished: true } : {}),
      mode: 'matches', status: countdown ? 'countdown' : 'running',
      runDuration: matchDuration(null, state.event),
      startAt: countdown ? null : now,
      countdownUntil: countdown ? now + state.event.startCountdown * 1000 : null
    } : candidate),
    matches: state.matches.map(match => match.id === field.currentMatch
      ? { ...match, announcerReady: false, status: countdown ? 'loaded' : 'running' } : match),
    audience: { ...state.audience, activeFieldId: fieldId, mode: 'live', scheduleView: false }
  };
}

export function advanceCountdown(state, now) {
  const field = state.fields.find(candidate => candidate.status === 'countdown' && candidate.countdownUntil <= now);
  if (!field) return state;
  return {
    ...state,
    fields: state.fields.map(candidate => candidate.id === field.id
      ? { ...candidate, status: 'running', startAt: candidate.countdownUntil, countdownUntil: null } : candidate),
    matches: state.matches.map(match => match.id === field.currentMatch ? { ...match, status: 'running' } : match),
    audience: { ...state.audience, activeFieldId: field.id, mode: 'live', scheduleView: false }
  };
}

export function completeExpiredMatches(state, now = Date.now()) {
  const expired = state.fields.filter(field => field.status === 'running' && field.startAt != null
    && now >= field.startAt + matchDuration(field, state.event) * 1000
    && state.matches.some(match => match.id === field.currentMatch));
  if (!expired.length) {
    const completed = state.fields.filter(field => field.status === 'loaded' && field.holdFinished !== true
      && state.matches.some(match => match.id === field.currentMatch && match.status === 'done'));
    if (!completed.length) return state;
    const completedIds = new Set(completed.map(field => field.currentMatch));
    return {
      ...state,
      fields: state.fields.map(field => completedIds.has(field.currentMatch)
        ? { ...field, currentMatch: null, status: 'empty', startAt: null, countdownUntil: null }
        : field)
    };
  }
  const completedIds = new Set(expired.map(field => field.currentMatch));
  return {
    ...state,
    fields: state.fields.map(field => completedIds.has(field.currentMatch)
      ? { ...field, status: 'loaded', startAt: null, countdownUntil: null }
      : field),
    matches: state.matches.map(match => completedIds.has(match.id) ? { ...match, status: 'done' } : match),
    audience: { ...state.audience, mode: 'blank',
      ...(expired.some(field => field.id === state.audience.currentFieldId) ? { currentFieldId: null } : {}) }
  };
}

export function setFieldDisplayMode(state, mode) {
  if (mode === 'awards' && fieldAwardsBlocker(state)) return state;
  if (state.fields.every(field => field.mode === mode)) return state;
  return { ...state, fields: state.fields.map(field => ({ ...field, mode })) };
}

export function enterAwardsMode(state) {
  if (fieldAwardsBlocker(state)) return state;
  const next = setFieldDisplayMode(state, 'awards');
  return {
    ...next,
    audience: { ...next.audience, awardsMode: true, mode: 'awards',
      awardId: next.awards.some(award => award.id === next.audience.awardId)
        ? next.audience.awardId : next.awards[0]?.id || '', awardPresentation: 'title' }
  };
}

export function onDeckBreak(state, breakId) {
  const selected = (state.breaks || []).find(item => item.id === breakId);
  if (!selected || selected.endedAt || selected.startedAt || selected.status === 'done') return state;
  return {
    ...state,
    breaks: state.breaks.map(item => item.id === breakId ? { ...item, status: 'next' }
      : item.status === 'next' ? { ...item, status: 'scheduled' } : item),
    fields: state.fields.map(field => field.status === 'next' ? { ...field, status: 'loaded' } : field),
    matches: state.matches.map(clearOnDeckMatch)
  };
}

export function completeBreak(state, breakId, now = Date.now()) {
  const selected = (state.breaks || []).find(item => item.id === breakId);
  if (!selected || selected.status === 'done' || selected.endedAt) return state;
  return {
    ...state,
    breaks: state.breaks.map(item => item.id === breakId ? { ...item, status: 'done', endedAt: now } : item),
    fields: state.fields.map(field => field.loadedBreakId === breakId
      ? { ...field, loadedBreakId: null, mode: field.mode === 'break' ? 'matches' : field.mode } : field),
    audience: selected.startedAt && state.audience.mode === 'break' ? { ...state.audience, mode: 'blank' } : state.audience
  };
}

export function completeExpiredBreaks(state, now) {
  return (state.breaks || []).reduce((next, item) => {
    if (item.startedAt && !item.endedAt && !['done', 'cancelled'].includes(item.status)
      && Number.isFinite(item.endDeadlineAt) && item.endDeadlineAt <= now) return completeBreak(next, item.id, now);
    return next;
  }, state);
}

export const matchStatuses = { scheduled: 'Scheduled', loaded: 'Loaded', current: 'Up Next', next: 'On Deck', ready: 'Ready', countdown: 'Starting', running: 'Running', stopped: 'Match Aborted', error: 'Timer Error', done: 'Completed' };

export const matchEditFields = ['name', 'type', 'time', 'fieldId', 'teamA', 'teamB', 'wildcardA', 'wildcardB', 'status'];
const isWildcardField = key => key === 'wildcardA' || key === 'wildcardB';
function originalMatchValue(match, key) {
  if (isWildcardField(key)) return match[key] === true;
  if (key === 'status' && match.type === 'Non Break Item') return scheduleItemStatus(match);
  return match[key] ?? null;
}

function resetChangedWildcardAssignments(match, changes) {
  const candidate = { ...match, ...changes };
  const adjusted = { ...changes };
  for (const side of matchSides) {
    const flag = `wildcard${side}`;
    if (match[flag] === true && !Object.hasOwn(changes, flag) &&
        (candidate[`team${side}`] !== match[`team${side}`] || !matchSideCanBeWildcard(candidate, side))) {
      adjusted[flag] = false;
    }
  }
  return adjusted;
}

export function matchEditPatch(original, changes) {
  const updates = resetChangedWildcardAssignments(original, changes);
  const keys = new Set(matchEditFields.filter(key => Object.hasOwn(updates, key)
    && originalMatchValue(original, key) !== originalMatchValue(updates, key)));
  for (const side of matchSides) {
    const team = `team${side}`;
    const wildcard = `wildcard${side}`;
    // A wildcard edit belongs to the team that the operator saw on this side.
    if (keys.has(wildcard) && original[team] != null) keys.add(team);
    if (keys.has(team)) keys.add(wildcard);
  }
  return {
    originals: Object.fromEntries([...keys].map(key => [key, originalMatchValue(original, key)])),
    changes: Object.fromEntries([...keys].map(key => [key, originalMatchValue(Object.hasOwn(updates, key) ? updates : original, key)]))
  };
}

function matchEditConflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

export function applyMatchEdit(state, patch, now = Date.now()) {
  const { matchId, originals, changes } = patch || {};
  if (typeof matchId !== 'string' || !originals || !changes || Array.isArray(originals) || Array.isArray(changes)
    || typeof originals !== 'object' || typeof changes !== 'object') throw new RangeError('Provide match changes and their original values.');
  const keys = Object.keys(changes);
  if (!keys.length || Object.keys(originals).length !== keys.length || keys.some(key => !matchEditFields.includes(key)
    || !Object.hasOwn(originals, key) || (isWildcardField(key) ? typeof changes[key] !== 'boolean'
      : typeof changes[key] !== 'string' && (key !== 'fieldId' || changes[key] !== null)))) {
    throw new RangeError('Provide only editable match fields and their original values.');
  }
  const match = state?.matches.find(item => item.id === matchId);
  if (!match) throw matchEditConflict('This match was removed. Your draft is still open.');
  const conflicts = keys.filter(key => originalMatchValue(match, key) !== originals[key]);
  if (conflicts.length) {
    const labels = { fieldId: 'field', teamA: 'team A', teamB: 'team B', wildcardA: 'Team A wildcard', wildcardB: 'Team B wildcard' };
    const details = conflicts.map(key => `${labels[key] || key} is now “${match[key] ?? 'Unassigned'}”`).join(', ');
    throw matchEditConflict(`Another desk changed this match. ${details}. Reopen the editor to start from the current values.`);
  }
  const prior = { ...match, name: match.name ?? '', time: match.time ?? '', teamA: match.teamA ?? '', teamB: match.teamB ?? '' };
  const requested = resetChangedWildcardAssignments(match, changes);
  let checked;
  try { checked = validateScheduleMatch(state, { ...prior, ...requested }, prior); }
  catch (error) { throw new RangeError(error.message); }
  const updates = Object.fromEntries(Object.keys(requested).filter(key => key !== 'status').map(key => [key, checked[key]]));
  const statusChanged = Object.hasOwn(changes, 'status');
  if (match.type === 'Non Break Item') {
    if (Object.hasOwn(changes, 'type')) throw new RangeError('The type of a Non Break Item cannot be changed.');
    if (statusChanged && !Object.hasOwn(scheduleItemStatuses, changes.status)) throw new RangeError('Choose a valid schedule item status.');
    const edited = { ...state, matches: state.matches.map(item => item.id === matchId ? { ...item, ...updates } : item) };
    return statusChanged ? setScheduleItemStatus(edited, matchId, changes.status, now) : edited;
  }
  if (statusChanged) updates.status = changes.status;
  return editMatchState(state, matchId, updates, now);
}

export function editMatchState(state, matchId, updates, now = Date.now()) {
  const match = state.matches.find(item => item.id === matchId);
  if (!match) throw new RangeError('Choose an existing match.');
  const { status = match.status, fieldId = match.fieldId, ...details } = resetChangedWildcardAssignments(match, updates);
  if (!Object.hasOwn(matchStatuses, status)) throw new RangeError('Choose a valid match status.');
  const source = state.fields.find(field => field.currentMatch === matchId);
  const candidate = { ...match, ...details, status };
  const reject = message => { throw matchEditConflict(message); };
  if (changesWildcard(match, candidate) && (isActiveField(source) || isActiveField(match) || isActiveField(candidate))) reject(wildcardEditBlocker);
  const invalidWildcard = wildcardSlotError(new Set(state.teams?.map(team => team.number)), candidate);
  if (invalidWildcard) reject(invalidWildcard);
  if (addsTbdTeam(match, candidate) && (lineupLocked(source) || lineupLocked(match))) reject(tbdEditBlocker);
  if (lineupLocked(candidate) && matchTbdBlocker(candidate)) reject(matchTbdBlocker(candidate));
  const statusChanged = status !== match.status;
  const fieldChanged = fieldId !== match.fieldId;
  const updateDetails = (event, values) => ({ ...event,
    matches: event.matches.map(item => item.id === matchId ? { ...item, ...values } : item) });
  if (!statusChanged && !fieldChanged) return updateDetails(state, details);
  if (isActiveField(source)) {
    if (fieldChanged || !['stopped', 'error'].includes(status)) reject('Stop the match before changing its status or field.');
    const stopped = abortMatch(state, source.id);
    if (status === 'stopped') return updateDetails(stopped, details);
    return { ...updateDetails(stopped, { ...details, status }),
      fields: stopped.fields.map(field => field.id === source.id ? { ...field, status } : field) };
  }
  const target = state.fields.find(field => field.id === fieldId);
  if (fieldChanged && fieldId && !target) reject('Choose an available field.');
  if (['scheduled', 'done'].includes(status)) {
    const next = source ? {
      ...state,
      fields: state.fields.map(field => field.id === source.id
        ? { ...field, currentMatch: null, status: 'empty', notReady: false, startAt: null, countdownUntil: null } : field),
      audience: clearAudienceSelection(state, source.id)
    } : state;
    return updateDetails(next, { ...details, fieldId, status, announcerReady: false });
  }
  if (!target) reject('Choose a field for this status.');
  if (isActiveField(target)) reject('Stop the match on the selected field first.');
  if (['running', 'countdown'].includes(status)) {
    const blocker = matchBreakBlocker(state);
    if (blocker) reject(blocker);
    if (fieldChanged || source?.id !== target.id || source.status !== 'ready' || match.status !== 'ready') {
      reject('Mark this match Ready on its field before starting it.');
    }
    const startStatus = state.event.startCountdown > 0 ? 'countdown' : 'running';
    if (status !== startStatus) reject(`Select ${matchStatuses[startStatus]} with the current countdown setting.`);
    const next = startMatch(state, target.id, now);
    if (next === state) reject('Stop the active match before starting another.');
    return updateDetails(next, details);
  }
  if (target.currentMatch && target.currentMatch !== matchId
    && !state.matches.some(item => item.id === target.currentMatch && item.status === 'done')) {
    reject(`Unload the match on ${target.name} first.`);
  }
  let prepared = updateDetails(state, { ...details, fieldId });
  if (source?.id !== target.id) {
    if (source) prepared = { ...prepared, audience: clearAudienceSelection(prepared, source.id) };
    prepared = loadMatch(prepared, matchId, target.id);
  }
  let next = prepared;
  if (status === 'loaded') {
    if (target.id === source?.id && match.status === 'ready') next = unreadyMatch(prepared, target.id);
    else next = hideMatch(prepared, target.id);
    if (next === prepared && prepared.matches.find(item => item.id === matchId)?.status !== 'loaded') {
      const cleared = { ...prepared, audience: clearAudienceSelection(prepared, target.id),
        fields: prepared.fields.map(field => field.id === target.id ? { ...field, status, notReady: false } : field) };
      next = updateDetails(cleared, { status, announcerReady: false });
    }
  } else if (status === 'current' || status === 'next') {
    if (matchVisibility(prepared, target.id) !== status) {
      const blocker = matchVisibilityBlocker(prepared, target.id, status);
      if (blocker) reject(blocker);
      next = status === 'current' ? currentMatch(prepared, target.id) : nextUpMatch(prepared, target.id);
    }
  } else if (status === 'ready') {
    if (target.id !== source?.id || match.status !== 'ready') {
      const blockers = matchReadyBlockers(prepared, target.id);
      if (blockers.length) reject(blockers.join(' '));
      next = readyMatch(prepared, target.id);
      if (next === prepared) reject('This match cannot be marked ready.');
    }
  } else {
    next = {
      ...updateDetails(prepared, { status, announcerReady: false }),
      fields: prepared.fields.map(field => field.id === target.id ? { ...field, status, notReady: false } : field),
      audience: { ...prepared.audience, mode: 'blank' }
    };
  }
  return next;
}

export function loadBreak(state, breakId, fieldId) {
  const field = state.fields.find(item => item.id === fieldId);
  const selected = (state.breaks || []).find(item => item.id === breakId);
  if (!field || !selected || isActiveField(field) || selected.endedAt || selected.status === 'done') return state;
  return {
    ...state,
    fields: state.fields.map(item => item.id === fieldId ? { ...item, loadedBreakId: breakId, mode: 'break' } : item)
  };
}

export const breakStatuses = { scheduled: 'Scheduled', next: 'On Deck', running: 'Running', done: 'Completed', cancelled: 'Cancelled' };
export function breakStartBlocker(state, breakId) {
  if (state.fields.some(field => isActiveField(field) || field.status === 'ready')) return 'Stop or un-ready the current match before starting a break.';
  if ((state.breaks || []).some(item => item.id !== breakId && item.status === 'running' && !item.endedAt)) return 'Complete the other break first.';
  return null;
}

export function setBreakStatus(state, breakId, status, now = Date.now()) {
  const selected = (state.breaks || []).find(item => item.id === breakId);
  if (!selected || !breakStatuses[status]) throw new Error('Choose a valid break status.');
  if (status === selected.status) return state;
  if (status === 'running') {
    const blocker = breakStartBlocker(state, breakId);
    if (blocker) throw new Error(blocker);
  }
  let next = {
    ...state,
    breaks: state.breaks.map(item => item.id === breakId ? { ...item, status,
      startedAt: status === 'running' ? now : ['done', 'cancelled'].includes(status) ? item.startedAt : null,
      endedAt: ['done', 'cancelled'].includes(status) ? now : null } : item),
    fields: state.fields.map(field => field.loadedBreakId === breakId && ['scheduled', 'done', 'cancelled'].includes(status)
      ? { ...field, loadedBreakId: null, mode: 'matches' } : field),
    audience: status === 'running' ? { ...state.audience, mode: 'break', awardsMode: false }
      : selected.startedAt && state.audience.mode === 'break' ? { ...state.audience, mode: 'blank' } : state.audience
  };
  if (status === 'next') {
    next.breaks = next.breaks.map(item => item.id === breakId ? { ...item, status: 'scheduled' } : item);
    next = onDeckBreak(next, breakId);
  }
  return next;
}

export function matchStartWarnings(state, fieldId, connectedDisplays) {
  const match = state.matches.find(match => match.id === state.fields.find(field => field.id === fieldId)?.currentMatch);
  const warnings = [];
  if (!connectedDisplays.includes(fieldId)) warnings.push('No Field Display is connected.');
  if (state.event.announcerOK && match && match.type !== 'Test Match' && !match.announcerReady) warnings.push('The announcer is not ready.');
  return warnings;
}

function clearOnDeckMatch(match) {
  if (match.status !== 'next') return match;
  return { ...match, status: match.type === 'Non Break Item' ? 'scheduled' : 'loaded' };
}

export const scheduleItemStatuses = {
  scheduled: 'Scheduled', countingDown: 'Counting Down', next: 'On Deck', done: 'Completed', cancelled: 'Cancelled'
};

export function scheduleItemStatus(item) {
  if (['done', 'cancelled'].includes(item.status)) return item.status;
  if (item.countdownStartedAt) return 'countingDown';
  return item.status === 'next' ? 'next' : 'scheduled';
}

export function onDeckScheduleItem(state, itemId) {
  const item = state.matches.find(item => item.id === itemId && item.type === 'Non Break Item');
  if (!item || ['done', 'cancelled'].includes(item.status)) return state;
  return setScheduleItemStatus(state, itemId, 'next');
}

export function startScheduleItemCountdown(state, itemId, now = Date.now()) {
  const item = state.matches.find(match => match.id === itemId && match.type === 'Non Break Item');
  if (!item || ['done', 'cancelled'].includes(item.status)) return state;
  return setScheduleItemStatus(state, itemId, 'countingDown', now);
}

export function dismissScheduleItem(state, itemId) {
  if (!state.matches.some(item => item.id === itemId && item.type === 'Non Break Item')) return state;
  return setScheduleItemStatus(state, itemId, 'done');
}

export function setScheduleItemStatus(state, itemId, status, now = Date.now()) {
  const selected = state.matches.find(item => item.id === itemId && item.type === 'Non Break Item');
  if (!selected || !Object.hasOwn(scheduleItemStatuses, status)) throw new Error('Choose a valid schedule item status.');
  if (scheduleItemStatus(selected) === status) return state;
  let audience = state.audience;
  const fields = state.fields.map(field => {
    if (field.currentMatch === itemId) {
      audience = clearAudienceSelection({ audience }, field.id);
      return { ...field, currentMatch: null, status: 'empty', notReady: false, startAt: null, countdownUntil: null };
    }
    return status === 'next' && field.status === 'next' ? { ...field, status: 'loaded' } : field;
  });
  const matches = state.matches.map(item => {
    if (item === selected) return { ...item, fieldId: '', status: status === 'countingDown' ? 'scheduled' : status,
      countdownStartedAt: status === 'countingDown' ? now : null };
    if (status === 'next') return clearOnDeckMatch(item);
    if (status === 'countingDown' && item.type === 'Non Break Item' && scheduleItemStatus(item) === 'countingDown') {
      return { ...item, countdownStartedAt: null };
    }
    return item;
  });
  const breaks = status === 'next' ? (state.breaks || []).map(item => item.status === 'next' ? { ...item, status: 'scheduled' } : item) : state.breaks;
  return { ...state, fields, matches, breaks, audience };
}
