export const tones = ['Start horn', 'Chime', 'Triple beep', 'Buzzer', 'Double beep', 'Alarm', 'None'];

export class SoundFileError extends Error {}

let context;
const buffers = new Map();
async function loadSound(url) {
  if (!buffers.has(url)) buffers.set(url, (async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Sound request returned HTTP ${response.status}.`);
    return context.decodeAudioData(await response.arrayBuffer());
  })().catch(cause => {
    buffers.delete(url);
    throw new SoundFileError('Check the uploaded file under Settings → Sounds.', { cause });
  }));
  return buffers.get(url);
}
export async function enableAudio() {
  context ||= new AudioContext();
  await context.resume();
  if (context.state !== 'running') throw new Error('Click Enable sound to allow playback.');
}
export async function playSound(choice, volume = 80, { deadline, signal, now = Date.now } = {}) {
  if (!choice || choice === 'None' || volume <= 0) return;
  await enableAudio();
  if (signal?.aborted) return;
  const sources = [];
  signal?.addEventListener('abort', () => sources.forEach(source => source.stop()), { once: true });
  const startTime = () => {
    const delay = deadline === undefined ? 0 : (deadline - now()) / 1000;
    return delay < 0 ? null : context.currentTime + delay;
  };
  const level = Math.max(0, Math.min(1, volume / 100));
  if (typeof choice === 'object') {
    const buffer = await loadSound(choice.url);
    if (signal?.aborted) return;
    const at = startTime();
    if (at === null) return;
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer; gain.gain.value = level;
    source.connect(gain).connect(context.destination);
    sources.push(source);
    source.start(at);
    return;
  }
  const patterns = {
    'Start horn': [[220, .8, 'sawtooth']], 'Chime': [[880, .4, 'sine'], [1320, .6, 'sine']],
    'Triple beep': [[880, .15], [880, .15], [880, .15]], 'Buzzer': [[140, 1, 'square']],
    'Double beep': [[660, .2], [660, .2]], 'Alarm': [[880, .25], [440, .25], [880, .25], [440, .25]]
  };
  let at = startTime();
  if (at === null) return;
  for (const [frequency, duration, type = 'sine'] of patterns[choice] || patterns.Chime) {
    const osc = context.createOscillator(); const gain = context.createGain();
    osc.type = type; osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(level * .18, at + .01);
    gain.gain.setValueAtTime(level * .18, at + duration - .03); gain.gain.linearRampToValueAtTime(0, at + duration);
    osc.connect(gain).connect(context.destination); sources.push(osc); osc.start(at); osc.stop(at + duration);
    at += duration + .1;
  }
}

export function matchSoundDeadlines(field, duration) {
  const start = field?.status === 'countdown' ? field.countdownUntil : field?.status === 'running' ? field.startAt : null;
  if (!Number.isFinite(start)) return { end: null, warning: null };
  const end = start + duration * 1000;
  return { end, warning: duration > 30 ? end - 30_000 : null };
}

export function fieldSoundEvents(previous, current, length, now) {
  if (!previous || !current || previous.id !== current.id) return [];
  const events = [];
  if (current.status === 'running' && (previous.status !== 'running' || previous.startAt !== current.startAt)) events.push('start');
  if (previous.status !== 'error' && current.status === 'error') events.push('error');
  if (['running', 'countdown'].includes(previous.status) && current.status === 'stopped') events.push('stop');
  if (current.status === 'running' && current.startAt != null) {
    const remaining = length - (now - current.startAt) / 1000;
    const before = length - (previous.observedAt - current.startAt) / 1000;
    if (before > 0 && remaining <= 0) events.push('end');
  } else if (previous.status === 'running' && (current.matchStatus === 'done' || current.status === 'empty' && previous.startAt != null && now >= previous.startAt + length * 1000)) {
    if (length - (previous.observedAt - previous.startAt) / 1000 > 0) events.push('end');
  }
  return events;
}
