import { useCallback, useEffect, useRef, useState } from 'react';
import { newEvent, transitionError } from './event-state.mjs';
import { snapshotPollIntervalMs, snapshotUpdate, streamIsHealthy } from './event-sync-state.mjs';
import { startsTimer } from './timing-state.mjs';

const uniqueId = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const clientId = uniqueId();
const legacyKey = 'spark-event-state-v3';
const writeTimeoutMs = 10000;
const fetchTimeoutMs = 5000;
const replacedEvent = 'A different event is open. Review its current state before making changes.';

function legacyOrNew() {
  try {
    const legacy = JSON.parse(localStorage.getItem(legacyKey));
    if (legacy?.schema === 3 && legacy.event && ['fields', 'teams', 'matches', 'awards'].every(key => Array.isArray(legacy[key]))) return legacy;
  } catch { /* unavailable or invalid legacy browser data */ }
  return newEvent();
}

function describeChange(before, after) {
  const labels = [];
  for (const [key, identity, label] of [['fields', 'id', 'field'], ['matches', 'id', 'match'], ['breaks', 'id', 'break'], ['teams', 'number', 'team'], ['awards', 'id', 'award']]) {
    if (before[key] === after[key]) continue;
    const changes = new Map((before[key] || []).map(item => [item[identity], item]));
    for (const item of after[key] || []) {
      if (changes.get(item[identity]) === item) changes.delete(item[identity]);
      else changes.set(item[identity], item);
    }
    if (changes.size > 2) labels.push(`${changes.size} ${label} changes`);
    else for (const item of changes.values()) labels.push([item.name || item.title || label, key === 'fields' && item.status].filter(Boolean).join(' · '));
  }
  for (const [key, label] of [['event', 'Event settings'], ['sounds', 'Sounds'], ['sponsors', 'Sponsors'], ['audience', 'Audience display']]) {
    if (before[key] !== after[key]) labels.push(label);
  }
  return labels.slice(0, 3).join(', ') || 'Event change';
}

function discardQueue(queue, error) {
  return queue.splice(0).map(entry => {
    entry.confirm?.({ ok: false, error });
    return entry.label;
  });
}

function withQueuedChanges(message, labels) {
  return labels.length ? `${message} Review and re-enter the queued changes if still needed: ${labels.join('; ')}.` : message;
}

function requestFor(entry, head) {
  const headers = { 'content-type': 'application/json' };
  const metadata = { clientId, generation: head.generation, baseRevision: head.revision, operationId: entry.operationId };
  if (entry.file) {
    return { headers: { 'content-type': entry.file.type || 'application/octet-stream', 'if-match': `"${head.revision}"`,
      'x-spark-generation': head.generation, 'x-spark-client': clientId, 'x-spark-operation': entry.operationId }, body: entry.file };
  }
  return { headers, body: JSON.stringify({ ...metadata, ...entry.payload }) };
}

