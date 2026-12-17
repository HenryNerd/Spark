export function saveTeam(state, { number, name }, originalNumber = null) {
  number = number.trim();
  name = name.trim();
  if (!number || (number !== originalNumber && !/^\d+$/.test(number))) throw new Error('Enter a team number using digits.');
  if (!name) throw new Error('Enter a team name.');
  const original = originalNumber !== null && state.teams.find(team => team.number === originalNumber);
  if (originalNumber !== null && !original) throw new Error('This team was changed on another desk. Reopen the editor and try again.');
  if (state.teams.some(team => team !== original && team.number === number)) throw new Error(`Team ${number} already exists.`);

  const team = { ...original, number, name };
  if (!original) return { ...state, teams: [...state.teams, team] };
  const teams = state.teams.map(item => item === original ? team : item);
  if (number === originalNumber) return { ...state, teams };

  return {
    ...state, teams,
    matches: state.matches.map(match => match.teamA === originalNumber || match.teamB === originalNumber ? {
      ...match,
      teamA: match.teamA === originalNumber ? number : match.teamA,
      teamB: match.teamB === originalNumber ? number : match.teamB,
    } : match),
    awards: state.awards.map(award => award.team === originalNumber ? { ...award, team: number }
      : award.secondTeam === originalNumber ? { ...award, secondTeam: number } : award),
  };
}

export function rosterError(previous, next) {
  const counts = teams => teams.reduce((numbers, team) => numbers.set(team?.number, (numbers.get(team?.number) || 0) + 1), new Map());
  const existing = counts(previous?.teams || []);
  for (const [number, count] of counts(next.teams || [])) {
    if (count <= (existing.get(number) || 0)) continue;
    if (typeof number !== 'string' || !number.trim()) return 'Team numbers must be nonempty strings.';
    if (count > 1) return `Team ${number} already exists.`;
  }
  return null;
}
