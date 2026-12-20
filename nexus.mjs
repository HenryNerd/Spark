const maxBytes = 1_000_000;
const pollMs = 10_000;
const staleMs = 30_000;

function validateUrl(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (typeof value !== 'string' || url?.origin !== 'https://fll.nexus'
    || url.username || url.password || url.search || url.hash
    || !/^\/region\/[\w-]+\/event\/[\w-]+\/leaderboard\/?$/i.test(url.pathname)) {
    throw new Error('Enter a public Nexus leaderboard URL on https://fll.nexus.');
  }
  return url.href;
}

function parseRows(rows) {
  for (const [index, row] of rows.entries()) {
    const teamColumn = row.findIndex(cell => /^team(?:\s*#|\s+number)?$/i.test(cell));
    if (teamColumn < 0) continue;
    const rounds = row.flatMap((cell, column) => {
      const round = Number(/^round\s+(\d+)$/i.exec(cell)?.[1]);
      return Number.isSafeInteger(round) && round > 0 ? [{ column, round }] : [];
    });
    if (!rounds.length) continue;
    const scores = [];
    const seen = new Set();
    for (const entry of rows.slice(index + 1)) {
      const team = /^#?\s*(\d+)(?:\s|$)/.exec(entry[teamColumn] ?? '')?.[1];
      if (!team) continue;
      for (const { column, round } of rounds) {
        const cell = entry[column] ?? '';
        const score = Number(cell);
        const key = `${team}:${round}`;
        if (!cell || /^[-–—]$/.test(cell)) continue;
        if (!/^-?\d+$/.test(cell) || !Number.isSafeInteger(score) || seen.has(key)) {
          throw new Error('Check for invalid or duplicate scores for team ' + team + ', round ' + round + '.');
        }
        seen.add(key);
        scores.push({ team, round, score });
      }
    }
    return scores;
  }
  return null;
}

export function parseNexusTable(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) {
    throw new Error('The Nexus leaderboard is too large or invalid.');
  }
  const pasted = parseRows(text.split(/\r?\n/).map(row => row.split('\t').map(cell => cell.trim())));
  if (pasted?.length) return pasted;
  if (pasted) throw new Error('No published scores found. Check team numbers and round columns.');
  throw new Error('No Nexus leaderboard table with Team and Round columns was found.');
}

function upstreamUrl(url) {
  const [, , region, , event] = new URL(url).pathname.split('/');
  return `https://nexus-fll-prod-default-rtdb.firebaseio.com/regions/${region}/events/${event}/teams.json`;
}

function parseTeams(text) {
  let teams;
  try { teams = JSON.parse(text); }
  catch { throw new Error('Nexus returned invalid leaderboard data.'); }
  if (teams === null) throw new Error('Nexus did not find teams for this event.');
  if (typeof teams !== 'object' || Array.isArray(teams) || !Object.keys(teams).length) {
    throw new Error('Nexus returned invalid leaderboard data.');
  }
  const scores = [];
  for (const [team, record] of Object.entries(teams)) {
    if (!/^\d+$/.test(team) || !record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('Nexus returned invalid leaderboard data.');
    }
    if (record.scores == null) continue;
    if (typeof record.scores !== 'object') throw new Error('Nexus returned invalid leaderboard scores.');
    for (const [key, score] of Object.entries(record.scores)) {
      const round = Number(key);
      if (key === '0' && score === null) continue;
      if (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(round) || (score !== null && !Number.isSafeInteger(score))) {
        throw new Error('Nexus returned invalid leaderboard scores.');
      }
      if (score !== null) scores.push({ team, round, score });
    }
  }
  return scores;
}

async function readLeaderboard(response, signal) {
  if (!response.ok) throw new Error(`Nexus returned HTTP ${response.status}.`);
  if (!response.body) throw new Error('Nexus returned an empty response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return parseTeams(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        cancel();
        throw new Error('The Nexus leaderboard is too large.');
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

export function createNexus({ db, fetchImpl = fetch, enabled = true }) {
  db.db.exec(`CREATE TABLE IF NOT EXISTS nexus_cache (
    generation TEXT PRIMARY KEY,
    url TEXT,
    updated_at INTEGER,
    scores TEXT NOT NULL CHECK (json_valid(scores))
  ) STRICT`);
  const select = db.db.prepare('SELECT url, updated_at, scores FROM nexus_cache WHERE generation = ?');
  const save = db.db.prepare(`INSERT INTO nexus_cache VALUES (?, ?, ?, ?)
    ON CONFLICT(generation) DO UPDATE SET url = excluded.url, updated_at = excluded.updated_at, scores = excluded.scores`);
  const remove = db.db.prepare('DELETE FROM nexus_cache WHERE generation = ?');
  let generation = db.head().generation;
  let row = select.get(generation);
  let error = null;
  let failures = 0;
  let verified = false;
  let pending;
  let timer;
  let closed = false;

  function stop() {
    clearTimeout(timer);
    pending?.controller.abort();
    pending = undefined;
  }

  function readGeneration() {
    const current = db.head().generation;
    if (current === generation) return;
    stop();
    remove.run(generation);
    generation = current;
    row = select.get(generation);
    error = null;
    failures = 0;
    verified = false;
  }

  function setCache(url, updatedAt, scores) {
    const json = JSON.stringify(scores);
    save.run(generation, url, updatedAt, json);
    row = { url, updated_at: updatedAt, scores: json };
  }

  function snapshot() {
    return {
      url: row?.url ?? null, updatedAt: row?.updated_at ?? null, error,
      stale: Boolean(row?.url && (!enabled || !verified || error || Date.now() - row.updated_at > staleMs)),
      scores: row ? JSON.parse(row.scores) : []
    };
  }

  function status() {
    if (!closed) readGeneration();
    return snapshot();
  }

  function backoff() {
    return pollMs * 2 ** Math.min(failures, 3);
  }

  function fail(message) {
    error = message;
    failures += 1;
  }

  function reportUnexpected(cause) {
    console.error('Nexus refresh failed:', cause);
    fail('Could not update the cached Nexus scores.');
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (!closed && enabled && row?.url) {
      timer = setTimeout(() => {
        void Promise.resolve().then(refresh).catch(cause => {
          reportUnexpected(cause);
          schedule(backoff());
        });
      }, delay);
      timer.unref();
    }
  }

  function refresh() {
    if (closed) return Promise.resolve(snapshot());
    readGeneration();
    if (!enabled || !row?.url) return Promise.resolve(snapshot());
    if (pending) return pending.promise;
    clearTimeout(timer);
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(5_000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const request = { controller };
    const url = row.url;
    pending = request;
    request.promise = Promise.resolve().then(async () => {
      if (pending !== request) return snapshot();
      let abort;
      const aborted = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      });
      const fetchScores = async () => {
        signal.throwIfAborted();
        const response = await fetchImpl(upstreamUrl(url), { redirect: 'error', signal });
        signal.throwIfAborted();
        return readLeaderboard(response, signal);
      };
      try {
        let scores;
        let upstreamError;
        try {
          scores = await Promise.race([fetchScores(), aborted]);
        } catch (cause) {
          upstreamError = timeout.aborted ? 'The Nexus request timed out.' :
            cause instanceof TypeError ? 'Could not reach the public Nexus leaderboard.' :
              cause?.message || 'Could not refresh the public Nexus leaderboard.';
        }
        if (pending !== request) return snapshot();
        readGeneration();
        if (pending !== request) return snapshot();
        if (upstreamError) {
          fail(upstreamError);
        } else if (lostScores(scores)) {
          fail('Nexus omitted previously published scores. Spark kept the last complete leaderboard.');
        } else {
          setCache(url, Date.now(), scores);
          verified = true;
          error = null;
          failures = 0;
        }
      } catch (cause) {
        if (pending === request) reportUnexpected(cause);
      } finally {
        signal.removeEventListener('abort', abort);
        if (pending === request) {
          pending = undefined;
          schedule(backoff());
        }
      }
      return snapshot();
    });
    return request.promise;
  }

  function lostScores(scores) {
    const key = ({ team, round }) => `${team}:${round}`;
    const received = new Set(scores.map(key));
    return JSON.parse(row.scores).some(score => !received.has(key(score)));
  }

  function connect(value) {
    const url = validateUrl(value);
    readGeneration();
    if (row?.url !== url) {
      stop();
      setCache(url, null, []);
      error = null;
      failures = 0;
      verified = false;
    }
    return refresh();
  }

  function disconnect() {
    readGeneration();
    stop();
    remove.run(generation);
    row = undefined;
    error = null;
    failures = 0;
    return snapshot();
  }

  function importTable(text) {
    const scores = parseNexusTable(text);
    readGeneration();
    stop();
    setCache(null, Date.now(), scores);
    error = null;
    failures = 0;
    return snapshot();
  }

  function close() {
    closed = true;
    stop();
  }

  function setEnabled(value) {
    if (closed) return snapshot();
    readGeneration();
    if (enabled !== value) {
      enabled = value;
      verified = false;
      stop();
      if (enabled) {
        failures = 0;
        schedule(0);
      }
    }
    return snapshot();
  }

  schedule(0);
  return { status, connect, refresh, disconnect, importTable, setEnabled, close };
}
