export function validSponsors(sponsors) {
  return sponsors === undefined || Array.isArray(sponsors) && sponsors.length <= 200
    && new Set(sponsors.map(sponsor => sponsor?.id)).size === sponsors.length
    && sponsors.every(sponsor => sponsor && typeof sponsor.id === 'string'
      && typeof sponsor.name === 'string' && !!sponsor.name.trim() && sponsor.name.length <= 100
      && (sponsor.tagline === undefined || typeof sponsor.tagline === 'string' && sponsor.tagline.length <= 200)
      && typeof sponsor.image === 'string' && /^\/api\/sponsors\/[a-f0-9-]{36}\.(png|jpg|webp|gif)$/.test(sponsor.image));
}

export function sponsorSlide(sponsors, now, startedAt, seconds = 8) {
  const duration = [5, 8, 10, 15, 20].includes(seconds) ? seconds : 8;
  const turn = Math.floor(Math.max(0, now - startedAt) / (duration * 1000));
  return { turn, index: sponsors.length ? turn % sponsors.length : 0,
    previousIndex: sponsors.length ? (turn + sponsors.length - 1) % sponsors.length : 0 };
}
