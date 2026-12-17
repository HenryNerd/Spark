import { useCallback, useEffect, useRef, useState } from 'react';
import { isActiveField } from './event-state.mjs';
import { enableAudio, fieldSoundEvents, matchSoundDeadlines, playSound, SoundFileError } from './sounds.mjs';
import { matchDuration } from './timing-state.mjs';

export function useMatchAudio(data, clock, field, { initiallyEnabled = false, followAudience = false } = {}) {
  const { now, offset, offsetRef } = clock;
  const [enabled, setEnabled] = useState(initiallyEnabled);
  const [error, setError] = useState('');
  const observation = useRef(null);
  const transitionPlayback = useRef(null);
  const { sounds, event, fields } = data;
  const { volume } = event;
  const dismissError = () => setError('');

  const reportPlaybackError = useCallback((cue, error) => {
    setError(`Could not play the match ${cue} sound. ${error.message}`);
    if (!(error instanceof SoundFileError)) setEnabled(false);
  }, []);

  const enable = async () => {
    try {
      await enableAudio();
      setError('');
      setEnabled(true);
    } catch (error) {
      setError(error.message);
    }
  };

  useEffect(() => {
    // A slow uploaded horn must never start after an abort, a restart, or a field switch.
    const controller = new AbortController();
    transitionPlayback.current = controller;
    return () => controller.abort();
  }, [enabled, field?.id, field?.currentMatch, field?.startAt, field?.status]);

  useEffect(() => {
    if (now === null) return;
    const previous = observation.current;
    // The audience can switch fields as soon as a run ends. Still observe its abort or error.
    const outgoingField = followAudience && !isActiveField(field) && fields.find(candidate =>
      candidate.id === previous?.activeFieldId && ['stopped', 'error'].includes(candidate.status));
    const audibleField = outgoingField || field;
    const previousField = previous?.fields.find(candidate => candidate.id === audibleField?.id);
    const sameRun = previousField && previousField.currentMatch === audibleField.currentMatch && previousField.startAt === audibleField.startAt;
    const observedAt = sameRun ? Math.max(now, previous.observedAt) : now;
    observation.current = {
      fields: followAudience ? fields : field ? [field] : [],
      activeFieldId: isActiveField(field) ? field.id : null,
      observedAt,
    };
    if (!enabled || !previousField) return;
    const events = fieldSoundEvents({ ...previousField, observedAt: previous.observedAt },
      audibleField, matchDuration(audibleField, event), observedAt);
    const { signal } = transitionPlayback.current;
    for (const cue of events.filter(cue => cue !== 'end')) {
      void playSound(sounds[cue], volume, { signal }).catch(error => {
        if (!signal.aborted) reportPlaybackError(cue, error);
      });
    }
  }, [now, field, fields, followAudience, event, sounds, volume, enabled, reportPlaybackError]);

  const deadlines = matchSoundDeadlines(field, matchDuration(field, event));
  const schedule = { enabled, clockReady: offset !== null, offsetRef, fieldId: field?.id,
    matchId: field?.currentMatch, volume, reportPlaybackError };
  useScheduledCue('warning', sounds.warning, deadlines.warning, schedule);
  useScheduledCue('end', sounds.end, deadlines.end, schedule);

  return { enabled, enable, error, dismissError };
}

function useScheduledCue(cue, choice, serverDeadline, { enabled, clockReady, offsetRef, fieldId, matchId, volume, reportPlaybackError }) {
  const url = choice?.url;
  const tone = typeof choice === 'string' ? choice : null;
  useEffect(() => {
    if (!enabled || !clockReady || serverDeadline == null) return;
    // Keep the same Web Audio deadline across clock samples and countdown → running.
    const deadline = serverDeadline - offsetRef.current;
    if (deadline <= performance.now()) return;
    const controller = new AbortController();
    void playSound(url ? { url } : tone, volume, { deadline, now: () => performance.now(), signal: controller.signal }).catch(error => {
      if (!controller.signal.aborted) reportPlaybackError(cue, error);
    });
    return () => { if (performance.now() < deadline) controller.abort(); };
  }, [cue, url, tone, serverDeadline, enabled, clockReady, offsetRef, fieldId, matchId, volume, reportPlaybackError]);
}
