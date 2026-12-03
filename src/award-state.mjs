export const awardPersonName = award => typeof award?.person === 'string' ? award.person.trim() : '';
export const hasAwardRecipient = award => Boolean(award?.team || awardPersonName(award));

export function awardPresentation(audience) {
  if (['hidden', 'title', 'recipient'].includes(audience.awardPresentation)) return audience.awardPresentation;
  if (audience.mode !== 'awards') return 'hidden';
  return audience.revealed ? 'recipient' : 'title';
}

export function normalizeAwardPresentation(audience) {
  const presentation = awardPresentation(audience);
  if (presentation === audience.awardPresentation && !Object.hasOwn(audience, 'revealed')) return audience;
  const { revealed, ...settings } = audience;
  return { ...settings, awardPresentation: presentation };
}

export function presentAward(state, presentation) {
  const award = state.awards.find(item => item.id === state.audience.awardId);
  if (presentation === 'title' && !award) return state;
  if (presentation === 'recipient' && !hasAwardRecipient(award)) return state;
  if (!['hidden', 'title', 'recipient'].includes(presentation)) return state;
  const audience = { ...normalizeAwardPresentation(state.audience), awardPresentation: presentation };
  if (presentation !== 'hidden') {
    audience.mode = 'awards';
    audience.scheduleView = false;
  }
  return { ...state, audience };
}
