import { useCallback, useEffect, useRef, useState } from 'react';
import './cloud-settings.css';

const endpoint = '/api/cloud';
const states = {
  unconfigured: 'Not connected',
  connecting: 'Connecting',
  online: 'Synced',
  offline: 'Cloud unreachable',
  'needs-attention': 'Needs attention',
};

export async function requestCloud(path, options) {
  const response = await fetch(endpoint + path, { cache: 'no-store', ...options });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Spark Cloud is unavailable. Try again.');
  return result;
}

export function useCloudStatus(enabled) {
  const [status, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const version = useRef(0);
  const setStatus = useCallback(result => {
    version.current++;
    setSnapshot(result);
    setError('');
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer;
    const refresh = async () => {
      const requestedVersion = version.current;
      try {
        const result = await requestCloud('/status', { signal: controller.signal });
        if (!controller.signal.aborted && requestedVersion === version.current) {
          setSnapshot(result);
          setError('');
        }
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, result.configured ? 5000 : 20000);
        return;
      } catch (err) {
        if (!controller.signal.aborted && requestedVersion === version.current) setError(err.message);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 5000);
    };
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [enabled]);
  return { status, setStatus, error };
}

export function externalLink(url) {
  try {
    const link = new URL(url);
    return ['https:', 'http:'].includes(link.protocol) ? link.href : '';
  } catch { return ''; }
}

export function CloudSettings({ Button, online, revision, generation, saving, canSetup, onboarding = false }) {
  const { status, setStatus, error: statusError } = useCloudStatus(online);
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const disabled = !online || saving || busy;
  const eventLink = externalLink(status?.eventUrl || status?.cloudUrl);
  const setupAllowed = status && (status.canSetup ?? (canSetup && !status.configured));

  async function run(action) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function setup(event) {
    event.preventDefault();
    if (disabled || !setupAllowed) return;
    void run(async () => {
      const result = await requestCloud('/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'if-match': `"${revision}"`, 'x-spark-generation': generation },
        body: JSON.stringify({ cloudUrl: url.trim(), setupCode: code.trim() }),
      });
      setCode('');
      setStatus(result);
      setNotice('Cloud event downloaded.');
    });
  }

  function disconnect() {
    if (!window.confirm('Clear the previous cloud setup from this Spark server? Local event data will stay on this server.')) return;
    void run(async () => {
      setStatus(await requestCloud('/disconnect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
      setNotice('Previous cloud setup cleared.');
    });
  }

  return <section className="panel setup-panel spark-cloud-panel" aria-labelledby="spark-cloud-heading" aria-busy={busy}>
    <div className="panel-heading">
      <div><h2 id="spark-cloud-heading">Spark Cloud</h2><p>{onboarding ? 'Download an event prepared by your organizer.' : 'Publish selected event data to your volunteer site.'}</p></div>
      {status && <span className={`spark-cloud-state${status.status === 'online' ? ' is-synced' : ''}`}>{states[status.status] || 'Cloud connected'}</span>}
    </div>
    {setupAllowed && <form className="spark-cloud-form" onSubmit={setup}>
      <label className="form-label">Cloud site address
        <input type="url" required autoComplete="url" placeholder="https://spark.example.org" value={url}
          readOnly={busy} onChange={event => setUrl(event.target.value)} />
      </label>
      <label className="form-label">Setup code
        <input type="password" required autoComplete="off" value={code} maxLength={256}
          readOnly={busy} onChange={event => setCode(event.target.value)} />
      </label>
      <div className="spark-cloud-actions">
        <Button type="submit" tone="primary" disabled={disabled}>{busy ? 'Downloading…' : 'Download event'}</Button>
      </div>
    </form>}
    {status?.configured ? <>
      {status.syncedAt && <p className="spark-cloud-time">Last sync <time dateTime={new Date(status.syncedAt).toISOString()}>{new Date(status.syncedAt).toLocaleString()}</time></p>}
      <div className="spark-cloud-actions">
        {eventLink && <a className="button button-muted" href={eventLink} target="_blank" rel="noreferrer">Open volunteer site</a>}
      </div>
    </> : status && !setupAllowed && <small>Download a cloud event into a new, empty Spark event.</small>}
    {status?.canDisconnect && !status.configured && <div className="spark-cloud-actions">
      <Button type="button" tone="quiet" disabled={disabled} onClick={disconnect}>Clear previous setup</Button>
    </div>}
    {!status && !statusError && online && <small role="status">Checking cloud connection…</small>}
    {notice && <small role="status">{notice}</small>}
    {(error || statusError || status?.error) && <small className="auth-error" role="alert">{error || statusError || status.error}</small>}
  </section>;
}

export function CloudCheckIns({ data, online }) {
  const { status } = useCloudStatus(online);
  if (!status?.configured) return null;
  const matches = new Map(data.matches.filter(match => !['done', 'cancelled'].includes(match.status)).map(match => [match.id, match]));
  const rows = (status.checkIns || []).flatMap(checkIn => {
    const match = matches.get(checkIn.matchId);
    if (!checkIn.present || !match || ![match.teamA, match.teamB].includes(checkIn.teamNumber)) return [];
    return [{ checkIn, match }];
  });
  return <section className="panel cloud-check-ins" aria-labelledby="cloud-check-ins-heading">
    <div className="panel-heading">
      <div><h2 id="cloud-check-ins-heading">Queue check-ins</h2><p>Reported by queue volunteers</p></div>
      <span className={`spark-cloud-state${status.status === 'online' && online ? ' is-synced' : ''}`}>
        {online ? states[status.status] || 'Cloud connected' : 'Event server disconnected'}
      </span>
    </div>
    {rows.length ? <ul className="cloud-check-in-list">
      {rows.map(({ checkIn, match }) => <li key={`${match.id}:${checkIn.teamNumber}`}>
        <b>Team {checkIn.teamNumber}</b><span>{match.name}</span><small>Confirmed present</small>
      </li>)}
    </ul> : <div className="clean-empty">No active queue check-ins.</div>}
  </section>;
}
