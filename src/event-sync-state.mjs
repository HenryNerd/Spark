export const heartbeatIntervalMs = 5000;
export const heartbeatTimeoutMs = heartbeatIntervalMs * 2.5;
export const snapshotPollIntervalMs = 2000;

export function streamIsHealthy(lastMessage, now) {
  return lastMessage !== null && now - lastMessage < heartbeatTimeoutMs;
}

export function snapshotUpdate(current, incoming, requestedGeneration = current.generation) {
  if (typeof incoming?.generation !== 'string' || !Number.isSafeInteger(incoming.revision) || !Object.hasOwn(incoming, 'state')) return 'ignore';
  if (incoming.generation === current.generation) return incoming.revision > current.revision ? 'update' : 'ignore';
  if (requestedGeneration !== current.generation) return 'ignore';
  return current.generation ? 'replace' : 'update';
}
