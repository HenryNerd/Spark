import { audienceDisplayMode } from './audience-state.mjs';
import { awardPresentation, awardTitleRank } from './award-state.mjs';
import { isActiveField } from './event-state.mjs';
import { activeScheduleBreak } from './schedule-state.mjs';

const eventScheduleKeys = ['name', 'date', 'timeZone', 'matchLength'];
const fieldKeys = ['id', 'name', 'color', 'status', 'mode', 'currentMatch', 'loadedBreakId', 'startAt', 'countdownUntil', 'runDuration', 'notReady'];
const matchKeys = ['id', 'name', 'type', 'time', 'fieldId', 'teamA', 'teamB', 'wildcardA', 'wildcardB', 'status', 'countdownStartedAt', 'countdownDeadlineAt'];
const breakKeys = ['id', 'title', 'meal', 'startTime', 'endTime', 'afterMatchId', 'status', 'startedAt', 'endedAt', 'endDeadlineAt'];
const audienceScheduleKeys = ['mode', 'currentFieldId', 'activeFieldId', 'presenterField'];
const audienceDisplayKeys = [...audienceScheduleKeys, 'scheduleView', 'awardsMode', 'backgroundImage', 'accentColor', 'sponsorStartedAt', 'sponsorSeconds'];
const pick = (item, keys) => Object.fromEntries(keys.filter(key => item != null && Object.hasOwn(item, key)).map(key => [key, item[key]]));

export function createSnapshot(snapshot, role, display, now = Date.now()) {
  const { state } = snapshot;
  if (!state || role === 'Scorekeeper' && display !== 'audience') return snapshot;
  const announcer = role === 'Announcer' && !display;
  const visible = {
    schema: state.schema,
    event: pick(state.event, announcer ? [...eventScheduleKeys, 'announcerOK'] : [...eventScheduleKeys, 'chroma', 'volume', 'seasonLogo', 'awardsLogo']),
    fields: state.fields.map(field => pick(field, fieldKeys)),
    matches: state.matches.map(match => pick(match, announcer ? [...matchKeys, 'announcerReady'] : matchKeys)),
    teams: state.teams.map(team => pick(team, ['number', 'name'])),
    breaks: (state.breaks || []).map(item => pick(item, breakKeys)),
    audience: pick(state.audience, announcer ? audienceScheduleKeys : audienceDisplayKeys),
    awards: []
  };
  if (announcer) return { ...snapshot, state: visible };

  visible.sounds = Object.fromEntries(['start', 'warning', 'end', 'stop', 'error'].map(key => {
    const sound = state.sounds[key];
    return [key, sound && typeof sound === 'object' ? pick(sound, ['name', 'url']) : sound];
  }));
  visible.sponsors = (state.sponsors || []).map(sponsor => pick(sponsor, ['id', 'name', 'tagline', 'image']));
  const mode = audienceDisplayMode(state, state.fields.find(isActiveField), activeScheduleBreak(state, now));
  if (display === 'audience' && mode === 'results' && state.audience.result) {
    visible.audience.result = pick(state.audience.result, ['matchId', 'teamA', 'teamB', 'wildcardA', 'wildcardB', 'scoreA', 'scoreB', 'roundA', 'roundB', 'highScoreA', 'highScoreB']);
  }
  const presentation = awardPresentation(state.audience);
  if (display !== 'field' && mode === 'awards' && presentation !== 'hidden') {
    visible.audience.awardPresentation = presentation;
    visible.audience.awardId = state.audience.awardId;
    const selected = state.awards.find(award => award?.id === state.audience.awardId);
    if (selected) {
      const keys = ['id', 'name'];
      if (selected.secondTeam && selected.team && selected.secondTeam !== selected.team) {
        if (presentation === 'second') keys.push('secondTeam');
        if (presentation === 'first') keys.push('team');
      } else if (!selected.secondTeam && presentation === 'recipient') {
        keys.push('person', 'team');
      }
      const visibleAward = pick(selected, keys);
      const rank = awardTitleRank(selected, state.audience);
      if (rank && selected.secondTeam) visibleAward.titleRank = rank;
      visible.awards.push(visibleAward);
    }
  } else {
    visible.audience.awardPresentation = 'hidden';
  }
  const { clientId, ...publicMetadata } = snapshot;
  return { ...publicMetadata, state: visible };
}
