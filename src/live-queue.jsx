import { useRef, useState } from 'react';
import { externalLink, requestCloud, useCloudStatus } from './cloud-settings.jsx';
import { hasTbdTeam, matchSideIsWildcard, matchTimeOrder, tbdTeam } from './schedule-state.mjs';
import { matchDuration, matchSecondsRemaining, secondsRemaining } from './timing-state.mjs';
import './live-queue.css';

const stages = {
  soon: { label: 'Queuing soon', action: 'Queue', next: 'queuing' },
  queuing: { label: 'Now queuing', action: 'On deck', next: 'on-deck' },
  'on-deck': { label: 'On deck', action: 'Send to field', next: 'on-field' },
  'on-field': { label: 'On field', action: 'Complete', next: 'complete' },
  complete: { label: 'Completed' },
};
const arrivals = {
  waiting: 'Waiting',
  'on-the-way': 'On their way',
  'not-found': 'Can’t find them',
  here: 'Here',
};
const activeField = field => ['running', 'countdown'].includes(field?.status);
const isComplete = match => ['done', 'cancelled'].includes(match.status);
const lineupKey = (matchId, teamNumber) => JSON.stringify([matchId, teamNumber]);

function stageFor(match, byId) {
  const staged = byId.get(match.id);
  if (Object.hasOwn(stages, staged) && staged !== 'soon') return staged;
  return isComplete(match) ? 'complete' : 'soon';
}

