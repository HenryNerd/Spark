import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const controlHost = '127.0.0.1';
const stopPath = '/spark/stop';

export async function openControl(dataDir, eventPort, stopAndWait) {
  const token = randomBytes(32).toString('hex');
  const secret = Buffer.from(`Bearer ${token}`);
  const listener = createServer(async (request, response) => {
    const authorization = Buffer.from(request.headers.authorization ?? '');
    if (request.method !== 'POST' || request.url !== stopPath ||
        authorization.length !== secret.length || !timingSafeEqual(authorization, secret)) {
      response.writeHead(404).end();
      return;
    }
    request.resume();
    try {
      await stopAndWait();
      response.writeHead(204).end();
    } catch {
      response.writeHead(500).end();
    }
  });
  listener.keepAliveTimeout = 1000;

  const directory = join(dataDir, 'run');
  const record = join(directory, `${eventPort}-${randomUUID()}.json`);
  const temporary = `${record}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, controlHost, resolve);
  });
  try {
    await writeFile(temporary, JSON.stringify({ port: listener.address().port, token }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, record);
  } catch (error) {
    listener.close();
    await rm(temporary, { force: true });
    throw error;
  }
  return async () => {
    listener.close();
    await rm(record, { force: true });
  };
}

export async function stopEvent(dataDir, eventPort) {
  const directory = join(dataDir, 'run');
  const entries = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.startsWith(`${eventPort}-`) || !entry.endsWith('.json')) continue;
    const record = join(directory, entry);
    let control;
    try {
      control = JSON.parse(await readFile(record, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) continue;
      throw error;
    }
    if (!Number.isInteger(control?.port) || control.port < 1 || control.port > 65535 ||
        typeof control.token !== 'string' || !/^[a-f0-9]{64}$/.test(control.token)) continue;
    let response;
    try {
      response = await fetch(`http://${controlHost}:${control.port}${stopPath}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${control.token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      });
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') {
        await rm(record, { force: true });
        continue;
      }
      throw new Error(`Could not contact Spark's stop service for port ${eventPort}.`, { cause: error });
    }
    await response.body?.cancel();
    if (response.status === 204) return;
    if (response.status !== 404) throw new Error(`Spark could not stop the event on port ${eventPort}.`);
  }
  throw new Error(`No CLI-managed Spark event found on port ${eventPort}. Check PORT and SPARK_DATA_DIR.`);
}
