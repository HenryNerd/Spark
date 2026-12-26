import { randomBytes, randomUUID } from 'node:crypto';
import { StateError } from './database.mjs';
import { cloudPlanFor, eventFromCloudPlan } from './src/cloud-state.mjs';
import { tbdTeam } from './src/schedule-state.mjs';
import { matchDuration } from './src/timing-state.mjs';

export const sparkCloudPath = '/api/cloud';
const setupActor = 'spark-cloud-setup';
const pollMs = 5_000;
const retryMaxMs = 60_000;
const networkTimeoutMs = 8_000;
const responseLimit = 3 * 1024 * 1024;
const queueStages = new Set(['soon', 'queuing', 'on-deck', 'on-field', 'complete']);
const queueTasks = new Set(['waiting', 'on-the-way', 'not-found']);
const closedMatch = match => ['done', 'cancelled'].includes(match.status);
const queuableMatch = match => match && ['Robot Round', 'Practice'].includes(match.type);
const matchLineup = match => [match.type, match.fieldId ?? null, match.teamA ?? null, match.teamB ?? null];

function cloudOrigin(value) {
  if (typeof value !== 'string' || value.length > 512) throw new StateError('Enter a Spark Cloud server URL.');
  let url;
  try { url = new URL(value); }
  catch { throw new StateError('Enter a valid Spark Cloud server URL.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new StateError('Enter the HTTPS origin of your Spark Cloud server.');
  }
  return url.origin;
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    request.resume();
    throw new StateError('Send a JSON request.', 415);
  }
  let bytes = 0;
  const parts = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 4096) {
      request.resume();
      throw new StateError('Spark Cloud request is too large.', 413);
    }
    parts.push(chunk);
  }
  let result;
  try { result = JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new StateError('Send a valid JSON request.'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new StateError('Send a JSON object.');
  return result;
}

async function cloudRequest(origin, action, payload, credential, signal) {
  let response;
  try {
    response = await fetch(new URL('/api/bridge/' + action, origin), {
      method: 'POST', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(networkTimeoutMs)]),
      headers: { 'content-type': 'application/json', ...(credential ? { authorization: 'Bearer ' + credential } : {}) },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      if (action === 'queue' && [400, 409, 422].includes(response.status)) {
        const details = await cloudJson(response, 4096).catch(() => null);
        throw new StateError(typeof details?.error === 'string' && details.error
          ? details.error.slice(0, 300) : 'Spark Cloud could not save this queue update. Check the schedule and try again.', response.status);
      }
      await response.body?.cancel();
      if (action === 'queue' && response.status === 404) throw new StateError('Update Spark Cloud to use live queuing.', 409);
      if ([400, 401, 403, 404].includes(response.status) && action === 'claim') {
        throw new StateError('Spark Cloud rejected this setup code. Check the server URL and code.', 400);
      }
      if (response.status === 409 && action === 'claim') {
        throw new StateError('The cloud event could not be claimed. Ask the organizer to check setup and issue a new code.', 409);
      }
      if (response.status === 400 || response.status === 413 || response.status === 422) {
        throw new StateError('Spark Cloud rejected this event update. Check the event data and cloud server version.', 409);
      }
      if ([401, 403, 404, 409].includes(response.status)) {
        throw new StateError('Spark Cloud no longer accepts this event connection. Contact the cloud organizer.', 409);
      }
      throw new StateError('Spark Cloud is unavailable. Try again when it is reachable.', 502);
    }
    return await cloudJson(response, responseLimit);
  } catch (error) {
    if (error instanceof StateError) throw error;
    throw new StateError('Could not reach Spark Cloud. Check the connection and try again.', 502);
  }
}

async function cloudJson(response, limit) {
  let size = 0;
  const parts = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new StateError('Spark Cloud returned too much event data.', 502);
    parts.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!body || typeof body !== 'object') throw new StateError('Spark Cloud returned an invalid response.', 502);
  return body;
}

function setupEligible(state) {
  return !state || ['pending', 'deferred'].includes(state.setup?.status)
    && ['fields', 'teams', 'matches', 'awards', 'sponsors', 'breaks'].every(key => !state[key]?.length);
}

