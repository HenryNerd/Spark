export function validMatchDuration(value) {
  return Number.isInteger(value) && value >= 30 && value <= 600;
}

export function matchDuration(field, event) {
  const captured = field?.runDuration;
  if (['countdown', 'running'].includes(field?.status) && Number.isFinite(captured) && captured > 0) return captured;
  const configured = event?.matchLength;
  return Number.isFinite(configured) && configured > 0 ? configured : 150;
}

export function secondsRemaining(deadline, now) {
  if (!Number.isFinite(deadline) || !Number.isFinite(now)) return null;
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function matchSecondsRemaining(start, length, now) {
  if (!Number.isFinite(start)) return null;
  const remaining = secondsRemaining(start + length * 1000, now);
  return remaining === null ? null : Math.min(length, remaining);
}

export function startsTimer(previous, next) {
  return next.fields.some(field => ['running', 'countdown'].includes(field.status) &&
      !previous.fields.some(prior => prior.id === field.id && prior.currentMatch === field.currentMatch && prior.status === field.status)) ||
    next.matches.some(item => item.countdownStartedAt &&
      !previous.matches.some(prior => prior.id === item.id && prior.countdownStartedAt)) ||
    (next.breaks || []).some(item => item.startedAt && !item.endedAt &&
      !previous.breaks?.some(prior => prior.id === item.id && prior.startedAt && !prior.endedAt));
}
