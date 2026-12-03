import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './companion-settings.css';

const endpoint = '/api/companion/settings';

async function request(path = '', options) {
  const response = await fetch(endpoint + path, { cache: 'no-store', ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not access Companion settings.');
  return result;
}

export function CompanionSettings({ Button }) {
  const [settings, setSettings] = useState(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [visibleToken, setVisibleToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [fallback, setFallback] = useState(null);
  const urlInput = useRef(null);
  const tokenInput = useRef(null);
  const origin = window.location.origin;

  useEffect(() => {
    const controller = new AbortController();
    request('', { signal: controller.signal }).then(result => {
      setSettings(result);
      setUrlDraft(result.urlOverride ?? origin);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not load Companion settings. Reload the page to try again.');
    });
    return () => controller.abort();
  }, [origin]);

  useLayoutEffect(() => {
    if (!fallback) return;
    const input = fallback.field === 'url' ? urlInput.current : tokenInput.current;
    input?.focus();
    input?.select();
  }, [fallback]);

  const savedUrl = settings?.urlOverride ?? origin;
  const dirtyUrl = urlDraft !== savedUrl;

  async function perform(operation) {
    setBusy(true);
    setNotice('');
    setError('');
    setFallback(null);
    try { await operation(); }
    catch (err) { setError(err.message || 'Could not update Companion settings.'); }
    finally { setBusy(false); }
  }

  async function update(change, message) {
    await perform(async () => {
      const result = await request('', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(change)
      });
      setSettings(result);
      if (Object.hasOwn(change, 'urlOverride')) setUrlDraft(result.urlOverride ?? origin);
      else setVisibleToken('');
      setNotice(message);
    });
  }

  function changeToken(action) {
    if (action === 'rotate' && !window.confirm('Rotate the API token? Existing Companion connections will need the new token.')) return;
    if (action === 'disable' && !window.confirm('Disable Companion access? Existing Companion buttons will stop working.')) return;
    const message = { enable: 'Companion enabled.', rotate: 'Token rotated. Copy the new token into Companion.', disable: 'Companion disabled.' };
    void update({ action }, message[action]);
  }

  async function getToken() {
    return (await request('/token')).token;
  }

  function copy(field) {
    return perform(async () => {
      const isUrl = field === 'url';
      const text = isUrl ? savedUrl : await getToken();
      const label = isUrl ? 'Spark URL' : 'API token';
      try {
        await navigator.clipboard.writeText(text);
        setNotice(`${label} copied.`);
      } catch {
        if (!isUrl) setVisibleToken(text);
        setFallback({ field });
        setNotice(`${label} selected. Copy it using your browser or keyboard.`);
      }
    });
  }

  return <section className="panel setup-panel companion-settings" aria-labelledby="companion-settings-heading" aria-busy={busy}>
    <div className="panel-heading">
      <div className="companion-settings-title">
        <h2 id="companion-settings-heading">Bitfocus Companion</h2>
        {settings && <span className={`companion-status${settings.enabled ? ' companion-status-enabled' : ''}`}>
          {settings.usesEnvironmentToken ? 'Enabled with the server environment token' : settings.enabled ? 'Enabled' : 'Disabled'}
        </span>}
      </div>
      {settings && <div className="companion-setting-actions">
        {settings.enabled ? <>
          <Button tone="danger" disabled={busy} onClick={() => changeToken('rotate')}>Rotate token</Button>
          <Button tone="danger" disabled={busy} onClick={() => changeToken('disable')}>Disable</Button>
        </> : <Button tone="primary" disabled={busy} onClick={() => changeToken('enable')}>Enable</Button>}
      </div>}
    </div>
    {settings ? <>
      <form onSubmit={e => {
        e.preventDefault();
        if (!busy && dirtyUrl) void update({ urlOverride: urlDraft }, 'Spark URL saved.');
      }}>
        <div className="companion-setting-row">
          <label className="form-label">Spark URL
            <input ref={urlInput} type="text" inputMode="url" value={urlDraft} maxLength={2048}
              autoComplete="off" spellCheck={false} readOnly={busy} onChange={e => setUrlDraft(e.target.value)} />
          </label>
          <div className="companion-setting-actions">
            <Button type="button" tone="muted" disabled={busy || dirtyUrl} onClick={() => void copy('url')}>Copy URL</Button>
            <Button type="submit" tone="muted" disabled={busy || !dirtyUrl}>Save URL</Button>
            {(settings.urlOverride || dirtyUrl) && <Button type="button" tone="muted" disabled={busy}
              onClick={() => settings.urlOverride ? void update({ urlOverride: '' }, 'Using this page’s Spark URL.') : setUrlDraft(savedUrl)}>Use current URL</Button>}
          </div>
        </div>
        <small>Use an address the Companion computer can reach.</small>
      </form>
      {settings.enabled && <div className="companion-setting-row">
        <label className="form-label">API token
          <input ref={tokenInput} type={visibleToken ? 'text' : 'password'} readOnly autoComplete="off"
            spellCheck={false} value={visibleToken} placeholder="Token hidden" />
        </label>
        <div className="companion-setting-actions">
          <Button tone="muted" disabled={busy} onClick={() => visibleToken ? setVisibleToken('')
            : void perform(async () => setVisibleToken(await getToken()))}>{visibleToken ? 'Hide token' : 'Show token'}</Button>
          <Button tone="muted" disabled={busy} onClick={() => void copy('token')}>Copy token</Button>
        </div>
      </div>}
    </> : !error && <p role="status">Loading Companion settings…</p>}
    {notice && <p className="companion-setting-message" role="status">{notice}</p>}
    {error && <p className="auth-error companion-setting-message" role="alert">{error}</p>}
  </section>;
}