function liveFieldsForState(state, plan) {
  const matches = new Set(plan.matches.map(match => match.id));
  return state.fields.map(field => {
    let deadlineAt = null;
    if (field.status === 'countdown') deadlineAt = field.countdownUntil;
    if (field.status === 'running' && Number.isFinite(field.startAt)) {
      deadlineAt = field.startAt + matchDuration(field, state.event) * 1000;
    }
    return {
      fieldId: field.id,
      matchId: matches.has(field.currentMatch) ? field.currentMatch : null,
      status: field.status,
      deadlineAt: Number.isSafeInteger(deadlineAt) && deadlineAt > 0 ? deadlineAt : null,
    };
  });
}

const emptyQueue = () => ({ checkIns: [], queueStages: [], queueTasks: [] });

function queueForState(queue, state) {
  if (!state) return emptyQueue();
  const matches = new Map(state.matches.filter(queuableMatch).map(match => [match.id, match]));
  const roster = new Set(state.teams.map(team => team.number));
  const matchFor = item => {
    const match = matches.get(item?.matchId);
    const lineup = match && queue.lineups.get(match.id);
    return lineup && matchLineup(match).every((value, index) => lineup[index] === value) ? match : null;
  };
  const sidePresent = item => {
    const match = matchFor(item);
    return match && !closedMatch(match) && item.teamNumber !== tbdTeam && roster.has(item.teamNumber)
      && [match.teamA, match.teamB].includes(item.teamNumber);
  };
  return {
    checkIns: queue.checkIns.filter(item => sidePresent(item) && typeof item.present === 'boolean'
      && Number.isSafeInteger(item.updatedAt) && item.updatedAt > 0)
      .map(({ matchId, teamNumber, present, updatedAt }) => ({ matchId, teamNumber, present, updatedAt })),
    queueStages: queue.queueStages.filter(item => matchFor(item) && queueStages.has(item.stage))
      .map(({ matchId, stage }) => ({ matchId, stage })),
    queueTasks: queue.queueTasks.filter(item => sidePresent(item) && queueTasks.has(item.status))
      .map(({ matchId, teamNumber, status }) => ({ matchId, teamNumber, status })),
  };
}

