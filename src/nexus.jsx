import { Component, useEffect, useState } from 'react';
import { selectAudienceSource } from './audience-state.mjs';
import './nexus.css';

// Keep a rendering failure in the pilot from unmounting the desk or audio.
export class NexusBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error('Could not render Nexus results:', error.message); }
  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.silent ? null : <p role="alert">Nexus display unavailable. Continue match control without scores.</p>;
  }
}

async function requestNexus(action, payload, signal) {
  const timeout = AbortSignal.timeout(payload === undefined ? 3000 : 6500);
  const options = { cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  if (payload !== undefined) {
    options.method = 'POST';
    options.headers = { 'content-type': 'application/json' };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch('/api/nexus/' + action, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not access Nexus results.');
  return result;
}

function useNexusStatus(online, poll = false) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');

  useEffect(() => {
    if (!online || busy) return;
    const controller = new AbortController();
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const result = await requestNexus('status', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setStatus(result);
          setReadError('');
        }
      } catch (error) {
        if (!controller.signal.aborted) setReadError(error.message);
      } finally {
        reading = false;
      }
    };
    void read();
    const timer = poll ? window.setInterval(read, 10000) : undefined;
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [online, busy, poll]);

  async function perform(action, payload) {
    if (!online || busy) return null;
    setBusy(action);
    setError('');
    try {
      const result = await requestNexus(action, payload);
      setStatus(result);
      return result;
    } catch (error) {
      setError(error.message);
      return null;
    } finally {
      setBusy('');
    }
  }

  return { status, busy, error: error || readError || status?.error, unavailable: !!readError || !!status?.error, perform };
}

function NexusStatusLine({ status }) {
  if (!status) return null;
  return <>
    {status.stale && <p className="auth-error" role="alert">Scores are stale. Refresh or import a verified table before revealing.</p>}
    {status.unmatchedTeams?.length > 0 && <p className="auth-error">Nexus team numbers missing from the Spark roster ({status.unmatchedTeams.length}) · {status.unmatchedTeams.slice(0, 20).join(', ')}. Check leading zeros and the event URL.</p>}
    <p className="nexus-status" role="status">
    {status.updatedAt ? 'Scores updated ' + new Date(status.updatedAt).toLocaleTimeString() : 'No scores loaded'}
    {status.scores.length ? ` · ${status.scores.length} scores · ${status.matched} of ${status.scored} scored teams on the roster` : ''}
    {status.url && <small className="nexus-event">{new URL(status.url).pathname.split('/').slice(2, 5).join(' / ')}</small>}
  </p></>;
}

export function NexusSettings({ Button, online, enabled, onToggle, saving }) {
  const { status, busy, error, perform } = useNexusStatus(online, true);
  const [urlDraft, setUrlDraft] = useState(null);
  const [text, setText] = useState('');
  const url = urlDraft ?? status?.url ?? '';
  const disabled = !online || !!busy;

  return <section className="panel setup-panel nexus-settings" aria-labelledby="nexus-settings-heading" aria-busy={!!busy}>
    <div className="panel-heading"><h2 id="nexus-settings-heading">Nexus results · Experimental</h2></div>
    <label className="nexus-switch"><input type="checkbox" checked={enabled && !status?.disabledByServer}
      disabled={!online || saving || status?.disabledByServer} onChange={event => void onToggle(event.target.checked)} />
      Enable Nexus score presentation</label>
    {status?.disabledByServer && <p role="status">Disabled by the event server.</p>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    {enabled && !status?.disabledByServer && <>
    <form className="nexus-form" onSubmit={async event => {
      event.preventDefault();
      if (await perform('connect', { url: url.trim() })) setUrlDraft(null);
    }}>
      <label className="form-label">Public Nexus event URL
        <input type="url" value={url} autoComplete="off" spellCheck={false} readOnly={!!busy}
          onChange={event => setUrlDraft(event.target.value)} />
      </label>
      <div className="nexus-actions">
        <Button tone="primary" type="submit" disabled={disabled || !url.trim() || url.trim() === status?.url}>{busy === 'connect' ? 'Connecting…' : 'Connect'}</Button>
        {status?.url && <>
          <Button tone="muted" type="button" disabled={disabled} onClick={() => void perform('refresh', {})}>{busy === 'refresh' ? 'Refreshing…' : 'Refresh scores'}</Button>
          <a className="nexus-leaderboard-link" href={status.url} target="_blank" rel="noreferrer">Open leaderboard</a>
        </>}
        {(status?.url || status?.updatedAt) && <Button tone="muted" type="button" disabled={disabled} onClick={async () => {
          if (await perform('disconnect', {})) setUrlDraft(null);
        }}>{status.url ? 'Disconnect' : 'Clear pasted scores'}</Button>}
      </div>
    </form>
    <NexusStatusLine status={status} />
    <details className="nexus-details">
      <summary>Paste scores offline</summary>
      <form className="nexus-form" onSubmit={async event => {
        event.preventDefault();
        if (await perform('import', { text })) setText('');
      }}>
        <label className="form-label">Public Nexus scores table
          <textarea rows={5} value={text} readOnly={!!busy} onChange={event => setText(event.target.value)}
            aria-describedby="nexus-paste-format" />
        </label>
        <small id="nexus-paste-format">Paste tab-separated rows with headers Team, Round 1, Round 2, and any additional rounds. Importing replaces the loaded scores and stops live updates.</small>
        <Button tone="muted" type="submit" disabled={disabled || !text.trim()}>{busy === 'import' ? 'Importing…' : 'Import scores'}</Button>
      </form>
    </details>
    </>}
  </section>;
}

function HighScoreBadge() {
  return <span className="nexus-high-score"><span aria-hidden="true">★</span> Event High Score <span aria-hidden="true">★</span></span>;
}

const sides = ['A', 'B'];
const isWildcard = (record, side) => record[`wildcard${side}`] === true;
const scoredSides = result => sides.filter(side => !isWildcard(result, side));
const sameLineup = (match, result) => sides.every(side => match[`team${side}`] === result[`team${side}`]
  && isWildcard(match, side) === isWildcard(result, side));

function ResultTeams({ data, result }) {
  return <div className="nexus-result-teams">
    {sides.map(side => {
      const number = result[`team${side}`];
      const team = data.teams.find(team => team.number === number);
      const wildcard = isWildcard(result, side);
      return <div className="nexus-result-team" key={side}>
        <div className="nexus-result-identity">
          <b>{number ? `Team ${number}` : `Team ${side}`}</b>
          <small>{wildcard ? 'Wildcard' : `Round ${result[`round${side}`]}`}</small>
          {!wildcard && result['highScore' + side] && <HighScoreBadge />}
          {team?.name && <span>{team.name}</span>}
        </div>
        <strong>{wildcard ? '—' : result[`score${side}`] ?? '—'}</strong>
      </div>;
    })}
  </div>;
}

export function NexusResultsScene({ data, result, inkOn }) {
  const match = data.matches.find(match => match.id === result.matchId);
  const scored = scoredSides(result);
  if (!match || !sameLineup(match, result) || !scored.length || !scored.every(side => Number.isFinite(result[`score${side}`]))) return null;
  // A new match may already be staged on another field.
  const field = data.fields.find(item => item.id === match.fieldId)
    ?? (!match.fieldId && data.fields.length === 1 ? data.fields[0] : null);
  const color = /^#[0-9a-f]{6}$/i.test(field?.color) ? field.color : '#475569';
  return <section className="nexus-results-scene" aria-label="Match results"
    style={{ '--result-field': color, '--result-ink': inkOn(color) }}>
    <div className="nexus-matchup">
      {sides.map(side => {
        const number = result['team' + side];
        const team = data.teams.find(item => item.number === number);
        const wildcard = isWildcard(result, side);
        return <div className="nexus-side" key={side}>
          <article>
            {!wildcard && result['highScore' + side] && <HighScoreBadge />}
            <div className="nexus-team-strip">
              <b>{number}</b>
              {team?.name && <h3>{team.name}</h3>}
              {wildcard && <small className="nexus-wildcard">Wildcard</small>}
            </div>
            <strong>{wildcard ? '—' : result['score' + side]}</strong>
          </article>
        </div>;
      })}
    </div>
  </section>;
}

function RoundMapping({ result, scores, disabled, Button, onMap, onDirty }) {
  const [draft, setDraft] = useState({});
  const scored = scoredSides(result);
  const selected = side => draft[side] ?? result[`mappedRound${side}`] ?? '';
  const allSelected = scored.every(side => selected(side));
  function roundsFor(side) {
    const round = result[`round${side}`];
    const scored = scores.filter(score => String(score.team) === String(result[`team${side}`])).map(score => score.round);
    return [...new Set(round ? [...scored, round] : scored)].sort((a, b) => a - b);
  }
  return <form className="nexus-round-form" onSubmit={async event => {
    event.preventDefault();
    if (!allSelected) return;
    const round = side => isWildcard(result, side) ? null : Number(selected(side));
    if (await onMap({ matchId: result.matchId, version: result.version, roundA: round('A'), roundB: round('B') })) {
      setDraft({});
      onDirty(false);
    }
  }}>
    {scored.map(side => <label className="form-label" key={side}>Team {result[`team${side}`]} round
      <select value={selected(side)} disabled={disabled} onChange={event => {
        const value = event.target.value;
        setDraft(previous => ({ ...previous, [side]: value }));
        onDirty(true);
      }}>
        <option value="">{result[`round${side}`] && !result[`mappedRound${side}`] ? `Auto · Round ${result[`round${side}`]}` : 'Auto'}</option>
        {roundsFor(side).map(round => <option key={round} value={round}>Round {round}</option>)}
      </select>
    </label>)}
    <Button type="submit" tone="muted" disabled={disabled || !allSelected || !Object.keys(draft).length}>
      {scored.length === 2 ? 'Confirm both rounds' : 'Confirm round'}
    </Button>
  </form>;
}

export function NexusResultsQueue({ Button, data, online, saving, saveConfirmed, activeField, activeBreak, displayMode, openSettings }) {
  const { status, busy, error, unavailable, perform } = useNexusStatus(online, true);
  const [selectedId, setSelectedId] = useState('');
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const matches = new Map(data.matches.map(match => [match.id, match]));
  const results = (status?.results ?? []).filter(result => {
    const match = matches.get(result.matchId);
    return match?.status === 'done' && sameLineup(match, result);
  });
  const selected = results.find(result => result.matchId === selectedId);
  useEffect(() => setEditing(false), [selected?.matchId, selected?.wildcardA, selected?.wildcardB]);
  const onAir = displayMode === 'results' ? data.audience.result : null;
  const latestOnAir = onAir && results.find(result => result.matchId === onAir.matchId);
  const correction = latestOnAir?.ready && (latestOnAir.scoreA !== onAir.scoreA || latestOnAir.scoreB !== onAir.scoreB
    || !!latestOnAir.highScoreA !== !!onAir.highScoreA || !!latestOnAir.highScoreB !== !!onAir.highScoreB);
  const updatingOnAir = correction && selected?.matchId === onAir.matchId;
  let blocker = '';
  if (unavailable || status?.stale || !status?.enabled) blocker = 'Verify the Nexus connection or import a current table.';
  else if (editing) blocker = 'Confirm the round selections before revealing scores.';
  else if (activeField) blocker = `Audience follows ${activeField.name}.`;
  else if (activeBreak) blocker = 'A break is running.';
  else if (data.audience.awardsMode) blocker = 'Return to matches from Awards mode to reveal scores.';
  const disabled = !online || !!busy || publishing;

  async function publish() {
    if (disabled || saving || blocker || !selected?.ready) return;
    setPublishing(true);
    try {
      await saveConfirmed(previous => {
        const next = selectAudienceSource(previous, 'results');
        return { ...next, audience: { ...next.audience, result: selected } };
      });
    } finally {
      setPublishing(false);
    }
  }

  if (status?.disabledByServer) return null;
  if (!onAir && !error && !status?.url && !status?.updatedAt) return null;
  return <section className="panel nexus-queue" aria-labelledby="nexus-queue-heading" aria-busy={!!busy || publishing}>
    <div className="panel-heading">
      <h2 id="nexus-queue-heading">Results queue</h2>
      {status?.url
        ? <Button tone="muted" disabled={disabled} onClick={() => void perform('refresh', {})}>{busy === 'refresh' ? 'Refreshing…' : 'Refresh scores'}</Button>
        : <Button tone="muted" onClick={openSettings}>Nexus settings</Button>}
    </div>
    <NexusStatusLine status={status} />
    {error && <p className="auth-error" role="alert">{error}</p>}
    {results.length ? <label className="form-label">Completed match
      <select value={selected?.matchId ?? ''} disabled={publishing} onChange={event => { setEditing(false); setSelectedId(event.target.value); }}>
        <option value="">{selectedId && !selected ? 'Selected match is unavailable' : 'Choose a match'}</option>
        {results.map(result => <option key={result.matchId} value={result.matchId}>
          {matches.get(result.matchId).name}{result.ready ? '' : result.confirmed ? ' · Check scores' : ' · Verify rounds'}
        </option>)}
      </select>
    </label> : <p className="nexus-status">{status ? 'Completed matches with Nexus results appear here.' : 'Loading Nexus results…'}</p>}
    {selected && <>
      <div className="nexus-queue-preview" role="group" aria-label="Private score preview">
        <ResultTeams data={data} result={selected} />
      </div>
      {!selected.ready && <p className="nexus-status">{selected.reason || 'Wait for all scoring teams’ scores before revealing.'}</p>}
      <details key={`${selected.matchId}:${selected.wildcardA}:${selected.wildcardB}`} className="nexus-details" open={!selected.confirmed || editing}>
        <summary>{selected.confirmed ? 'Adjust Nexus rounds' : 'Confirm Nexus rounds'}</summary>
        <p className="nexus-status">Check each scoring team’s actual attempt against Nexus. Suggested rounds follow schedule order.</p>
        <RoundMapping result={selected} scores={status.scores} disabled={disabled || status.stale || unavailable} Button={Button}
          onDirty={setEditing} onMap={payload => perform('map', payload)} />
      </details>
      {blocker && <p className="nexus-status">{blocker}</p>}
    </>}
    {(selected || onAir) && <div className="nexus-actions">
      {selected && <Button tone="primary" disabled={disabled || saving || !selected.ready || !!blocker || (onAir?.matchId === selected.matchId && onAir.version === selected.version)}
        title={blocker || undefined} onClick={() => void publish()}>{publishing ? 'Revealing…' : updatingOnAir ? 'Reveal corrected scores' : 'Reveal scores'}</Button>}
      {onAir && <Button tone="muted" disabled={!online || saving || publishing}
        onClick={() => void saveConfirmed(previous => selectAudienceSource(previous, 'blank'))}>Hide results</Button>}
    </div>}
    {onAir && <p className="nexus-on-air" role="status">On air · {matches.get(onAir.matchId)?.name || 'Match results'}</p>}
    {correction && <p className="nexus-status" role="status">Nexus updated the on-air match. Select it to review and reveal the corrected scores. The audience still sees the scores previously revealed.</p>}
  </section>;
}