function timeLabel(seconds) {
  return seconds === null ? '—:—' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function fieldActivity(field, event, now) {
  if (field.status === 'running') {
    return ['Match running', timeLabel(matchSecondsRemaining(field.startAt, matchDuration(field, event), now))];
  }
  if (field.status === 'countdown') return ['Starting', timeLabel(secondsRemaining(field.countdownUntil, now))];
  return [field.currentMatch ? 'Match loaded' : 'No match loaded', null];
}

function FieldQueueSummary({ field, matches, stageById, event, now }) {
  const current = matches.find(match => match.id === field.currentMatch);
  const matchFor = stage => matches.find(match => match.fieldId === field.id && stageFor(match, stageById) === stage);
  const sent = matchFor('on-field');
  const [label, time] = fieldActivity(field, event, now);
  const activity = !field.currentMatch && sent ? 'Sent to field' : label;
  return <article className="panel live-queue-field">
    <h2><span className="field-color" style={{ backgroundColor: field.color }} />{field.name}</h2>
    <div className="live-queue-lanes">
      <div className={activeField(field) ? 'live-queue-lane is-active' : 'live-queue-lane'}>
        <small>{activity}{time !== null && <> · <time>{time}</time></>}</small><b>{current?.name || sent?.name || 'Open'}</b>
      </div>
      <div className={matchFor('on-deck') ? 'live-queue-lane is-on-deck' : 'live-queue-lane'}>
        <small>On deck</small><b>{matchFor('on-deck')?.name || 'Open'}</b>
      </div>
      <div className={matchFor('queuing') ? 'live-queue-lane is-queuing' : 'live-queue-lane'}>
        <small>Queuing</small><b>{matchFor('queuing')?.name || 'Open'}</b>
      </div>
    </div>
  </article>;
}

function TeamArrival({ Button, side, team, match, status, disabled, update }) {
  const number = match[`team${side}`];
  return <div className={`live-queue-team is-${status}`}>
    <b className="live-queue-side">{side}</b>
    <div className="live-queue-team-name"><b>{number === tbdTeam ? 'TBD' : number || 'Unassigned'}</b>
      {team && <small>{team.name}{matchSideIsWildcard(match, side) ? ' · Wildcard' : ''}</small>}
    </div>
    {team ? <Button type="button" tone="quiet" disabled={disabled} aria-pressed={status === 'here'}
      aria-label={`Team ${number} here for ${match.name}`}
      title={status === 'here' ? 'Clear arrival' : 'Confirm arrival'}
      onClick={() => update({ kind: 'presence', matchId: match.id, teamNumber: number, present: status !== 'here' })}>
      {status === 'here' ? '✓ Here' : arrivals[status]}
    </Button> : null}
  </div>;
}

export function LiveQueue({ data, now, online, Button, PageHeading, openSettings }) {
  const { status, setStatus, error: statusError } = useCloudStatus(online);
  const [fieldId, setFieldId] = useState('');
  const [showCompleted, setShowCompleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const updating = useRef(false);
  const activeFilter = data.fields.some(field => field.id === fieldId) ? fieldId : '';
  const visibleFields = activeFilter ? data.fields.filter(field => field.id === activeFilter) : data.fields;
  const fields = new Map(data.fields.map(field => [field.id, field]));
  const roster = new Map(data.teams.filter(team => team.number !== tbdTeam).map(team => [team.number, team]));
  const stageById = new Map((status?.queueStages || []).map(item => [item.matchId, item.stage]));
  const tasks = new Map((status?.queueTasks || []).map(item => [lineupKey(item.matchId, item.teamNumber), item.status]));
  const present = new Set((status?.checkIns || []).filter(item => item.present).map(item => lineupKey(item.matchId, item.teamNumber)));
  const matches = data.matches.filter(match => ['Robot Round', 'Practice'].includes(match.type))
    .sort((a, b) => matchTimeOrder(a) - matchTimeOrder(b));
  const visible = matches.filter(match => (!activeFilter || match.fieldId === activeFilter) &&
    (showCompleted || stageFor(match, stageById) !== 'complete'));
  const supported = status?.queueSupported === true || status?.queueSupported === undefined && Array.isArray(status?.queueStages);
  const connected = online && status?.status === 'online' && supported;
  const disabled = busy || !connected;

  function blocked(match, stage) {
    const field = fields.get(match.fieldId);
    if (!field) return 'Assign this match to a field first.';
    if (stage === 'on-field' && hasTbdTeam(match)) return 'Assign each TBD slot before sending teams to the field.';
    if (stage === 'on-field' && activeField(field) && field.currentMatch !== match.id) return 'A different match is still active on this field.';
    if (['queuing', 'on-deck', 'on-field'].includes(stage) && matches.some(other =>
      other.id !== match.id && other.fieldId === match.fieldId && stageFor(other, stageById) === stage)) {
      return `${field.name} already has a match ${stages[stage].label.toLowerCase()}.`;
    }
    return '';
  }

  async function update(payload) {
    if (updating.current || disabled) return;
    updating.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await requestCloud('/queue', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      setStatus(next);
      setMessage('Queue updated.');
    } catch (reason) {
      setError(reason.message);
    } finally {
      updating.current = false;
      setBusy(false);
    }
  }

  const nextMatch = visible.find(match => stageFor(match, stageById) === 'soon' && !blocked(match, 'queuing'));
  const site = externalLink(status?.eventUrl);
  const mobileLink = site ? new URL(site) : null;
  mobileLink?.searchParams.set('view', 'queuer');
  return <>
    <PageHeading eyebrow="LIVE EVENT" title="Queuing" description="Call matches, track team arrivals, and send teams to their fields."
      actions={mobileLink && <a className="button button-muted" href={mobileLink.href} target="_blank" rel="noreferrer">Open queuer view</a>} />
    <section className="live-queue-board" aria-label="Live queuing board" aria-busy={busy}>
      {statusError || error ? <p className="auth-error" role="alert">{error || statusError}</p> : null}
      {message && <p className="live-queue-notice" role="status">{message}</p>}
      {!status?.configured ? <div className="panel live-queue-empty">
        <p>{status ? 'Connect this event to Spark Cloud to share queue updates.' : 'Checking the Spark Cloud connection…'}</p>
        {status && <Button onClick={openSettings} tone="muted">Open settings</Button>}
      </div> : <>
        <div className="live-queue-toolbar">
          <div className="inline-actions" role="group" aria-label="Filter fields">
            {[{ id: '', name: 'All fields' }, ...data.fields].map(field =>
              <Button key={field.id} type="button" tone={activeFilter === field.id ? 'primary' : 'muted'}
                aria-pressed={activeFilter === field.id} onClick={() => setFieldId(field.id)}>{field.name}</Button>)}
          </div>
          <label className="live-queue-show"><input type="checkbox" checked={showCompleted}
            onChange={event => setShowCompleted(event.target.checked)} /> Show completed</label>
        </div>
        {!connected && <p className="live-queue-notice" role="status">{online && status.status === 'online'
          ? 'Update Spark Cloud to use the shared queue.' : 'Cloud updates are unavailable. The last received queue is shown.'}</p>}
        <div className="live-queue-fields">{visibleFields.map(field =>
          <FieldQueueSummary key={field.id} field={field} matches={matches} stageById={stageById} event={data.event} now={now} />)}</div>
        <div className="panel live-queue-rows">
          {!visible.length && <div className="clean-empty">No matches in this view.</div>}
          {visible.map(match => {
            const stage = stageFor(match, stageById);
            const finishedWithOpenQueue = isComplete(match) && stage !== 'complete';
            const { label } = stages[stage];
            const action = finishedWithOpenQueue ? 'Complete' : stages[stage].action;
            const next = finishedWithOpenQueue ? 'complete' : stages[stage].next;
            const reason = next && blocked(match, next);
            const field = fields.get(match.fieldId);
            const stageChange = nextStage => update({ kind: 'stage', matchId: match.id, stage: nextStage, ifStage: stage });
            return <article className="live-queue-row" key={match.id} aria-label={match.name}>
              <div className="live-queue-match"><b>{match.name}</b><small>{field && <span className="field-color" style={{ backgroundColor: field.color }} />}
                {field?.name || 'Unassigned'} · {match.time || 'No time'}</small>
              </div>
              {['A', 'B'].map(side => {
                const number = match[`team${side}`];
                const key = lineupKey(match.id, number);
                const task = tasks.get(key);
                return <TeamArrival key={side} {...{ Button, side, match, update }} team={roster.get(number)}
                  status={present.has(key) ? 'here' : Object.hasOwn(arrivals, task) ? task : 'waiting'} disabled={disabled || stage === 'complete' || isComplete(match)} />;
              })}
              <div className="live-queue-row-actions">
                <span className={`live-queue-badge is-${stage}`}>{label}</span>
                {action && <Button type="button" tone="primary" disabled={disabled || Boolean(reason)} title={reason || undefined}
                  aria-label={`${action} ${match.name}`} onClick={() => stageChange(next)}>{action}</Button>}
                {stage !== 'soon' && !isComplete(match) && <details className="live-queue-menu">
                  <summary aria-label={`More queue actions for ${match.name}`}>⋯</summary>
                  <Button tone="muted" type="button" disabled={disabled} onClick={event => {
                    event.currentTarget.closest('details').open = false;
                    void stageChange('soon');
                  }}>Reset queue stage</Button>
                </details>}
              </div>
              {reason && <small className="live-queue-reason">{reason}</small>}
            </article>;
          })}
        </div>
        {nextMatch && <div className="live-queue-next">
          <Button type="button" tone="primary" disabled={disabled}
            onClick={() => update({ kind: 'stage', matchId: nextMatch.id, stage: 'queuing', ifStage: 'soon' })}>Queue {nextMatch.name}</Button>
          <span>Next available match on {fields.get(nextMatch.fieldId)?.name}.</span>
        </div>}
      </>}
    </section>
  </>;
}
