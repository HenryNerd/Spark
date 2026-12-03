import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export function useServerClock(online) {
  const [{ offset, driftMs }, setClockSample] = useState({ offset: null, driftMs: null });
  const [tick, setTick] = useState(() => performance.now());
  const offsetRef = useRef(null);

  useLayoutEffect(() => { offsetRef.current = offset; }, [offset]);
  useEffect(() => {
    const update = () => setTick(performance.now());
    const interval = setInterval(update, 250);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    let controller;
    let timeout;
    const sample = async signal => {
      const started = performance.now();
      const response = await fetch('/api/clock', { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
      if (!response.ok) throw new Error('Clock unavailable');
      const { time } = await response.json();
      const received = performance.now();
      if (!Number.isFinite(time)) throw new Error('Invalid server time');
      return { roundTrip: received - started, offset: time - (started + received) / 2 };
    };
    const sync = async () => {
      clearTimeout(timeout);
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const results = await Promise.allSettled([sample(signal), sample(signal), sample(signal)]);
      if (signal.aborted) return;
      const best = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
        .sort((a, b) => a.roundTrip - b.roundTrip)[0];
      if (best) {
        setClockSample(previous => ({
          offset: best.offset,
          driftMs: previous.offset === null ? null : Math.abs(best.offset - previous.offset),
        }));
        setTick(performance.now());
      }
      timeout = setTimeout(sync, best ? 30_000 : 3_000);
    };
    const foreground = () => { if (!document.hidden) void sync(); };
    void sync();
    document.addEventListener('visibilitychange', foreground);
    return () => {
      controller.abort();
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [online]);

  return { offset, offsetRef, driftMs, now: offset === null ? null : Math.floor(tick + offset) };
}
