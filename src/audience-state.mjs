import { scheduleItemStatus } from './event-state.mjs';
import { matchTimeOrder } from './schedule-state.mjs';

export function validAudienceAccentColor(value) {
  return value === undefined || value === '' || typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

export function audienceCountdownItem(data) {
  return (data.matches || []).filter(item => item.type === 'Non Break Item' && scheduleItemStatus(item) === 'countingDown')
    .sort((a, b) => matchTimeOrder(a) - matchTimeOrder(b))[0];
}

export function audienceDisplayMode(data, activeField, activeBreak) {
  const { mode, scheduleView, awardsMode } = data.audience;
  if (activeField) return 'live';
  if (scheduleView || mode === 'schedule') return 'schedule';
  if (awardsMode || (mode === 'sponsors' && data.sponsors?.length)) return mode;
  if (activeBreak) return 'break';
  return mode === 'break' ? 'blank' : mode;
}

export function audienceSourceBlocker(data, mode, displayMatch, activeField, activeBreak) {
  if (activeField && mode !== 'live') return `Audience follows ${activeField.name}`;
  if (mode === audienceDisplayMode(data, activeField, activeBreak) || mode === 'schedule') return;
  if (!activeField && !data.audience.awardsMode && activeBreak && mode !== 'break' && mode !== 'sponsors') return 'A break is running';
  if (mode === 'break' && !activeBreak) return 'No break is running';
  if (['live', 'prematch'].includes(mode) && !displayMatch) return 'Select Up Next on a field to show a match';
  if (mode === 'countdown' && !audienceCountdownItem(data)) return 'Start a countdown for a schedule item first';
  if (mode === 'sponsors' && !data.sponsors?.length) return 'Add a sponsor to use this source';
}

export function selectAudienceSource(data, mode, now = Date.now()) {
  return { ...data, audience: { ...data.audience, mode, scheduleView: mode === 'schedule',
    ...(mode !== data.audience.mode ? { awardPresentation: mode === 'awards' ? 'title' : 'hidden' } : {}),
    ...(mode === 'sponsors' ? { sponsorStartedAt: now } : {}) } };
}
