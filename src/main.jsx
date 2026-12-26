import React, { createContext, useContext, useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import './styles.css';
import './responsive.css';
import './audience.css';
import './schedule.css';
import './settings.css';
import './match-controller.css';
import { activeScheduleBreak, breakSecondsRemaining, nextItemAfterBreak, parseScheduleTime, formatScheduleTime, matchTimeOrder, generateSchedule, unplacedScheduleBreaks, scheduledSecondsRemaining, eventTimeZone, validEventDate, scheduleMatchTypes, validateScheduleMatch, importScheduleCsv, scheduleBreakTimer, tbdTeam, matchSideIsWildcard } from './schedule-state.mjs';
import { parseCsv } from './csv-state.mjs';
import { saveTeam } from './roster-state.mjs';
import { useAwardOrder } from './use-award-order.jsx';
import { presetAwardNames, includesAwardName, addPresetAwards, awardPersonName, hasAwardRecipient, revealedAwardRecipient, awardPresentation, awardTitleRank, presentAward } from './award-state.mjs';
import { audienceCountdownItem, audienceDisplayMode, audienceSourceBlocker, selectAudienceSource, validAudienceAccentColor } from './audience-state.mjs';
import { deleteScheduleItems, scheduleDeletionBlocker, scheduleItemStatuses, scheduleItemStatus, setScheduleItemStatus } from './event-state.mjs';
import { hideMatch, matchVisibility, matchVisibilityBlocker, onDeckScheduleItem, startScheduleItemCountdown, dismissScheduleItem, matchReadyBlockers, matchStartWarnings, matchTbdBlocker, canAnnouncerReady, setAnnouncerReady, isActiveField, audienceField, abortMatch, discardMatch, currentMatch, nextUpMatch, unreadyMatch, enterAwardsMode, onDeckBreak, completeBreak, matchStatuses, matchEditPatch, fieldAwardsBlocker, fieldRemovalBlocker, matchesAffectedByFieldRemoval, removeField, setFieldDisplayMode, matchBreakBlocker, loadBreak, breakStatuses, breakStartBlocker, setBreakStatus, loadMatch, readyMatch, startMatch } from './event-state.mjs';

import { tones, enableAudio, playSound } from './sounds.mjs';
import { useEvent } from './use-event.jsx';
import { useServerClock } from './use-server-clock.jsx';
import { useMatchAudio } from './use-match-audio.jsx';
import { matchDuration, matchSecondsRemaining, secondsRemaining, validMatchDuration } from './timing-state.mjs';
import { SponsorsPage, SponsorSlideshow } from './sponsors.jsx';
import { CompanionSettings } from './companion-settings.jsx';
import { CloudCheckIns, CloudSettings } from './cloud-settings.jsx';
import { LiveQueue } from './live-queue.jsx';
import { NexusBoundary, NexusSettings, NexusResultsQueue, NexusResultsScene } from './nexus.jsx';
import { EventFiles } from './event-files.jsx';
import { AudienceThemeSettings } from './audience-background.jsx';
import { eventLogoPath, eventLogoTypes, validAudienceBackground } from './image-state.mjs';
import { uploadEventImage } from './event-image-upload.mjs';
import { freshEvent } from './event-state.mjs';
import { createId as id } from './browser-id.mjs';

const fmt = seconds => seconds === null ? '--:--' : `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.max(0, seconds) % 60).padStart(2, '0')}`;
const sortMatchesByTime = (matches) => matches.map((match, index) => ({ match, index })).sort((a, b) => matchTimeOrder(a.match) - matchTimeOrder(b.match) || a.index - b.index).map(({ match }) => match);
const hasBreakStartTime = item => !item.afterMatchId && parseScheduleTime(item.startTime) !== null;
const breakStartOrder = (data, scheduleBreak) => {
  const match = data.matches.find(candidate => candidate.id === scheduleBreak.afterMatchId);
  if (hasBreakStartTime(scheduleBreak)) return parseScheduleTime(scheduleBreak.startTime);
  return match ? matchTimeOrder(match) + data.event.matchLength / 60 : Number.MAX_SAFE_INTEGER;
};
const matchAfterBreak = (data, scheduleBreak) => nextItemAfterBreak(sortMatchesByTime(data.matches), scheduleBreak);
const teamById = (data, id) => data.teams.find(t => t.number === id);
const awardStatus = award => hasAwardRecipient(award) ? 'assigned' : 'unassigned';

function updateAward(state, awardId, changes) {
  const current = state.awards.find(award => award.id === awardId);
  if (!current) return state;
  const award = { ...current, ...changes };
  award.status = awardStatus(award);
  return {
    ...state,
    awards: state.awards.map(item => item.id === awardId ? award : item),
    audience: state.audience.awardId === awardId && ['recipient', 'second', 'first'].includes(awardPresentation(state.audience))
      && (award.team !== current.team || (award.secondTeam || '') !== (current.secondTeam || '') || awardPersonName(award) !== awardPersonName(current))
      ? { ...state.audience, awardPresentation: 'title' }
      : state.audience,
  };
}
const matchById = (data, id) => data.matches.find(m => m.id === id);
const fieldById = (data, id) => data.fields.find(f => f.id === id);
function Icon({ name, size = 18 }) {
  if (name === 'handshake') return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m11 17 2 2a2.12 2.12 0 0 0 3-3"/><path d="m14 14 2.5 2.5a2.12 2.12 0 0 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a2.12 2.12 0 0 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.24.23L21 4"/><path d="m21 3 1 11h-2M3 3 2 14l6.5 6.5a2.12 2.12 0 0 0 3-3M3 4h8"/></svg>;
  if (name === 'microphone') return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg>;
  const paths = {
    trophy: <path d="M7 3h10v6a5 5 0 0 1-10 0V3ZM7 5H3v2a5 5 0 0 0 5 5m9-7h4v2a5 5 0 0 1-5 5m-4 2v5m-4 2h8m-7 0 1-2h4l1 2"/>,
    'notepad-plus': <><path d="M12 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7M7 1v4M15 1v4M7 9h8M7 13h4M18 15v6M15 18h6"/></>, sliders: <><path d="M4 7h3m4 0h9M4 17h9m4 0h3"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/></>, bolt: <path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/>, spark: <><path d="m12 3 1.5 6.5L20 12l-6.5 1.5L12 20l-1.5-6.5L4 12l6.5-2.5L12 3Z"/><path d="m19 2 .7 2.3L22 5l-2.3.7L19 8l-.7-2.3L16 5l2.3-.7L19 2Z"/></>, dashboard: <><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></>, schedule: <><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/></>, teams: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>, award: <><circle cx="12" cy="8" r="6"/><path d="m8 13-1 9 5-3 5 3-1-9"/></>, settings: <><path d="m9 3-.5 2a8 8 0 0 0-1.5.9L5 5.3 3 8.7l1.5 1.4a8 8 0 0 0 0 1.8L3 13.3 5 16.7l2-.6a8 8 0 0 0 1.5.9L9 19h4l.5-2a8 8 0 0 0 1.5-.9l2 .6 2-3.4-1.5-1.4a8 8 0 0 0 0-1.8L19 8.7 17 5.3l-2 .6a8 8 0 0 0-1.5-.9L13 3Z" transform="translate(1 1)"/><circle cx="12" cy="12" r="3"/></>, monitor: <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></>, plus: <path d="M12 5v14M5 12h14"/>, arrow: <><path d="M5 12h14M13 6l6 6-6 6"/></>, chevron: <path d="m9 18 6-6-6-6"/>, more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>, close: <path d="m18 6-12 12M6 6l12 12"/>, clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>, play: <path d="m8 5 12 7-12 7z"/>, pause: <><path d="M8 5h3v14H8zM15 5h3v14h-3z"/></>, stop: <rect x="6" y="6" width="12" height="12" rx="1"/>, upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/></>, check: <path d="m5 12 4 4L19 6"/>, alert: <><path d="m10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/></> };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.spark}</svg>;
}

const ReadOnly = createContext(false);

function usePageTitle(page, eventName) {
  useEffect(() => {
    if (page) document.title = [page, eventName, 'Spark'].filter(Boolean).join(' · ');
  }, [page, eventName]);
}

function AuthGate() {
  const [auth, setAuth] = useState(null);
  const [error, setError] = useState('');
  const [holdSetup, setHoldSetup] = useState(false);
  const refresh = useCallback(async () => {
    try { const response = await fetch('/api/auth', { cache: 'no-store' }); if (!response.ok) throw new Error(); setAuth(await response.json()); setError(''); }
    catch { setError('Cannot reach the server. Please retry.'); }
  }, []);
  useEffect(() => { void refresh(); const timer = setInterval(refresh, 15000); return () => clearInterval(timer); }, [refresh]);
  const controller = new URLSearchParams(location.search).get('screen') === 'controller';
  const loginPath = controller ? '/login?screen=controller' : '/login';
  const destination = controller ? '/?screen=controller' : '/';
  const publicDisplay = ['audience', 'field'].includes(new URLSearchParams(location.search).get('screen'));
  useEffect(() => {
    if (auth && !auth.user && !publicDisplay && location.pathname !== '/login') location.replace(loginPath);
    if (auth?.user && !holdSetup && location.pathname === '/login') location.replace(destination);
  }, [auth, publicDisplay, holdSetup, loginPath, destination]);
  if (!auth) return <div className="database-loading"><h1>Spark</h1><p>{error || 'Connecting…'}</p>{error && <Button onClick={refresh}>Retry</Button>}</div>;
  if ((!auth.user || holdSetup) && !publicDisplay) return <LoginPage setup={auth.setup || holdSetup} onSetupPending={setHoldSetup} onLogin={() => location.replace(destination)} />;
  const logout = async () => {
    const response = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    if (response?.ok) location.replace(loginPath);
    else window.alert('Could not sign out. Please retry.');
  };
  return <App key={auth.user ? `${auth.user.id}:${auth.user.role}` : 'display'} user={auth.user} logout={logout} refreshAuth={refresh} />;
}

const emptyVolunteerName = { firstName: '', lastInitial: '' };

function VolunteerNameFields({ name, setName, autoFocus = false }) {
  return <>
    <label className="form-label">First name
      <input autoFocus={autoFocus} required autoComplete={autoFocus ? 'given-name' : 'off'} maxLength={98}
        pattern={String.raw`\S+`} title="Enter your first name without spaces."
        value={name.firstName} onChange={e => setName({ ...name, firstName: e.target.value })} placeholder="Alex" />
    </label>
    <label className="form-label">Last initial
      <input required autoComplete="off" autoCapitalize="characters" spellCheck={false}
        pattern={String.raw`\p{L}\p{M}*\.?`} title="Enter one letter."
        value={name.lastInitial} onChange={e => setName({ ...name, lastInitial: e.target.value })} placeholder="M" />
    </label>
  </>;
}

function LoginPage({ setup, onSetupPending, onLogin }) {
  usePageTitle(setup ? 'Event setup' : 'Volunteer sign in');
  const [name, setName] = useState(emptyVolunteerName);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [issuedCode, setIssuedCode] = useState('');
  const submit = async event => {
    event.preventDefault(); setBusy(true); setError('');
    if (setup) onSetupPending(true);
    try {
      const payload = setup ? { name: `${name.firstName} ${name.lastInitial}` } : { code: value };
      const response = await fetch(setup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      if (setup) setIssuedCode(result.user.code);
      else onLogin();
    } catch (error) {
      if (setup) onSetupPending(false);
      setError(error.message || 'Could not sign in.');
    } finally { setBusy(false); }
  };
  return <div className="login-page">
    <form className="panel login-card" onSubmit={submit}>
      <div className="brand"><Icon name="spark" size={28} /> Spark</div>
      {issuedCode ? <>
        <h1>Your login code</h1>
        <p><code>{issuedCode}</code></p>
        <p>Save this code privately. Use it to sign in on your other devices.</p>
        <Button type="button" tone="primary" onClick={onLogin}>Continue to event</Button>
      </> : <>
      <h1>{setup ? 'Welcome to Spark' : 'Volunteer Sign In'}</h1>
      <p>{setup ? 'Create the first Scorekeeper to set up your event and add volunteers.' : 'Enter the login code provided by your Scorekeeper.'}</p>
      {setup ? <VolunteerNameFields name={name} setName={setName} autoFocus /> :
        <label className="form-label">Login code
          <input autoFocus required type="password" autoComplete="current-password" autoCapitalize="none" spellCheck={false}
            value={value} onChange={e => setValue(e.target.value)} maxLength={256} />
        </label>}
      {error && <p role="alert" className="auth-error">{error}</p>}
      <Button type="submit" tone="primary" disabled={busy}>{busy ? 'Please wait…' : setup ? 'Create Scorekeeper' : 'Sign in'}</Button>
      </>}
    </form>
  </div>;
}

function VolunteersPage({ currentUserId, refreshAuth }) {
  const dialog = useRef(null);
  const codeDialog = useRef(null);
  const [formError, setFormError] = useState('');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [replacing, setReplacing] = useState(null);
  const [issued, setIssued] = useState(null);
  const [users, setUsers] = useState([]);
  const [name, setName] = useState(emptyVolunteerName);
  const [role, setRole] = useState('Scorekeeper');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => { try { const response = await fetch('/api/volunteers'); const result = await response.json(); if (!response.ok) throw new Error(result.error); setUsers(result); } catch (error) { setError(error.message); } }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const showCode = user => {
    setIssued(user);
    codeDialog.current.showModal();
  };
  const openForm = (user = null) => {
    const [firstName, lastInitial = ''] = user?.name.split(' ') ?? [''];
    setEditing(user);
    setName({ firstName, lastInitial });
    setRole(user?.role ?? 'Scorekeeper');
    setFormError('');
    dialog.current.showModal();
  };
  const add = async event => {
    event.preventDefault(); setBusy(true); setFormError('');
    try {
      const payload = { id: editing?.id, name: `${name.firstName} ${name.lastInitial}`, role };
      const response = await fetch('/api/volunteers', { method: editing ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      dialog.current.close();
      if (result.user.code) showCode(result.user);
      if (result.user.id === currentUserId) {
        await refreshAuth();
        if (result.user.role !== 'Scorekeeper') return;
      }
      await refresh();
    }
    catch (error) { setFormError(error.message); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/volunteers', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: deleting.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setDeleting(null);
      if (deleting.id === currentUserId) await refreshAuth();
      else await refresh();
    }
    catch (error) { setError(error.message); } finally { setBusy(false); }
  };
  const replaceCode = async () => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/volunteers/replace-code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: replacing.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setReplacing(null);
      showCode(result.user);
    } catch (error) { setError(error.message); } finally { setBusy(false); }
  };
  return <>
    <PageHeading eyebrow="USERS" title="Volunteers" description="Add your event volunteers and share their login codes."
      actions={<Button tone="primary" disabled={busy} onClick={() => openForm()}>Add volunteer</Button>} />
    <section className="volunteer-list">
      {error && !deleting && !replacing && <p className="auth-error" role="alert">{error}</p>}
      <div className="table-wrap volunteer-table">
        <table>
          <thead><tr><th>Name</th><th>Role</th><th>Actions</th></tr></thead>
          <tbody>
            {users.map(user => <tr key={user.id}>
              <td><b>{user.name}</b>{user.id === currentUserId && <span className="volunteer-you-badge">You</span>}</td>
              <td>{user.role}</td>
              <td>
                <div className="table-row-actions">
                  <Button tone="muted" className="table-edit-button" disabled={busy} onClick={() => openForm(user)}>Edit</Button>
                  <Button tone="muted" disabled={busy} onClick={() => { setReplacing(user); setError(''); }}>Replace code</Button>
                  <Button tone="danger-soft" disabled={busy} onClick={() => { setDeleting(user); setError(''); }}>Delete</Button>
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>
    <dialog ref={dialog} className="volunteer-form-dialog" aria-labelledby="volunteer-form-title"
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <form className="modal-card" onSubmit={add}>
        <h2 id="volunteer-form-title">{editing ? 'Edit volunteer' : 'Add a volunteer'}</h2>
        <VolunteerNameFields name={name} setName={setName} />
        <label className="form-label">Role
          <select value={role} onChange={e => setRole(e.target.value)}>
            <option>Scorekeeper</option><option>Announcer</option>
          </select>
        </label>
        {formError && <p className="auth-error" role="alert">{formError}</p>}
        <div className="modal-actions">
          <Button type="button" tone="muted" disabled={busy} onClick={() => dialog.current.close()}>Cancel</Button>
          <Button type="submit" tone="primary" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add volunteer'}</Button>
        </div>
      </form>
    </dialog>
    <dialog ref={codeDialog} className="volunteer-form-dialog" aria-labelledby="volunteer-code-title" onClose={() => setIssued(null)}>
      <section className="modal-card">
        <h2 id="volunteer-code-title">Login code for {issued?.name}</h2>
        <p><code>{issued?.code}</code></p>
        <p>Share this code privately with {issued?.name}. The code is shown here once.</p>
        <div className="modal-actions"><Button tone="primary" onClick={() => codeDialog.current.close()}>Done</Button></div>
      </section>
    </dialog>
    {replacing && <div className="modal-backdrop">
      <section className="modal-card" role="dialog" aria-labelledby="replace-volunteer-title">
        <h2 id="replace-volunteer-title">Replace login code?</h2>
        <p>The previous code and active sign-ins for {replacing.name} will expire immediately. Share the new code with them so they can sign in again.</p>
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <Button tone="muted" disabled={busy} onClick={() => { setReplacing(null); setError(''); }}>Cancel</Button>
          <Button tone="danger" disabled={busy} onClick={replaceCode}>Replace code</Button>
        </div>
      </section>
    </div>}
    {deleting && <div className="modal-backdrop">
      <section className="modal-card" role="dialog" aria-labelledby="delete-volunteer-title">
        <h2 id="delete-volunteer-title">Delete volunteer?</h2>
        <p>Delete {deleting.name}? Their login code and active sessions will stop working.</p>
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <Button tone="muted" disabled={busy} onClick={() => { setDeleting(null); setError(''); }}>Cancel</Button>
          <Button tone="danger" disabled={busy} onClick={remove}>Delete volunteer</Button>
        </div>
      </section>
    </div>}
  </>;
}

function App({ user, logout, refreshAuth }) {
  const query = new URLSearchParams(window.location.search);
  const screen = query.get('screen');
  const readOnly = user?.role !== 'Scorekeeper' || screen === 'audience';
  const [displayFieldId, setDisplayFieldId] = useState(null);
  const { data, generation, revision, save, saveConfirmed, online, streamHealthy, saving, notice, dismissNotice, saveMatchEdit, saveReadiness, saveEventFile } =
    useEvent(freshEvent, readOnly, displayFieldId, ['field', 'audience'].includes(screen) ? screen : null);
  const [page, setPage] = useState(user?.role === 'Announcer' ? 'announcer' : 'control');
  const [setupOpen, setSetupOpen] = useState(null);
  const setupStatus = data?.setup?.status;
  const setupAvailable = !readOnly && (setupStatus === 'pending' || setupStatus === 'deferred');
  const showSetup = setupAvailable && (setupOpen ?? setupStatus === 'pending');
  useEffect(() => {
    if (data && setupOpen === null) setSetupOpen(setupStatus === 'pending');
  }, [data, setupOpen, setupStatus]);
  const controller = screen === 'controller' && !readOnly;
  const pageTitle = controller ? 'Match Controller' : { control: 'Match control', queuing: 'Queuing', announcer: 'Announcer', schedule: 'Schedule', teams: 'Teams', awards: 'Awards', volunteers: 'Volunteers', sponsors: 'Sponsors', setup: 'Settings' }[page] || 'Match control';
  usePageTitle(screen === 'audience' || screen === 'field' ? null : showSetup && !controller ? 'Event setup' : pageTitle, data?.event?.name);
  const [modal, setModal] = useState(null);
  useEffect(() => {
    setModal(null);
    setSetupOpen(null);
  }, [generation]);
  const clock = useServerClock(online);
  const { now } = clock;
  if (!data) return <div className="database-loading" role="status"><h1>Spark</h1><p>{notice || 'Loading event from the server…'}</p><Button onClick={() => window.location.reload()}>Reconnect</Button></div>;


  if (screen === 'field') return <FieldSetup data={data} generation={generation} save={save} clock={clock} online={online} streamHealthy={streamHealthy} notice={notice} dismissNotice={dismissNotice} initialField={query.get('field')} canControl={!readOnly} onDisplayField={setDisplayFieldId} />;
  if (screen === 'audience') return <React.Fragment key={generation}>
    <AudienceScreen data={data} now={now} online={online} />
    {query.get('audio') === '1' && <AudienceAudio data={data} clock={clock} />}
  </React.Fragment>;
  if (controller) return <MatchController key={generation} user={user} logout={logout} data={data} save={save} now={now}
    online={online} saving={saving} notice={notice} dismissNotice={dismissNotice} />;
  if (showSetup) return <EventSetup key={generation} data={data} revision={revision} generation={generation} saveConfirmed={saveConfirmed} online={online} saving={saving}
    notice={notice} onDone={() => { setSetupOpen(false); setPage('control'); }} />;

  const nav = [['control', 'Match control', 'dashboard'], ['queuing', 'Queuing', 'teams'], ['announcer', 'Announcer', 'microphone'], ['schedule', 'Schedule', 'schedule'], ['teams', 'Teams', 'teams'], ['awards', 'Awards', 'award'], ['volunteers', 'Volunteers', 'teams'], ['sponsors', 'Sponsors', 'handshake'], ['setup', 'Settings', 'settings']].filter(([key]) => !readOnly || ['announcer', 'schedule'].includes(key));
  const title = nav.find(([key]) => key === page)?.[1] || 'Match control';
  const resumeSetup = setupAvailable ? () => { setModal(null); setSetupOpen(true); } : undefined;
  const eventMatches = data.matches;
  const running = data.fields.filter(f => f.status === 'running' || f.status === 'countdown').length;
  const ready = data.fields.filter(f => f.status === 'ready').length;
  const go = (key) => { setPage(key); setModal(null); };
  const openDisplay = (type, params = {}) => {
    const defaults = type === 'audience' ? { audio: '1' } : {};
    const query = new URLSearchParams({ screen: type, ...defaults, ...params });
    window.open(`${location.origin}/?${query}`, '_blank', 'noopener');
  };

  return <div className="app-shell">{notice && <div className="event-notice" role="alert">{notice}<button aria-label="Dismiss notice" onClick={dismissNotice}>×</button></div>}
    <aside className="sidebar">
      <div className="brand"><Icon name="spark" size={26} /><span>Spark</span><span className="brand-chip">EVENT OPS</span></div>
      <div className="event-switch"><div className="event-avatar">S</div><div className="event-switch-copy"><b>{data.event.name}</b><span>Event workspace</span></div><span className="switch-caret">⌄</span></div>
      <div className="nav-label">EVENT</div>
      <nav className="nav-list">{nav.map(([key, label, icon]) => <button key={key} aria-label={label} title={label} aria-current={page === key ? 'page' : undefined} className={`nav-item ${page === key ? 'active' : ''}`} onClick={() => go(key)}><Icon name={icon} size={18} /><span>{label}</span>{key === 'control' && running > 0 && <i className="nav-live-dot" />}</button>)}</nav>
      <div className="sidebar-bottom"><div className="connection-card" role="status"><span className={`connection-dot ${online ? 'on' : ''}`} /><div><b>{online ? 'Event server connected' : 'Server disconnected'}</b><small>{!online ? 'Reconnect to make changes' : !streamHealthy ? 'Polling event updates' : saving ? 'Saving…' : 'Synced to Event'}</small></div></div><div className="user-card" tabIndex="0"><div className="user-avatar">{user.name[0]}</div><span><b>{user.name}</b><small>{user.role}</small></span><button className="sign-out button button-muted" onClick={logout}>Sign out</button></div></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="breadcrumb"><span>{data.event.name}</span><Icon name="chevron" size={14} /><b>{title}</b></div><div className="top-actions"><span className="date-pill"><span className="tiny-dot" /> Event day · {data.event.date}</span><button className="button button-muted" onClick={() => openDisplay('audience')}><Icon name="monitor" size={16} /> Audience display</button>{!readOnly && <span className="button button-primary top-save" role="status"><Icon name="check" size={15} /> {saving ? 'Saving…' : 'Saved to database'}</span>}</div></header>
      <ReadOnly.Provider value={readOnly}><fieldset className="event-controls" disabled={!online}><div className="content-wrap">{page === 'control' && <ControlPage key={generation} data={data} save={save} saving={saving} saveConfirmed={saveConfirmed} now={now} driftMs={clock.driftMs} online={online} setModal={setModal} openDisplay={openDisplay} go={go} resumeSetup={resumeSetup} />}{page === 'queuing' && !readOnly && <LiveQueue key={generation} {...{ data, now, online, Button, PageHeading }} openSettings={() => go('setup')} />}{page === 'announcer' && <AnnouncerPage key={generation} data={data} saveReadiness={saveReadiness} now={now} />}{page === 'schedule' && <SchedulePage data={data} save={save} now={now} setModal={setModal} />}{page === 'teams' && <TeamsPage data={data} save={save} setModal={setModal} />}{page === 'awards' && <AwardsPage data={data} save={save} setModal={setModal} />}{page === 'sponsors' && !readOnly && <SponsorsPage data={data} save={save} Button={Button} PageHeading={PageHeading} />}{page === 'setup' && <SetupPage key={generation} data={data} revision={revision} generation={generation} save={save} saveConfirmed={saveConfirmed} saveEventFile={saveEventFile} saving={saving} online={online} resumeSetup={resumeSetup} setModal={setModal} />}{page === 'volunteers' && !readOnly && <VolunteersPage currentUserId={user.id} refreshAuth={refreshAuth} />}</div></fieldset></ReadOnly.Provider>
    </main>
    {modal === 'setup-awards' ? <AwardSetup key={generation} awards={data.awards} online={online} saveConfirmed={saveConfirmed} close={() => setModal(null)} /> : modal && <Modal key={generation} type={modal} data={data} now={now} save={save} saveConfirmed={saveConfirmed} saveMatchEdit={saveMatchEdit} close={() => setModal(null)} setModal={setModal} openDisplay={openDisplay} />}
  </div>;
}

function PageHeading({ eyebrow, title, description, actions }) { return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{actions && <div className="heading-actions">{actions}</div>}</div>; }
function Button({ children, tone = 'default', icon, onClick, className = '', ...props }) { const readOnly = useContext(ReadOnly); if (readOnly) return null; return <button className={`button button-${tone} ${className}`} onClick={onClick} {...props}>{icon && <Icon name={icon} size={16} />}{children}</button>; }
function Status({ status }) { const labels = { running: 'Running', stopped: 'Match Aborted', countdown: 'Starting', ready: 'Ready', empty: 'No match', loaded: 'Loaded', scheduled: 'Scheduled', done: 'Completed', assigned: 'Assigned', next: 'On Deck', current: 'Up Next', cancelled: 'Cancelled', unassigned: 'Unassigned' }; return <span className={`status status-${status}`}>{(status === 'running' || status === 'countdown' || status === 'countingDown') && <i />}{labels[status] || scheduleItemStatuses[status] || status}</span>; }
function teamName(data, number, short = false) {
  if (number === tbdTeam) return tbdTeam;
  const team = teamById(data, number);
  return team ? short ? team.name : `${team.number} · ${team.name}` : 'Choose a team';
}
const matchSlotNumber = number => number && number !== tbdTeam ? number : '—';
const matchSlotName = (data, number, fallback) => number === tbdTeam ? tbdTeam : teamById(data, number)?.name || fallback;
const wildcardLabel = (match, side) => matchSideIsWildcard(match, side) ? ' · Wildcard' : '';
function matchLineupName(data, match, side, fallback) {
  return `${matchSlotName(data, match?.[`team${side}`], fallback) || ''}${wildcardLabel(match, side)}`;
}

function MatchTeams({ data, match }) {
  if (match?.type === 'Non Break Item') return null;
  if (match?.type === 'Test Match' && !match.teamA && !match.teamB) return <div className="match-teams"><span>No Teams</span></div>;
  const slot = side => <span><b className="team-number">{matchSlotNumber(match?.[`team${side}`])}</b>{matchLineupName(data, match, side, 'TBD')}</span>;
  return <div className="match-teams">{slot('A')}<em>vs</em>{slot('B')}</div>;
}
function confirmMatchStart(match, field, warnings, action = 'start', blocked = false) {
  const ready = action === 'ready';
  return new Promise(resolve => {
    const host = document.createElement('div');
    (document.fullscreenElement || document.body).appendChild(host);
    const root = createRoot(host);
    const previousFocus = document.activeElement;
    let settled = false;
    const finish = confirmed => {
      if (settled) return;
      settled = true;
      root.unmount(); host.remove(); previousFocus?.focus(); resolve(confirmed);
    };
    function StartWarningDialog() {
      const dialog = useRef(null);
      useEffect(() => { dialog.current.showModal(); }, []);
      return <dialog ref={dialog} className="match-start-dialog" aria-labelledby="match-start-title" aria-describedby="match-start-description" onCancel={event => { event.preventDefault(); finish(false); }}><section className="modal-card"><div className="modal-heading"><div><h2 id="match-start-title">{blocked ? (ready ? 'Cannot ready this match' : 'Cannot start this match') : ready ? 'Ready this match?' : 'Start this match?'}</h2><p id="match-start-description">{match.name} · {field.name}</p></div><button className="icon-button" aria-label="Close dialog" onClick={() => finish(false)}><Icon name="close" /></button></div><div className="match-start-warnings">{warnings.map(warning => <p key={warning}><Icon name="alert" size={18} /><span>{warning}</span></p>)}</div><p>{blocked ? 'Resolve these issues before continuing.' : ready ? 'This match is not ready to start. Are you sure that you want to mark it as ready?' : 'There are issues preventing starting the match. Are you absolutely sure that you want to start this match?'}</p><div className="modal-actions"><Button tone="muted" autoFocus onClick={() => finish(false)}>{blocked ? 'Close' : 'Cancel'}</Button>{!blocked && <Button tone="danger" icon={ready ? 'check' : 'play'} onClick={() => finish(true)}>{ready ? 'Ready Anyway' : 'Force Start Match'}</Button>}</div></section></dialog>;
    }
    root.render(<StartWarningDialog />);
  });
}

async function connectedFieldDisplays(fallback = []) {
  try {
    const response = await fetch('/api/field-displays', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
    const displays = response.ok && await response.json();
    return Array.isArray(displays) ? displays : fallback;
  } catch { return fallback; }
}

async function requestMatchAction(data, save, fieldId, action, options) {
  const field = fieldById(data, fieldId);
  const match = matchById(data, field?.currentMatch);
  if (!field || !match) return;
  const ready = action === 'ready';
  if (!ready && (field.status !== 'ready' || match.status !== 'ready' || data.fields.some(isActiveField))) return;
  const breakBlocker = matchBreakBlocker(data);
  const blockers = ready ? matchReadyBlockers(data, fieldId) : [matchTbdBlocker(match), breakBlocker].filter(Boolean);
  if (blockers.length) { await confirmMatchStart(match, field, blockers, action, true); return; }
  let displays = match.type === 'Test Match' ? [] : await connectedFieldDisplays();
  const warnings = match.type === 'Test Match' ? [] : matchStartWarnings(data, fieldId, displays);
  if (warnings.length) {
    if (!await confirmMatchStart(match, field, warnings, action)) return;
    displays = await connectedFieldDisplays();
  }
  let changed = [];
  save(previous => {
    const latestField = fieldById(previous, fieldId);
    const latestMatch = matchById(previous, latestField?.currentMatch);
    if (latestMatch?.id !== match.id || latestMatch.type !== match.type || latestField.status !== field.status ||
        latestMatch.status !== match.status || previous.audience.currentFieldId !== data.audience.currentFieldId) {
      changed = ['The staged match changed. Check the current field and try again.'];
      return previous;
    }
    const teamBlocker = matchTbdBlocker(latestMatch);
    if (teamBlocker) {
      changed = [teamBlocker];
      return previous;
    }
    if (latestMatch.type !== 'Test Match') {
      changed = matchStartWarnings(previous, fieldId, displays).filter(warning => !warnings.includes(warning));
      if (changed.length) return previous;
    }
    return ready ? readyMatch(previous, fieldId) : startMatch(previous, fieldId, Date.now(), options);
  });
  if (changed.length) await confirmMatchStart(match, field, changed, action, true);
}

function FieldTimer({ field, match, data, now, small = false }) {
  const remaining = matchSecondsRemaining(field?.startAt, matchDuration(field, data.event), now);
  const countdown = secondsRemaining(field?.countdownUntil, now);
  return <span className={`timer ${small ? 'timer-small' : ''} ${remaining !== null && remaining <= 30 && field?.status === 'running' ? 'timer-warning' : ''}`}>{field?.status === 'ready' && match?.status === 'ready' ? fmt(data.event.matchLength) : field?.status === 'countdown' ? fmt(countdown) : field?.status === 'running' ? fmt(remaining) : '--:--'}</span>;
}

function requestBreakStart(data, item, now, save, setModal) {
  try {
    const reference = now ?? Date.now();
    if (scheduleBreakTimer(item, data, reference).endDeadlineAt <= reference) {
      setModal(`edit-break:${item.id}:late-start`);
      return;
    }
    save(previous => setBreakStatus(previous, item.id, 'running'));
  } catch (error) { window.alert(error.message); }
}

function AnnouncerPage({ data, now, saveReadiness }) {
  const [approvalError, setApprovalError] = useState('');
  const [approving, setApproving] = useState(false);
  const approve = async match => {
    setApproving(true); setApprovalError('');
    const result = await saveReadiness(match.id, !match.announcerReady);
    if (!result.ok) setApprovalError(result.error);
    setApproving(false);
  };
  const readinessControl = match => canAnnouncerReady(data, match?.id) && <div className="announcer-card-footer"><button type="button" className={`button announcer-toggle ${match.announcerReady ? 'is-ready' : 'not-ready'}`} disabled={approving} aria-pressed={!!match.announcerReady} onClick={() => approve(match)}>{match.announcerReady ? 'Announcer Ready' : 'Announcer Not Ready'}</button></div>;
  const selectedField = data.fields.find(field => field.status === 'ready' && matchById(data, field.currentMatch)?.status === 'ready') || audienceField(data);
  const selectedMatch = matchById(data, selectedField?.currentMatch);
  const current = selectedMatch && !['done', 'scheduled', 'next'].includes(selectedMatch.status) ? selectedMatch : null;
  const currentField = current ? selectedField : null;
  const candidates = sortMatchesByTime(data.matches.filter(match => match.id !== current?.id && ['next', 'current', 'ready', 'loaded', 'scheduled'].includes(match.status)));
  const next = candidates.find(match => match.status === 'next') || candidates.find(match => ['current', 'ready'].includes(match.status)) || candidates[0];
  const activeBreak = activeScheduleBreak(data, now);
  const nextBreak = activeBreak || (data.breaks || []).filter(item => !item.endedAt && !['done', 'cancelled'].includes(item.status) && !item.startedAt)
    .sort((a, b) => (a.status === 'next' ? -1 : b.status === 'next' ? 1 : breakStartOrder(data, a) - breakStartOrder(data, b)))[0];
  const matchup = (match, field, empty) => match ? <>
    <div className="announcer-match-heading"><h3>{match.name}</h3><Status status={match.status} /></div>
    <p>{match.type === 'Non Break Item' ? 'Event' : field?.name || 'Field unassigned'}{match.time ? ` · ${match.time}` : ''} · {match.type}</p>
    {match.type !== 'Non Break Item' && <div className="announcer-teams">{[match.teamA, match.teamB].map((number, index) => <div className="announcer-team" key={index}><small>TEAM {index === 0 ? 'A' : 'B'}</small><strong>{matchSlotNumber(number)}</strong><b>{matchLineupName(data, match, index === 0 ? 'A' : 'B', 'TBD')}</b></div>)}</div>}
  </> : <p className="clean-empty">{empty}</p>;
  return <><PageHeading eyebrow="LIVE EVENT" title="Announcer" description="Current teams, the next matchup, and the next break. Updates live with match control." />
    {approvalError && <p className="auth-error" role="alert">{approvalError}</p>}<div className="announcer-layout">
      <section className="panel announcer-card"><div className="panel-heading"><h2>Current match</h2>{currentField && <FieldTimer field={currentField} match={current} data={data} now={now} />}</div>{matchup(current, currentField, activeBreak ? 'The event is on break.' : 'No current match.')}{readinessControl(current)}</section>
      <section className="panel announcer-card"><div className="panel-heading"><h2>Up next</h2></div>{matchup(next, data.fields.find(field => field.currentMatch === next?.id) || fieldById(data, next?.fieldId), 'No upcoming matches.')}{readinessControl(next)}{nextBreak?.status === 'next' && <p className="announcer-note">Break On Deck before the next matchup: {nextBreak.title}</p>}</section>
      <section className="panel announcer-card announcer-break"><div className="panel-heading"><h2>{activeBreak ? 'Current break' : 'Next break'}</h2>{nextBreak?.status === 'next' && <Status status="next" />}</div>{nextBreak ? <><h3>{nextBreak.title}</h3><p>{nextBreak.meal ? 'Meal break' : 'Break'}{hasBreakStartTime(nextBreak) ? ` · From ${nextBreak.startTime}` : ` · After ${matchById(data, nextBreak.afterMatchId)?.name || 'unscheduled match'}`} · Until {nextBreak.endTime}</p>{activeBreak && <strong className="timer">{fmt(breakSecondsRemaining(activeBreak, now, data.event))}</strong>}</> : <p className="clean-empty">No upcoming breaks.</p>}</section>
    </div>
  </>;
}

function MatchVisibilityControl({ data, field, save }) {
  const readOnly = useContext(ReadOnly);
  if (readOnly) return null;
  const selected = matchVisibility(data, field.id);
  const options = [
    { value: 'current', label: 'Up Next', update: currentMatch },
    { value: 'next', label: 'On Deck', update: nextUpMatch },
    { value: 'loaded', label: 'Hidden', update: hideMatch }
  ];
  return <div className="match-visibility-control" role="radiogroup" aria-label={`${field.name} match visibility`}>
    {options.map(option => {
      const blocker = matchVisibilityBlocker(data, field.id, option.value);
      return <label key={option.value} className={`button button-ready match-visibility-option ${selected === option.value ? 'is-selected' : ''} ${blocker ? 'is-disabled' : ''}`} title={blocker || undefined}>
        <input type="radio" name={`match-visibility-${field.id}`} value={option.value} checked={selected === option.value} disabled={!!blocker} aria-label={option.label} onChange={() => save(previous => option.update(previous, field.id))} />
        <span>{option.label}</span>
      </label>;
    })}
  </div>;
}

function AudienceSourceSwitcher({ data, save, displayMode, displayMatch, activeField, activeBreak }) {
  const sources = [['live', 'Live'], ['prematch', 'Pre-match'], ['schedule', 'Schedule'], ['sponsors', 'Sponsors'], ['awards', 'Awards'], ['blank', 'Blank'], ['countdown', 'Countdown']];
  if (activeBreak) sources.push(['break', 'Break']);
  return <div className="audience-sources" role="group" aria-label="Audience sources">
    {sources.map(([mode, label]) => {
      const reason = audienceSourceBlocker(data, mode, displayMatch, activeField, activeBreak);
      return <button key={mode} type="button" aria-pressed={displayMode === mode} disabled={!!reason} title={reason} onClick={() => save(previous => selectAudienceSource(previous, mode))}>{label}</button>;
    })}
  </div>;
}

function useConnectedDisplays() {
  const [displays, setDisplays] = useState(null);
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      const ids = await connectedFieldDisplays(null);
      if (!disposed) setDisplays(ids);
    };
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);
  return displays;
}

const controllerLabels = {
  empty: 'No match', loaded: 'Hidden', next: 'On Deck', current: 'Up Next',
  ready: 'Ready', countdown: 'Starting', running: 'Running', done: 'Finished', error: 'Timer error'
};

function controllerStatus(data, field, match) {
  if (!match) return 'empty';
  if (match.status === 'done') return 'done';
  if (isActiveField(field) || field.status === 'error') return field.status;
  if (field.status === 'ready' && match.status === 'ready') return 'ready';
  return matchVisibility(data, field.id);
}

function ControllerMatch({ data, field, match, now }) {
  if (!match) return <strong>Nothing loaded yet</strong>;
  const duration = matchDuration(field, data.event);
  let seconds = match.status === 'done' ? 0 : duration;
  if (field?.status === 'running') seconds = matchSecondsRemaining(field.startAt, duration, now);
  if (field?.status === 'countdown') seconds = secondsRemaining(field.countdownUntil, now);
  const teams = ['A', 'B'].flatMap(side => {
    const number = match[`team${side}`];
    if (!number) return [];
    if (number === tbdTeam) return [tbdTeam];
    return [[number, matchLineupName(data, match, side)].filter(Boolean).join(' ')];
  });
  return <>
    <strong>{match.name}{field?.currentMatch === match.id && <> · <time>{fmt(seconds)}</time></>}</strong>
    <span>{teams.join(' · ') || 'No teams assigned'}</span>
  </>;
}

function AbortMatchControl({ field, match, duration, onAbort }) {
  const dialog = useRef(null);
  const cancel = useRef(null);
  const close = () => dialog.current.close();
  return <>
    <button data-tone="danger" onClick={() => {
      dialog.current.showModal();
      cancel.current.focus();
    }}>Abort Match</button>
    {createPortal(
      <dialog ref={dialog} className="match-start-dialog mc-abort" aria-labelledby="abort-title" aria-describedby="abort-description">
        <section className="modal-card">
          <div className="modal-heading">
            <div>
              <h2 id="abort-title">Abort match?</h2>
              <p>{match.name} · {field.name}</p>
            </div>
            <button className="icon-button" aria-label="Close dialog" onClick={close}><Icon name="close" /></button>
          </div>
          <p id="abort-description">This will stop the {field.status === 'countdown' ? 'countdown' : 'match'}, reset the timer to {fmt(duration)}, and return the match to Up Next.</p>
          <div className="modal-actions">
            <button ref={cancel} className="button button-muted" onClick={close}>Cancel</button>
            <Button tone="danger" icon="stop" onClick={() => { close(); onAbort(); }}>Abort Match</Button>
          </div>
        </section>
      </dialog>, document.body
    )}
  </>;
}

function ControllerActions({ data, field, match, queued, status, save }) {
  const update = transition => save(previous => {
    const latest = fieldById(previous, field.id);
    if (!latest || latest.currentMatch !== field.currentMatch || latest.status !== field.status) return previous;
    return transition(previous, field.id);
  });
  const action = (label, tone, press, reason) =>
    <button key={label} data-tone={tone} disabled={!!reason} title={reason} onClick={press}>{label}</button>;
  if (!match) {
    if (field.loadedBreakId) return <p>Clear the break at Match control first.</p>;
    return queued && action('Load', 'load', () => update(previous => loadMatch(previous, queued.id, field.id)));
  }
  if (status === 'done') return action('Clear', 'clear', () => update(discardMatch));
  if (isActiveField(field)) return <AbortMatchControl key={matchClockKey(field)} field={field} match={match}
    duration={matchDuration(null, data.event)} onAbort={() => update(abortMatch)} />;
  if (status === 'ready') {
    const teamBlocker = matchTbdBlocker(match);
    return <>
      {action('Start', 'go', () => requestMatchAction(data, save, field.id, 'start', { holdFinished: true }), teamBlocker)}
      {teamBlocker && <small>{teamBlocker}</small>}
      {action('Unready', 'danger', () => update(unreadyMatch))}
    </>;
  }
  const stages = [['loaded', hideMatch], ['next', nextUpMatch], ['current', currentMatch]];
  const blockers = status === 'current' ? matchReadyBlockers(data, field.id) : [];
  return <>
    {stages.filter(([stage]) => stage !== status).map(([stage, transition]) =>
      action(controllerLabels[stage], stage, () => update(transition), matchVisibilityBlocker(data, field.id, stage)))}
    {status === 'current' && !blockers.length && action('Ready', 'go', () => requestMatchAction(data, save, field.id, 'ready'))}
    {blockers.length > 0 && <small>{blockers[0]}</small>}
  </>;
}

function ControllerProfile({ user, logout }) {
  const taps = useRef([]);
  const [signingOut, setSigningOut] = useState(false);
  const tapAvatar = async () => {
    const now = performance.now();
    taps.current = taps.current.filter(time => now - time <= 1000);
    taps.current.push(now);
    if (taps.current.length < 3) return;
    taps.current = [];
    setSigningOut(true);
    await logout();
    setSigningOut(false);
  };
  const initials = user.name.split(/\s+/).map(part => part[0]).join('').toUpperCase();
  return <div className="mc-profile">
    <span>{user.name}</span>
    <button className="user-avatar" disabled={signingOut} onClick={tapAvatar}
      title="Triple-tap to sign out" aria-label="Triple-tap to sign out">{initials}</button>
  </div>;
}

function ControllerEventName({ name }) {
  const timer = useRef(null);
  const cancelHold = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => {
    window.addEventListener('blur', cancelHold);
    return () => {
      window.removeEventListener('blur', cancelHold);
      cancelHold();
    };
  }, [cancelHold]);
  const openDesk = () => location.assign('/');
  const startHold = event => {
    if (!event.isPrimary || event.button !== 0) return;
    cancelHold();
    event.currentTarget.setPointerCapture(event.pointerId);
    timer.current = setTimeout(openDesk, 1000);
  };
  const checkHold = event => {
    if (timer.current === null) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) cancelHold();
  };
  return <h1><button type="button" title="Hold to return to Spark"
    onPointerDown={startHold} onPointerMove={checkHold} onPointerUp={cancelHold}
    onPointerCancel={cancelHold} onLostPointerCapture={cancelHold}
    onContextMenu={event => event.preventDefault()}
    onClick={event => { if (event.detail === 0) openDesk(); }}>{name}</button></h1>;
}

function MatchController({ user, logout, data, save, now, online, saving, notice, dismissNotice }) {
  const [selection, select] = useState({});
  const displays = useConnectedDisplays();
  const field = fieldById(data, selection.fieldId) || data.fields[0];
  const match = matchById(data, field?.currentMatch);
  const status = controllerStatus(data, field, match);
  const activeField = data.fields.find(isActiveField);
  const activeBreak = activeScheduleBreak(data, now);
  const loadedFields = new Map(data.fields.filter(item => item.currentMatch).map(item => [item.currentMatch, item]));
  const schedule = sortMatchesByTime(data.matches.filter(item => item.type !== 'Non Break Item' &&
    (item.status === 'scheduled' || loadedFields.has(item.id))));
  const queue = schedule.filter(item => !loadedFields.has(item.id) &&
    (item.fieldId === field?.id || !fieldById(data, item.fieldId)));
  const queued = queue.find(item => item.id === selection.matchId) || queue[0];
  const shown = match || queued;
  const tapScheduleMatch = (item, assigned) => {
    const fieldId = assigned?.id ?? field.id;
    const canLoad = online && !saving && assigned && assigned.id === item.fieldId &&
      !assigned.currentMatch && !assigned.loadedBreakId && !isActiveField(assigned) && item.status === 'scheduled';
    const tappedAt = performance.now();
    const doubleTap = canLoad && selection.matchId === item.id && selection.fieldId === fieldId &&
      selection.tappedAt != null && tappedAt - selection.tappedAt <= 450;
    select({ fieldId, matchId: item.id, tappedAt: canLoad && !doubleTap ? tappedAt : null });
    if (!doubleTap) return;
    save(previous => {
      const target = fieldById(previous, fieldId);
      const scheduled = matchById(previous, item.id);
      if (!target || target.currentMatch || target.loadedBreakId || scheduled?.fieldId !== fieldId ||
          scheduled.status !== 'scheduled' || previous.fields.some(candidate => candidate.currentMatch === item.id)) return previous;
      return loadMatch(previous, item.id, fieldId);
    });
  };
  const accent = data.audience.accentColor && validAudienceAccentColor(data.audience.accentColor)
    ? data.audience.accentColor : '#2f765c';
  return <main className="match-controller" aria-label="Match Controller">
    <header className="mc-topbar" style={{ backgroundColor: accent, color: inkOn(accent) }}>
      <ControllerEventName name={data.event.name} />
      <ControllerProfile user={user} logout={logout} />
    </header>
    {notice && <div className="event-notice" role="alert">{notice}<button aria-label="Dismiss notice" onClick={dismissNotice}>×</button></div>}
    <div className="mc-left">
      <section className="mc-fields" aria-label="Fields">
        {data.fields.map(candidate => {
          const loaded = matchById(data, candidate.currentMatch);
          const stage = controllerStatus(data, candidate, loaded);
          return <button key={candidate.id} data-stage={stage} aria-pressed={candidate === field} onClick={() => select({ fieldId: candidate.id })}>
            <span className="mc-name"><i style={{ background: candidate.color }} />{candidate.name}
              <span className="mc-badge">{controllerLabels[stage]}</span>
            </span>
            {online && displays && !displays.includes(candidate.id) && <span className="mc-warning"><Icon name="alert" size={16} /> No Display Connected</span>}
            <ControllerMatch key={loaded?.id} data={data} field={candidate} match={loaded} now={now} />
          </button>;
        })}
        {!field && <p>Add fields in Settings to run matches.</p>}
      </section>
      <section className="mc-panel">
        <h2>Schedule</h2>
        <div className="mc-list">
          {schedule.map(item => {
            const loaded = loadedFields.get(item.id);
            const assigned = loaded || fieldById(data, item.fieldId);
            return <button key={item.id} aria-pressed={item === shown} disabled={!field}
              style={loaded ? { '--field-color': loaded.color } : undefined}
              onClick={() => tapScheduleMatch(item, assigned)}>
              <span><ControllerMatch data={data} match={item} /></span>
              <code>{assigned?.name || 'Unassigned'}</code>
            </button>;
          })}
          {!schedule.length && <p>No matches queued</p>}
        </div>
      </section>
    </div>
    <div className="mc-right">
      <section className="mc-control">
        <header data-stage={status}>
          <h2 key={field?.id}>{field?.name || 'Match Controller'}</h2>
          <span key={status}>{controllerLabels[status]}</span>
        </header>
        <div className="mc-details" key={shown?.id}>
          {field && shown ? <ControllerMatch data={data} field={field} match={shown} now={now} /> : <strong>No matches queued</strong>}
        </div>
        <fieldset className="mc-actions" disabled={!online || saving}>
          {field && <ControllerActions {...{ data, field, match, queued, status, save }} />}
        </fieldset>
      </section>
      <section className="mc-panel mc-audience">
        <h2>Audience controls <small role="status">{!online ? 'Server disconnected' : saving ? 'Saving…' : ''}</small></h2>
        <fieldset disabled={!online || saving}>
          <AudienceSourceSwitcher data={data} save={save} displayMode={audienceDisplayMode(data, activeField, activeBreak)}
            displayMatch={matchById(data, audienceField(data)?.currentMatch)} activeField={activeField} activeBreak={activeBreak} />
        </fieldset>
      </section>
    </div>
  </main>;
}

function ControlPage({ data, save, saving, saveConfirmed, now, driftMs, online, setModal, openDisplay, go, resumeSetup }) {
  const timingErrorLimit = data.event.timeErrorLimit ?? freshEvent().event.timeErrorLimit;
  const connectedDisplays = useConnectedDisplays() ?? [];
  const running = data.fields.filter(f => f.status === 'running' || f.status === 'countdown').length;
  const ready = data.fields.filter(f => f.status === 'ready').length;
  const activeField = data.fields.find(isActiveField);
  const readyField = data.fields.find(field => field.status === 'ready' && data.matches.some(match => match.id === field.currentMatch && match.status === 'ready'));
  const activeBreak = activeScheduleBreak(data, now);
  const assigned = data.fields.filter(f => f.currentMatch).map(f => f.currentMatch);
  const upcomingMatches = data.matches.filter(match => match.status === 'next' || match.status === 'scheduled' && !assigned.includes(match.id))
    .map(match => ({ kind: 'match', match, order: match.countdownStartedAt ? -5 : match.status === 'next' ? -3 : matchTimeOrder(match) }));
  const upcomingBreaks = (data.breaks || []).flatMap(scheduleBreak => {
    const afterMatch = matchById(data, scheduleBreak.afterMatchId);
    if ((!afterMatch && !hasBreakStartTime(scheduleBreak)) || scheduleBreak.endedAt || ['done', 'cancelled'].includes(scheduleBreak.status)) return [];
    // Keep an On Deck break available even when its planned end time has passed.
    if (now !== null && scheduleBreak.status !== 'next' && (scheduleBreak.startedAt && breakSecondsRemaining(scheduleBreak, now, data.event) <= 0 || !scheduleBreak.startedAt && (afterMatch?.status === 'done' || !afterMatch) && scheduledSecondsRemaining({ time: scheduleBreak.endTime }, now, data.event) === 0)) return [];
    return [{ kind: 'break', scheduleBreak, afterMatch, order: scheduleBreak.status === 'next' ? -4 : scheduleBreak.startedAt ? -2 : afterMatch?.status === 'done' ? -1 : breakStartOrder(data, scheduleBreak) }];
  });
  const upcoming = [...upcomingMatches, ...upcomingBreaks].sort((a, b) => a.order - b.order).slice(0, 3);
  const updateField = (fieldId, updates) => {
    const current = data.fields.find(f => f.id === fieldId);
    const matchId = updates.currentMatch ?? current?.currentMatch;
    save(prev => ({ ...prev, fields: prev.fields.map(f => f.id === fieldId ? { ...f, ...updates } : f), matches: prev.matches.map(m => m.id === matchId ? { ...m, status: updates.status === 'running' ? 'running' : updates.status === 'empty' ? 'scheduled' : 'loaded' } : m), audience: updates.status === 'running' && prev.event.switchToLive ? { ...prev.audience, mode: 'live' } : prev.audience }));
  };
  const displayField = audienceField(data);
  const displayMatch = matchById(data, displayField?.currentMatch);
  const displayMode = audienceDisplayMode(data, activeField, activeBreak);
  const countdown = displayMode === 'countdown' ? audienceCountdownItem(data) : null;
  const actionAll = status => {
    if (status === 'running') {
      const next = data.fields.find(f => f.status === 'ready' && f.currentMatch);
      if (next) requestMatchAction(data, save, next.id, 'start');
    } else save(previous => previous.fields.filter(isActiveField).reduce((state, field) => abortMatch(state, field.id), previous));
  };
  const targetField = match => fieldById(data, match.fieldId) || data.fields.find(f => !f.currentMatch) || data.fields[0];
  const openMatch = match => { const field = targetField(match); if (field) save(previous => loadMatch(previous, match.id, field.id)); };
  const startBreak = scheduleBreak => requestBreakStart(data, scheduleBreak, now, save, setModal);
  const stopBreak = scheduleBreak => save(previous => completeBreak(previous, scheduleBreak.id));
  const canStartBreak = item => (!item.afterMatch || item.afterMatch.status === 'done') && !activeField && !readyField && !activeBreak;
  const renderUpcoming = item => {
    if (item.kind === 'break') {
      const isRunning = activeBreak?.id === item.scheduleBreak.id;
      const canStart = canStartBreak(item);
      return <div className="upcoming-row upcoming-break-row" key={`break-${item.scheduleBreak.id}`}><div className="upcoming-time">{isRunning ? fmt(breakSecondsRemaining(item.scheduleBreak, now, data.event)) : item.scheduleBreak.endTime}</div><div className="upcoming-info"><b>{item.scheduleBreak.title}</b><small>{item.afterMatch ? `After ${item.afterMatch.name}` : `Starts at ${item.scheduleBreak.startTime}`}{matchAfterBreak(data, item.scheduleBreak) ? ` · Then ${matchAfterBreak(data, item.scheduleBreak).name}` : ''}</small></div><span className="field-tag">{item.scheduleBreak.meal ? 'Meal' : 'Break'}</span>{!isRunning && <Button tone="ready" disabled={item.scheduleBreak.status === 'next'} onClick={() => save(previous => onDeckBreak(previous, item.scheduleBreak.id))}>On Deck</Button>}{isRunning ? <Button tone="danger-soft" icon="stop" onClick={() => stopBreak(item.scheduleBreak)}>Stop Break</Button> : <Button tone="muted" disabled={!canStart} title={!canStart ? activeBreak ? 'Another break is already running' : activeField || readyField ? 'Stop or start the current match before beginning this break' : 'This break is available after its match is completed' : undefined} onClick={() => startBreak(item.scheduleBreak)}>Start break</Button>}<Button tone="quiet" onClick={() => setModal(`edit-break:${item.scheduleBreak.id}`)}>Edit</Button><Button tone="danger-soft" onClick={() => setModal(`delete-break:${item.scheduleBreak.id}`)}>Delete</Button></div>;
    }
    const match = item.match;
    if (match.type === 'Non Break Item') return <div className="upcoming-row" key={match.id}><div className="upcoming-time"><Icon name="clock" size={14} />{match.time}</div><div className="upcoming-info"><b>{match.name}</b><small>Non Break</small></div><Button tone="primary" className="start-countdown-button" icon="clock" disabled={!!match.countdownStartedAt} onClick={() => save(previous => startScheduleItemCountdown(previous, match.id))}>{match.countdownStartedAt ? 'Countdown Active' : 'Start Countdown'}</Button><Button tone="ready" className="item-on-deck-button" disabled={match.status === 'next'} onClick={() => save(previous => onDeckScheduleItem(previous, match.id))}>On Deck</Button><Button tone="danger-soft" className="item-dismiss-button" onClick={() => save(previous => dismissScheduleItem(previous, match.id))}>Dismiss</Button></div>;

    return <div className="upcoming-row" key={`match-${match.id}`}><div className="upcoming-time"><Icon name="clock" size={14} />{match.time}</div><div className="upcoming-info"><b>{match.name}</b><MatchTeams data={data} match={match} /></div><span className="field-tag">{fieldById(data, match.fieldId)?.name || 'Unassigned'}</span><Button tone="muted" disabled={match.status === 'next' || !targetField(match) || isActiveField(targetField(match))} title={isActiveField(targetField(match)) ? `Stop the match on ${targetField(match).name} before loading another` : undefined} onClick={() => openMatch(match)}>{match.status === 'next' ? 'On Deck' : 'Load'}</Button></div>;
  };
  return <>
    <PageHeading eyebrow="LIVE EVENT" title="Match control" description="Keep every field moving. Start, stop, and prepare matches from one place." actions={<>{resumeSetup && <Button tone="muted" onClick={resumeSetup}>Resume event setup</Button>}<Button tone="default" icon="bolt" onClick={() => setModal('quick-menu')}>Quick Actions</Button></>} />
    {driftMs !== null && driftMs > timingErrorLimit && <p className="timing-drift-warning" role="alert">
      <Icon name="alert" size={18} />
      <span><strong>Timer drift warning.</strong> The timer drifted by {Math.ceil(driftMs)} ms since the previous sync, exceeding the {timingErrorLimit} ms limit.</span>
    </p>}
    <div className="stat-row"><div className="stat-card"><span>FIELDS RUNNING</span><b>{running} <small>/ {data.fields.length}</small></b><i className="stat-mark green">↗</i></div><div className="stat-card"><span>READY TO START</span><b>{ready}</b><i className="stat-mark lilac">◷</i></div><div className="stat-card"><span>MATCHES LEFT</span><b>{data.matches.filter(m => m.status !== 'done').length}</b><i className="stat-mark amber">▦</i></div><div className="stat-card"><span>TEAMS CHECKED IN</span><b>{data.teams.length}<small> teams</small></b><i className="stat-mark coral">✳</i></div></div>

    <div className="control-matches-column"><section className="section-block"><div className="section-head"><div><h2>Fields <span className="live-count"><i /> LIVE</span></h2><p>Field timers update across all connected screens.</p></div><div className="inline-actions"><Button tone="muted" onClick={() => actionAll('running')} disabled={!ready || !!activeField}><Icon name="play" size={14} /> Start next ready</Button><Button tone="muted" onClick={() => actionAll('ready')} disabled={!running}><Icon name="stop" size={14} /> Stop all</Button></div></div>
    <div className="field-grid">{data.fields.map(field => { const match = matchById(data, field.currentMatch); const isReady = field.status === 'ready' && match?.status === 'ready'; const isCurrent = data.audience.currentFieldId === field.id; const cardStatus = !match ? 'empty' : field.status === 'ready' && match.status === 'loaded' ? 'loaded' : field.status; return <article key={field.id} className={`field-card field-card-${cardStatus} ${!connectedDisplays.includes(field.id) ? 'field-no-display' : ''}`}><div className="field-card-head"><div className="field-name"><span className="field-color" style={{ background: field.color }} />{field.name}<Status status={cardStatus} />{!connectedDisplays.includes(field.id) && <span className="no-display-warning"><Icon name="alert" size={14} />No Display Connected</span>}{data.event.announcerOK && match && match.type !== 'Test Match' && (isReady || isCurrent && ['loaded', 'next', 'current', 'stopped'].includes(field.status) && ['loaded', 'next', 'current', 'stopped'].includes(match.status)) && !match.announcerReady && <span className="no-display-warning announcer-field-status" role="status"><Icon name="alert" size={14} />Announcer Not Ready</span>}</div><button className="icon-button" aria-label="Field actions" onClick={() => setModal(`field:${field.id}`)}><Icon name="more" size={17} /></button></div>{match ? <><div className={`match-label ${match.type === 'Test Match' ? 'test-match-label' : ''}`}>{match.name}{match.type === 'Test Match' && <span className="test-match-badge">Test Match</span>}</div><MatchTeams data={data} match={match} /><div className="field-card-bottom"><FieldTimer field={field} match={match} data={data} now={now} /><div className="field-buttons">{match.type === 'Non Break Item' ? <><Button tone="ready" onClick={() => save(previous => onDeckScheduleItem(previous, match.id))}>On Deck</Button><Button tone="danger-soft" className="item-dismiss-button" onClick={() => save(previous => dismissScheduleItem(previous, match.id))}>Dismiss</Button></> : <>{field.status === 'running' || field.status === 'countdown' ? <Button tone="danger-soft" icon="stop" onClick={() => save(previous => abortMatch(previous, field.id))}>Stop match</Button> : isReady ? <><Button tone="primary" icon="play" disabled={!!activeField} title={activeField ? `Stop the match on ${activeField.name} first` : matchBreakBlocker(data) || undefined} onClick={() => requestMatchAction(data, save, field.id, 'start')}>Start match</Button><Button tone="danger-soft" className="unready-button" onClick={() => save(previous => unreadyMatch(previous, field.id))}>Un-Ready</Button></> : isCurrent ? <Button tone="primary" onClick={() => requestMatchAction(data, save, field.id, 'ready')}>Ready</Button> : null}{!isReady && !isActiveField(field) && <><MatchVisibilityControl data={data} field={field} match={match} save={save} /><button className="button button-quiet" disabled={isActiveField(field)} title={isActiveField(field) ? "Stop the match before unloading" : undefined} onClick={() => save(previous => discardMatch(previous, field.id))}>{field.status === 'stopped' ? 'Discard' : 'Unload'}</button></>}</>}</div></div></> : <div className="empty-field"><div className="empty-field-icon">＋</div><div><b>Nothing loaded yet</b><span>Prepare this field for the next match.</span></div><Button tone="ready" onClick={() => setModal(`load:${field.id}`)}>Load match</Button></div>}</article>; })}</div>
    </section><section className="panel upcoming-panel"><div className="panel-heading"><div><h2>Up next</h2><p>Matches and breaks in the schedule</p></div><button className="text-button" onClick={() => go('schedule')}>Full schedule <Icon name="arrow" size={14} /></button></div>{upcoming.length ? upcoming.map(renderUpcoming) : <div className="clean-empty">Everything is loaded. Add the next matches from Schedule.</div>}</section></div>
    <div className="lower-grid"><aside className="display-controls-rail"><section className="panel audience-panel"><div className="panel-heading"><div><h2>Audience display</h2><p>What the room sees right now</p></div><span className="display-ready"><i /> READY</span></div><AudienceScreen data={data} now={now} online={online} preview /><p className="audience-follow-note">{displayMode === 'results' ? 'Showing the revealed match scores.' : displayMode === 'sponsors' ? 'Sponsor images, names, and taglines scroll automatically in a loop.' : displayMode === 'schedule' ? 'Showing the next seven items with the active event timer.' : displayMode === 'countdown' ? (countdown ? `Showing the countdown for ${countdown.name}.` : 'Start a countdown from Up next to show it here.') : activeField ? `Following ${activeField.name}. Stop this match to start another field.` : activeBreak ? `${activeBreak.title} ends in ${fmt(breakSecondsRemaining(activeBreak, now, data.event))}.` : "Select Up Next to choose the match shown on the audience display."}</p><AudienceSourceSwitcher data={data} save={save} displayMode={displayMode} displayMatch={displayMatch} activeField={activeField} activeBreak={activeBreak} /><Button tone="muted" icon="monitor" className="open-display-button" onClick={() => openDisplay('audience')}>Open audience window with sound <Icon name="arrow" size={14} /></Button><Button tone="muted" className="open-display-button" onClick={() => openDisplay('audience', { audio: '0' })}>Open silent broadcast window</Button></section>
      <CloudCheckIns data={data} online={online} />
      {data.event.nexusEnabled === true && <NexusBoundary><NexusResultsQueue Button={Button} data={data} online={online} saving={saving} saveConfirmed={saveConfirmed}
        activeField={activeField} activeBreak={activeBreak} displayMode={displayMode} openSettings={() => go('setup')} /></NexusBoundary>}
      {data.fields.some(field => field.mode === 'awards') && <section className="control-awards"><div className="section-head"><div><h2>Awards mode</h2><p>All field screens are showing awards.</p></div><Button tone="muted" onClick={() => save(p => ({ ...p, fields: p.fields.map(f => ({ ...f, mode: 'matches' })), audience: { ...p.audience, awardsMode: false, mode: 'blank', awardPresentation: 'hidden' } }))}>Return to matches</Button></div><AwardPresenter data={data} save={save} /></section>}</aside></div>
  </>;
}

function scheduleItemAction(item, now, event) {
  if (['done', 'cancelled'].includes(item.status)) return null;
  if (item.countdownStartedAt || (item.status === 'next' && scheduledSecondsRemaining(item, now, event) === 0)) {
    return { label: 'Dismiss', tone: 'danger-soft', apply: state => dismissScheduleItem(state, item.id) };
  }
  if (item.status === 'next') {
    return { label: 'Start Countdown', apply: state => startScheduleItemCountdown(state, item.id) };
  }
  return { label: 'On Deck', apply: state => onDeckScheduleItem(state, item.id) };
}

function scheduleBreakStatus(item) {
  if (item.status === 'cancelled') return 'cancelled';
  if (item.endedAt || item.status === 'done') return 'done';
  if (item.startedAt) return 'running';
  return item.status || 'scheduled';
}

function scheduleBreakAction(data, item, now, setModal) {
  switch (scheduleBreakStatus(item)) {
    case 'done':
    case 'cancelled':
      return null;
    case 'running':
      return { label: 'Stop Break', tone: 'danger-soft', apply: state => completeBreak(state, item.id) };
    case 'next':
      return { label: 'Start Break', blocker: breakStartBlocker(data, item.id), run: save => requestBreakStart(data, item, now, save, setModal) };
    default:
      return { label: 'On Deck', apply: state => onDeckBreak(state, item.id) };
  }
}

function ScheduleStageButton({ action, name, save }) {
  if (!action) return null;
  return <Button tone={action.tone || 'ready'} className="schedule-primary-action" aria-label={`${action.label} for ${name}`} disabled={Boolean(action.blocker)} title={action.blocker || undefined} onClick={() => {
    try { if (action.run) action.run(save); else save(action.apply); } catch (error) { window.alert(error.message); }
  }}>{action.label}</Button>;
}

function ScheduleBreakRow({ item, anchor, data, now, save, setModal, selectionCell }) {
  const readOnly = useContext(ReadOnly);
  const standalone = hasBreakStartTime(item);
  const following = (anchor || standalone) && matchAfterBreak(data, item);
  return <tr className="break-schedule-row">
    {selectionCell}
    <td><b>{item.title}</b></td>
    <td><span className="type-chip break-chip">{item.meal ? 'Meal break' : 'Break'}</span></td>
    <td className="schedule-break-time">{anchor && <span>After match</span>}{standalone && <span>{item.startTime}</span>}<span>Until {item.endTime}</span></td>
    <td colSpan={3}>{anchor ? `Follows ${anchor.name}${following ? ` · then ${following.name}` : ''}` : standalone ? following && `Then ${following.name}` : 'Choose a preceding match'}</td>
    <td><Status status={scheduleBreakStatus(item)} /></td>
    {!readOnly && <td><div className="schedule-match-actions">
      <Button tone="schedule-edit" aria-label={`Edit ${item.title}`} onClick={() => setModal(`edit-break:${item.id}`)}>Edit</Button>
      {(anchor || standalone || item.startedAt) && <ScheduleStageButton action={scheduleBreakAction(data, item, now, setModal)} name={item.title} save={save} />}
    </div></td>}
  </tr>;
}

function SchedulePage({ data, save, now, setModal }) {
  const readOnly = useContext(ReadOnly);
  const [filter, setFilter] = useState('All matches');
  const [selection, setSelection] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const testing = !readOnly && filter === 'Test Match';
  const hasTestMatches = !readOnly && data.matches.some(match => match.type === 'Test Match');
  data = { ...data, matches: data.matches.filter(match => testing ? match.type === 'Test Match' : match.type !== 'Test Match') };
  const selecting = !readOnly && selection !== null;
  const filtered = sortMatchesByTime(data.matches.filter(m => filter === 'All matches' || m.type === filter || m.status === filter.toLowerCase() || (filter === 'Completed' && m.status === 'done')));
  const breaks = testing ? [] : data.breaks || [];
  const rows = [
    ...filtered.map(item => ({ item, kind: 'match', order: matchTimeOrder(item) })),
    ...breaks.filter(item => !matchById(data, item.afterMatchId)).map(item => ({ item, kind: 'break', order: breakStartOrder(data, item) })),
  ].sort((a, b) => a.order - b.order).flatMap(row => row.kind === 'break' ? [row] : [
    row, ...breaks.filter(item => item.afterMatchId === row.item.id).map(item => ({ item, kind: 'break', anchor: row.item })),
  ]).map(row => ({
    ...row,
    key: `${row.kind}:${row.item.id}`,
    blocker: selecting ? scheduleDeletionBlocker(data, row.item, row.kind) : null,
  }));
  const selectable = selecting ? rows.filter(row => !row.blocker) : [];
  const selected = selectable.filter(row => selection.has(row.key));
  const allSelected = selectable.length > 0 && selected.length === selectable.length;
  const done = data.matches.filter(m => m.status === 'done').length;
  const toggleSelection = () => {
    setSelection(selecting ? null : new Set());
    setDeleteError('');
  };
  const changeFilter = value => {
    if (value === filter) return;
    setFilter(value);
    if (selecting) setSelection(new Set());
    setDeleteError('');
  };
  const deleteSelected = () => {
    const count = selected.length;
    if (!count || !window.confirm(`Permanently delete ${count} selected schedule ${count === 1 ? 'item' : 'items'}?`)) return;
    const matchIds = selected.filter(row => row.kind === 'match').map(row => row.item.id);
    const breakIds = selected.filter(row => row.kind === 'break').map(row => row.item.id);
    try {
      if (save(state => deleteScheduleItems(state, { matchIds, breakIds }))) toggleSelection();
    } catch (error) {
      setDeleteError(error.message);
    }
  };

  return <>
    <PageHeading eyebrow="EVENT PLANNING" title="Schedule" description="Plan match flow across every field and keep teams in sync." actions={selecting ? <>
      <Button tone="muted" onClick={toggleSelection}>Cancel selection</Button>
      <Button tone="danger-soft" disabled={!selected.length} onClick={deleteSelected}>Delete selected ({selected.length})</Button>
    </> : <>
      {(hasTestMatches || testing) && <Button tone="muted" onClick={() => changeFilter(testing ? 'All matches' : 'Test Match')}>{testing ? 'Event schedule' : 'Test matches'}</Button>}
      <Button tone="muted" icon="upload" onClick={() => setModal('import-schedule')}>Import CSV</Button>
      <Button tone="muted" icon="spark" onClick={() => setModal('generate')}>Generate rounds</Button>
      <Button tone="muted" onClick={toggleSelection}>Select items</Button>
      <Button tone="primary" icon="plus" onClick={() => setModal('add-match:schedule')}>Add Schedule Item</Button>
    </>} />
    {deleteError && <p role="alert">{deleteError}</p>}
    <div className="schedule-summary">
      <div><b>{data.matches.length} matches</b><span> · {data.matches.filter(m => m.type === 'Practice').length} Practice, {data.matches.filter(m => m.type === 'Robot Round').length} Robot Round · {breaks.length} breaks</span></div>
      <span>{data.fields.length} fields · {data.teams.length} teams</span>
      <div className="progress-line"><i style={{ width: `${data.matches.length ? done / data.matches.length * 100 : 0}%` }} /></div>
      <small>{done} completed · {data.matches.length - done} remaining</small>
    </div>
    <div className="table-toolbar">
      <div className="filter-pills">{['All matches', 'Practice', 'Robot Round', 'Scheduled', 'Running', 'Completed'].map(f => <button key={f} className={filter === f ? 'chosen' : ''} onClick={() => changeFilter(f)}>{f}</button>)}</div>
      <span className="table-count">Showing {filtered.length} matches · {breaks.length} breaks</span>
    </div>
    <div className="table-wrap"><table className="schedule-table">
      <thead><tr>
        {selecting && <th scope="col" className="schedule-selection"><input type="checkbox" aria-label="Select all eligible items shown" checked={allSelected}
          disabled={!selectable.length} ref={input => { if (input) input.indeterminate = selected.length > 0 && !allSelected; }}
          onChange={e => setSelection(new Set(e.target.checked ? selectable.map(row => row.key) : []))} /></th>}
        <th>MATCH</th><th>TYPE</th><th className="schedule-time">TIME</th><th className="schedule-field">FIELD</th><th>TEAM A</th><th>TEAM B</th><th>STATUS</th>{!readOnly && <th>ACTIONS</th>}
      </tr></thead>
      <tbody>{rows.map(({ item, kind, key, anchor, blocker }) => {
        const name = kind === 'break' ? item.title : item.name;
        const selectionCell = selecting && <td className="schedule-selection" title={blocker || undefined}>
          <input type="checkbox" aria-label={blocker ? `Select ${name}. ${blocker}` : `Select ${name}`} checked={!blocker && selection.has(key)} disabled={!!blocker}
            onChange={e => {
              const checked = e.target.checked;
              setSelection(previous => {
                const next = new Set(previous);
                if (checked) next.add(key);
                else next.delete(key);
                return next;
              });
            }} />
        </td>;
        if (kind === 'break') return <ScheduleBreakRow key={key} item={item} anchor={anchor} data={data} now={now} save={save} setModal={setModal} selectionCell={selectionCell} />;
        const nonBreak = item.type === 'Non Break Item';
        return <tr key={key} className={nonBreak ? 'non-break-schedule-row' : undefined}>
          {selectionCell}
          <td><b>{name}</b></td>
          <td><span className={`type-chip ${item.type === 'Practice' ? 'practice' : nonBreak ? 'non-break' : ''}`}>{nonBreak ? 'Non Break' : item.type}</span></td>
          <td>{item.time}</td>
          {nonBreak ? <td colSpan={3}></td> : <>
            <td><span className="field-table-tag"><i style={{ background: fieldById(data, item.fieldId)?.color }} />{fieldById(data, item.fieldId)?.name || 'Unassigned'}</span></td>
            <td>{teamName(data, item.teamA)}{wildcardLabel(item, 'A')}</td><td>{teamName(data, item.teamB)}{wildcardLabel(item, 'B')}</td>
          </>}
          <td><Status status={nonBreak ? scheduleItemStatus(item) : item.status} /></td>
          {!readOnly && <td><div className="schedule-match-actions">
            <Button tone="schedule-edit" aria-label={`Edit ${name}`} onClick={() => setModal(`edit-match:${item.id}`)}>Edit</Button>
            {nonBreak ? <>
                {scheduleItemStatus(item) === 'scheduled' && scheduledSecondsRemaining(item, now, data.event) > 0 &&
                  <ScheduleStageButton action={{ label: 'Start Countdown', apply: state => startScheduleItemCountdown(state, item.id) }} name={name} save={save} />}
                <ScheduleStageButton action={scheduleItemAction(item, now, data.event)} name={name} save={save} />
              </>
              : <Button tone="ready" className="schedule-primary-action" aria-label={`Load ${name}`} onClick={() => setModal(`load-scheduled-match:${item.id}`)}>Load</Button>}
          </div></td>}
        </tr>;
      })}</tbody>
    </table></div>
  </>;
}

function TeamsPage({ data, setModal }) {
  const played = number => data.matches.filter(match => ['A', 'B'].some(side =>
    match[`team${side}`] === number && !matchSideIsWildcard(match, side))).length;
  return <>
    <PageHeading eyebrow="ROSTER" title="Teams" description="" actions={<>
      <Button tone="muted" icon="upload" onClick={() => setModal('import-teams')}>Import CSV</Button>
      <Button tone="primary" icon="plus" onClick={() => setModal('add-team')}>Add team</Button>
    </>} />
    <section className="team-roster">
      <div className="team-table-label">{data.teams.length} teams registered</div><div className="table-wrap"><table><thead><tr><th>Number</th><th>Team name</th><th>Matches</th><th>Actions</th></tr></thead><tbody>{data.teams.map(t => <tr key={t.number}><td><b>{t.number}</b></td><td><b>{t.name}</b></td><td><span className="match-count-pill">{played(t.number)}</span></td><td><div className="table-row-actions"><Button tone="muted" className="table-edit-button" aria-label={`Edit team ${t.number}`} onClick={() => setModal(`edit-team:${t.number}`)}>Edit</Button><Button tone="danger-soft" aria-label={`Delete team ${t.number}`} onClick={() => setModal(`delete-team:${t.number}`)}>Delete</Button></div></td></tr>)}</tbody></table>{!data.teams.length && <div className="clean-empty">No teams registered.</div>}</div>
    </section>
  </>;
}

function AwardPresenter({ data, save }) {
  const current = data.awards.find(a => a.id === data.audience.awardId);
  const presentation = data.audience.mode === 'awards' ? awardPresentation(data.audience) : 'hidden';
  const recipient = revealedAwardRecipient(current, presentation);
  const team = teamById(data, recipient?.team);
  const defaultRank = presentation === 'first' ? 'first' : 'second';
  const selectedRank = current?.secondTeam ? data.audience.awardRank || defaultRank : '';
  const options = data.awards.flatMap(award => (award.secondTeam ? ['second', 'first'] : ['']).map(rank => ({
    awardId: award.id, rank, value: JSON.stringify([award.id, rank]),
    label: rank ? `${award.name} — ${rank === 'first' ? 'Winner' : 'Finalist'}` : award.name,
  })));
  const selectOption = value => {
    const option = options.find(item => item.value === value);
    if (!option) return;
    save(prev => ({ ...prev, audience: {
      ...prev.audience, awardId: option.awardId, awardRank: option.rank,
      awardTitleRank: prev.audience.awardId === option.awardId ? awardTitleRank(current, prev.audience) : '',
      awardPresentation: prev.audience.awardId === option.awardId ? awardPresentation(prev.audience) : 'hidden',
    } }));
  };
  const setPresentation = next => save(state => presentAward(state, next));
  return <section className="panel presenter-panel">
    <div className="panel-heading"><div><h2>Presenter</h2><p>Present awards on the audience display</p></div></div>
    <label className="form-label">Award
      <select value={current ? JSON.stringify([current.id, selectedRank]) : ''} onChange={e => selectOption(e.target.value)}>
        <option value="" disabled>Choose an award</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
    <div className="award-stage">
      <div className="stage-kicker">AWARD</div>
      {current?.name && presentation !== 'hidden' ? <>
        <b className="stage-award-name">{current.name}</b>
        <div className={`stage-recipient ${recipient ? 'revealed' : ''}`}>
          {recipient ? recipient.team ? <>
            {recipient.place && <small>{recipient.place}</small>}
            <strong>{recipient.team}</strong>{team?.name}
            {recipient.person && <small>{recipient.person}</small>}
          </> : <strong>{recipient.person}</strong> : 'Award name visible'}
        </div>
      </> : <div className="stage-empty">Nothing on the audience display</div>}
    </div>
    <div className="presenter-buttons">
      <Button tone="primary" disabled={!current} aria-pressed={presentation === 'title'} onClick={() => setPresentation('title')}>Show award name</Button>
      {selectedRank ? <Button tone="muted" icon={selectedRank === 'first' ? 'trophy' : 'award'}
        disabled={selectedRank === 'first' ? presentation !== 'second' : ['second', 'first'].includes(presentation)}
        aria-pressed={presentation === selectedRank} onClick={() => setPresentation(selectedRank)}>
        {selectedRank === 'first' ? 'Reveal Winner' : 'Reveal Finalist'}
      </Button> : <Button tone="muted" disabled={!hasAwardRecipient(current)} aria-pressed={presentation === 'recipient'} onClick={() => setPresentation('recipient')}>{current?.team ? 'Reveal team' : 'Reveal recipient'}</Button>}
      <Button tone="quiet" disabled={presentation === 'hidden'} aria-pressed={presentation === 'hidden'} onClick={() => setPresentation('hidden')}>Hide lower third</Button>
    </div>
    {selectedRank === 'first' && !['second', 'first'].includes(presentation) && <p>Select and reveal the Finalist before revealing the Winner.</p>}
    <Button tone="quiet" icon="monitor" className="open-display-button" onClick={() => window.open(`${location.origin}/?screen=audience`, '_blank', 'noopener')}>Open audience display</Button>
  </section>;
}

function AwardRecipientControl({ children }) {
  return <div className="award-recipient-control">
    {children}
    <span className="award-recipient-mask" aria-hidden="true"><span>{'M'.repeat(64)}</span></span>
  </div>;
}

function AwardTeamSelect({ teams, value, onChange, exclude, allowEmpty = true, ...props }) {
  return <select {...props} value={value || ''} onChange={e => onChange(e.target.value)}>
    <option value="" disabled={!allowEmpty}>No team</option>
    {teams.filter(team => team.number !== exclude).map(team => <option key={team.number} value={team.number}>{team.number} · {team.name}</option>)}
  </select>;
}

function AwardSetup({ awards, online, saveConfirmed, close }) {
  const dialogRef = useRef(null);
  const [selected, setSelected] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const pending = selected.filter(name => !includesAwardName(awards, name));
  async function addSelected() {
    setSaving(true);
    const saved = await saveConfirmed(state => addPresetAwards(state, pending, id));
    if (saved) close();
    else {
      setSaving(false);
      setError('Could not add the selection. Check the current list and try again.');
    }
  }

  return <dialog ref={dialogRef} className="award-setup-panel" aria-labelledby="award-setup-title"
    onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
    <div className="modal-heading"><div><h2 id="award-setup-title">Setup Awards</h2><p>Select awards to add to the ceremony.</p></div>
      <Button tone="muted" icon="close" aria-label="Close setup awards" disabled={saving} onClick={close} />
    </div>
    {presetAwardNames.map(name => {
      const added = includesAwardName(awards, name);
      return <label key={name} className="award-preset-option">
        <input type="checkbox" disabled={added || saving} checked={added || selected.includes(name)}
          onChange={event => setSelected(event.target.checked ? [...selected, name] : selected.filter(item => item !== name))} />
        {name}{added && <small>Already added</small>}
      </label>;
    })}
    {error && <p role="alert">{error}</p>}
    {!online && <p role="status">Reconnect to add awards.</p>}
    <div className="modal-actions">
      <Button tone="muted" disabled={saving} onClick={close}>Cancel</Button>
      <Button tone="primary" disabled={!online || saving || !pending.length} onClick={addSelected}>{saving ? 'Adding…' : 'Add selected awards'}</Button>
    </div>
  </dialog>;
}

function AwardsPage({ data, save, setModal }) {
  const orderButton = useAwardOrder(data.awards, save);
  const [blindMode, setBlindMode] = useState(true);
  const changeAward = (awardId, updates) => save(state => updateAward(state, awardId, updates));
  return <>
    <PageHeading eyebrow="CEREMONY" title="Awards" description="" actions={<>
      <label className="blind-mode-toggle"><input type="checkbox" role="switch" checked={blindMode} onChange={e => setBlindMode(e.target.checked)} /><span className="blind-mode-track" aria-hidden="true" /><span>Blind Mode</span></label>
      <Button icon="sliders" onClick={() => setModal('setup-awards')}>Setup Awards</Button>
      <Button tone="primary" icon="plus" onClick={() => setModal('add-award')}>New award</Button>
    </>} />
    <div className={`awards-layout ${blindMode ? 'awards-blind-mode' : ''}`}>
      <section className="panel award-list-panel">
        <table className="awards-table">
          <thead><tr><th>Award</th><th>Team (optional)</th><th>Person (optional)</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{data.awards.map((award, index) => <tr key={award.id} className={award.id === data.audience.awardId ? 'award-selected' : ''}>
            <td><div className="award-name-cell">
              <div className="award-order-controls">
                <Button tone="muted" aria-label={`Move ${award.name} earlier`} title="Move earlier or drag to reorder" disabled={index === 0}
                  {...orderButton(index, -1)}>↑</Button>
                <Button tone="muted" aria-label={`Move ${award.name} later`} title="Move later or drag to reorder" disabled={index === data.awards.length - 1}
                  {...orderButton(index, 1)}>↓</Button>
              </div>
              <button className="award-name-button" onClick={() => setModal(`edit-award:${award.id}`)}>{award.name}</button>
            </div></td>
            <td>{award.team && !awardPersonName(award) && <small>{award.secondTeam ? 'First place' : 'Winning team'}</small>}
              <AwardRecipientControl><AwardTeamSelect teams={data.teams} aria-label={`${award.secondTeam ? 'First-place team' : 'Team'} for ${award.name}`}
                value={award.team} exclude={award.secondTeam} allowEmpty={!award.secondTeam}
                onChange={team => changeAward(award.id, { team })} /></AwardRecipientControl>
              {award.team && !awardPersonName(award) && <><small>Second place (optional)</small>
                <AwardRecipientControl><AwardTeamSelect teams={data.teams} aria-label={`Second-place team for ${award.name}`}
                  value={award.secondTeam} exclude={award.team} onChange={secondTeam => changeAward(award.id, { secondTeam })} /></AwardRecipientControl>
              </>}
            </td>
            <td>{award.secondTeam ? '—' : <AwardRecipientControl><input aria-label={`Person for ${award.name}`} value={award.person ?? ''} placeholder="Add a person"
              onChange={e => changeAward(award.id, { person: e.target.value })} /></AwardRecipientControl>}</td>
            <td><Status status={awardStatus(award)} /></td>
            <td><select className="match-action-select" aria-label={`Actions for ${award.name}`} defaultValue="" onChange={e => {
              if (e.target.value === 'edit') setModal(`edit-award:${award.id}`);
              if (e.target.value === 'delete') setModal(`delete-award:${award.id}`);
              e.target.value = '';
            }}><option value="" disabled>Actions</option><option value="edit">Edit</option><option value="delete">Delete</option></select></td>
          </tr>)}</tbody>
        </table>
      </section>
      <AwardPresenter data={data} save={save} />
    </div>
  </>;
}

const fieldColors = [
  { name: 'Blue', value: '#2d6fe4' },
  { name: 'Green', value: '#4edbb0' },
  { name: 'Yellow', value: '#ffc63e' },
  { name: 'Red', value: '#cb4650' },
];

function newField(index) {
  return { id: id(), name: `Field ${index + 1}`, color: fieldColors[index % fieldColors.length].value,
    mode: 'matches', currentMatch: null, status: 'empty', startAt: null };
}

const eventSetupSteps = ['Event name', 'Date & time zone', 'Fields'];
const timeZones = ['UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])];

function EventSetup({ data, revision, generation, saveConfirmed, online, saving, notice, onDone }) {
  const [draft, setDraft] = useState(() => data.setup.draft ?? {
    step: 0, name: data.event.name === 'New Event' ? '' : data.event.name,
    date: validEventDate(data.event.date) ? data.event.date : '',
    timeZone: data.event.timeZone || eventTimeZone(), fields: [],
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const heading = useRef(null);
  const { step, name, date, timeZone, fields } = draft;
  const disabled = saving || busy;
  useEffect(() => { heading.current.focus(); }, [step]);

  const update = changes => {
    setError('');
    setDraft(current => ({ ...current, ...changes }));
  };
  const updateField = (id, changes) => update({
    fields: fields.map(field => field.id === id ? { ...field, ...changes } : field),
  });
  const persist = async defer => {
    setError('');
    setBusy(true);
    const saved = await saveConfirmed(current => {
      if (!current.setup) return current;
      if (defer) return { ...current, setup: { status: 'deferred', draft } };
      const { setup, ...state } = current;
      return { ...state,
        event: { ...state.event, name: name.trim(), date, timeZone: timeZone.trim() },
        fields: [...state.fields, ...fields.filter(field => !state.fields.some(existing => existing.id === field.id))
          .map(field => ({ ...field, name: field.name.trim() }))],
      };
    });
    if (saved) onDone();
    else { setBusy(false); setError('Could not save event setup. Please try again.'); }
  };
  const submit = event => {
    event.preventDefault();
    if (disabled) return;
    if (!name.trim()) { update({ step: 0 }); setError('Enter an event name.'); return; }
    if (step === 0) { update({ step: 1 }); return; }
    if (!validEventDate(date)) { update({ step: 1 }); setError('Enter a valid event date.'); return; }
    try {
      if (!timeZone.trim()) throw new RangeError('Enter the event time zone.');
      eventTimeZone(timeZone.trim());
    } catch (error) { update({ step: 1 }); setError(error.message); return; }
    if (step === 1) {
      update({ step: 2, fields: fields.length || data.fields.length ? fields : [newField(0)] });
      return;
    }
    if ((!fields.length && !data.fields.some(field => field.name.trim())) || fields.some(field => !field.name.trim())) {
      setError('Add at least one field and give each new field a name.');
      return;
    }
    if (online) void persist(false);
  };

  return <main className="login-page">
    <div className="cloud-onboarding-stack"><form className="panel login-card event-setup-card" onSubmit={submit} noValidate>
      <div className="brand"><Icon name="spark" size={28} /> Spark</div>
      <ol className="event-setup-steps" aria-label="Event setup progress">
        {eventSetupSteps.map((label, index) => <li key={label} aria-current={index === step ? 'step' : undefined}>{label}</li>)}
      </ol>
      <h1 ref={heading} tabIndex={-1}>{eventSetupSteps[step]}</h1>
      <fieldset className="event-setup-inputs" disabled={disabled}>
        {step === 0 && <label className="form-label">Event name
          <input required value={name} onChange={event => update({ name: event.target.value })} />
        </label>}
        {step === 1 && <div className="form-grid">
          <label className="form-label">Event date
            <input required type="date" value={date} onChange={event => update({ date: event.target.value })} />
          </label>
          <label className="form-label">Event time zone
            <input required list="event-setup-time-zones" value={timeZone} placeholder="America/Chicago"
              onChange={event => update({ timeZone: event.target.value })} />
          </label>
          <datalist id="event-setup-time-zones">{timeZones.map(zone => <option key={zone} value={zone} />)}</datalist>
        </div>}
        {step === 2 && <>
          {data.fields.length > 0 && <ul className="event-setup-existing-fields" aria-label="Fields already configured">
            {data.fields.map(field => <li key={field.id}><span className="field-color" style={{ background: field.color }} />{field.name}</li>)}
          </ul>}
          {fields.map((field, index) => <div className="event-setup-field" key={field.id}>
            <label className="form-label">Field {data.fields.length + index + 1} name
              <input required value={field.name} onChange={event => updateField(field.id, { name: event.target.value })} />
            </label>
            <FieldColorPicker field={field} onChange={color => updateField(field.id, { color })} />
            <Button type="button" tone="quiet" aria-label={`Remove ${field.name || 'unnamed field'}`}
              onClick={() => update({ fields: fields.filter(item => item.id !== field.id) })}>Remove</Button>
          </div>)}
          <Button type="button" tone="muted" icon="plus"
            onClick={() => update({ fields: [...fields, newField(data.fields.length + fields.length)] })}>Add field</Button>
        </>}
      </fieldset>
      {(error || notice || !online) && <p className="auth-error" role="alert">
        {notice || error || 'Reconnect to the event server to save setup.'}
      </p>}
      <div className="event-setup-actions">
        <Button type="button" tone="quiet" disabled={disabled || !online} onClick={() => void persist(true)}>Set up later</Button>
        <div>
          {step > 0 && <Button type="button" tone="muted" disabled={disabled} onClick={() => update({ step: step - 1 })}>Back</Button>}
          <Button type="submit" tone="primary" disabled={disabled || (step === 2 && !online)}>
            {busy ? 'Saving…' : step === 2 ? 'Finish setup' : 'Continue'}
          </Button>
        </div>
      </div>
    </form>
    {step === 0 && <CloudSettings Button={Button} {...{ online, revision, generation }} saving={disabled} canSetup={!data.teams.length && !data.matches.length && !data.fields.length} onboarding />}
    </div>
  </main>;
}

function FieldColorPicker({ field, onChange }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const color = field.color?.toLowerCase();
  const current = fieldColors.find(option => option.value === color);
  const customColor = /^#[0-9a-f]{6}$/.test(color) ? color : fieldColors[0].value;
  const fieldName = field.name || 'unnamed field';
  const label = `Field color for ${fieldName}`;
  const close = () => {
    trigger.current.focus();
    setOpen(false);
  };

  return <div className="field-color-picker"
    onBlur={e => {
      // The native color dialog can take focus without providing a related target.
      if (e.target.type === 'color' && !e.relatedTarget) return;
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}
    onKeyDown={e => {
      if (open && e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }}>
    <button ref={trigger} type="button" className="field-color-trigger" aria-expanded={open}
      aria-label={`${label}, ${current?.name ?? 'custom color'}`} onClick={() => setOpen(!open)}>
      <span className="field-color-swatch" style={{ backgroundColor: field.color }} />
      <Icon name="chevron" size={12} />
    </button>
    {open && <div className="field-color-options" role="group" aria-label={label}>
      {fieldColors.map(option => <button key={option.value} type="button" aria-pressed={option.value === color}
        onMouseDown={e => e.preventDefault()}
        onClick={() => {
          onChange(option.value);
          close();
        }}>
        <span className="field-color-swatch" style={{ backgroundColor: option.value }} />
        {option.name}
        {option.value === color && <Icon name="check" size={14} />}
      </button>)}
      <label className="field-color-custom" data-selected={!current}>
        <input type="color" value={customColor} aria-label={`Custom field color for ${fieldName}`}
          onChange={e => onChange(e.currentTarget.value)} />
        Custom
        {!current && <Icon name="check" size={14} />}
      </label>
    </div>}
  </div>;
}

function EventLogoUpload({ label, hint, image, onChange }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const updateLogo = async file => {
    setPending(true);
    setError('');
    try {
      const nextImage = file ? await uploadEventImage(file, eventLogoPath, 'Choose a logo image up to 5 MB.') : '';
      if (!await onChange(nextImage)) setError('Could not save the logo. Try again.');
    } catch (error) {
      setError(error.message);
    } finally {
      setPending(false);
    }
  };

  return <div className="season-logo" role="group" aria-label={label}>
    <div><b>{label}</b><small>{hint}</small></div>
    <div className="logo-actions">
      <label className="button button-muted upload-label"><Icon name="upload" size={14} /> Upload
        <input type="file" aria-label={`Upload ${label}`} accept={Object.keys(eventLogoTypes).join(',')} disabled={pending}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void updateLogo(file);
          }} />
      </label>
      {image && <div className="logo-preview">
        <img src={image} alt={label} />
        <button type="button" aria-label={`Remove ${label}`} disabled={pending} onClick={() => void updateLogo(null)}>Remove</button>
      </div>}
    </div>
    {pending && <small role="status">Saving logo…</small>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

function SetupPage({ data, revision, generation, save, saveConfirmed, saveEventFile, saving, online, resumeSetup, setModal }) {
  const [soundError, setSoundError] = useState('');
  const [uploadingSound, setUploadingSound] = useState('');
  const [saved, setSaved] = useState(false);
  const setEvent = (key, value) => { save(prev => ({ ...prev, event: { ...prev.event, [key]: value } })); setSaved(true); window.setTimeout(() => setSaved(false), 1400); };
  const setLogo = (key, value) => saveConfirmed(prev => ({ ...prev, event: { ...prev.event, [key]: value } }));
  const setField = (fieldId, key, value) => save(prev => ({ ...prev, fields: prev.fields.map(f => f.id === fieldId ? { ...f, [key]: value } : f) }));
  const addField = () => save(prev => ({ ...prev, fields: [...prev.fields, newField(prev.fields.length)] }));
  return <>
    <PageHeading eyebrow="CONFIGURATION" title="Settings" description="Configure fields, event details, timing, and the audience display." actions={<>{resumeSetup && <Button tone="muted" onClick={resumeSetup}>Resume event setup</Button>}<span className="saved-note"><i />Changes save to the event database</span></>} />
    <div className="setup-columns">
      <div className="setup-stack">
        <section className="panel setup-panel" aria-labelledby="fields-heading">
          <div className="panel-heading">
            <h2 id="fields-heading">Fields</h2>
            <Button tone="muted" icon="plus" onClick={addField}>Add field</Button>
          </div>
          {data.fields.map(field => <div className="field-settings-row" key={field.id}>
            <span className="field-color large" style={{ background: field.color }} />
            <input value={field.name} aria-label="Field name" onChange={e => setField(field.id, 'name', e.target.value)} />
            <FieldColorPicker field={field} onChange={color => setField(field.id, 'color', color)} />
            <Button tone="quiet" disabled={Boolean(fieldRemovalBlocker(data, field.id))}
              title={fieldRemovalBlocker(data, field.id) || undefined}
              onClick={() => setModal(`remove-field:${field.id}`)}>Remove</Button>
          </div>)}
        </section>
        <CompanionSettings Button={Button} />
        <CloudSettings Button={Button} {...{ online, revision, generation, saving }}
          canSetup={!data.teams.length && !data.matches.length && !data.fields.length} />
        <NexusBoundary key={String(!!data.event.nexusEnabled)}><NexusSettings Button={Button} online={online}
          enabled={data.event.nexusEnabled === true} saving={saving}
          onToggle={enabled => saveConfirmed(previous => ({
            ...previous, event: { ...previous.event, nexusEnabled: enabled }
          }))} /></NexusBoundary>
        <section className="panel setup-panel" aria-labelledby="event-settings-heading">
          <div className="panel-heading"><h2 id="event-settings-heading">Event Settings</h2></div>
          <div className="form-grid">
            <label className="form-label full">Event name
              <input value={data.event.name} onChange={e => setEvent('name', e.target.value)} />
            </label>
            <label className="form-label">Event date
              <input type="date" value={validEventDate(data.event.date) ? data.event.date : ''} onChange={e => setEvent('date', e.target.value)} />
            </label>
            <label className="form-label">Event time zone
              <input key={data.event.timeZone} defaultValue={data.event.timeZone} placeholder="America/Chicago"
                onChange={e => e.currentTarget.setCustomValidity('')} onBlur={e => {
                  const input = e.currentTarget;
                  const value = input.value.trim();
                  try {
                    if (!value) throw new RangeError('Enter the event time zone.');
                    eventTimeZone(value);
                    if (value !== data.event.timeZone) setEvent('timeZone', value);
                  } catch (error) { input.setCustomValidity(error.message); input.reportValidity(); }
                }} />
            </label>
            <div className="form-label">
              <label htmlFor="match-length">Match length</label>
              <div className="settings-input-with-unit">
                <input key={data.event.matchLength} id="match-length" type="number" min="30" max="600" step="1"
                  defaultValue={data.event.matchLength} aria-describedby="match-length-unit"
                  onChange={e => e.currentTarget.setCustomValidity('')}
                  onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  onBlur={e => {
                    const input = e.currentTarget;
                    const duration = input.valueAsNumber;
                    if (!validMatchDuration(duration)) {
                      input.setCustomValidity('Enter a whole number from 30 through 600 seconds.');
                      input.reportValidity();
                      return;
                    }
                    if (duration !== data.event.matchLength) setEvent('matchLength', duration);
                  }} />
                <span id="match-length-unit">seconds</span>
              </div>
            </div>
            <label className="form-label">Sponsor slide time
              <select value={data.audience.sponsorSeconds || 8} onChange={e => save(previous => ({ ...previous, audience: { ...previous.audience, sponsorSeconds: Number(e.target.value), sponsorStartedAt: Date.now() } }))}>
                {[5, 8, 10, 15, 20].map(seconds => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
              </select>
            </label>
            <div className="form-label">
              <label htmlFor="timing-error-limit">Timing error limit</label>
              <div className="settings-input-with-unit">
                <input id="timing-error-limit" type="number" min="10" max="2000" aria-describedby="timing-error-unit"
                  value={data.event.timeErrorLimit} onChange={e => setEvent('timeErrorLimit', Number(e.target.value))} />
                <span id="timing-error-unit">ms</span>
              </div>
            </div>
            <label className="form-label">Chroma key color
              <input type="color" value={data.event.chroma} onChange={e => setEvent('chroma', e.target.value)} />
            </label>
          </div>
          <label className="announcer-setting">
            <input type="checkbox" checked={!!data.event.announcerOK} onChange={e => save(previous => ({ ...previous, event: { ...previous.event, announcerOK: e.target.checked }, matches: previous.matches.map(match => ({ ...match, announcerReady: false })) }))} />
            <b>Require announcer OK</b>
          </label>
        </section>
      </div>
      <div className="setup-stack">
      <section className="panel setup-panel sound-panel">
        <div className="panel-heading">
          <h2>Sounds</h2>
          <span className="volume-label">{data.event.volume}%</span>
        </div>
        {soundError && <p role="alert">{soundError}</p>}{uploadingSound && <p role="status">Uploading sound…</p>}<label className="form-label">Volume<input type="range" min="0" max="100" value={data.event.volume} onChange={e => setEvent('volume', Number(e.target.value))} /></label>{[['start', 'Match start', 'When the countdown ends'], ['warning', '30 seconds left', 'Warning during the match'], ['end', 'Match end', 'When time reaches 0:00'], ['stop', 'Stopped by admin', 'When a match is stopped early'], ['error', 'Timer error', 'When a field halts on a timing problem']].map(([key, label, hint]) => <div className="sound-row" key={key}><div><b>{label}</b><small>{hint}</small></div><select aria-label={`${label} sound`} value={typeof data.sounds[key] === 'object' ? 'uploaded' : data.sounds[key]} onChange={e => save(p => ({ ...p, sounds: { ...p.sounds, [key]: e.target.value } }))}>{typeof data.sounds[key] === 'object' && <option value="uploaded">{data.sounds[key].name}</option>}{tones.map(tone => <option key={tone}>{tone}</option>)}</select><button className="icon-button sound-play" title={`Preview ${label}`} onClick={() => { void playSound(data.sounds[key], data.event.volume).catch(error => setSoundError(error.message)); }}>▶</button><label className="button button-muted upload-label">Upload<input type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm" disabled={uploadingSound !== ''} onChange={async e => {
  const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
  if (!file.size || file.size > 10 * 1024 * 1024) { setSoundError('Choose a nonempty audio file of 10 MB or smaller.'); return; }
  setUploadingSound(key); setSoundError('');
  try {
    const buffer = await file.arrayBuffer();
    const validation = new AudioContext();
    try { await validation.decodeAudioData(buffer.slice(0)); } finally { await validation.close(); }
    const extensions = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', webm: 'audio/webm' };
    const response = await fetch('/api/sounds', { method: 'POST', headers: { 'content-type': extensions[file.name.split('.').pop().toLowerCase()] || file.type }, body: buffer });
    if (!response.ok) throw new Error(await response.text());
    const uploaded = await response.json();
    save(p => ({ ...p, sounds: { ...p.sounds, [key]: { name: file.name, url: uploaded.url } } }));
  } catch (error) { setSoundError(`Could not upload audio: ${error.message}`); } finally { setUploadingSound(''); }
}} /></label></div>)}
        <div className="event-logo-uploads">
          <EventLogoUpload label="Season logo" hint="Shown on field screens in awards mode."
            image={data.event.seasonLogo} onChange={value => setLogo('seasonLogo', value)} />
          <EventLogoUpload label="Awards logo" hint="Shown on the audience awards lower third. Defaults to the Season logo."
            image={data.event.awardsLogo} onChange={value => setLogo('awardsLogo', value)} />
        </div>
      </section>
        <AudienceThemeSettings image={data.audience.backgroundImage} accentColor={data.audience.accentColor} saveConfirmed={saveConfirmed} Button={Button} />
        <EventFiles saveEventFile={saveEventFile} saving={saving} />
      </div>
    </div>
  </>;
}

function Modal({ type, data, now, save, saveConfirmed, saveMatchEdit, close, setModal, openDisplay }) {
  const [notice, setNotice] = useState('');
  const [teamNumber, setTeamNumber] = useState('');
  const [teamNameValue, setTeamNameValue] = useState('');
  const [pasteList, setPasteList] = useState('');
  const [teamImportError, setTeamImportError] = useState('');
  const [scheduleImportError, setScheduleImportError] = useState('');
  const [matchName, setMatchName] = useState('Robot Round');
  const [matchStatus, setMatchStatus] = useState('scheduled');
  const [itemStatus, setItemStatus] = useState(null);
  const [matchEditError, setMatchEditError] = useState('');
  const [submittingMatch, setSubmittingMatch] = useState(false);
  const originalMatch = useRef(null);
  const [matchType, setMatchType] = useState('Robot Round');
  const [time, setTime] = useState('9:30 AM');
  const [timeError, setTimeError] = useState('');
  const [breakTitle, setBreakTitle] = useState('Break');
  const [breakStatus, setBreakStatusValue] = useState('scheduled');
  const [breakMeal, setBreakMeal] = useState(false);
  const [afterMatchId, setAfterMatchId] = useState(data.matches.find(match => match.type !== 'Test Match')?.id || '');
  const [breakStartTime, setBreakStartTime] = useState('9:30 AM');
  const [breakEndTime, setBreakEndTime] = useState('10:00 AM');
  const [breakTimeError, setBreakTimeError] = useState('');
  const [teamA, setTeamA] = useState('');
  const [teamB, setTeamB] = useState('');
  const [wildcardA, setWildcardA] = useState(false);
  const [wildcardB, setWildcardB] = useState(false);
  const [loadFieldId, setLoadFieldId] = useState('');
  const [fieldId, setFieldId] = useState((!['quick', 'schedule'].includes(type.split(':')[1]) && type.split(':')[1]) || data.fields.find(f => !f.currentMatch)?.id || data.fields[0]?.id);
  const [awardName, setAwardName] = useState(null);
  const [awardTeam, setAwardTeam] = useState(null);
  const [awardSecondTeam, setAwardSecondTeam] = useState(null);
  const [awardPerson, setAwardPerson] = useState(null);
  const [practiceCount, setPracticeCount] = useState(3);
  const [roundCount, setRoundCount] = useState(6);
  const [startTime, setStartTime] = useState('9:00 AM');
  const [startTimeError, setStartTimeError] = useState('');
  const [gap, setGap] = useState(10);
  const needsMoreTeams = data.teams.length < 2;
  const split = type.split(':');
  const kind = split[0] === 'edit-match' && data.matches.find(m => m.id === split[1])?.type === 'Non Break Item' ? 'edit-item' : split[0];
  const identifier = split[1];
  const lateBreakStart = kind === 'edit-break' && split[2] === 'late-start';
  useEffect(() => {
    if (kind === 'add-match') {
      setMatchType(identifier === 'quick' ? 'Test Match' : 'Robot Round');
      setTeamA(''); setTeamB('');
      setWildcardA(false); setWildcardB(false);
      setMatchName(identifier === 'quick' ? 'Test Match' : 'Robot Round');
      setTime(identifier === 'quick' ? '' : '9:30 AM'); setTimeError('');
    }
  }, [kind, identifier]);
  const editMatch = data.matches.find(m => m.id === identifier);
  useEffect(() => {
    if (kind !== 'edit-item' || !editMatch) return;
    originalMatch.current = editMatch;
    setBreakTitle(editMatch.name); setTime(editMatch.time); setTimeError(''); setItemStatus(null); setMatchEditError('');
  }, [kind, identifier]);
  const matchToLoad = kind === 'load-scheduled-match' ? editMatch : null;
  const matchIsActive = Boolean(matchToLoad && data.fields.some(field => field.currentMatch === matchToLoad.id && isActiveField(field)));
  const canLoadOnField = field => Boolean(matchToLoad && field && !matchIsActive && !isActiveField(field));
  const editBreak = (data.breaks || []).find(b => b.id === identifier);
  const deletingBreak = kind === 'delete-break';
  const scheduleItemToDelete = deletingBreak ? editBreak : kind === 'delete-match' ? editMatch : null;
  const scheduleItemKind = deletingBreak ? 'break' : 'match';
  const scheduleDeleteBlocker = scheduleItemToDelete && scheduleDeletionBlocker(data, scheduleItemToDelete, scheduleItemKind);
  const editTeam = data.teams.find(t => t.number === identifier);
  useEffect(() => {
    if (kind !== 'add-team' && kind !== 'edit-team') return;
    setTeamNumber(editTeam?.number ?? '');
    setTeamNameValue(editTeam?.name ?? '');
    setTeamImportError('');
  }, [kind, identifier]);
  const deleteTeam = data.teams.find(t => t.number === identifier);
  const editAward = data.awards.find(a => a.id === identifier);
  const selectedAwardTeam = awardTeam ?? editAward?.team ?? '';
  const selectedSecondTeam = awardSecondTeam ?? editAward?.secondTeam ?? '';
  const selectedAwardPerson = awardPerson ?? editAward?.person ?? '';
  const rankedTeamsValid = !selectedSecondTeam || (selectedAwardTeam !== selectedSecondTeam
    && data.teams.some(team => team.number === selectedAwardTeam)
    && data.teams.some(team => team.number === selectedSecondTeam)
    && !selectedAwardPerson.trim());
  const deleteAward = data.awards.find(a => a.id === identifier);
  useEffect(() => {
    if (kind !== 'edit-match' || !editMatch) return;
    originalMatch.current = editMatch;
    setMatchStatus(editMatch.status); setMatchEditError(''); setMatchName(editMatch.name); setMatchType(editMatch.type); setTime(editMatch.time); setTimeError('');
    setFieldId(editMatch.fieldId); setTeamA(editMatch.teamA); setTeamB(editMatch.teamB);
    setWildcardA(matchSideIsWildcard(editMatch, 'A')); setWildcardB(matchSideIsWildcard(editMatch, 'B'));
  }, [kind, identifier]);
  const editingActiveMatch = !!editMatch && data.fields.some(field => field.currentMatch === editMatch.id && isActiveField(field));
  useEffect(() => {
    if (kind !== 'edit-break' || !editBreak) return;
    const status = editBreak.endedAt ? (editBreak.status === 'cancelled' ? 'cancelled' : 'done') : editBreak.status || 'scheduled';
    setBreakStatusValue(lateBreakStart ? 'running' : status); setBreakTitle(editBreak.title); setBreakMeal(!!editBreak.meal); setAfterMatchId(matchById(data, editBreak.afterMatchId) ? editBreak.afterMatchId : '');
    setBreakStartTime(editBreak.startTime || '');
    setBreakEndTime(editBreak.endTime); setBreakTimeError('');
  }, [kind, identifier, lateBreakStart]);
  const closeWithNotice = (text) => { setNotice(text); window.setTimeout(close, 550); };
  const saveRosterTeam = async event => {
    event.preventDefault();
    setTeamImportError('');
    try {
      const saved = await saveConfirmed(state => saveTeam(state, { number: teamNumber, name: teamNameValue }, kind === 'edit-team' ? identifier : null));
      if (saved) closeWithNotice(kind === 'edit-team' ? 'Team updated' : 'Team added');
    } catch (error) { setTeamImportError(error.message); }
  };
  const importTeams = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get('csv');
    const pasted = pasteList.trim();
    if (pasted && file.name) { setTeamImportError('Use either pasted text or a CSV file for each import.'); return; }
    if (!pasted && !file.name) { setTeamImportError('Paste a team list or choose a CSV file.'); return; }
    let csv = pasted;
    try {
      if (file.name) csv = await file.text();
    } catch {
      if (form.isConnected) setTeamImportError('Could not read the CSV file.');
      return;
    }
    if (!form.isConnected) return;
    try {
      const rows = parseCsv(csv).filter(({ cells }) => /^\d+$/.test(cells[0] || '') && cells[1]);
      if (!rows.length) throw new Error('The CSV needs at least one row with a team number and name.');
      const saved = await saveConfirmed(state => rows.reduce((next, { cells }) => {
        const [number, ...name] = cells;
        return saveTeam(next, { number, name: name.join(', ') }, next.teams.some(team => team.number === number) ? number : null);
      }, state));
      if (saved) close();
    } catch (error) { setTeamImportError(error.message); }
  };
  const saveScheduleImport = async event => {
    event.preventDefault();
    setScheduleImportError('');
    try {
      let count;
      const saved = await saveConfirmed(state => {
        const imported = importScheduleCsv(state, pasteList, id);
        count = imported.length;
        return { ...state, matches: [...state.matches, ...imported] };
      });
      if (saved) closeWithNotice(`${count} matches imported`);
    } catch (error) { setScheduleImportError(error.message); }
  };
  const addMatch = (match) => save(p => ({ ...p, matches: [...p.matches, { id: id(), status: 'scheduled', ...match }] }));
  const submitMatchPatch = async (values) => {
    const original = originalMatch.current;
    if (!original || submittingMatch) return false;
    const patch = matchEditPatch(original, values);
    if (!Object.keys(patch.changes).length) { close(); return false; }
    setSubmittingMatch(true);
    try {
      const result = await saveMatchEdit(original.id, patch.originals, patch.changes);
      if (!result.ok) setMatchEditError(result.error);
      return result.ok;
    } finally { setSubmittingMatch(false); }
  };
  const saveScheduleItem = async () => {
    const editing = kind === 'edit-item';
    try {
      const values = { name: breakTitle, time: time ?? '', type: 'Non Break Item', fieldId: '', teamA: '', teamB: '' };
      const saved = editing ? await submitMatchPatch({
        name: breakTitle, time,
        ...(itemStatus === null ? {} : { status: itemStatus })
      }) : addMatch(validateScheduleMatch(data, values));
      if (saved) closeWithNotice(editing ? 'Schedule item updated' : 'Schedule item added');
    } catch (error) { setMatchEditError(error.message); }
  };
  const saveMatch = async () => {
    setMatchEditError('');
    const editing = kind === 'edit-match';
    const testMatch = matchType === 'Test Match';
    try {
      if (editing) {
        if (await submitMatchPatch({ name: matchName, type: matchType, time, fieldId, teamA, teamB, wildcardA, wildcardB, status: matchStatus })) {
          closeWithNotice('Match updated');
        }
        return;
      }
      const saved = await saveConfirmed(state => {
        const details = validateScheduleMatch(state, {
          name: testMatch && matchName === 'Robot Round' ? 'Test Match' : matchName,
          type: matchType, time: time.trim(), fieldId: fieldId || '', teamA, teamB, wildcardA, wildcardB,
        });
        if (testMatch && isActiveField(fieldById(state, fieldId))) throw new Error('Stop this field’s match before loading a test match.');
        const match = { id: id(), ...details, status: 'scheduled' };
        const next = { ...state, matches: [...state.matches, match] };
        return testMatch ? loadMatch(next, match.id, fieldId) : next;
      });
      if (saved) closeWithNotice(testMatch ? 'Test match loaded' : 'Match added to schedule');
    } catch (error) { setMatchEditError(error.message); }
  };
  const saveBreak = async () => {
    const end = parseScheduleTime(breakEndTime);
    if (end === null) { setBreakTimeError('Enter a valid end time and include AM or PM.'); return; }
    const linkedMatch = matchById(data, afterMatchId);
    const start = linkedMatch ? matchTimeOrder(linkedMatch) + matchDuration(null, data.event) / 60 : parseScheduleTime(breakStartTime);
    if (afterMatchId && (!linkedMatch || matchTimeOrder(linkedMatch) >= 1440)) { setBreakTimeError('Choose a match with a scheduled time.'); return; }
    if (start === null) { setBreakTimeError('Enter a valid start time and include AM or PM.'); return; }
    if ((end < start ? end + 1440 : end) <= start) {
      setBreakTimeError(linkedMatch ? 'The end time must be after the selected match finishes.' : 'The end time must differ from the start time.');
      return;
    }
    const value = { title: breakTitle.trim(), meal: breakMeal, afterMatchId, startTime: linkedMatch ? '' : formatScheduleTime(start), endTime: formatScheduleTime(end) };
    try {
      const saved = await saveConfirmed(state => {
        if (kind !== 'edit-break') return { ...state, breaks: [...(state.breaks || []), { id: id(), ...value }] };
        const current = state.breaks.find(item => item.id === identifier);
        if (!current) throw new Error('This break was removed.');
        const updated = { ...current, ...value };
        if (breakStatus === 'running' && (!current.startedAt || current.endedAt)) {
          const reference = now ?? Date.now();
          if (scheduleBreakTimer(updated, state, reference).endDeadlineAt <= reference) {
            throw new Error('Set a new end time before starting this break. Its planned end has passed.');
          }
        }
        return setBreakStatus({ ...state, breaks: state.breaks.map(item => item === current ? updated : item) }, identifier, breakStatus);
      });
      if (saved) closeWithNotice(lateBreakStart ? 'Break started' : kind === 'edit-break' ? 'Break updated' : 'Break added to schedule');
    } catch (error) { setBreakTimeError(error.message); }
  };
  const actionField = ['field', 'remove-field'].includes(kind) ? fieldById(data, identifier) : null;
  const actionMatch = matchById(data, actionField?.currentMatch);
  const affectedMatches = kind === 'remove-field' ? matchesAffectedByFieldRemoval(data, identifier) : [];
  const removalBlocker = actionField && fieldRemovalBlocker(data, actionField.id);
  const awardsBlocker = fieldAwardsBlocker(data);
  const title = ({ 'edit-item': 'Edit Schedule Item', 'add-team': 'Add a team', 'edit-team': 'Edit team', 'delete-team': 'Delete team', 'import-teams': 'Import team CSV', 'add-match': 'Add a match', 'edit-match': 'Edit match', 'load-scheduled-match': 'Load match', 'delete-match': 'Delete match', 'add-break': 'Add a break', 'edit-break': 'Edit break', 'delete-break': 'Delete break', 'generate': 'Generate rounds', 'import-schedule': 'Import schedule CSV', 'add-award': 'New award', 'edit-award': 'Edit award', 'delete-award': 'Delete award', 'field-mode': 'Field mode', 'field': 'Field actions', 'remove-field': 'Remove field', 'quick-menu': 'Match actions' })[kind] || kind;
  const desc = ({ 'add-team': 'Add the team details to your event roster.', 'add-match': '', 'edit-break': 'Update the break placement and end time.', 'generate': 'Create a balanced schedule across all fields.', 'add-award': 'Add an award to the ceremony list.' })[kind] || '';
  return <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && close()}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby={kind === 'quick-menu' ? undefined : 'modal-title'} aria-label={kind === 'quick-menu' ? title : undefined} onKeyDown={e => { if (e.key === 'Escape') close(); }}><div className={`modal-heading ${kind === 'quick-menu' ? 'quick-menu-heading' : ''}`}><div><div className="eyebrow">{kind === 'add-match' && identifier === 'quick' ? 'Event Quick Actions' : kind === 'quick-menu' ? 'Event Quick Actions' : kind === 'generate' ? 'SCHEDULE BUILDER' : kind.includes('team') ? 'TEAM ROSTER' : kind.includes('award') ? 'CEREMONY' : 'EVENT SETUP'}</div>{kind !== 'quick-menu' && <h2 id="modal-title">{identifier === 'schedule' && ['add-match', 'add-break', 'add-item'].includes(kind) ? 'Add Schedule Item' : title}</h2>}{desc && <p>{desc}</p>}</div><button className="icon-button" aria-label="Close dialog" onClick={close}><Icon name="close" /></button></div>
    {!notice && identifier === 'schedule' && ['add-match', 'add-break', 'add-item'].includes(kind) && <label className="form-label schedule-item-type">Schedule item<select value={kind} onChange={e => setModal(`${e.target.value}:schedule`)}><option value="add-match">Match</option><option value="add-item">Non Break Item</option><option value="add-break">Break</option></select></label>}
    {notice ? <div className="modal-success"><span className="success-mark"><Icon name="check" /></span><b>{notice}</b></div> : <>
    {kind === 'quick-menu' && <div className="quick-actions">{[['Open Match Controller', 'dashboard', () => { openDisplay('controller'); close(); }], ['Prepare Next Field', 'schedule', () => setModal(`load:${data.fields.find(f => !f.currentMatch)?.id || data.fields[0]?.id}`)], ['Custom Match', 'notepad-plus', () => setModal('add-match:quick')], ['Field Mode', 'sliders', () => setModal('field-mode')], ['Launch Field Screen', 'monitor', () => { openDisplay('field'); close(); }], ['Launch Audience Window', 'monitor', () => { openDisplay('audience'); close(); }], ['Stop All Fields', 'stop', () => { save(p => p.fields.filter(isActiveField).reduce((state, field) => abortMatch(state, field.id), p)); close(); }]].map(([label, icon, action]) => <button key={label} className={`quick-action ${label === 'Stop All Fields' ? 'quick-action-danger' : ''}`} onClick={action}><Icon name={icon} />{label}<Icon name="chevron" size={15} /></button>)}</div>}
    {kind === 'field' && actionField && <div className="modal-form">
      <div className="field-context-card"><b>{actionField.name}</b><small>{actionMatch?.name || 'Nothing is loaded yet'}</small></div>
      {actionMatch && <MatchVisibilityControl data={data} field={actionField} save={save} />}
      {isActiveField(actionField) && <p role="status">Stop the match before loading, unloading, or changing visibility.</p>}
      <div className="modal-actions">
        <Button tone="muted" icon="monitor" onClick={() => { openDisplay('field', { field: actionField.id }); close(); }}>Open field display</Button>
        {actionMatch && <Button tone="danger-soft" disabled={isActiveField(actionField)}
          onClick={() => { if (save(p => discardMatch(p, actionField.id))) close(); }}>{actionField.status === 'stopped' ? 'Discard' : 'Unload'}</Button>}
        <Button tone="primary" disabled={isActiveField(actionField)} onClick={() => setModal(`load:${actionField.id}`)}>Load match</Button>
      </div>
    </div>}
    {kind === 'remove-field' && actionField && <div className="modal-form">
      <p>Remove <b>{actionField.name}</b>? The matches below will show as Unassigned. Completed results will be kept.</p>
      {affectedMatches.length > 0 ? <ul>{affectedMatches.map(match => <li key={match.id}>{match.name} · {matchStatuses[match.status] || match.status}</li>)}</ul> : <p>No matches are assigned to this field.</p>}
      {removalBlocker && <p role="status">{removalBlocker}</p>}
      <div className="modal-actions">
        <Button tone="muted" onClick={close}>Cancel</Button>
        <Button tone="danger-soft" disabled={Boolean(removalBlocker)} onClick={async () => {
          if (await saveConfirmed(state => removeField(state, actionField.id))) close();
        }}>Remove field</Button>
      </div>
    </div>}
    {(kind === 'load' || kind === 'field-mode') && <div className="modal-form">{kind === 'field-mode' ? <div className="field-context-card"><span>APPLIES TO</span><b>All fields</b><small>Change the display mode for every field.</small></div> : <div className="field-context-card"><span>FIELD</span><b>{fieldById(data, fieldId)?.name || 'Select a field'}</b><small>{fieldById(data, fieldId)?.currentMatch ? `${matchById(data, fieldById(data, fieldId).currentMatch)?.name || 'Match loaded'} is on this field` : 'Nothing is loaded yet'}</small></div>}{kind === 'load' ? <><div className="load-list-title">MATCH FROM THE SCHEDULE</div>{isActiveField(fieldById(data, fieldId)) && <p className="load-blocked" role="status">Stop this field’s match before loading another.</p>}{sortMatchesByTime(data.matches.filter(m => m.type !== 'Non Break Item' && (m.status === 'scheduled' || m.status === 'loaded'))).slice(0, 8).map(m => <button key={m.id} className="load-match-row" disabled={isActiveField(fieldById(data, fieldId)) || data.fields.some(f => f.currentMatch === m.id && isActiveField(f))} onClick={() => { if (save(previous => loadMatch(previous, m.id, fieldId))) close(); }}><span><b>{m.name}</b><small>{matchLineupName(data, m, 'A')} vs {matchLineupName(data, m, 'B')}</small></span><span className="field-tag">{fieldById(data, m.fieldId)?.name || 'Unassigned'}</span><Icon name="chevron" size={15} /></button>)}{!data.matches.some(m => m.status === 'scheduled') && <div className="clean-empty">No scheduled matches to load.</div>}</> : <><div className="load-list-title">FIELD MODE</div>{[['matches', 'Matches', 'Timer, status banners, and match name.'], ['awards', 'Awards', 'Show the season logo and hide the timer.']].map(([mode, label, help]) => <button key={mode} className={`mode-choice ${data.fields.length > 0 && data.fields.every(f => f.mode === mode) ? 'selected' : ''}`} disabled={mode === 'awards' && Boolean(awardsBlocker)} title={mode === 'awards' ? awardsBlocker || undefined : undefined}
      onClick={() => save(p => setFieldDisplayMode(p, mode))}><span><b>{label}</b><small>{help}</small></span>{data.fields.length > 0 && data.fields.every(f => f.mode === mode) && <Icon name="check" size={16} />}</button>)}</>}<div className="modal-actions"><Button tone="muted" onClick={close}>Close</Button></div></div>}
    {(kind === 'add-team' || kind === 'edit-team') && <form className="modal-form" onSubmit={saveRosterTeam}>
      <label className="form-label">Team number
        <input autoFocus inputMode="numeric" value={teamNumber} onChange={e => setTeamNumber(e.target.value)} placeholder="e.g. 12034" />
      </label>
      <label className="form-label">Team name
        <input value={teamNameValue} onChange={e => setTeamNameValue(e.target.value)} placeholder="e.g. Circuit Breakers" />
      </label>
      {teamImportError && <p className="auth-error" role="alert">{teamImportError}</p>}
      <div className="modal-actions">
        <Button type="button" tone="muted" onClick={close}>Cancel</Button>
        <Button type="submit" tone="primary" disabled={!teamNumber.trim() || !teamNameValue.trim()}>{kind === 'edit-team' ? 'Save changes' : 'Add team'}</Button>
      </div>
    </form>}
    {kind === 'load-scheduled-match' && <form className="modal-form" onSubmit={event => {
      event.preventDefault();
      if (matchToLoad && save(previous => loadMatch(previous, matchToLoad.id, loadFieldId))) close();
    }}>
      <label className="form-label">Which field should load {matchToLoad?.name || 'this match'}?
        <select autoFocus required value={loadFieldId} onChange={event => setLoadFieldId(event.target.value)}>
          <option value="">Choose a field</option>
          {data.fields.map(field => <option key={field.id} value={field.id} disabled={!canLoadOnField(field)}>{field.name}{isActiveField(field) ? ' (in use)' : ''}</option>)}
        </select>
      </label>
      {matchIsActive && <p className="load-blocked" role="status">Stop this match before loading it again.</p>}
      {matchToLoad && !matchIsActive && !data.fields.some(canLoadOnField) && <p className="load-blocked" role="status">No fields are available.</p>}
      <div className="modal-actions">
        <Button type="button" tone="muted" onClick={close}>Cancel</Button>
        <Button type="submit" tone="ready" disabled={!canLoadOnField(fieldById(data, loadFieldId))}>Load match</Button>
      </div>
    </form>}
    {kind === 'import-teams' && <form className="modal-form" onSubmit={importTeams}>
      <label className="form-label">Paste a team list
        <textarea rows="5" value={pasteList} onChange={e => { setPasteList(e.target.value); setTeamImportError(''); }}
          placeholder={'3305, Robo Ravens\n7788, Gear Gliders'} />
      </label>
      <label className="form-label">CSV file
        <input type="file" name="csv" accept=".csv,text/csv" onChange={() => setTeamImportError('')} />
      </label>
      <p>Enter one team per line with the team number and name separated by a comma.</p>
      {teamImportError && <p className="auth-error" role="alert">{teamImportError}</p>}
      <div className="modal-actions">
        <Button type="button" tone="muted" onClick={close}>Cancel</Button>
        <Button type="submit" tone="primary">Import CSV</Button>
      </div>
    </form>}
    {['add-item', 'edit-item'].includes(kind) && <div className="modal-form">
      {matchEditError && <p role="alert">{matchEditError}</p>}
      {kind === 'edit-item' && editMatch && <label className="form-label">Status
        <select value={itemStatus ?? scheduleItemStatus(editMatch)} onChange={e => { setItemStatus(e.target.value); setMatchEditError(''); }}>
          {Object.entries(scheduleItemStatuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>}
      <label className="form-label">Title<input value={breakTitle === 'Break' ? '' : breakTitle} onChange={e => setBreakTitle(e.target.value)} placeholder="Opening ceremony" /></label>
      <label className="form-label">Time<input value={time} onChange={e => { setTime(e.target.value); setTimeError(''); }} placeholder="9:30 AM" />{timeError && <small role="alert">{timeError}</small>}</label>
      <div className="modal-actions">
        {kind === 'edit-item' && editMatch && <Button tone="danger-soft" className="edit-match-delete" onClick={() => setModal(`delete-match:${editMatch.id}`)}>Delete item</Button>}
        <Button tone="muted" onClick={close}>Cancel</Button>
        <Button tone="primary" disabled={!breakTitle.trim() || breakTitle === 'Break'} onClick={saveScheduleItem}>{kind === 'edit-item' ? 'Save changes' : 'Add to schedule'}</Button>
      </div>
    </div>}
    {(kind === 'add-match' || kind === 'edit-match') && <form className="modal-form" onSubmit={event => { event.preventDefault(); void saveMatch(); }}>
      {matchEditError && <p role="alert">{matchEditError}</p>}
      {kind === 'edit-match' && <label className="form-label">Status
        <select value={matchStatus} onChange={e => { setMatchStatus(e.target.value); setMatchEditError(''); }}>
          {Object.entries(matchStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>}
      <label className="form-label">Match name<input value={matchName} onChange={e => setMatchName(e.target.value)} /></label>
      <div className="form-grid">
        <label className="form-label">Type
          <select value={matchType} onChange={e => {
            setMatchType(e.target.value);
            if (e.target.value === 'Test Match') {
              setTime('');
              if (teamA === tbdTeam) setTeamA('');
              if (teamB === tbdTeam) setTeamB('');
              setWildcardA(false); setWildcardB(false);
            }
          }}>
            {scheduleMatchTypes.map(type => <option key={type}>{type}</option>)}
          </select>
        </label>
        <label className="form-label">Time{matchType === 'Test Match' ? ' (optional)' : ''}
          <input value={time ?? ''} onChange={e => { setTime(e.target.value); setTimeError(''); }} placeholder="9:30 AM" />
          <small className="time-input-hint">Use h:mm AM or PM, for example 9:30 AM.</small>
        </label>
        <label className="form-label full">Field
          <select value={fieldId || ''} onChange={e => setFieldId(e.target.value)}>
            <option value="" disabled>Unassigned</option>
            {data.fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
          </select>
        </label>
        <div className="match-team-assignment">
          <label className="form-label">Team A
            <select value={teamA} onChange={e => { setTeamA(e.target.value); setWildcardA(false); setMatchEditError(''); }}>
              <option value="">{matchType === 'Test Match' ? 'No Team' : 'Choose a team'}</option>
              {matchType !== 'Test Match' && <option value={tbdTeam}>TBD</option>}
              {data.teams.map(team => <option key={team.number} value={team.number}>{team.number} · {team.name}</option>)}
            </select>
          </label>
          {matchType !== 'Test Match' && <label className="match-wildcard-option">
            <input type="checkbox" checked={wildcardA} disabled={!teamA || teamA === tbdTeam || editingActiveMatch}
              onChange={e => setWildcardA(e.target.checked)} /><span>Team A is a wildcard</span>
          </label>}
        </div>
        <div className="match-team-assignment">
          <label className="form-label">Team B
            <select value={teamB} onChange={e => { setTeamB(e.target.value); setWildcardB(false); setMatchEditError(''); }}>
              <option value="">{matchType === 'Test Match' ? 'No Team' : 'Choose a team'}</option>
              {matchType !== 'Test Match' && <option value={tbdTeam}>TBD</option>}
              {data.teams.map(team => <option key={team.number} value={team.number}>{team.number} · {team.name}</option>)}
            </select>
          </label>
          {matchType !== 'Test Match' && <label className="match-wildcard-option">
            <input type="checkbox" checked={wildcardB} disabled={!teamB || teamB === tbdTeam || editingActiveMatch}
              onChange={e => setWildcardB(e.target.checked)} /><span>Team B is a wildcard</span>
          </label>}
        </div>
        {matchTbdBlocker({ type: matchType, teamA, teamB }) && <small className="time-input-hint full">
          Assign teams to the TBD slots before marking this match Ready.
        </small>}
        {(wildcardA || wildcardB) && <small className="time-input-hint full">
          A wildcard plays the match without using one of that team’s scored rounds.
        </small>}
      </div>
      <div className="modal-actions">
        {kind === 'edit-match' && editMatch && <Button type="button" tone="danger-soft" className="edit-match-delete" onClick={() => setModal(`delete-match:${editMatch.id}`)}>Delete match</Button>}
        <Button type="button" tone="muted" onClick={close}>Cancel</Button>
        <Button type="submit" tone="primary" disabled={!matchName.trim() || submittingMatch}>{kind === 'edit-match' ? 'Save changes' : matchType === 'Test Match' ? 'Load Match' : 'Add to schedule'}</Button>
      </div>
    </form>}
    {['add-break', 'edit-break'].includes(kind) && <div className="modal-form">
      {lateBreakStart ? <p role="status">The planned end has passed. Enter a new end time before starting this break.</p>
        : kind === 'edit-break' && <label className="form-label">Status<select value={breakStatus} onChange={e => setBreakStatusValue(e.target.value)}>{Object.entries(breakStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      <label className="form-label">Break title<input value={breakTitle} onChange={e => setBreakTitle(e.target.value)} placeholder="e.g. Lunch break" /></label>
      <label className="break-meal-option"><input type="checkbox" checked={breakMeal} onChange={e => setBreakMeal(e.target.checked)} /><span>Meal</span></label>
      <div className="form-grid">
        <label className="form-label full">Starts after match<select value={afterMatchId} onChange={e => { setAfterMatchId(e.target.value); setBreakTimeError(''); }}>
          <option value="">No match (use start time)</option>
          {sortMatchesByTime(data.matches.filter(m => m.type !== 'Test Match' || m.id === afterMatchId)).map(m => <option key={m.id} value={m.id}>{m.name} · {m.time}</option>)}
        </select></label>
        {!afterMatchId && <label className="form-label full">Start time<input value={breakStartTime} onChange={e => { setBreakStartTime(e.target.value); setBreakTimeError(''); }} placeholder="12:00 PM" /></label>}
        <label className="form-label full">End time<input value={breakEndTime} onChange={e => { setBreakEndTime(e.target.value); setBreakTimeError(''); }} placeholder="12:30 PM" /></label>
        {breakTimeError && <small className="time-input-error full" role="alert">{breakTimeError}</small>}
      </div>
      <div className="modal-actions">
        {kind === 'edit-break' && editBreak && <Button tone="danger-soft" className="edit-match-delete" onClick={() => setModal(`delete-break:${editBreak.id}`)}>Delete break</Button>}
        <Button tone="muted" onClick={close}>Cancel</Button>
        <Button tone="primary" disabled={!breakTitle.trim()} onClick={saveBreak}>{lateBreakStart ? 'Start break' : kind === 'edit-break' ? 'Save changes' : 'Add break'}</Button>
      </div>
    </div>}
    {['delete-match', 'delete-break'].includes(kind) && <div className="modal-form">
      <p className="delete-match-copy">Delete <b>{scheduleItemToDelete?.[deletingBreak ? 'title' : 'name'] || `this ${scheduleItemKind}`}</b> from the schedule? This cannot be undone.</p>
      <div className="modal-actions">
        <Button tone="muted" onClick={close}>Cancel</Button>
        <Button tone="danger-soft" disabled={!scheduleItemToDelete || !!scheduleDeleteBlocker} title={scheduleDeleteBlocker || undefined} onClick={() => {
          const targets = deletingBreak ? { breakIds: [identifier] } : { matchIds: [identifier] };
          try {
            if (save(p => deleteScheduleItems(p, targets))) closeWithNotice(deletingBreak ? 'Break deleted' : 'Match deleted');
          } catch (error) { window.alert(error.message); }
        }}>Delete {scheduleItemKind}</Button>
      </div>
    </div>}
    {kind === 'delete-team' && <div className="modal-form"><p className="delete-match-copy">Delete team <b>{deleteTeam?.number} · {deleteTeam?.name}</b>? Its match and award assignments will be cleared.</p><div className="modal-actions"><Button tone="muted" onClick={close}>Cancel</Button><Button tone="danger-soft" disabled={!deleteTeam} onClick={() => { save(p => {
      let next = { ...p, teams: p.teams.filter(t => t.number !== identifier), matches: p.matches.map(m => ({
        ...m,
        ...(m.teamA === identifier ? { teamA: '', wildcardA: false } : {}),
        ...(m.teamB === identifier ? { teamB: '', wildcardB: false } : {})
      })) };
      for (const award of p.awards) {
        if (award.team === identifier) next = updateAward(next, award.id, { team: '', secondTeam: '' });
        else if (award.secondTeam === identifier) next = updateAward(next, award.id, { secondTeam: '' });
      }
      return next;
    }); closeWithNotice('Team deleted'); }}>Delete team</Button></div></div>}
    {kind === 'delete-award' && <div className="modal-form"><p className="delete-match-copy">Delete <b>{deleteAward?.name || 'this award'}</b> from the ceremony list?</p><div className="modal-actions"><Button tone="muted" onClick={close}>Cancel</Button><Button tone="danger-soft" disabled={!deleteAward} onClick={() => { save(p => { const awards = p.awards.filter(a => a.id !== identifier); const selected = p.audience.awardId === identifier; return { ...p, awards, audience: selected ? { ...p.audience, awardId: awards[0]?.id || '', awardPresentation: 'hidden' } : p.audience }; }); closeWithNotice('Award deleted'); }}>Delete award</Button></div></div>}
    {kind === 'generate' && <form className="modal-form" onSubmit={event => {
      event.preventDefault();
      if (needsMoreTeams) return;
      const startMinutes = parseScheduleTime(startTime);
      if (startMinutes === null) { setStartTimeError('Enter a valid time and include AM or PM.'); return; }
      let addedCount = 0;
      try {
        const saved = save(state => {
          const result = generateSchedule(state, { startMinutes, practiceCount, roundCount, gap }, id);
          addedCount = result.addedCount;
          return result.matches === state.matches ? state : { ...state, matches: result.matches };
        });
        if (saved) closeWithNotice(`${addedCount} matches generated`);
      } catch (error) {
        setStartTimeError(error.message);
      }
    }}>
      <div className="generate-callout"><Icon name="spark" /><span>New matches are added around existing matches and breaks. Existing matches keep their times and assignments.</span></div>
      {needsMoreTeams && <p className="load-blocked" role="status">Add or import at least two teams in Teams before generating a schedule.</p>}
      {unplacedScheduleBreaks(data).length > 0 && <p className="time-input-hint">Edit breaks with a missing match or invalid time to reserve their time.</p>}
      <div className="form-grid">
        <label className="form-label">Practice rounds
          <input type="number" min="0" max="12" value={practiceCount} onChange={e => setPracticeCount(Number(e.target.value))} />
        </label>
        <label className="form-label">Robot rounds
          <input type="number" min="0" max="20" value={roundCount} onChange={e => setRoundCount(Number(e.target.value))} />
        </label>
        <label className="form-label">First match at
          <input value={startTime} onChange={e => { setStartTime(e.target.value); setStartTimeError(''); }} placeholder="9:00 AM" aria-invalid={!!startTimeError} aria-describedby={startTimeError ? 'start-time-error' : undefined} />
          {startTimeError && <small className="time-input-error" id="start-time-error" role="alert">{startTimeError}</small>}
          <small className="time-input-hint">Include AM or PM.</small>
        </label>
        <label className="form-label">Minutes between matches
          <input type="number" min="1" max="60" value={gap} onChange={e => setGap(Number(e.target.value))} />
        </label>
      </div>
      <div className="modal-actions">
        <Button type="button" tone="muted" onClick={close}>Cancel</Button>
        <Button type="submit" tone="primary" disabled={needsMoreTeams}>Generate schedule</Button>
      </div>
    </form>}
    {kind === 'import-schedule' && <form className="modal-form" onSubmit={saveScheduleImport}>
      <div className="generate-callout"><Icon name="alert" /><span>Use six columns in order (name, type, time, field, team A, team B). Use a field name from your event and a team number or TBD for each team slot. Include AM or PM in times. Quote values that contain commas.</span></div>
      <label className="form-label">Schedule CSV
        <textarea rows="7" value={pasteList} onChange={e => { setPasteList(e.target.value); setScheduleImportError(''); }}
          placeholder={'"Robot Round 7, rematch", Robot Round, 9:30 AM, Field 1, 01234, TBD'} aria-invalid={!!scheduleImportError}
          aria-describedby={scheduleImportError ? 'schedule-import-error' : undefined} />
      </label>
      {scheduleImportError && <small className="time-input-error" id="schedule-import-error" role="alert">{scheduleImportError}</small>}
      <div className="modal-actions"><Button type="button" tone="muted" onClick={close}>Cancel</Button><Button type="submit" tone="primary">Import schedule</Button></div>
    </form>}
    {(kind === 'add-award' || (kind === 'edit-award' && editAward)) && <div className="modal-form">
      <label className="form-label">Award name
        <input value={awardName ?? editAward?.name ?? ''} onChange={e => setAwardName(e.target.value)} placeholder="e.g. Volunteer of the Year" />
      </label>
      <label className="form-label">{selectedSecondTeam ? 'First-place team' : 'Winning team (optional)'}
        <AwardTeamSelect aria-label={selectedSecondTeam ? 'First-place team' : 'Winning team (optional)'}
          teams={data.teams} value={selectedAwardTeam} exclude={selectedSecondTeam}
          allowEmpty={!selectedSecondTeam} onChange={setAwardTeam} />
      </label>
      <label className="form-label">Second-place team (optional)
        <AwardTeamSelect aria-label="Second-place team (optional)" aria-describedby="second-place-hint"
          teams={data.teams} value={selectedSecondTeam} exclude={selectedAwardTeam}
          disabled={!selectedAwardTeam || Boolean(selectedAwardPerson.trim())} onChange={setAwardSecondTeam} />
      </label>
      <small id="second-place-hint" className="time-input-hint">{selectedAwardPerson.trim() ? 'Clear the person to assign two teams.' : 'Choose a winning team, then add a second-place team to reveal before the winner.'}</small>
      {!selectedSecondTeam && <label className="form-label">Person (optional)
        <input value={selectedAwardPerson} onChange={e => setAwardPerson(e.target.value)} placeholder="Recipient name" />
      </label>}
      <div className="modal-actions">
        <Button tone="muted" onClick={close}>Cancel</Button>
        <Button tone="primary" disabled={!(awardName ?? editAward?.name ?? '').trim() || !rankedTeamsValid} onClick={() => {
          const changes = {
            name: (awardName ?? editAward?.name ?? '').trim(),
            team: selectedAwardTeam,
            secondTeam: selectedSecondTeam,
            person: selectedAwardPerson.trim(),
          };
          if (save(state => editAward
            ? updateAward(state, editAward.id, changes)
            : { ...state, awards: [...state.awards, { id: id(), ...changes, status: awardStatus(changes) }] })) {
            closeWithNotice(editAward ? 'Award updated' : 'Award created');
          }
        }}>{editAward ? 'Save changes' : 'Create award'}</Button>
      </div>
    </div>}
    </>}
  </section></div>;
}

function DisplayConnectionError({ online }) {
  if (online) return null;
  return <div className="display-no-comms" role="alert"><div><Icon name="alert" size={48} /><h1>No Comms</h1><p>Connection to the event server lost.</p><small>Reconnecting automatically…</small></div></div>;
}

const startupDigitDuration = 800;

function FieldStartupClock({ offset }) {
  const [frame, setFrame] = useState(null);
  useLayoutEffect(() => {
    if (offset === null) return;
    let timer;
    const tick = () => {
      clearTimeout(timer);
      const serverTime = performance.now() + offset;
      const step = Math.floor(serverTime / startupDigitDuration);
      const elapsed = serverTime - step * startupDigitDuration;
      setFrame({ step, elapsed, offset });
      timer = setTimeout(tick, Math.ceil(startupDigitDuration - elapsed));
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
  }, [offset]);
  if (!frame) return '--:--';
  const pair = String(frame.step % 10).repeat(2);
  return <span key={`${frame.step}:${frame.offset}`} className="field-startup-digit" style={{ animationDuration: `${startupDigitDuration}ms`, animationDelay: `${-frame.elapsed}ms` }} aria-hidden="true">{pair}:{pair}</span>;
}

function FieldScreen({ data, save, clock, fieldId, setFieldId, online, streamHealthy, notice, dismissNotice, audioEnabled = false, canControl = false, onDisplayField }) {
  const { now, offset } = clock;
  const [fullscreen, setFullscreen] = useState(false);
  const field = fieldById(data, fieldId);
  useEffect(() => {
    onDisplayField(field?.id || null);
    return () => onDisplayField(null);
  }, [field?.id, onDisplayField]);
  usePageTitle(field ? `${field.name} · Field display` : 'Field display', data.event.name);
  const match = matchById(data, field?.currentMatch);
  const { error: playbackError } = useMatchAudio(data, clock, field, { initiallyEnabled: audioEnabled });
  const duration = matchDuration(field, data.event);
  const awardsMode = !isActiveField(field) && field?.mode === 'awards';
  const activeBreak = !isActiveField(field) && (activeScheduleBreak(data, now)
    || (field?.mode === 'break' ? (data.breaks || []).find(item => item.id === field.loadedBreakId && !item.endedAt && item.status !== 'done') : null));
  const hasContent = Boolean(field && (field.currentMatch || field.mode === 'awards' || activeBreak));
  const [hasReceivedContent, setHasReceivedContent] = useState(hasContent);
  useEffect(() => {
    if (hasContent) setHasReceivedContent(true);
  }, [hasContent]);
  const showStartupClock = online && field?.status === 'empty' && !hasContent && !hasReceivedContent;
  const remaining = matchSecondsRemaining(field?.startAt, duration, now);
  const countdown = secondsRemaining(field?.countdownUntil, now);
  const update = (updates) => save(p => ({ ...p, fields: p.fields.map(f => f.id === field.id ? { ...f, ...updates } : f), matches: updates.status === 'loaded' ? p.matches.map(m => m.id === field.currentMatch ? { ...m, status: 'loaded' } : m) : p.matches }));
  useEffect(() => { const onKey = (e) => { if (e.key === 'Escape') setFullscreen(false); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);
  if (!field) return <div className="screen-empty">No field configured. Add one from Setup.</div>;
  const matchReady = field.status === 'ready' && match?.status === 'ready';
  const currentAudienceField = audienceField(data);
  const currentAudienceMatch = currentAudienceField?.id !== field.id ? matchById(data, currentAudienceField?.currentMatch) : null;
  const { backgroundImage, accentColor } = data.audience;
  const awardsAccent = accentColor && validAudienceAccentColor(accentColor) ? accentColor : undefined;
  const awardsBackground = backgroundImage && validAudienceBackground(backgroundImage) ? `url("${backgroundImage}")` : undefined;
  const isNotReady = field.status === 'loaded' && field.notReady;
  const bannerText = isNotReady ? 'Match Not Ready to Start - Scorekeeper' : matchReady || field.status === 'countdown' ? 'Ready To Start Match' : field.status === 'stopped' ? 'Match Aborted' : field.status === 'error' ? 'Timer Error - Match Stopped' : field.status === 'running' && remaining === 0 ? 'Match Over - Awaiting Next Match' : field.status === 'current' ? 'Up Next' : field.status === 'next' ? (currentAudienceMatch ? `On Deck After ${currentAudienceMatch.name}` : 'On Deck') : field.status === 'loaded' && match?.status === 'done' ? 'Match Over - Awaiting Next Match' : '';
  const bannerClass = isNotReady || field.status === 'stopped' || field.status === 'error' ? 'banner-danger' : field.status === 'current' || field.status === 'next' || field.status === 'loaded' || field.status === 'running' && remaining === 0 ? 'banner-warning' : 'banner-ready';
  return <div className={`field-screen ${field.status === 'running' ? 'field-running' : ''}`} style={{
    '--field-accent': field.color, '--awards-accent': awardsAccent, '--awards-ink': awardsAccent && inkOn(awardsAccent),
    '--awards-logo-background': awardsAccent && 'color-mix(in srgb, var(--awards-accent) 70%, #101923)',
  }}>
    <DisplayConnectionError online={online} />
    <div className="field-screen-top">
      <div className="screen-brand"><span className="screen-brand-icon"><Icon name="spark" size={20} /></span><span>SPARK</span></div>
      <div className="field-select-wrap"><span>FIELD DISPLAY</span><select aria-label="Choose field" value={fieldId} onChange={e => setFieldId(e.target.value)}>{data.fields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select><i style={{ background: online ? '#4eddb0' : '#a0aaa5' }} />{online ? streamHealthy ? 'Connected' : 'Polling updates' : 'Offline'}</div>
      <button className="full-screen-trigger" onClick={() => { setFullscreen(true); document.documentElement.requestFullscreen?.().catch(() => {}); }}>⛶ <span>Full screen</span></button>
    </div>
    {canControl && notice && <div className="event-notice" role="alert">{notice}<button aria-label="Dismiss notice" onClick={dismissNotice}>×</button></div>}
    <div className="field-screen-content">
      <div className="field-screen-event"><span className="field-screen-accent" />{data.event.name} <span>·</span> {field.name}</div>
      {activeBreak && !awardsMode ? <>
        <div className="field-countdown"><AnimatedClock value={activeBreak.startedAt ? fmt(breakSecondsRemaining(activeBreak, now, data.event)) : '--:--'} /></div>
        <div className="field-status-banner banner-warning">{activeBreak.title}</div>
      </> : awardsMode ? <div className="field-awards-state" style={{ backgroundImage: awardsBackground }}>
        {data.event.seasonLogo && <img className="season-logo-image" src={data.event.seasonLogo} alt="Season logo" />}
        <span>AWARDS MODE</span><h1>{data.event.name}</h1><p>Thank you for an incredible season</p>
      </div> : field.status === 'empty' || field.status === 'loaded' && !isNotReady || !match ? <>
        <div className="field-countdown">{showStartupClock ? <FieldStartupClock offset={offset} /> : '--:--'}</div><div className={`field-status-banner ${isNotReady ? 'banner-danger' : 'banner-warning'}`}>{isNotReady ? 'Match Not Ready to Start - Scorekeeper' : 'No Match Assigned'}</div>
      </> : <>
        <div className="field-match-context"><span className="match-type-tag">{match.type}</span></div>
        {(isNotReady || ['current', 'next'].includes(field.status)) ? <div className="field-staged-teams" style={{ '--team-ink': inkOn(field.color) }}>
          <div className="field-staged-team"><span>TEAM {teamById(data, match.teamA)?.number || '—'}</span><strong>{matchLineupName(data, match, 'A', 'TBD')}</strong></div>
          <span className="field-staged-amp" aria-label="and">&amp;</span>
          <div className="field-staged-team"><span>TEAM {teamById(data, match.teamB)?.number || '—'}</span><strong>{matchLineupName(data, match, 'B', 'TBD')}</strong></div>
        </div> : <div className={`field-countdown ${remaining !== null && remaining <= 30 && field.status === 'running' ? 'countdown-warning' : ''} ${remaining === 0 && field.status === 'running' ? 'countdown-over' : ''}`}><AnimatedClock key={matchClockKey(field)} value={matchReady ? fmt(data.event.matchLength) : field.status === 'countdown' ? fmt(countdown) : field.status === 'running' ? fmt(remaining) : '--:--'} /></div>}
        {bannerText && <div className={`field-status-banner ${bannerClass}`}>{bannerText}</div>}
        <div className="field-score-row"><div className="field-team"><span>TEAM A</span><b>{teamById(data, match.teamA)?.number || '—'}</b><strong>{matchLineupName(data, match, 'A', 'TBD')}</strong></div><div className="field-vs">VS</div><div className="field-team"><span>TEAM B</span><b>{teamById(data, match.teamB)?.number || '—'}</b><strong>{matchLineupName(data, match, 'B', 'TBD')}</strong></div></div>
        <div className="field-control-bar">{canControl && <>{field.status === 'running' || field.status === 'countdown' ? <Button tone="danger-soft" icon="stop" onClick={() => save(previous => abortMatch(previous, field.id))}>Stop match</Button> : field.status === 'stopped' ? <>{data.audience.currentFieldId === field.id && <Button tone="primary" onClick={() => requestMatchAction(data, save, field.id, 'ready')}>Ready</Button>}<Button tone="muted" onClick={() => save(previous => discardMatch(previous, field.id))}>Discard</Button></> : <Button tone="primary" icon="play" disabled={!matchReady || data.fields.some(isActiveField)} onClick={() => requestMatchAction(data, save, field.id, 'start')}>Start match</Button>}{matchReady && <Button tone="danger-soft" onClick={() => save(previous => unreadyMatch(previous, field.id))}>Un-Ready</Button>}</>}<span>ESC to exit full screen</span><span className="field-connected"><i /> {online ? 'Connected to event server' : 'Waiting for connection'}</span></div>
      </>}
    </div>
    {awardsMode ? <div className="field-screen-bottom field-awards-bottom"><span>{data.event.name} - Awards Ceremony</span></div> : <div className="field-screen-bottom" style={{ background: field.color, color: inkOn(field.color) }}><span>{data.event.name} – {field.name}</span><span>{activeBreak?.title || (field.status !== 'loaded' && field.status !== 'empty' ? match?.name : null) || 'No Match'}</span></div>}
    {playbackError && <div className="field-audio-controls"><span role="alert">{playbackError} <a href="?screen=field">Open field setup</a></span></div>}
    {fullscreen && <button className="fullscreen-exit" onClick={() => { setFullscreen(false); document.exitFullscreen?.().catch(() => {}); }}>Exit full screen · Esc</button>}
  </div>;
}

function FieldSetup({ data, generation, save, clock, online, streamHealthy, notice, dismissNotice, initialField, canControl, onDisplayField }) {
  const [fieldId, setFieldId] = useState(() => initialField || sessionStorage.getItem('spark-field-selection') || data.fields[0]?.id || '');
  const [connected, setConnected] = useState(false);
  const [enableSounds, setEnableSounds] = useState(false);
  const [startFullScreen, setStartFullScreen] = useState(true);
  const [audioError, setAudioError] = useState('');
  const selectedField = fieldById(data, fieldId);
  const field = selectedField || data.fields[0];
  useEffect(() => {
    if (!selectedField) setConnected(false);
  }, [selectedField]);
  const selectField = selectedId => {
    setFieldId(selectedId);
    sessionStorage.setItem('spark-field-selection', selectedId);
    window.history.replaceState({}, '', `?screen=field&field=${encodeURIComponent(selectedId)}`);
  };
  usePageTitle(connected && selectedField ? `${selectedField.name} · Field display` : 'Configure Field Screen', data.event.name);
  if (connected && selectedField) return <FieldScreen key={generation} data={data} save={save} clock={clock} fieldId={fieldId} setFieldId={selectField} online={online} streamHealthy={streamHealthy} notice={notice} dismissNotice={dismissNotice} audioEnabled={enableSounds} canControl={canControl} onDisplayField={onDisplayField} />;
  return <div className="field-setup-page"><section className="field-setup-card"><div className="field-setup-url"><i /> {data.event.name}</div><h1>Configure Field Screen</h1><div className="field-setup-selects"><label>Field<select value={field?.id || ''} onChange={e => setFieldId(e.target.value)}>{data.fields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label></div><label className="field-setup-sounds"><input type="checkbox" checked={enableSounds} onChange={async e => {
    const checked = e.target.checked; setEnableSounds(checked); setAudioError('');
    if (checked) try { await enableAudio(); } catch (error) { setEnableSounds(false); setAudioError(error.message); }
  }} /> Enable sounds</label><label className="field-setup-sounds"><input type="checkbox" checked={startFullScreen} onChange={e => setStartFullScreen(e.target.checked)} /> Start full screen</label>{audioError && <p role="alert">{audioError}</p>}{fieldId && !selectedField && <p role="status">The selected field is unavailable. Choose a field and connect again.</p>}<div className="field-setup-preview" style={{ '--preview-color': field?.color || '#2d6fe4' }}><b>{data.event.name} – {field?.name}</b></div><div className="field-setup-status"><span className={`field-setup-status-icon ${online ? 'connected' : ''}`} aria-hidden="true"><Icon name={online ? 'check' : 'clock'} size={14} /></span>{online ? (streamHealthy ? 'Connected to the event server' : 'Polling event updates') : 'Connecting to the event server…'}</div><div className="field-setup-connect"><button disabled={!field || !online} onClick={async () => { if (!field) return; if (enableSounds) { try { await enableAudio(); } catch (error) { setAudioError(error.message); return; } } selectField(field.id); if (startFullScreen) document.documentElement.requestFullscreen?.().catch(() => {}); setConnected(true); }}>Connect field <Icon name="arrow" size={15} /></button></div></section></div>;
}

// A fixed 960x540 stage that scales to the window, so every size matches the design boards exactly.
function useStage(previewRef) {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useLayoutEffect(() => {
    const preview = previewRef?.current;
    if (preview) {
      const onResize = () => setSize({ w: preview.clientWidth, h: preview.clientHeight });
      const observer = new ResizeObserver(onResize);
      onResize();
      observer.observe(preview);
      return () => observer.disconnect();
    }
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [previewRef]);
  const scale = Math.min(size.w / 960, size.h / 540) || 1;
  return { scale, left: (size.w - 960 * scale) / 2, top: size.h - 540 * scale };
}

const hexChannels = hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
const relativeLuminance = channels => {
  const [r, g, b] = channels.map(channel => channel / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const inkOn = (hex = '#2f6fdd') => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  return relativeLuminance(hexChannels(m[1])) > 0.179 ? '#000000' : '#ffffff';
};

function awardsAccentStyles(accent) {
  const channels = hexChannels(accent.slice(1));
  const darker = channels.map(channel => Math.round(channel * 0.8));
  const contrastInk = rgb => relativeLuminance(rgb) > 0.179 ? '#000' : '#fff';
  return {
    '--aw-accent-ink': contrastInk(channels),
    '--aw-name-ink': relativeLuminance(channels) <= 0.3 ? '#fff' : '#000',
    '--aw-number-background': `rgb(${darker.join(' ')})`,
    '--aw-number-ink': contrastInk(darker)
  };
}

const EXIT_MS = 1500;
const SCREEN_EXIT_MS = 700;
const PREMATCH_EXIT_MS = 1000;

// Keeps a layer mounted long enough to play its exit animation.
function usePresence(visible, exitMs) {
  const [mounted, setMounted] = useState(visible);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (visible) {
      setMounted(true);
      let showFrame;
      const mountFrame = requestAnimationFrame(() => {
        showFrame = requestAnimationFrame(() => setOn(true));
      });
      return () => {
        cancelAnimationFrame(mountFrame);
        if (showFrame != null) cancelAnimationFrame(showFrame);
      };
    }
    setOn(false);
    const t = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(t);
  }, [visible, exitMs]);
  return { mounted, cls: on ? 'is-shown' : '' };
}

// A new clock phase must render its first reading without rolling out digits from the previous phase.
const matchClockKey = field => `${field?.id}:${field?.currentMatch}:${field?.status}:${field?.startAt ?? field?.countdownUntil ?? ''}`;

function AnimatedClock({ value }) {
  const [digits, setDigits] = useState({ current: value, previous: value });
  useLayoutEffect(() => {
    setDigits(previous => previous.current === value ? previous : { current: value, previous: previous.current });
  }, [value]);
  const previous = digits.previous.padStart(digits.current.length, ' ');
  return <span className="animated-clock" aria-label={value}><span className="animated-clock-digits" aria-hidden="true">{[...digits.current].map((character, index) => {
    const old = previous[index];
    const changed = old !== character;
    return <span className={`clock-digit ${character === ':' ? 'clock-colon' : ''}`} key={`${digits.current.length - index}`}><span className="clock-digit-layers" key={`${old}-${character}`}>
      {changed && <span className="clock-digit-old">{old}</span>}
      <span className={changed ? 'clock-digit-new' : 'clock-digit-still'}>{character}</span>
    </span></span>;
  })}</span></span>;
}

const isScheduleUpNext = status => status === 'current' || status === 'ready';

function AudienceScheduleTeams({ item }) {
  return <div className="aud-schedule-teams" style={{ '--team-color': item.color, '--team-ink': inkOn(item.color) }}>
    <span title={item.teams[0]}>{item.teams[0]}</span><em>&amp;</em><span title={item.teams[1]}>{item.teams[1]}</span>
  </div>;
}

function AudienceScheduleList({ items, upNextItem, countdownRow, countdownSeconds }) {
  const listRef = useRef(null);
  const teamNames = JSON.stringify(items.flatMap(item => item.teams || []));
  useLayoutEffect(() => {
    const list = listRef.current;
    let cancelled = false;
    const measure = () => {
      if (cancelled) return;
      const labels = [...list.querySelectorAll('.aud-schedule-teams span')];
      if (!labels.length) return;
      const context = document.createElement('canvas').getContext('2d');
      if (!context) return;
      const style = getComputedStyle(labels[0]);
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const width = Math.ceil(Math.max(...labels.map(label => context.measureText(label.textContent).width)) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight));
      list.style.setProperty('--team-box-width', `${width}px`);
    };
    measure();
    document.fonts.ready.then(measure);
    return () => { cancelled = true; };
  }, [teamNames]);
  return (<ol ref={listRef}>{items.map((item, index) => {
    const upNext = item === upNextItem;
    const onDeck = item.status === 'next';
    return <li key={item.id} className={upNext ? 'aud-schedule-featured aud-schedule-expanded' : onDeck ? 'aud-schedule-featured' : undefined} style={{ '--schedule-row-stagger': `${index * 90}ms` }}>
      <div className="aud-schedule-face">
        <div className="aud-schedule-time-slot">
          <span className="aud-schedule-time" title={item.time}>{item.time || 'TBD'}</span>
          {(upNext || onDeck) && <span className="aud-schedule-queue-label">{upNext ? 'Up Next' : 'On Deck'}</span>}
        </div>
        <div className="aud-schedule-item">
          <div className="aud-schedule-match-heading">
            <b title={item.name}>{item.name}</b>
            {item.fieldName && <span className="pre-field" style={{ '--field': item.color }}>{item.fieldName}</span>}
          </div>
          {item === countdownRow && <div className="aud-schedule-countdown">
            <small aria-hidden="true">Starts In:</small>
            <strong className="aud-schedule-row-timer" role="timer" aria-label="Starts In">{fmt(countdownSeconds)}</strong>
          </div>}
          {item.teams ? <AudienceScheduleTeams item={item} /> : item.endTime ? <span className="aud-schedule-break-end">{item.endTime}</span> : null}
        </div>
      </div>
    </li>;
  })}</ol>);
}

function AudienceEventItem({ item, now, event, onDeckName }) {
  return <div className="event-item-lower-third">
    <div><small>{item.countdownStartedAt ? 'UP NEXT' : 'ON DECK'}</small><strong>{item.name}{item.time && ` - ${item.time.replace(/\s+(AM|PM)$/i, '$1')}`}</strong></div>
    {item.countdownStartedAt && <div className="event-item-countdown">
      <small>SCHEDULED IN</small><strong role="timer">{fmt(scheduledSecondsRemaining(item, now, event))}</strong>
    </div>}
    {onDeckName && <div className="event-item-on-deck"><small>ON DECK</small><strong>{onDeckName}</strong></div>}
  </div>;
}

function onDeckTitle(next) {
  if (next?.kind === 'match' && next.match.status === 'next') return next.match.name;
  if (next?.kind === 'break' && next.scheduleBreak.status === 'next') return next.scheduleBreak.title;
  return null;
}

function AudiencePreMatch({ data, field, match, next, countdownItem, now, exiting }) {
  const presence = usePresence(!exiting, PREMATCH_EXIT_MS);
  // Use the last displayed matchup during exit, even if the next mode clears or changes the field.
  const current = { data, field, match, next, countdownItem };
  const lastShown = useRef(current);
  useLayoutEffect(() => {
    if (!exiting) lastShown.current = { data, field, match, next, countdownItem };
  }, [data, field, match, next, countdownItem, exiting]);

  const { data: eventData, field: matchField, match: matchup, next: upcoming, countdownItem: timerItem } = exiting ? lastShown.current : current;
  const nextItem = upcoming?.kind === 'match' && upcoming.match.type === 'Non Break Item' ? upcoming.match : null;
  const color = matchField?.color || '#2f6fdd';

  return <div className={`pre ${exiting ? '' : presence.cls}`} style={{ '--field': color }}>
    <div className="pre-top"><span className="pre-event">{eventData.event.name}</span></div>
    <div className="pre-context"><div className="pre-kicker">Up Next:</div></div>
    <div className="pre-match-heading"><h1 className="pre-title">{matchup?.name || 'Next match'}</h1><div className="pre-field">{matchField?.name || 'Field'}</div></div>
    {matchup?.type !== 'Non Break Item' && <>
      <div className="pre-card pre-a"><div className="pre-team-number">TEAM {matchSlotNumber(matchup?.teamA)}</div><div className="pre-team-name">{matchLineupName(eventData, matchup, 'A', 'No Team')}</div></div>
      <div className="pre-team-separator" aria-label="and">&amp;</div>
      <div className="pre-card pre-b"><div className="pre-team-number">TEAM {matchSlotNumber(matchup?.teamB)}</div><div className="pre-team-name">{matchLineupName(eventData, matchup, 'B', 'No Team')}</div></div>
    </>}
    {timerItem || nextItem ? <AudienceEventItem item={timerItem || nextItem} now={now} event={eventData.event} onDeckName={timerItem && timerItem.id !== nextItem?.id ? onDeckTitle(upcoming) : null} /> : upcoming && (
      <div className={`pre-next ${upcoming.kind === 'break' ? 'pre-next-break' : ''}`}
        style={upcoming.kind === 'match' ? { '--next-field': fieldById(eventData, upcoming.match.fieldId)?.color || color } : undefined}>
        <b className="pre-pill">{upcoming.kind === 'break' ? 'BREAK' : 'ON DECK'}</b>
        <span className="pre-next-name">{upcoming.kind === 'break' ? upcoming.scheduleBreak.title : upcoming.match.name}</span>
        <span className="pre-next-field">{upcoming.kind === 'break' ? `Until ${upcoming.scheduleBreak.endTime}` : fieldById(eventData, upcoming.match.fieldId)?.name}</span><i />
        <span className="pre-next-teams">{upcoming.kind === 'break' ? `Then ${matchAfterBreak(eventData, upcoming.scheduleBreak)?.name || 'Schedule continues'}` : `${matchLineupName(eventData, upcoming.match, 'A', upcoming.match.teamA)} & ${matchLineupName(eventData, upcoming.match, 'B', upcoming.match.teamB)}`}</span>
      </div>
    )}
  </div>;
}

function AudienceAudio({ data, clock }) {
  const { enabled, enable, error, dismissError } = useMatchAudio(data, clock, audienceField(data), { followAudience: true });
  const [testError, setTestError] = useState('');
  const muted = data.event.volume <= 0;
  if (enabled && !error) return null;
  return <div className="audience-audio-setup">
    {(error || (!enabled && testError)) && <p role="alert">{error || testError}</p>}
    {enabled ? <Button tone="muted" onClick={dismissError}>Dismiss</Button> : <>
      {muted && <p role="status">Sound volume is 0%. Adjust it under Settings → Sounds.</p>}
      <div className="audience-audio-actions">
        <Button tone="muted" disabled={muted} onClick={async () => {
          dismissError();
          setTestError('');
          try { await playSound('Chime', data.event.volume); }
          catch (error) { setTestError(error.message); }
        }}>Test sound</Button>
        <Button tone="primary" onClick={enable}>Enable match sounds</Button>
      </div>
    </>}
  </div>;
}

function AudienceScreen({ data, now, online, preview = false }) {
  const previewRef = useRef(null);
  const stage = useStage(preview ? previewRef : null);
  const activeField = data.fields.find(isActiveField);
  const activeBreak = activeScheduleBreak(data, now);
  const target = audienceDisplayMode(data, activeField, activeBreak);
  const displayTitle = { schedule: 'Schedule', live: 'Live match', prematch: 'Pre-match', break: 'Break', awards: 'Awards', sponsors: 'Sponsors', results: 'Results', blank: 'Blank', countdown: 'Countdown' }[target] || 'Display';
  usePageTitle(preview ? null : `Audience · ${displayTitle}`, data.event.name);
  // Keep the outgoing view mounted through its exit.
  const [mode, setMode] = useState(target);
  const fullScreen = mode === 'schedule' || mode === 'sponsors';
  const opaque = mode === 'prematch';
  const screenExiting = (fullScreen || opaque) && target !== mode;
  const screenExitMs = opaque ? PREMATCH_EXIT_MS : SCREEN_EXIT_MS;
  const screenExitEndsAt = useRef(null);
  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (screenExiting && !reducedMotion) {
      screenExitEndsAt.current ??= performance.now() + screenExitMs;
      const t = setTimeout(() => setMode(target), Math.max(0, screenExitEndsAt.current - performance.now()));
      return () => clearTimeout(t);
    }
    screenExitEndsAt.current = null;
    if (target === mode) return;
    if (target === 'break') { setMode(target); return; }
    if (mode !== 'live' || (target === 'prematch' && reducedMotion)) { setMode(target); return; }
    const t = setTimeout(() => setMode(target), EXIT_MS);
    return () => clearTimeout(t);
  }, [target, mode, screenExiting, screenExitMs]);
  const bar = usePresence(!opaque && (target === 'live' || target === 'awards'), EXIT_MS);
  const field = audienceField(data);
  const match = matchById(data, field?.currentMatch);
  const award = data.awards.find(a => a.id === data.audience.awardId);
  const color = field?.color || '#2f6fdd';
  const ink = inkOn(color);
  const running = field?.status === 'running' && field.startAt;
  const duration = matchDuration(field, data.event);
  const remaining = running ? matchSecondsRemaining(field.startAt, duration, now) : duration;
  const counting = field?.status === 'countdown';
  const shown = counting ? secondsRemaining(field.countdownUntil, now) : remaining;
  const left = running && now !== null ? Math.max(0, Math.min(1, (field.startAt + duration * 1000 - now) / (duration * 1000))) : 1;
  const timeClass = running && remaining === 0 ? 'is-over' : running && remaining !== null && remaining <= 30 ? 'is-warn' : '';
  const nextMatches = data.matches.filter(candidate => candidate.status === 'next')
    .map(candidate => ({ kind: 'match', match: candidate, order: candidate.status === 'next' ? -3 : matchTimeOrder(candidate) }));
  const nextBreaks = (data.breaks || []).flatMap(scheduleBreak => {
    const afterMatch = matchById(data, scheduleBreak.afterMatchId);
    if ((!afterMatch && !hasBreakStartTime(scheduleBreak)) || scheduleBreak.endedAt || ['done', 'cancelled'].includes(scheduleBreak.status)) return [];
    if (now !== null && (scheduleBreak.startedAt && breakSecondsRemaining(scheduleBreak, now, data.event) <= 0 ||
        !scheduleBreak.startedAt && (afterMatch?.status === 'done' || !afterMatch) && scheduleBreak.status !== 'next' && scheduledSecondsRemaining({ time: scheduleBreak.endTime }, now, data.event) === 0)) return [];
    return [{ kind: 'break', scheduleBreak, afterMatch, order: scheduleBreak.status === 'next' ? -4 : afterMatch?.status === 'done' ? -1 : breakStartOrder(data, scheduleBreak) }];
  });
  const next = [...nextMatches, ...nextBreaks].sort((a, b) => a.order - b.order)[0];
  const countdownItem = audienceCountdownItem(data);
  const onDeckItem = next?.kind === 'match' && next.match.type === 'Non Break Item' ? next.match : null;
  const idleEventItem = !activeField && (countdownItem || onDeckItem);
  const live = usePresence(!opaque && target === 'live' && !idleEventItem, EXIT_MS);
  const liveLayer = !fullScreen && !opaque && mode !== 'countdown' && (activeField || !activeBreak) && live.mounted && (
    <div className={`live ${live.cls}`}>
      <div className="live-tab" style={{ left: -stage.left / stage.scale }}><b>{match?.name || 'Waiting for a match'}</b><span>{field?.name || 'Field'}</span></div>
      <div className="live-bar" style={{ left: -stage.left / stage.scale, right: -stage.left / stage.scale }}>
        <div className="live-team live-a"><b className="live-team-number">{matchSlotNumber(match?.teamA)}</b><span>{matchLineupName(data, match, 'A', 'No Team')}</span></div>
        <div className="live-team live-b"><span>{matchLineupName(data, match, 'B', 'No Team')}</span><b className="live-team-number">{matchSlotNumber(match?.teamB)}</b></div>
      </div>
      <div className={`live-clock ${timeClass}`} role="timer" aria-label={counting ? 'Match starts in' : 'Time left'}><svg className="live-ring" viewBox="0 0 176 88" aria-hidden="true"><path className="ring-track" d="M8 88A80 80 0 0 1 168 88" /><path className="ring-fill" d="M8 88A80 80 0 0 1 168 88" pathLength="100" strokeDasharray={`${(left * 100).toFixed(2)} 100`} /></svg><AnimatedClock key={matchClockKey(field)} value={fmt(shown)} /></div>
    </div>
  );

  const eventItem = !liveLayer && idleEventItem;
  const lowerThirdItem = mode === 'countdown' ? target === 'countdown' && countdownItem : ['blank', 'live'].includes(mode) && eventItem;
  const onDeckName = countdownItem && countdownItem.id !== onDeckItem?.id ? onDeckTitle(next) : null;
  const { backgroundImage, accentColor } = data.audience;
  const customBackground = (opaque || fullScreen) && backgroundImage && validAudienceBackground(backgroundImage);
  const customAccent = accentColor && validAudienceAccentColor(accentColor);
  const resultName = mode === 'results' && matchById(data, data.audience.result?.matchId)?.name;
  const showEventName = mode === 'results' || mode === 'break' || (eventItem && mode === 'blank');
  // A disconnected broadcast must not leave stale scores or operator UI on air.
  if (!preview && !online) return <div className="aud aud-blank" style={{ background: data.event.chroma }} />;
  const frame = children => {
    const screen = (
    <div className={`aud aud-${mode}${screenExiting ? ` aud-${mode}-exiting` : ''}${customBackground ? ' aud-custom-background' : ''}${customAccent ? ' aud-custom-accent' : ''}`}
      style={{ '--chroma': data.event.chroma, '--event-bar-height': `${(mode === 'results' ? 39 : 34) * stage.scale}px`, '--screen-exit-duration': `${screenExitMs}ms`,
        '--audience-accent': customAccent ? accentColor : undefined,
        ...(mode === 'awards' && customAccent ? awardsAccentStyles(accentColor) : {}),
        ...(customBackground ? { '--audience-background': `url("${backgroundImage}")`, '--stage-top-overscan': `${stage.top / stage.scale}px` } : {}) }}>
      {preview && <DisplayConnectionError online={online} />}
      {(showEventName || (bar.mounted && !fullScreen && !opaque && mode !== 'countdown')) &&
        <div className={`aud-top ${showEventName ? 'is-shown' : bar.cls}`} style={{ height: 'var(--event-bar-height)', padding: `0 ${28 * stage.scale}px`, fontSize: 12 * stage.scale }}>
          {resultName ? <><span>{data.event.name}</span><span className="nexus-match-name">| {resultName}</span></> : data.event.name}
        </div>}
      {mode === 'results' ? children :
      <div className="aud-stage" style={{ left: stage.left, transform: `scale(${stage.scale})`, '--stage-overscan': `${stage.left / stage.scale}px`, '--field': color, '--field-ink': ink }}>
        {children}{liveLayer}
        {lowerThirdItem && <AudienceEventItem item={lowerThirdItem} now={now} event={data.event} onDeckName={mode === 'countdown' ? null : onDeckName} />}
      </div>}
    </div>
    );
    return preview ? <div className="audience-monitor" ref={previewRef} role="region" aria-label="Audience display preview">{screen}</div> : screen;
  };

  if (mode === 'sponsors') return frame(<SponsorSlideshow data={data} now={Date.now()} exiting={screenExiting} />);

  if (mode === 'schedule') {
    const items = [
      ...data.matches.filter(item => !['done', 'cancelled', 'running', 'countdown'].includes(item.status) && item.id !== activeField?.currentMatch)
        .map(item => ({ id: `match-${item.id}`, name: item.name, time: item.time, order: matchTimeOrder(item), status: item.status,
          fieldName: item.type === 'Non Break Item' ? null : fieldById(data, item.fieldId)?.name, teams: item.type === 'Non Break Item' ? null : [matchLineupName(data, item, 'A', 'Unknown team'), matchLineupName(data, item, 'B', 'Unknown team')], color: fieldById(data, item.fieldId)?.color || '#2f6fdd' })),
      ...(data.breaks || []).filter(item => !item.startedAt && !item.endedAt && !['done', 'cancelled'].includes(item.status))
        .map(item => ({ id: `break-${item.id}`, name: item.title, time: hasBreakStartTime(item) ? item.startTime : `After ${matchById(data, item.afterMatchId)?.name || 'scheduled match'}`, endTime: `Until ${item.endTime}`, order: breakStartOrder(data, item), status: item.status }))
    ].sort((a, b) => a.order - b.order);
    const countdownRow = countdownItem && items.find(item => item.id === `match-${countdownItem.id}`);
    const upNextItem = items.find(item => isScheduleUpNext(item.status)) || countdownRow;
    const onDeckRow = items.find(item => item !== upNextItem && item.status === 'next');
    const timerField = activeField;
    const timerMatch = matchById(data, timerField?.currentMatch);
    const timer = timerField ? { label: timerField.status === 'countdown' ? 'Match starts in' : 'Match time remaining', name: timerMatch?.name || timerField.name,
      seconds: timerField.status === 'countdown' ? secondsRemaining(timerField.countdownUntil, now) : matchSecondsRemaining(timerField.startAt, matchDuration(timerField, data.event), now) }
      : activeBreak ? { label: 'Break ends in', name: activeBreak.title, seconds: breakSecondsRemaining(activeBreak, now, data.event) } : null;
    const orderedItems = items.filter(item => item !== upNextItem && item !== onDeckRow);
    if (upNextItem) orderedItems.unshift(upNextItem);
    if (onDeckRow) orderedItems.splice(1, 0, onDeckRow);
    const upcomingItems = orderedItems.slice(0, 7);
    if (countdownRow && !upcomingItems.includes(countdownRow)) upcomingItems[6] = countdownRow;
    return frame(<>
      <header className="pre-top"><span className="pre-event">{data.event.name}</span></header>
      <section className="aud-schedule">
        <div className="aud-schedule-heading">
          <h1>Coming Up Next</h1>
          {timer && <div className="aud-schedule-timer"><div><small>{timer.label}</small><b>{timer.name}</b></div><strong role="timer" aria-label={timer.label}>{fmt(timer.seconds)}</strong></div>}
        </div>
        <AudienceScheduleList items={upcomingItems} upNextItem={upNextItem} countdownRow={countdownRow}
          countdownSeconds={countdownRow ? scheduledSecondsRemaining(countdownItem, now, data.event) : 0} />
        {!upcomingItems.length && <p className="aud-schedule-empty">No upcoming items. Check back soon.</p>}
      </section>
    </>);
  }

  if (opaque) return frame(<AudiencePreMatch data={data} field={field} match={match} next={next} countdownItem={countdownItem} now={now} exiting={screenExiting} />);

  if (activeField || mode === 'blank') return frame(null);

  if (mode === 'break') return frame(
    <div className="live-break-lower-third break-display-bar">
      <div className="live-break-copy"><b>{activeBreak?.title || 'Break'}</b><small>After break: {matchAfterBreak(data, activeBreak)?.name || 'No upcoming items'}</small></div>
      <div className="live-break-timer"><small>ENDS IN</small><strong role="timer">{activeBreak ? fmt(breakSecondsRemaining(activeBreak, now, data.event)) : '--:--'}</strong></div>
    </div>
  );

  if (mode === 'results') {
    if (target !== 'results' || !data.audience.result) return frame(null);
    const result = data.audience.result;
    return frame(<NexusBoundary silent><NexusResultsScene inkOn={inkOn} key={JSON.stringify([result.matchId, result.scoreA, result.scoreB])} data={data} result={result} /></NexusBoundary>);
  }

  if (mode === 'awards') {
    const presentation = awardPresentation(data.audience);
    if (presentation === 'hidden') return frame(null);
    const recipient = revealedAwardRecipient(award, presentation);
    const rank = recipient?.place ? presentation : awardTitleRank(award, data.audience);
    const team = teamById(data, recipient?.team);
    const logo = data.event.awardsLogo || data.event.seasonLogo;
    return frame(
      <div className={`aw${recipient ? ' is-revealed' : ''}`}>
        {logo && <div className="aw-logo"><img src={logo} alt={data.event.awardsLogo ? 'Awards logo' : 'Season logo'} /></div>}
        <div className="aw-plate">
          <b className="aw-name">{award?.name || 'Awards Ceremony'}</b>
          {rank && <span className={`aw-place aw-place-${rank}`}>
            <Icon name={rank === 'first' ? 'trophy' : 'award'} />
            {rank === 'first' ? 'Winner' : 'Finalist'}
          </span>}
        </div>
        <div className="aw-winner" aria-hidden={!recipient}>
          {recipient && <>
            <b className="aw-recipient">
              {!recipient.person && <span className="aw-team-number">{recipient.team}</span>}
              {(recipient.person || team?.name) && <span className="aw-recipient-name">{recipient.person || team.name}</span>}
            </b>
            {recipient.person && recipient.team && <small className="aw-team-number">Team {recipient.team}</small>}
          </>}
        </div>
      </div>
    );
  }

  return frame(null);
}

createRoot(document.getElementById('root')).render(<AuthGate />);
