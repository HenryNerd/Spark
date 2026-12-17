import { eventTimeZone, scheduleBreakTimer, scheduleDeadline, validEventDate } from './schedule-state.mjs';
import { normalizeAwardPresentation } from './award-state.mjs';

import { matchDuration } from './timing-state.mjs';

export function serverTimedState(previous, state, now, { restore = false } = {}) {
  if (!restore && previous && state.event.date && state.event.date !== previous.event.date && !validEventDate(state.event.date)) {
    throw new RangeError('Enter a valid event date.');
  }
  let timeZone;
  try { timeZone = eventTimeZone(state.event.timeZone || previous?.event.timeZone); }
  catch (error) {
    if (!restore) throw error;
    timeZone = eventTimeZone();
  }
  const event = { ...state.event, timeZone };
  const deadline = (time, start, options, legacy) => {
    try {
      const end = scheduleDeadline(time, event, start, options);
      if (end === null && !legacy) throw new RangeError('Enter a valid scheduled time before starting the timer.');
      return end;
    } catch (error) {
      if (!legacy || !(error instanceof RangeError)) throw error;
      return null;
    }
  };
  const fields = state.fields.map(field => {
    if (!['countdown', 'running'].includes(field.status)) return field;
    if (restore) return { ...field, runDuration: matchDuration(field, event) };
    const prior = previous?.fields.find(item => item.id === field.id && item.currentMatch === field.currentMatch
      && ['countdown', 'running'].includes(item.status));
    const runDuration = matchDuration(prior, prior ? previous.event : event);
    if (field.status === 'countdown') {
      if (prior?.status === 'countdown') return { ...field, runDuration, startAt: null, countdownUntil: prior.countdownUntil };
      if (!(event.startCountdown > 0)) throw new RangeError('Set a start countdown before starting the field countdown.');
      return { ...field, runDuration, startAt: null, countdownUntil: now + event.startCountdown * 1000 };
    }
    if (prior?.status === 'countdown' && prior.countdownUntil > now) {
      throw new RangeError('Wait for the server to finish the start countdown.');
    }
    const startAt = prior?.status === 'running' ? prior.startAt
      : prior?.status === 'countdown' ? prior.countdownUntil : now;
    return { ...field, runDuration, startAt, countdownUntil: null };
  });
  const matches = state.matches.map(item => {
    if (!item.countdownStartedAt || ['done', 'cancelled'].includes(item.status)) {
      if (!Object.hasOwn(item, 'countdownDeadlineAt')) return item;
      const { countdownDeadlineAt, ...inactive } = item;
      return inactive;
    }
    const prior = previous?.matches.find(match => match.id === item.id && match.countdownStartedAt && !['done', 'cancelled'].includes(match.status));
    const targetUnchanged = prior?.time === item.time;
    const legacy = restore || !previous || (Boolean(prior) && targetUnchanged);
    const countdownStartedAt = prior?.countdownStartedAt ?? (legacy ? item.countdownStartedAt : now);
    const countdownDeadlineAt = (targetUnchanged ? prior?.countdownDeadlineAt : null) ?? deadline(item.time, countdownStartedAt, {}, legacy);
    return { ...item, countdownStartedAt, countdownDeadlineAt };
  });
  const breaks = state.breaks?.map(item => {
    if (!item.startedAt || item.endedAt || ['done', 'cancelled'].includes(item.status)) return item;
    const prior = previous?.breaks?.find(breakItem => breakItem.id === item.id && breakItem.startedAt && !breakItem.endedAt && !['done', 'cancelled'].includes(breakItem.status));
    const targetUnchanged = prior && ['endTime', 'startTime', 'afterMatchId'].every(key => prior[key] === item[key]);
    const legacy = restore || !previous || Boolean(targetUnchanged);
    const startedAt = prior?.startedAt ?? (legacy ? item.startedAt : now);
    if (targetUnchanged && Number.isFinite(prior.endDeadlineAt) && Number.isFinite(prior.plannedDay)) {
      return { ...item, startedAt, plannedDay: prior.plannedDay, endDeadlineAt: prior.endDeadlineAt };
    }
    let timer;
    try {
      timer = scheduleBreakTimer({ ...item, endDeadlineAt: targetUnchanged ? prior.endDeadlineAt : null },
        { ...state, event }, startedAt, { plannedDay: prior?.plannedDay, legacy });
    }
    catch (error) {
      if (!legacy || !(error instanceof RangeError)) throw error;
      timer = { endDeadlineAt: prior?.endDeadlineAt ?? null };
    }
    if (!legacy && !prior && timer.endDeadlineAt <= startedAt) {
      throw new RangeError('Set a new end time before starting this break. Its planned end has passed.');
    }
    return { ...item, startedAt, ...timer };
  });
  return { ...state, event, audience: normalizeAwardPresentation(state.audience), fields, matches, ...(breaks ? { breaks } : {}) };
}
