export const presetAwardNames = [
  'Champion’s Award',
  'Robot Design Award',
  'Core Values Award',
  'Robot Performance Award',
  'Innovation Project Award',
  'Coach/Mentor Award',
  'Engineering Excellence Award',
  'Peer Award',
  'Volunteer Award',
];

export function includesAwardName(awards, name) {
  const normalize = value => value.trim().replaceAll('’', "'").toLowerCase();
  return awards.some(award => normalize(award.name) === normalize(name));
}

export function addPresetAwards(state, selected, createId) {
  const additions = presetAwardNames
    .filter(name => selected.includes(name) && !includesAwardName(state.awards, name))
    .map(name => ({ id: createId(), name, team: '', person: '', status: 'unassigned' }));
  return additions.length ? { ...state, awards: [...state.awards, ...additions] } : state;
}

export const awardPersonName = award => typeof award?.person === 'string' ? award.person.trim() : '';
export const hasAwardRecipient = award => Boolean(award?.team || awardPersonName(award));

export function moveAward(state, awardId, offset) {
  const from = state.awards.findIndex(award => award.id === awardId);
  if (!Number.isInteger(offset) || !offset) return state;
  const to = from + offset;
  if (from < 0 || to < 0 || to >= state.awards.length) return state;
  const awards = [...state.awards];
  const [award] = awards.splice(from, 1);
  awards.splice(to, 0, award);
  return { ...state, awards };
}

const presentations = ['hidden', 'title', 'recipient', 'second', 'first'];

export function revealedAwardRecipient(award, presentation) {
  if (presentation === 'second' && award?.secondTeam) return { team: award.secondTeam, person: '', place: 'Finalist' };
  if (presentation === 'first' && award?.team) return { team: award.team, person: '', place: 'Winner' };
  if (presentation === 'recipient' && !award?.secondTeam && hasAwardRecipient(award)) {
    return { team: award.team || '', person: awardPersonName(award), place: '' };
  }
  return null;
}

export function awardPresentation(audience) {
  if (presentations.includes(audience.awardPresentation)) return audience.awardPresentation;
  if (audience.mode !== 'awards') return 'hidden';
  return audience.revealed ? 'recipient' : 'title';
}

export function normalizeAwardPresentation(audience) {
  const presentation = awardPresentation(audience);
  if (presentation === audience.awardPresentation && !Object.hasOwn(audience, 'revealed')) return audience;
  const { revealed, ...settings } = audience;
  return { ...settings, awardPresentation: presentation };
}

export function awardTitleRank(award, audience) {
  if (awardPresentation(audience) !== 'title') return '';
  // Public snapshots carry the badge alone, without either team assignment.
  const rank = award?.secondTeam ? audience.awardTitleRank || audience.awardRank || 'second' : award?.titleRank;
  return rank === 'first' || rank === 'second' ? rank : '';
}

export function presentAward(state, presentation) {
  const award = state.awards.find(item => item.id === state.audience.awardId);
  if (presentation === 'title' && !award) return state;
  if (!presentations.includes(presentation)) return state;
  if (presentation === 'recipient' && !revealedAwardRecipient(award, presentation)) return state;
  if (['first', 'second'].includes(presentation) && !(award?.team && award.secondTeam && award.team !== award.secondTeam)) return state;
  if (presentation === 'first' && (state.audience.mode !== 'awards' || awardPresentation(state.audience) !== 'second')) return state;
  const audience = { ...normalizeAwardPresentation(state.audience), awardPresentation: presentation };
  if (presentation === 'title' && award.secondTeam) {
    audience.awardTitleRank = audience.awardRank || (awardPresentation(state.audience) === 'first' ? 'first' : 'second');
  } else {
    delete audience.awardTitleRank;
  }
  if (presentation !== 'hidden') {
    audience.mode = 'awards';
    audience.scheduleView = false;
  }
  return { ...state, audience };
}

export function rankedAwardError(previous, next) {
  for (const award of next.awards || []) {
    if (award.secondTeam === undefined || award.secondTeam === '') continue;
    if (typeof award.secondTeam !== 'string' || !award.team || award.secondTeam === award.team || awardPersonName(award)
      || ![award.team, award.secondTeam].every(number => next.teams.some(team => team.number === number))) {
      return 'Choose two different roster teams for a ranked award.';
    }
  }
  if (next.audience.mode !== 'awards') return null;
  const stage = awardPresentation(next.audience);
  const award = next.awards?.find(item => item.id === next.audience.awardId);
  if (stage === 'recipient' && award?.secondTeam) return 'Reveal second place before first place.';
  if (stage !== 'first' && stage !== 'second') return null;
  if (!award?.secondTeam) return 'Assign both ranked teams before revealing a place.';
  if (stage === 'first' && previous && !(previous.audience.mode === 'awards'
    && previous.audience.awardId === award.id && ['second', 'first'].includes(awardPresentation(previous.audience)))) {
    return 'Reveal second place before first place.';
  }
  return null;
}