export function useEvent(freshEvent, readOnly = false, displayFieldId = null, display = null) {
  const [data, setData] = useState(null);
  const [generation, setGeneration] = useState(null);
  const [online, setOnline] = useState(false);
  const [streamHealthy, setStreamHealthy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const confirmed = useRef({ generation: null, revision: 0, state: null });
  const draft = useRef(null);
  const savedConnection = useRef(false);
  const lastStreamMessage = useRef(null);
  const queue = useRef([]);
  const active = useRef(null);
  const unsure = useRef(null);
  const checkingReceipt = useRef(false);
  const awaitingTimer = useRef(false);
  const mounted = useRef(true);

  const reachability = useCallback(value => {
    savedConnection.current = value;
    if (mounted.current) setOnline(value);
  }, []);

  const showConfirmed = useCallback(() => {
    draft.current = confirmed.current.state;
    if (mounted.current) setData(draft.current ?? (readOnly ? freshEvent() : null));
  }, [freshEvent, readOnly]);

  const accept = useCallback((snapshot, requestedGeneration) => {
    if (!mounted.current) return;
    const update = snapshotUpdate(confirmed.current, snapshot, requestedGeneration);
    if (update === 'ignore') return;
    const currentEntry = active.current;
    const own = snapshot.clientId === clientId;
    confirmed.current = snapshot;
    setGeneration(snapshot.generation);
    if (update === 'replace') {
      const dropped = discardQueue(queue.current, replacedEvent);
      if (currentEntry && !(own && currentEntry.activatesEvent) && !unsure.current) {
        currentEntry.cancelled = true;
        currentEntry.controller.abort();
        dropped.unshift(currentEntry.label);
      }
      // A database upload can itself change the generation before its HTTP response arrives.
      if (!own) setNotice(withQueuedChanges(replacedEvent, dropped));
      showConfirmed();
    } else if (!own && (currentEntry || queue.current.length)) {
      const conflict = 'The event changed on another screen. Review the latest confirmed state.';
      const dropped = discardQueue(queue.current, conflict);
      if (currentEntry) currentEntry.dropped.push(...dropped);
      if (!currentEntry?.reportsErrorInline || dropped.length) setNotice(withQueuedChanges(conflict, dropped));
      showConfirmed();
    } else if (!currentEntry && !queue.current.length) {
      showConfirmed();
    }
  }, [showConfirmed]);

  const reconcile = useCallback(async () => {
    const entry = unsure.current;
    if (!entry || checkingReceipt.current) return;
    checkingReceipt.current = true;
    const requestedGeneration = confirmed.current.generation;
    try {
      const response = await fetch('/api/events/reconcile', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(fetchTimeoutMs),
        body: JSON.stringify({ generation: entry.generation, operationId: entry.operationId }),
      });
      if (!response.ok) throw new Error('Could not check the change.');
      const snapshot = await response.json();
      const { status } = snapshot.operation || {};
      if (!['committed', 'cancelled', 'obsolete'].includes(status)) throw new Error('Missing event operation receipt.');
      accept(snapshot, requestedGeneration);
      reachability(true);
      showConfirmed();
      const messages = {
        committed: `The server saved “${entry.label}”. The current event state is shown.`,
        cancelled: `“${entry.label}” did not take effect. Review the current event before retrying.`,
        obsolete: replacedEvent
      };
      const error = withQueuedChanges(messages[status], entry.dropped);
      if (mounted.current) setNotice(error);
      entry.confirm?.({ ok: status === 'committed', error: status === 'committed' ? undefined : error });
      unsure.current = null;
    } catch {
      if (mounted.current) setNotice(withQueuedChanges(`Checking whether the server saved “${entry.label}”. Changes are paused until it can be confirmed.`, entry.dropped));
    } finally {
      checkingReceipt.current = false;
      if (mounted.current) setSaving(Boolean(active.current || unsure.current));
    }
  }, [accept, reachability, showConfirmed]);

  const flush = useCallback(async () => {
    if (active.current || unsure.current) return;
    setSaving(true);
    while (queue.current.length && mounted.current) {
      const entry = queue.current.shift();
      const head = confirmed.current;
      entry.generation = head.generation;
      entry.dropped = [];
      entry.controller = new AbortController();
      active.current = entry;
      try {
        const response = await fetch(entry.route, { method: 'POST', ...requestFor(entry, head),
          signal: AbortSignal.any([entry.controller.signal, AbortSignal.timeout(writeTimeoutMs)]) });
        if (response.status >= 500) throw new Error('Server could not acknowledge the change.');
        const snapshot = await response.json();
        if (entry.cancelled) {
          entry.confirm?.({ ok: false, error: replacedEvent });
          break;
        }
        if (response.ok && typeof snapshot?.generation !== 'string') throw new Error('Missing event write acknowledgment.');
        accept(snapshot, head.generation);
        if (entry.cancelled) {
          entry.confirm?.({ ok: false, error: replacedEvent });
          break;
        }
        reachability(true);
        const error = response.ok ? undefined : snapshot.error || 'Could not save this change. Please retry.';
        if (error) {
          const dropped = [...entry.dropped, ...discardQueue(queue.current, error)];
          if (!entry.reportsErrorInline || dropped.length) setNotice(withQueuedChanges(error, dropped));
        } else if (entry.activatesEvent) setNotice('Event database restored.');
        entry.confirm?.({ ok: response.ok, error });
      } catch {
        if (entry.cancelled) entry.confirm?.({ ok: false, error: replacedEvent });
        else {
          entry.dropped.push(...discardQueue(queue.current, 'Review the current event before retrying this change.'));
          unsure.current = entry;
          showConfirmed();
          void reconcile();
        }
        break;
      } finally {
        active.current = null;
      }
    }
    awaitingTimer.current = false;
    showConfirmed();
    if (mounted.current) setSaving(Boolean(unsure.current));
  }, [accept, reachability, reconcile, showConfirmed]);

  const canSave = useCallback(() => {
    if (unsure.current) return 'The last change is being checked. Wait for the current event state.';
    if (active.current?.exclusive || queue.current.some(entry => entry.exclusive)) return 'Wait for the current change to finish.';
    if (!savedConnection.current || !confirmed.current.state) return 'Connect to the event server before making changes.';
    return '';
  }, []);

  const enqueue = useCallback(entry => {
    queue.current.push({ route: '/api/events', operationId: uniqueId(), ...entry });
    setNotice('');
    void flush();
  }, [flush]);

  const save = useCallback((updater, confirm) => {
    if (readOnly) return false;
    const blocker = canSave();
    if (blocker) { setNotice(blocker); return false; }
    const next = typeof updater === 'function' ? updater(draft.current) : updater;
    if (next === draft.current) return false;
    const error = transitionError(draft.current, next);
    if (error) { setNotice(error); return false; }
    awaitingTimer.current ||= startsTimer(draft.current, next);
    const label = describeChange(draft.current, next);
    draft.current = next;
    if (!confirm && !awaitingTimer.current) setData(next);
    enqueue({ payload: { state: next }, label, confirm: confirm ? result => confirm(result.ok) : undefined });
    return true;
  }, [canSave, enqueue, readOnly]);

  const saveConfirmed = useCallback(updater => new Promise(resolve => {
    if (!save(updater, resolve)) resolve(false);
  }), [save]);

  const saveExclusive = useCallback(entry => new Promise(resolve => {
    const error = canSave();
    if (error || active.current || queue.current.length) {
      resolve({ ok: false, error: error || 'Wait for the current change to finish.' });
      return;
    }
    enqueue({ ...entry, exclusive: true, confirm: resolve });
  }), [canSave, enqueue]);

  const saveMatchEdit = (matchId, originals, changes) => readOnly
    ? Promise.resolve({ ok: false, error: 'Scorekeeper access required.' })
    : saveExclusive({ payload: { editMatch: { matchId, originals, changes } }, reportsErrorInline: true,
      label: `Edit ${originals.name || confirmed.current.state?.matches.find(match => match.id === matchId)?.name || 'match'}` });
  const saveReadiness = (matchId, ready) => saveExclusive({ route: '/api/announcer-ready', payload: { matchId, ready }, label: ready ? 'Announcer Ready' : 'Announcer Not Ready' });
  const saveEventFile = (kind, file) => readOnly
    ? Promise.resolve({ ok: false, error: 'Scorekeeper access required.' })
    : saveExclusive({ route: `/api/event-files/${kind}`, file, activatesEvent: kind === 'database', label: kind === 'database' ? 'Restore event database' : 'Apply event config' });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.controller.abort();
      discardQueue(queue.current, 'This window closed before the change was sent.');
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let refreshing = false;
    let initializedGeneration;
    let streamGeneration;
    const query = new URLSearchParams();
    if (display) query.set('display', display);
    const refresh = async () => {
      if (disposed || refreshing) return;
      refreshing = true;
      const requestedGeneration = confirmed.current.generation;
      try {
        const response = await fetch(`/api/state?${query}`, { cache: 'no-store', signal: AbortSignal.timeout(fetchTimeoutMs) });
        if (!response.ok) throw new Error('Could not load event');
        const snapshot = await response.json();
        if (disposed) return;
        accept(snapshot, requestedGeneration);
        reachability(true);
        if (!confirmed.current.state && !readOnly && !active.current && !unsure.current &&
            confirmed.current.generation && initializedGeneration !== confirmed.current.generation) {
          initializedGeneration = confirmed.current.generation;
          enqueue({ payload: { state: legacyOrNew() }, label: 'Initialize event', exclusive: true });
        }
      } catch {
        if (disposed) return;
        if (!streamIsHealthy(lastStreamMessage.current, performance.now())) reachability(false);
        if (!confirmed.current.state) setNotice('Cannot reach the event database. Check that the server is running.');
      } finally { refreshing = false; }
    };

    lastStreamMessage.current = null;
    setStreamHealthy(false);
    const streamQuery = new URLSearchParams(query);
    if (displayFieldId) streamQuery.set('field', displayFieldId);
    const source = new EventSource(`/api/events?${streamQuery}`);
    const observedStream = () => {
      lastStreamMessage.current = performance.now();
      setStreamHealthy(true);
      reachability(true);
    };
    source.onopen = () => {
      streamGeneration = confirmed.current.generation;
      void refresh();
    };
    source.onmessage = message => {
      try {
        const snapshot = JSON.parse(message.data);
        accept(snapshot, streamGeneration);
        if (snapshot?.generation === confirmed.current.generation) {
          streamGeneration = snapshot.generation;
          observedStream();
        }
      } catch { /* ignore malformed updates */ }
    };
    source.addEventListener('heartbeat', message => {
      try {
        const head = JSON.parse(message.data);
        if (typeof head.generation !== 'string' || !Number.isSafeInteger(head.revision)) return;
        if (head.generation === confirmed.current.generation) observedStream();
        else {
          lastStreamMessage.current = null;
          setStreamHealthy(false);
        }
        if (head.generation !== confirmed.current.generation || head.revision > confirmed.current.revision) void refresh();
      } catch { /* ignore malformed heartbeats */ }
    });
    source.onerror = () => {
      lastStreamMessage.current = null;
      setStreamHealthy(false);
      void refresh();
    };
    const poll = setInterval(() => {
      if (unsure.current) void reconcile();
      if (!streamIsHealthy(lastStreamMessage.current, performance.now())) {
        setStreamHealthy(false);
        void refresh();
      }
    }, snapshotPollIntervalMs);
    const onVisibility = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', onVisibility);
    void refresh();
    return () => {
      disposed = true;
      clearInterval(poll);
      source.close();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [accept, display, displayFieldId, enqueue, reachability, readOnly, reconcile]);

  return { data, generation, revision: confirmed.current.revision, save, saveConfirmed, saveMatchEdit, saveReadiness, saveEventFile,
    online, streamHealthy, saving, notice, dismissNotice: () => setNotice('') };
}