export function createSparkCloud(database, broadcast) {
  const { db } = database;
  // Keep credentials and the handoff journal beside event data. Never include them in snapshots or file exports.
  db.exec(`CREATE TABLE IF NOT EXISTS spark_cloud_binding (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    origin TEXT NOT NULL,
    credential TEXT NOT NULL,
    generation TEXT NOT NULL,
    setup_operation TEXT NOT NULL,
    event_id TEXT,
    activated INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
  const getBinding = db.prepare('SELECT * FROM spark_cloud_binding WHERE id = 1');
  const storeClaim = db.prepare('INSERT INTO spark_cloud_binding(id, origin, credential, generation, setup_operation) VALUES (1, ?, ?, ?, ?)');
  const storeEvent = db.prepare('UPDATE spark_cloud_binding SET event_id = ? WHERE setup_operation = ?');
  const activate = db.prepare('UPDATE spark_cloud_binding SET activated = 1 WHERE setup_operation = ?');
  const clearBinding = db.prepare('DELETE FROM spark_cloud_binding WHERE id = 1');
  const receipt = db.prepare('SELECT revision FROM event_operations WHERE actor = ? AND generation = ? AND operation_id = ?');
  const hasSetup = binding => binding?.event_id && receipt.get(setupActor, binding.generation, binding.setup_operation)?.revision != null;
  let binding = getBinding.get() ?? null;
  let phase = binding ? 'connecting' : 'unconfigured';
  let note = null;
  let syncedAt = null;
  let sentRevision = null;
  let queue = emptyQueue();
  let queueSupported = false;
  let sentLiveFields = [];
  let sentLineups = new Map();
  let timer = null;
  let controller = null;
  let pendingSync = null;
  let queueWrite = null;
  let stopped = false;
  let failureCount = 0;

  function status() {
    const { generation } = database.head();
    const matched = binding?.generation === generation;
    const downloaded = Boolean(matched && hasSetup(binding));
    const showQueue = matched && (queue.checkIns.length || queue.queueStages.length || queue.queueTasks.length);
    const state = showQueue || (!downloaded && (!binding || matched)) ? database.read().state : null;
    const canSetup = !downloaded && (!binding || matched) && setupEligible(state);
    return {
      configured: downloaded,
      canSetup,
      canDisconnect: Boolean(binding) && !downloaded,
      status: binding && !matched ? 'needs-attention' : phase,
      cloudUrl: binding?.origin ?? null,
      eventUrl: downloaded ? new URL('/event/' + encodeURIComponent(binding.event_id), binding.origin).href : null,
      syncedAt: matched ? syncedAt : null,
      error: binding && !matched ? 'This event database was replaced. Its previous Spark Cloud connection is paused.' : note,
      queueSupported: matched && queueSupported,
      ...(showQueue ? queueForState(queue, state) : emptyQueue()),
    };
  }

  function schedule(delay) {
    if (stopped || timer || controller || queueWrite) return;
    timer = setTimeout(() => {
      timer = null;
      if (queueWrite) return;
      pendingSync = synchronize().finally(() => { pendingSync = null; });
    }, delay);
    timer.unref();
  }

  async function synchronize() {
    if (!hasSetup(binding) || stopped || controller) return;
    const current = database.head();
    if (current.generation !== binding.generation || !current.revision) {
      phase = 'needs-attention';
      queue = emptyQueue();
      return;
    }
    const connection = binding;
    const request = new AbortController();
    controller = request;
    const action = connection.activated ? 'sync' : 'activate';
    try {
      const publish = action === 'activate' || sentRevision !== current.revision;
      const state = publish ? database.read().state : null;
      const plan = state && cloudPlanFor(state);
      const liveFields = plan ? liveFieldsForState(state, plan) : sentLiveFields;
      const response = await cloudRequest(connection.origin, action, {
        eventId: connection.event_id,
        generation: current.generation,
        revision: current.revision,
        liveFields,
        ...(plan ? { plan } : {}),
      }, connection.credential, request.signal);
      if (stopped || controller !== request || binding !== connection) return;
      if (response.eventId !== connection.event_id || response.revision !== current.revision || !Array.isArray(response.queue)) {
        throw new StateError('Spark Cloud returned an unexpected sync response.', 502);
      }
      if (action === 'activate') {
        activate.run(connection.setup_operation);
        binding = getBinding.get();
      }
      sentRevision = current.revision;
      sentLiveFields = liveFields;
      if (plan) sentLineups = new Map(plan.matches.map(match => [match.id, matchLineup(match)]));
      syncedAt = Date.now();
      acceptQueue(response);
      phase = 'online';
      note = null;
      failureCount = 0;
    } catch (error) {
      if (stopped || controller !== request || binding !== connection) return;
      phase = error.status === 409 ? 'needs-attention' : 'offline';
      note = error instanceof StateError ? error.message : 'Could not prepare this event for Spark Cloud.';
      failureCount++;
    } finally {
      if (controller === request) {
        controller = null;
        schedule(Math.min(pollMs * 2 ** Math.min(failureCount, 5), retryMaxMs));
      }
    }
  }

  function acceptQueue(response) {
    queueSupported = Array.isArray(response.queueStages) && Array.isArray(response.queueTasks);
    queue = {
      checkIns: response.queue,
      queueStages: queueSupported ? response.queueStages : [],
      queueTasks: queueSupported ? response.queueTasks : [],
      lineups: sentLineups,
    };
  }

  async function updateQueue(req, res, readUser) {
    const payload = await readJson(req);
    if (readUser()?.role !== 'Scorekeeper') throw new StateError('Scorekeeper access required.', 403);
    if (queueWrite) throw new StateError('A queue update is already in progress. Try again when it finishes.', 409);
    const request = new AbortController();
    queueWrite = request;
    const abort = () => request.abort();
    res.once('close', abort);
    try {
      // A poll that started before this write may still return older queue data.
      // Await it and prevent another poll until the write settles.
      await pendingSync;
      if (stopped || res.destroyed) return;
      if (readUser()?.role !== 'Scorekeeper') throw new StateError('Scorekeeper access required.', 403);
      const connection = binding;
      const { generation, state } = database.read();
      if (!connection?.activated || connection.generation !== generation || phase !== 'online') {
        throw new StateError('Connect to Spark Cloud before updating the queue.', 409);
      }
      if (!queueSupported) throw new StateError('Update Spark Cloud to use live queuing.', 409);
      const { kind, matchId, stage, ifStage, teamNumber, status: taskStatus, present } = payload;
      const match = typeof matchId === 'string' && state?.matches.find(item => item.id === matchId);
      const field = queuableMatch(match) && state.fields.find(item => item.id === match.fieldId);
      if (!field) {
        throw new StateError('Choose a scheduled match with an assigned field.');
      }
      let update;
      if (kind === 'stage' && queueStages.has(stage)) {
        if (ifStage !== undefined && !queueStages.has(ifStage)) throw new StateError('Choose a valid queue stage.');
        if (stage === 'on-field') {
          if ([match.teamA, match.teamB].includes(tbdTeam)) throw new StateError('Assign teams to the TBD slots before sending this match to the field.', 409);
          if (['countdown', 'running'].includes(field.status) && field.currentMatch !== match.id) {
            throw new StateError('Wait until the current match finishes on this field.', 409);
          }
        }
        update = { stage, ...(ifStage !== undefined ? { ifStage } : {}) };
      }
      if (kind === 'task' || kind === 'presence') {
        if (closedMatch(match) || teamNumber === tbdTeam || ![match.teamA, match.teamB].includes(teamNumber)
          || !state.teams.some(team => team.number === teamNumber)) {
          throw new StateError('Choose an assigned team in an unfinished match.');
        }
        if (kind === 'task' && queueTasks.has(taskStatus)) update = { teamNumber, status: taskStatus };
        if (kind === 'presence' && typeof present === 'boolean') update = { teamNumber, present };
      }
      if (!update) throw new StateError('Choose a valid queue update.');
      const [type, fieldId, teamA, teamB] = matchLineup(match);
      const response = await cloudRequest(connection.origin, 'queue', {
        eventId: connection.event_id, generation, kind, matchId, ...update,
        expectedMatch: { type, fieldId, teamA, teamB },
      }, connection.credential, request.signal);
      if (stopped || res.destroyed) return;
      if (binding !== connection || database.head().generation !== generation) {
        throw new StateError('The event changed. Check the queue before updating it again.', 409);
      }
      if (response.eventId !== connection.event_id || response.revision !== sentRevision || !Array.isArray(response.queue)
        || !Array.isArray(response.queueStages) || !Array.isArray(response.queueTasks)) {
        throw new StateError('Spark Cloud returned an unexpected queue response. Refresh before updating it again.', 502);
      }
      acceptQueue(response);
      return status();
    } finally {
      res.off('close', abort);
      if (queueWrite === request) queueWrite = null;
      if (hasSetup(binding)) schedule(pollMs);
    }
  }

  if (hasSetup(binding)) schedule(0);
  else if (binding) {
    phase = 'needs-attention';
    note = 'Cloud setup was interrupted. Re-enter the setup code to finish.';
  }

  async function setup(req, readUser) {
    const { cloudUrl, setupCode } = await readJson(req);
    const user = readUser();
    if (user?.role !== 'Scorekeeper') throw new StateError('Scorekeeper access required.', 403);
    const origin = cloudOrigin(cloudUrl);
    const code = typeof setupCode === 'string' ? setupCode.trim() : '';
    if (!code || code.length > 256) throw new StateError('Enter the setup code from Spark Cloud.');
    const previous = database.read();
    const revision = req.headers['if-match'];
    if (!/^"\d+"$/.test(revision || '') || !req.headers['x-spark-generation']) {
      throw new StateError('Refresh Spark before using a setup code.', 428);
    }
    if (previous.revision !== Number(revision.slice(1, -1)) || previous.generation !== req.headers['x-spark-generation']) {
      throw new StateError('The event changed on another screen. Review it before starting cloud setup.', 409);
    }
    if (hasSetup(binding)) throw new StateError('An event has already been downloaded from Spark Cloud.', 409);
    if (controller) throw new StateError('Cloud setup is already in progress.', 409);
    if (!setupEligible(previous.state)) throw new StateError('Open a new, empty Spark event to download this setup.', 409);
    if (binding && (binding.origin !== origin || binding.generation !== previous.generation)) {
      throw new StateError('Disconnect the previous setup attempt before using another server or event.', 409);
    }
    if (!binding) {
      storeClaim.run(origin, randomBytes(32).toString('base64url'), previous.generation, randomUUID());
      binding = getBinding.get();
    }
    const attempt = binding;
    const request = new AbortController();
    controller = request;
    phase = 'connecting';
    note = null;
    try {
      const claim = await cloudRequest(origin, 'claim', { code, credential: attempt.credential, supportsMatchSlots: true }, null, request.signal);
      const currentUser = readUser();
      if (stopped || binding !== attempt || currentUser?.role !== 'Scorekeeper' || currentUser.id !== user.id) {
        throw new StateError('Cloud setup was cancelled. Sign in again and retry.', 403);
      }
      if (typeof claim.eventId !== 'string' || !claim.eventId || claim.eventId.length > 128) {
        throw new StateError('Spark Cloud did not identify the downloaded event.', 502);
      }
      let state;
      try { state = eventFromCloudPlan(claim.plan); }
      catch { throw new StateError('Spark Cloud returned an invalid event plan. Ask the organizer to review the setup.', 502); }
      storeEvent.run(claim.eventId, attempt.setup_operation);
      binding = getBinding.get();
      const snapshot = database.write({
        state, clientId: setupActor, baseRevision: previous.revision, generation: previous.generation, operationId: attempt.setup_operation,
      }, { operationActor: setupActor });
      broadcast(snapshot);
      return snapshot;
    } catch (error) {
      if (!stopped && controller === request) {
        phase = 'needs-attention';
        note = error instanceof StateError ? error.message : 'Could not download the event setup.';
      }
      throw error;
    } finally {
      if (controller === request) {
        controller = null;
        if (hasSetup(binding)) schedule(0);
      }
    }
  }

  function detach() {
    clearTimeout(timer);
    timer = null;
    controller?.abort();
    queueWrite?.abort();
    controller = null;
    binding = null;
    clearBinding.run();
    phase = 'unconfigured';
    note = null;
    syncedAt = null;
    sentRevision = null;
    queue = emptyQueue();
    queueSupported = false;
    sentLiveFields = [];
    sentLineups = new Map();
    failureCount = 0;
  }

  return {
    async handle(req, res, pathname, readUser) {
      const reply = (statusCode, payload) => {
        if (res.destroyed) return;
        res.writeHead(statusCode, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(payload));
      };
      if (readUser()?.role !== 'Scorekeeper') { req.resume(); return reply(403, { error: 'Scorekeeper access required.' }); }
      try {
        if (pathname === '/status' && req.method === 'GET') return reply(200, status());
        if (pathname === '/queue' && req.method === 'POST') {
          const updated = await updateQueue(req, res, readUser);
          if (updated) return reply(200, updated);
          return;
        }
        if (pathname === '/setup' && req.method === 'POST') {
          const snapshot = await setup(req, readUser);
          return reply(200, { ...status(), snapshot });
        }
        if (pathname === '/disconnect' && req.method === 'POST') {
          await readJson(req);
          if (readUser()?.role !== 'Scorekeeper') throw new StateError('Scorekeeper access required.', 403);
          if (binding?.generation === database.head().generation && hasSetup(binding)) {
            throw new StateError('The current event already completed cloud setup. Stop local Spark to pause its cloud connection.', 409);
          }
          detach();
          return reply(200, status());
        }
        req.resume();
        return reply(404, { error: 'Unknown Spark Cloud request.' });
      } catch (error) {
        if (error instanceof StateError) return reply(error.status, { error: error.message });
        console.error('Could not process Spark Cloud request:', error.message);
        return reply(500, { error: 'Could not process the Spark Cloud request.' });
      }
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      queueWrite?.abort();
    },
  };
}
