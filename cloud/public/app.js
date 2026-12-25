const app = document.querySelector('#app');
const currentUrl = new URL(location.href);
const eventFromLocation = () => {
  const locationUrl = new URL(location.href);
  return locationUrl.pathname.match(/^\/event\/([a-zA-Z0-9_-]+)\/?$/)?.[1] || locationUrl.searchParams.get('event');
};
let linkedEvent = eventFromLocation();
let inviteToken = new URLSearchParams(currentUrl.hash.slice(1)).get('invite');
if (inviteToken) history.replaceState(null, '', currentUrl.pathname + currentUrl.search);

const tbdTeam = 'TBD';

const roleLabels = {
  organizer: 'Organizer',
  scorekeeper: 'Scorekeeper',
  queueLead: 'Lead Queuer',
  queuer: 'Queuer',
  volunteer: 'Volunteer'
};
const menu = {
  schedule: ['Schedule', 'calendar'],
  teams: ['Teams', 'people'],
  setup: ['Event setup', 'settings'],
  queuing: ['Queuing', 'check'],
  volunteers: ['Volunteers', 'people']
};
const icons = {
  spark: ['m12 3 1.5 6.5L20 12l-6.5 1.5L12 20l-1.5-6.5L4 12l6.5-2.5L12 3Z', 'm19 2 .7 2.3L22 5l-2.3.7L19 8l-.7-2.3L16 5l2.3-.7L19 2Z'],
  calendar: ['M6 3v4m12-4v4M3 10h18', 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z'],
  people: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87', 'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM17 3.13a4 4 0 0 1 0 7.75'],
  settings: ['M4 7h3m4 0h9M4 17h9m4 0h3', 'M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z'],
  check: ['m5 12 4 4L19 6'],
  plus: ['M5 12h14m-7-7v14'],
  upload: ['M12 16V4m-5 5 5-5 5 5', 'M4 16v4h16v-4']
};
const noEvent = 'Ask the organizer for an invitation or choose an event you already have access to.';
let user = null;
let events = [];
let selectedEventId = null;
let eventView = null;
let selectionError = '';
let selectionPending = false;
let selectionUnavailable = false;
let access = null;
let page = 'schedule';
let message = '';
let messageError = false;
let setupCode = null;
let issuedInvite = null;
let editingDialog = null;
let mutating = false;
let reading = false;
let requestEpoch = 0;
let cloudOffline = false;

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value == null || value === false) continue;
    if (key === 'className') element.className = value;
    else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (key === 'checked' || key === 'value') element[key] = value;
    else element.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) element.append(child instanceof Node ? child : String(child));
  }
  return element;
}

function icon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })) svg.setAttribute(key, value);
  for (const data of icons[name]) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', data);
    svg.append(path);
  }
  return svg;
}

const brand = () => node('span', { className: 'brand' },
  node('span', { className: 'brand-mark' }, icon('spark', 20)), 'Spark',
  node('span', { className: 'brand-chip' }, 'CLOUD'));

function button(label, onclick, { variant = '', size = '', iconName, ...attributes } = {}) {
  return node('button', {
    type: 'button', onclick, ...attributes,
    className: ['button', variant && `button-${variant}`, size && `button-${size}`].filter(Boolean).join(' ')
  }, iconName ? icon(iconName, 15) : null, label);
}

function field(label, name, value, attributes = {}) {
  return node('label', {}, label, node('input', { name, value: value ?? '', ...attributes }));
}
function selectField(label, name, value, options, attributes = {}) {
  const select = node('select', { name, ...attributes },
    options.map(([key, title]) => node('option', { value: key }, title)));
  select.value = value ?? '';
  return node('label', {}, label, select);
}

function setMessage(text = '', isError = false) {
  message = text;
  messageError = isError;
  const element = document.querySelector('#notice');
  if (element) {
    element.textContent = message;
    element.classList.toggle('notice-error', messageError);
  }
}
const notice = () => node('p', {
  id: 'notice', role: 'status', className: messageError ? 'notice notice-error' : 'notice'
}, message);

async function api(path, { method = 'GET', data } = {}) {
  const options = { method, cache: 'no-store' };
  if (data != null) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  let response;
  try { response = await fetch(`/api${path}`, options); }
  catch { throw new Error('Cannot reach Spark Cloud. Check your connection and retry.'); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Spark Cloud could not complete the request. Try again.');
    error.status = response.status;
    throw error;
  }
  return result;
}

const organizer = () => user?.role === 'organizer';
const eventRole = () => eventView?.role || events.find(event => event.eventId === selectedEventId)?.role;
const canQueue = () => organizer() || ['queuer', 'queueLead'].includes(eventRole());
const canManageAccess = () => !!eventView && ['organizer', 'scorekeeper', 'queueLead'].includes(eventRole());
const isDraft = () => eventRole() === 'organizer' && eventView?.phase === 'draft';

function eventApi(path, options) {
  if (!selectedEventId) throw new Error('Choose an event first.');
  return api('/events/' + encodeURIComponent(selectedEventId) + path, options);
}

function latestEvent(next) {
  eventView = next;
  const summary = {
    eventId: next.eventId,
    name: next.plan.event.name,
    date: next.plan.event.date,
    phase: next.phase,
    role: next.role ?? eventRole()
  };
  const exists = events.some(event => event.eventId === next.eventId);
  events = exists ? events.map(event => event.eventId === next.eventId ? summary : event) : [...events, summary];
  if (next.phase === 'live') setupCode = null;
}

function setEventLocation(id, mode) {
  linkedEvent = id;
  const path = id ? '/event/' + encodeURIComponent(id) : '/';
  if (location.pathname === path && !location.search) return;
  if (mode === 'push') history.pushState(null, '', path);
  else history.replaceState(null, '', path);
}

function timeLabel(ms) {
  return ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
}
function eventDateLabel(date) {
  if (!date) return '';
  const value = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(+value) ? '' :
    new Intl.DateTimeFormat([], { dateStyle: 'long', timeZone: 'UTC' }).format(value);
}

function syncPresentation() {
  const last = eventView?.lastSyncedAt;
  const label = last ? `Last synced ${timeLabel(last)}` : '';
  if (cloudOffline) return ['Cloud unavailable', 'warn', label];
  if (eventView.phase === 'draft') return ['Cloud draft', '', ''];
  if (eventView.phase === 'paired') return ['Handoff pending', 'warn', 'Waiting for local Spark'];
  if (!last || Date.now() - last > 30000) return ['Venue sync delayed', 'warn', label];
  return ['Spark connected', 'good', label];
}
function updateSync() {
  const parent = document.querySelector('#sync');
  if (!parent || !eventView) return;
  const [status, state, subtitle] = syncPresentation();
  const badge = node('span', { className: `status${state ? ' status-' + state : ''}` }, status);
  parent.replaceChildren(badge);
  if (subtitle) parent.append(node('span', { className: 'last-sync' }, subtitle));
}

function showFailure(error, display) {
  app.removeAttribute('aria-busy');
  app.replaceChildren(node('main', { className: 'login-page' },
    node('section', { className: 'panel login-card' }, brand(),
      node('h1', {}, 'Connection unavailable'), node('p', { className: 'notice notice-error', role: 'status' }, error.message),
      button('Retry', display, { variant: 'primary' }))));
}

function clearSession() {
  user = null;
  events = [];
  selectedEventId = null;
  selectionPending = false;
  selectionError = '';
  selectionUnavailable = false;
  eventView = null;
  access = null;
  setupCode = null;
  issuedInvite = null;
  queueFilter = '';
  cloudOffline = false;
  requestEpoch++;
  editingDialog?.close();
}

function showLogin() {
  const accepting = Boolean(inviteToken);
  const passwordAttrs = { minLength: accepting ? 12 : null, autoComplete: 'current-password' };
  const form = node('form', { className: 'form-stack', onsubmit: async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    if (submit.disabled) return;
    const data = new FormData(form);
    submit.disabled = true;
    setMessage('');
    try {
      const result = accepting ? await api('/invites/accept', { method: 'POST', data: {
        token: inviteToken, password: data.get('password')
      } }) : await api('/login', { method: 'POST', data: {
        email: data.get('email'), password: data.get('password')
      } });
      inviteToken = null;
      if (accepting && result.eventId) setEventLocation(result.eventId, 'replace');
      await openSession(result.user);
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      submit.disabled = false;
    }
  } },
  accepting ? null : field('Email address', 'email', '', { type: 'email', required: true, maxLength: 254, autoComplete: 'username' }),
  field('Password', 'password', '', { type: 'password', required: true, maxLength: 256, ...passwordAttrs }),
  accepting ? node('p', { className: 'hint' }, 'Use your existing Spark Cloud password, or choose one of at least 12 characters if this is your first event.') : null,
  button(accepting ? 'Accept invitation' : 'Sign in', null, { type: 'submit', variant: 'primary' }));
  app.removeAttribute('aria-busy');
  app.replaceChildren(node('main', { className: 'login-page' },
    node('section', { className: 'panel login-card', 'aria-labelledby': 'login-title' }, brand(),
      node('div', {}, node('h1', { id: 'login-title' }, accepting ? 'Volunteer invitation' : 'Volunteer sign in'),
        node('p', { className: 'hint' }, accepting ? 'Accept access to this event with your individual Spark Cloud account.' : 'Sign in to view your event and volunteer assignments.')),
      notice(), form, accepting ? button('Back to sign in', () => {
        inviteToken = null;
        setMessage('');
        if (user) void openSession(user);
        else showLogin();
      }, { variant: 'quiet' }) : null)));
}

async function signOut() {
  if (mutating) return;
  mutating = true;
  requestEpoch++;
  try {
    await api('/logout', { method: 'POST', data: {} });
    clearSession();
    setMessage('');
    showLogin();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    mutating = false;
  }
}

async function openSession(account) {
  user = account;
  setMessage('');
  if (!user || inviteToken) {
    showLogin();
    return;
  }
  const epoch = ++requestEpoch;
  try {
    const catalog = await api('/events');
    if (epoch !== requestEpoch) return;
    events = catalog.events;
    await selectEvent(linkedEvent || events[0]?.eventId || null, 'replace');
  } catch (error) {
    if (epoch !== requestEpoch) return;
    if (error.status === 401) endSession();
    else showFailure(error, () => openSession(user));
  }
}

function endSession() {
  clearSession();
  setMessage('Your session ended. Sign in to continue.', true);
  showLogin();
}

async function selectEvent(id, historyMode = 'push') {
  if (!user || inviteToken) return;
  if (mutating) {
    setEventLocation(selectedEventId, 'replace');
    return;
  }
  const epoch = ++requestEpoch;
  editingDialog?.close();
  eventView = null;
  access = null;
  setupCode = null;
  issuedInvite = null;
  queueFilter = '';
  cloudOffline = false;
  selectionError = '';
  selectionUnavailable = false;
  selectedEventId = id;
  selectionPending = !!id;
  setEventLocation(id, historyMode);
  setMessage('');
  render();
  if (!id) return;
  if (!events.some(event => event.eventId === id)) {
    selectionPending = false;
    selectionUnavailable = true;
    render();
    return;
  }

  try {
    const next = await eventApi('/event');
    if (epoch !== requestEpoch) return;
    latestEvent(next);
    page = isDraft() ? 'setup' : 'schedule';
  } catch (error) {
    if (epoch !== requestEpoch) return;
    if (error.status === 401) {
      endSession();
      return;
    }
    if ([403, 404].includes(error.status)) {
      selectionUnavailable = true;
      events = events.filter(event => event.eventId !== id);
    } else selectionError = error.message;
  } finally {
    if (epoch === requestEpoch) {
      selectionPending = false;
      render();
      if (historyMode === 'push') document.querySelector('h1')?.focus();
    }
  }
}

function createEvent() {
  if (!organizer() || mutating || selectionPending) return;
  openEditor('Create event', field('Event name', 'name', '', { required: true, maxLength: 160 }),
    async ({ name }) => {
      const result = await write(() => api('/events', { method: 'POST', data: { name: name.trim() } }));
      events = [...events, {
        eventId: result.eventId,
        name: result.plan?.event?.name || result.name || name.trim(),
        date: result.plan?.event?.date || result.date,
        phase: result.phase,
        role: 'organizer'
      }];
      await selectEvent(result.eventId);
    }, null, { submitText: 'Create event', eventDraft: false });
}

function panelHeading(title, subtext, actions) {
  return node('header', { className: 'panel-heading' }, node('div', {},
    node('h2', {}, title), subtext ? node('p', {}, subtext) : null), actions);
}

function table(headers, rows, emptyText) {
  if (!rows.length) return node('p', { className: 'empty' }, emptyText);
  return node('div', { className: 'table-wrap' }, node('table', {},
    node('thead', {}, node('tr', {}, headers.map(label => node('th', { scope: 'col' }, label)))),
    node('tbody', {}, rows.map(row => node('tr', {}, row.map(cell => node('td', {}, cell)))))));
}

function eventPlan() { return eventView.plan; }

function navigate(next) {
  page = next;
  setupCode = next === 'setup' ? setupCode : null;
  issuedInvite = next === 'volunteers' ? issuedInvite : null;
  setMessage('');
  render();
  document.querySelector('h1')?.focus();
  if (page === 'volunteers') void loadAccess();
}

function eventPicker() {
  const title = eventView?.plan.event.name || events.find(event => event.eventId === selectedEventId)?.name;
  const selected = events.some(event => event.eventId === selectedEventId) ? selectedEventId : '';
  const labels = events.map(event => [event.name, eventDateLabel(event.date)].filter(Boolean).join(' · '));
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const switcher = node('select', { 'aria-label': 'Switch event', onchange: event => {
    const next = event.currentTarget.value;
    if (mutating) {
      event.currentTarget.value = selected;
      setMessage('Wait for the current update to finish.');
    } else if (next !== selectedEventId) void selectEvent(next);
  } },
    !selected ? node('option', { value: '' }, events.length ? 'Choose an event' : 'No events available') : null,
    events.map((event, index) => {
      const label = labels[index];
      const suffix = counts.get(label) > 1 ? ' · ' + event.eventId.slice(0, 8) : '';
      return node('option', { value: event.eventId }, label + suffix);
    }));
  switcher.value = selected;
  return node('div', { className: 'event-picker' },
    node('label', { className: 'event-switch' },
      node('span', { className: 'event-avatar', 'aria-hidden': true }, title?.trim()?.[0]?.toUpperCase() || 'S'),
      node('span', { className: 'event-switch-control' }, node('span', { 'aria-hidden': true }, 'Event'), switcher)),
    organizer() ? button('New event', createEvent, { variant: 'quiet', size: 'small', iconName: 'plus', disabled: selectionPending }) : null);
}

function showSidebar() {
  const destinations = eventView ? ['schedule', 'teams',
    ...(canQueue() ? ['queuing'] : []),
    ...(eventRole() === 'organizer' ? ['setup'] : []),
    ...(canManageAccess() ? ['volunteers'] : [])] : [];
  return node('aside', { className: 'sidebar' }, brand(), eventPicker(),
    destinations.length ? node('nav', { className: 'nav-list', 'aria-label': 'Event pages' }, destinations.map(destination => {
      const [label, iconName] = menu[destination];
      return node('button', { className: 'nav-item', type: 'button', onclick: () => navigate(destination),
        'aria-current': page === destination ? 'page' : null }, icon(iconName), label);
    })) : null,
    node('div', { className: 'user-card' }, node('b', {}, user.email), node('small', {}, roleLabels[eventRole() || user.role]),
      button('Sign out', signOut, { size: 'small' })));
}

function render() {
  if (!user) return showLogin();
  app.removeAttribute('aria-busy');
  if (!eventView) {
    const title = selectionPending ? 'Loading event…' : selectionUnavailable ? 'Event link unavailable'
      : selectionError ? 'Could not load event' : events.length ? 'Choose an event' : 'No events available';
    const guidance = selectionUnavailable ? noEvent : selectionError ||
      (!selectionPending && !events.length && !organizer() ? 'Ask the organizer for an event invitation.' : '');
    document.title = 'Events · Spark Cloud';
    app.replaceChildren(node('div', { className: 'shell' }, showSidebar(),
      node('main', { className: 'main' }, node('div', { className: 'content' },
        node('div', { className: 'page-heading' }, node('h1', { tabIndex: -1 }, title)),
        notice(), guidance ? node('p', { className: 'hint' }, guidance) : null,
        selectionError ? button('Retry', () => selectEvent(selectedEventId, 'replace'), { variant: 'primary' }) : null))));
    return;
  }
  const event = eventPlan().event;
  const date = [eventDateLabel(event.date), event.timeZone].filter(Boolean).join(' · ');
  const panel = {
    schedule: schedulePanel, teams: teamsPanel, setup: setupPanel, queuing: queuePanel, volunteers: accessPanel
  }[page]();
  document.title = `${menu[page][0]} · ${event.name} · Spark Cloud`;
  app.replaceChildren(node('div', { className: 'shell' }, showSidebar(),
    node('main', { className: 'main' },
      node('div', { className: 'topbar' }, node('span', { className: 'breadcrumb' }, `${event.name} / ${menu[page][0]}`),
        node('div', { id: 'sync', className: 'sync' })),
      node('div', { className: 'content' }, node('header', { className: 'page-heading' }, node('div', {},
        node('h1', { tabIndex: -1 }, page === 'schedule' ? event.name : menu[page][0]),
        date ? node('p', {}, date) : null)), notice(), panel))));
  updateSync();
}

async function refreshEvent() {
  if (!user || !eventView || mutating || reading || document.visibilityState === 'hidden') return;
  reading = true;
  const epoch = requestEpoch;
  try {
    const next = await eventApi('/event');
    if (epoch !== requestEpoch) return;
    cloudOffline = false;
    const roleChanged = next.role !== eventView.role;
    const phaseChanged = next.phase !== eventView.phase;
    const changed = phaseChanged || next.draftRevision !== eventView.draftRevision ||
      JSON.stringify(next.plan) !== JSON.stringify(eventView.plan) ||
      JSON.stringify(next.queue) !== JSON.stringify(eventView.queue);
    latestEvent(next);
    if ((phaseChanged || roleChanged) && editingDialog?.hasAttribute('data-event-draft') && !isDraft()) {
      editingDialog.close();
      setMessage(phaseChanged ? 'Handoff has started. Make any further edits in local Spark.' : 'Your access to this event has changed.');
    }
    if (roleChanged) {
      access = null;
      issuedInvite = null;
      if (eventRole() !== 'organizer') setupCode = null;
      if ((page === 'setup' && eventRole() !== 'organizer') || (page === 'queuing' && !canQueue()) ||
          (page === 'volunteers' && !canManageAccess())) page = 'schedule';
    }
    if (phaseChanged || roleChanged || (changed && !editingDialog && page !== 'volunteers')) render();
    else updateSync();
  } catch (error) {
    if (epoch !== requestEpoch) return;
    if (error.status === 401) endSession();
    else if ([403, 404].includes(error.status)) {
      const id = selectedEventId;
      events = events.filter(event => event.eventId !== id);
      void selectEvent(id, 'replace');
    } else {
      cloudOffline = true;
      updateSync();
    }
  } finally {
    reading = false;
  }
}

async function write(action) {
  if (mutating) throw new Error('Wait for the current update to finish.');
  mutating = true;
  requestEpoch++;
  try {
    return await action();
  } catch (error) {
    if (error.status === 401) endSession();
    throw error;
  } finally {
    mutating = false;
  }
}

function panel(title, description, actions, ...contents) {
  return node('section', { className: 'panel' }, panelHeading(title, description, actions), contents);
}

function teamDisplay(teamNumber, wildcard = false) {
  if (teamNumber === tbdTeam) return tbdTeam;
  const team = eventPlan().teams.find(item => item.number === teamNumber);
  return teamNumber ? node('span', {},
    node('span', { className: 'team-number' }, teamNumber),
    team?.name ? ` ${team.name}` : '', wildcard ? node('small', { className: 'match-type' }, 'Wildcard') : null) : '—';
}

function formatMatchField(id) {
  const entry = eventPlan().fields.find(item => item.id === id);
  if (!entry) return '—';
  const dot = node('span', { className: 'field-color', 'aria-hidden': 'true' });
  if (/^#[a-f\d]{6}$/i.test(entry.color)) dot.style.backgroundColor = entry.color;
  return node('span', { className: 'field-name' }, dot, entry.name);
}

function scheduleTime(value) {
  const parts = /^(\d{1,2}):([0-5]\d)\s*(AM|PM)?$/i.exec(value || '');
  if (!parts) return 1440;
  const hour = Number(parts[1]);
  return (parts[3] ? (hour % 12 + (parts[3].toUpperCase() === 'PM' ? 12 : 0)) : hour) * 60 + Number(parts[2]);
}

function toTimeInput(value) {
  const minutes = scheduleTime(value);
  return minutes === 1440 ? '' : `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function localTime(value) {
  if (!value) return '';
  const [hours, minutes] = value.split(':');
  const hour = Number(hours);
  return `${hour % 12 || 12}:${minutes} ${hour >= 12 ? 'PM' : 'AM'}`;
}

const breakAnchor = item => eventPlan().matches.find(match => match.id === item.afterMatchId);
const breakTime = item => item.afterMatchId
  ? scheduleTime(breakAnchor(item)?.time) + (eventPlan().event.matchLength || 150) / 60
  : scheduleTime(item.startTime);

function schedulePanel() {
  const { matches, breaks } = eventPlan();
  const edit = isDraft();
  const schedule = [
    ...matches.filter(match => match.type !== 'Test Match')
      .map(item => ({ item, kind: 'match', at: scheduleTime(item.time) })),
    ...breaks.map(item => ({ item, kind: 'break', at: breakTime(item) }))
  ].sort((a, b) => a.at - b.at);
  const actions = edit ? node('div', { className: 'actions' },
    button('Import CSV', () => importCsv('schedule'), { iconName: 'upload' }),
    button('Add break', () => editBreak(), { iconName: 'plus' }),
    button('Add match or item', () => editMatch(), { variant: 'primary', iconName: 'plus' })) : null;
  const rows = schedule.map(({ item, kind }) => {
    const pause = kind === 'break';
    return [
      node('span', { className: 'mono' }, pause
        ? (item.afterMatchId ? `After ${breakAnchor(item)?.name ?? 'match'}` : item.startTime || '—')
        : item.time || '—'),
      node('span', {}, node('strong', {}, pause ? item.title : item.name),
        node('span', { className: 'match-type' }, pause ? 'Break' : item.type)),
      pause ? '—' : formatMatchField(item.fieldId),
      pause ? '—' : node('span', { className: 'lineup' }, teamDisplay(item.teamA, item.wildcardA), teamDisplay(item.teamB, item.wildcardB)),
      ...(edit ? [node('div', { className: 'actions' },
        button('Edit', () => pause ? editBreak(item) : editMatch(item), { size: 'small', 'aria-label': `Edit ${pause ? item.title : item.name}` }))] : [])
    ];
  });
  return panel('Schedule', edit ? 'Set the run of show before handing off to local Spark.' : null, actions,
    table(['Time', 'Item', 'Field', 'Teams', ...(edit ? ['Actions'] : [])], rows, 'No matches or breaks have been scheduled.'));
}

function teamsPanel() {
  const edit = isDraft();
  const teams = [...eventPlan().teams].sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  return panel('Team roster', edit ? 'Add the teams that will appear in the schedule.' : null,
    edit ? node('div', { className: 'actions' },
      button('Import CSV', () => importCsv('teams'), { iconName: 'upload' }),
      button('Add team', () => editTeam(), { variant: 'primary', iconName: 'plus' })) : null,
    table(['Team', 'Name', ...(edit ? ['Actions'] : [])], teams.map(team => [
      node('span', { className: 'team-number' }, team.number), team.name,
      ...(edit ? [node('div', { className: 'actions' }, button('Edit', () => editTeam(team),
        { size: 'small', 'aria-label': `Edit team ${team.number}` }))] : [])
    ]), 'No teams have been added.'));
}

function readonlySecret(label, text, hint) {
  const input = node('input', { value: text, readOnly: true, spellCheck: 'false', className: 'mono' });
  return node('div', { className: 'secret-box' }, node('div', { className: 'input-actions' },
    node('label', {}, label, input), button('Copy', async () => {
      const eventId = selectedEventId;
      try {
        await navigator.clipboard.writeText(input.value);
        if (eventId === selectedEventId) setMessage(`${label} copied.`);
      } catch {
        if (eventId !== selectedEventId) return;
        input.focus();
        input.select();
        setMessage('Copy the selected text.');
      }
    })), hint ? node('p', {}, hint) : null);
}

function eventShareLink() {
  return new URL(`/event/${encodeURIComponent(eventView.eventId)}`, currentUrl.origin).href;
}

function setupPanel() {
  const { event, fields } = eventPlan();
  const edit = isDraft();
  const phase = eventView.phase;
  const display = [
    ['Name', event.name], ['Date', eventDateLabel(event.date) || '—'],
    ['Time zone', event.timeZone || '—'], ['Match length', `${event.matchLength} seconds`]
  ];
  return node('div', { className: 'panels setup-grid' },
    node('div', { className: 'stack' },
      panel('Event details', edit ? 'Set the event details and field defaults.' : 'Changes to these details come from local Spark.',
        edit ? button('Edit details', editDetails, { size: 'small' }) : null,
        table(['Setting', 'Value'], display, 'No event details are available.')),
      panel('Fields', edit ? 'Add the fields that matches will use.' : null,
        edit ? button('Add field', () => editField(), { variant: 'primary', iconName: 'plus' }) : null,
        table(['Name', ...(edit ? ['Actions'] : [])], fields.map(entry => [
          formatMatchField(entry.id),
          ...(edit ? [node('div', { className: 'actions' }, button('Edit', () => editField(entry),
            { size: 'small', 'aria-label': `Edit ${entry.name}` }))] : [])
        ]), 'No fields have been added.'))),
    node('div', { className: 'stack' },
      node('section', { className: 'panel panel-pad' }, panelHeading('Venue handoff'),
        node('p', { className: 'hint' }, edit
          ? 'Give the setup code to the scorekeeper. They can enter it in local Spark to download the event. Once the handoff is confirmed, event edits move to local Spark.'
          : phase === 'paired' ? 'Local Spark is setting up this event. The draft is locked while setup finishes.'
            : 'Local Spark owns the event. The volunteer site updates as local changes sync.'),
        edit ? node('div', { className: 'actions extra-actions' },
          button(setupCode ? 'Generate new setup code' : 'Generate setup code', issueSetupCode, { variant: 'primary' }),
          setupCode ? button('Cancel code', cancelSetupCode, { variant: 'danger' }) : null) : null,
        phase === 'paired' ? node('div', { className: 'actions extra-actions' },
          button('Cancel pending handoff', cancelSetupCode, { variant: 'danger' })) : null,
        setupCode && edit ? readonlySecret('Setup code', setupCode.code,
          `Expires ${timeLabel(setupCode.expiresAt)}. Share this code only with the scorekeeper.`) : null),
      node('section', { className: 'panel panel-pad' }, panelHeading('Volunteer access'),
        node('p', { className: 'hint' }, 'Send this link to invited volunteers. Each volunteer signs in with their own account.'),
        readonlySecret('Volunteer link', eventShareLink()),
        button('Manage volunteers', () => navigate('volunteers'), { variant: 'quiet' }))));
}

function confirmAction(title, text) {
  const id = selectedEventId;
  return new Promise(resolve => {
    const dialog = node('dialog', { 'aria-labelledby': 'confirm-title' });
    dialog.append(node('h2', { id: 'confirm-title' }, title), node('p', {}, text),
      node('div', { className: 'actions extra-actions' },
        button('Cancel', () => dialog.close(), { autoFocus: true }),
        button(title, () => dialog.close('confirm'), { variant: 'danger' })));
    dialog.addEventListener('close', () => {
      const confirmed = dialog.returnValue === 'confirm' && id === selectedEventId;
      dialog.remove();
      resolve(confirmed);
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

function openEditor(title, fields, onSave, remove, { submitText = 'Save changes', eventDraft = true } = {}) {
  const dialog = node('dialog', { 'aria-labelledby': 'editor-title', 'data-event-draft': eventDraft });
  const dialogNotice = node('p', { className: 'notice notice-error', role: 'status' });
  const submit = button(submitText, null, { type: 'submit', variant: 'primary' });
  const cancel = button('Cancel', () => dialog.close());
  const removeButton = remove ? button('Remove', async () => {
    if (!await confirmAction('Remove', remove.question)) return;
    submit.disabled = cancel.disabled = removeButton.disabled = true;
    dialogNotice.textContent = '';
    try {
      await remove.action();
      dialog.close();
      render();
    } catch (error) {
      dialogNotice.textContent = error.message;
    } finally {
      submit.disabled = cancel.disabled = removeButton.disabled = false;
    }
  }, { variant: 'danger' }) : null;
  const form = node('form', { className: 'form-stack', onsubmit: async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = cancel.disabled = true;
    if (removeButton) removeButton.disabled = true;
    dialogNotice.textContent = '';
    try {
      await onSave(Object.fromEntries(new FormData(form)));
      dialog.close();
      render();
    } catch (error) {
      dialogNotice.textContent = error.message;
    } finally {
      submit.disabled = cancel.disabled = false;
      if (removeButton) removeButton.disabled = false;
    }
  } }, fields, dialogNotice, node('div', { className: 'actions' }, removeButton, cancel, submit));
  dialog.append(node('h2', { id: 'editor-title' }, title), form);
  editingDialog = dialog;
  dialog.addEventListener('cancel', event => {
    if (submit.disabled) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (editingDialog === dialog) editingDialog = null;
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return form;
}

const csvByteLimit = 512 * 1024;

function importCsv(kind) {
  const teams = kind === 'teams';
  const id = selectedEventId;
  const draftRevision = eventView.draftRevision;
  const hints = teams
    ? 'Use two columns, team number and team name. An optional header is allowed. Matching team numbers update names.'
    : 'Use six columns, name, type, time, field name, team A, and team B. Include AM or PM. Use TBD for an unassigned team. Import teams and add fields first.';
  const example = teams
    ? 'Team Number,Team Name\n1042,Pixel Pioneers\n1187,Gear Gardeners'
    : 'Name,Type,Time,Field,Team A,Team B\nRobot Round 1,Robot Round,9:00 AM,Field 1,1042,TBD';

  openEditor(teams ? 'Import team CSV' : 'Import schedule CSV', [
    node('p', { className: 'hint' }, hints),
    field('CSV file', 'file', null, { type: 'file', accept: '.csv,text/csv' }),
    node('label', {}, 'Or paste CSV',
      node('textarea', { name: 'csv', rows: 6, placeholder: example, spellcheck: 'false', className: 'csv-input' }))
  ], async ({ file, csv: pasted }) => {
    const hasFile = Boolean(file?.name);
    const hasPasted = Boolean(pasted.trim());
    if (hasFile && hasPasted) throw new Error('Choose a CSV file or paste CSV text for this import.');
    if (!hasFile && !hasPasted) throw new Error('Choose a CSV file or paste CSV text.');
    if (hasFile && file.size > csvByteLimit) throw new Error('Choose a CSV file up to 512 KiB.');
    let csv = pasted;
    if (hasFile) {
      try { csv = await file.text(); }
      catch { throw new Error('Could not read the CSV file.'); }
    }
    if (new TextEncoder().encode(csv).length > csvByteLimit) throw new Error('Use up to 512 KiB of CSV text.');
    if (!isDraft() || id !== selectedEventId || draftRevision !== eventView.draftRevision) {
      throw new Error('The event changed. Close this form and open it again.');
    }
    const result = await write(() => eventApi('/import-csv', { method: 'POST', data: { kind, csv, draftRevision } }));
    latestEvent(result);
    const unit = teams ? 'team' : 'schedule item';
    setMessage(`Imported ${result.imported} ${unit}${result.imported === 1 ? '' : 's'}.`);
  }, null, { submitText: 'Import CSV' });
}

function draftWriter() {
  const draftRevision = eventView.draftRevision;
  return async (mutate, success) => {
    if (!isDraft()) throw new Error('Make event edits in local Spark after handoff.');
    if (eventView.draftRevision !== draftRevision) throw new Error('The event changed. Close this form and open it again.');
    const plan = structuredClone(eventPlan());
    mutate(plan);
    await write(async () => {
      try { latestEvent(await eventApi('/event', { method: 'PUT', data: { plan, draftRevision } })); }
      catch (error) {
        if (error.status === 409) {
          latestEvent(await eventApi('/event'));
          render();
          throw new Error('The event changed. Close this form and open it again.');
        }
        throw error;
      }
    });
    setMessage(success);
  };
}

function editDetails() {
  const event = eventPlan().event;
  const save = draftWriter();
  const zones = new Set(['UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])]);
  const zoneInput = field('Time zone', 'timeZone',
    event.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    { required: true, list: 'time-zones', placeholder: 'America/Chicago' });
  zoneInput.append(node('datalist', { id: 'time-zones' }, Array.from(zones, zone => node('option', { value: zone }))));
  openEditor('Edit event details', node('div', { className: 'form-grid' },
    field('Event name', 'name', event.name, { required: true, maxLength: 160 }),
    field('Event date', 'date', event.date, { type: 'date', required: true }),
    zoneInput, field('Match length (seconds)', 'matchLength', event.matchLength, { type: 'number', min: 30, max: 600, required: true })),
  values => save(plan => {
    plan.event = { name: values.name.trim(), date: values.date, timeZone: values.timeZone.trim(), matchLength: Number(values.matchLength) };
  }, 'Event details saved.'));
}

function editTeam(team) {
  const save = draftWriter();
  openEditor(team ? 'Edit team' : 'Add team', node('div', { className: 'form-grid' },
    field('Team number', 'number', team?.number, { required: true, pattern: '[0-9]+', inputMode: 'numeric', maxLength: 20 }),
    field('Team name', 'name', team?.name, { required: true, maxLength: 160 })), values => save(plan => {
    const next = { number: values.number.trim(), name: values.name.trim() };
    if (plan.teams.some(item => item.number === next.number && item.number !== team?.number)) {
      throw new Error(`Team ${next.number} is already on the roster.`);
    }
    if (!team) plan.teams.push(next);
    else {
      plan.teams = plan.teams.map(item => item.number === team.number ? next : item);
      for (const match of plan.matches) {
        if (match.teamA === team.number) match.teamA = next.number;
        if (match.teamB === team.number) match.teamB = next.number;
      }
    }
  }, 'Team saved.'), team ? {
    question: `Remove team ${team.number} from the roster?`,
    action: () => save(plan => {
      if (plan.matches.some(match => [match.teamA, match.teamB].includes(team.number))) {
        throw new Error('Remove this team from its scheduled matches before removing it from the roster.');
      }
      plan.teams = plan.teams.filter(item => item.number !== team.number);
    }, 'Team removed.')
  } : null);
}

function makeId() {
  return `item-${Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

function editField(entry) {
  const save = draftWriter();
  openEditor(entry ? 'Edit field' : 'Add field', node('div', { className: 'form-grid' },
    field('Field name', 'name', entry?.name, { required: true, maxLength: 120 }),
    field('Field color', 'color', entry?.color || '#42d5a5', { type: 'color', required: true })), values => save(plan => {
    const next = { id: entry?.id || makeId(), name: values.name.trim(), color: values.color };
    if (!entry) plan.fields.push(next);
    else plan.fields = plan.fields.map(item => item.id === entry.id ? next : item);
  }, 'Field saved.'), entry ? {
    question: `Remove ${entry.name} from the event?`,
    action: () => save(plan => {
      if (plan.matches.some(match => match.fieldId === entry.id)) {
        throw new Error('Move or remove the matches assigned to this field first.');
      }
      plan.fields = plan.fields.filter(item => item.id !== entry.id);
    }, 'Field removed.')
  } : null);
}

function editMatch(match) {
  const save = draftWriter();
  const { teams, fields } = eventPlan();
  const teamOptions = [['', 'Choose a team'], [tbdTeam, 'TBD'],
    ...teams.filter(team => team.number !== tbdTeam).map(team => [team.number, `${team.number} · ${team.name}`])];
  const assignments = node('div', { className: 'form-grid' },
    selectField('Field', 'fieldId', match?.fieldId, [['', 'Choose a field'], ...fields.map(entry => [entry.id, entry.name])]),
    selectField('Team A', 'teamA', match?.teamA, teamOptions),
    selectField('Team B', 'teamB', match?.teamB, teamOptions));
  const form = openEditor(match ? 'Edit match or item' : 'Add match or item', [
    node('div', { className: 'form-grid' },
      field('Name', 'name', match?.name, { required: true, maxLength: 160 }),
      selectField('Type', 'type', match?.type || 'Robot Round',
        ['Robot Round', 'Practice', 'Non Break Item'].map(type => [type, type]), { required: true }),
      field('Scheduled time', 'time', toTimeInput(match?.time), { required: true, type: 'time' })),
    assignments
  ], values => save(plan => {
    const next = {
      ...match, id: match?.id || makeId(), name: values.name.trim(), type: values.type, time: localTime(values.time),
      fieldId: values.fieldId || '', teamA: values.teamA || '', teamB: values.teamB || ''
    };
    for (const side of ['A', 'B']) {
      if (!next['team' + side] || next['team' + side] === tbdTeam) delete next['wildcard' + side];
    }
    if (!match) plan.matches.push(next);
    else plan.matches = plan.matches.map(item => item.id === match.id ? next : item);
  }, 'Schedule item saved.'), match ? {
    question: `Remove ${match.name} from the schedule?`,
    action: () => save(plan => {
      if (plan.breaks.some(item => item.afterMatchId === match.id)) {
        throw new Error('Move or remove the break linked to this match first.');
      }
      plan.matches = plan.matches.filter(item => item.id !== match.id);
    }, 'Schedule item removed.')
  } : null);
  const toggle = () => {
    const isMatch = form.elements.type.value !== 'Non Break Item';
    assignments.hidden = !isMatch;
    for (const input of assignments.querySelectorAll('select')) {
      input.disabled = !isMatch;
      input.required = isMatch;
    }
  };
  form.elements.type.addEventListener('change', toggle);
  toggle();
}

function editBreak(item) {
  const save = draftWriter();
  const anchors = eventPlan().matches.filter(match => match.type !== 'Test Match').map(match => [match.id, match.name]);
  const form = openEditor(item ? 'Edit break' : 'Add break', node('div', { className: 'form-grid' },
    field('Break title', 'title', item?.title, { required: true, maxLength: 160 }),
    selectField('Meal break', 'meal', item?.meal ? 'yes' : 'no', [['no', 'No'], ['yes', 'Yes']]),
    selectField('Starts after', 'afterMatchId', item?.afterMatchId, [['', 'At a set time'], ...anchors]),
    field('Start time', 'startTime', toTimeInput(item?.startTime), { type: 'time' }),
    field('End time', 'endTime', toTimeInput(item?.endTime), { type: 'time', required: true })),
    values => save(plan => {
      const next = {
        id: item?.id || makeId(), title: values.title.trim(), meal: values.meal === 'yes',
        startTime: values.afterMatchId ? '' : localTime(values.startTime), endTime: localTime(values.endTime),
        afterMatchId: values.afterMatchId || ''
      };
      if (!item) plan.breaks.push(next);
      else plan.breaks = plan.breaks.map(entry => entry.id === item.id ? next : entry);
    }, 'Break saved.'), item ? {
      question: `Remove ${item.title} from the schedule?`,
      action: () => save(plan => {
        plan.breaks = plan.breaks.filter(entry => entry.id !== item.id);
      }, 'Break removed.')
    } : null);
  const toggle = () => {
    const anchored = Boolean(form.elements.afterMatchId.value);
    form.elements.startTime.disabled = anchored;
    form.elements.startTime.required = !anchored;
  };
  form.elements.afterMatchId.addEventListener('change', toggle);
  toggle();
}

async function issueSetupCode(event) {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    setupCode = await write(() => eventApi('/setup-code', { method: 'POST', data: {} }));
    setMessage('Setup code issued.');
    render();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    control.disabled = false;
  }
}

async function cancelSetupCode(event) {
  const control = event.currentTarget;
  if (!await confirmAction('Cancel setup', 'Cancel this setup code or pending handoff?')) return;
  control.disabled = true;
  try {
    await write(async () => {
      await eventApi('/setup-code', { method: 'DELETE' });
      setupCode = null;
      latestEvent(await eventApi('/event'));
    });
    setMessage('Setup code canceled.');
    render();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    control.disabled = false;
  }
}

let queueFilter = '';
function queuePanel() {
  if (eventView.phase !== 'live') return panel('Team arrivals', null, null,
    node('p', { className: 'empty' }, 'Team check-ins open after the scorekeeper connects local Spark.'));
  const { matches, teams } = eventPlan();
  const teamMap = new Map(teams.filter(team => team.number !== tbdTeam).map(team => [team.number, team.name]));
  const eligible = matches.filter(match => ['Robot Round', 'Practice'].includes(match.type)
      && [match.teamA, match.teamB].some(team => teamMap.has(team)))
    .sort((a, b) => scheduleTime(a.time) - scheduleTime(b.time));
  if (!eligible.length) return panel('Team arrivals', null, null,
    node('p', { className: 'empty' }, 'No matches with assigned teams are available.'));
  const cards = node('div', { className: 'queue-list' });
  const filter = node('input', {
    value: queueFilter, type: 'search', placeholder: 'Match name or team number',
    oninput: event => {
      queueFilter = event.currentTarget.value;
      fill();
    }
  });
  function fill() {
    const search = queueFilter.trim().toLowerCase();
    const visible = eligible.filter(match => !search || [
      match.name, match.teamA, match.teamB, teamMap.get(match.teamA), teamMap.get(match.teamB)
    ].some(value => String(value || '').toLowerCase().includes(search)));
    const groups = new Map();
    for (const entry of eventView.queue) {
      if (entry.present) {
        if (!groups.has(entry.matchId)) groups.set(entry.matchId, new Set());
        groups.get(entry.matchId).add(entry.teamNumber);
      }
    }
    cards.replaceChildren(...visible.map(match => node('section', { className: 'panel queue-card' },
      node('h2', {}, match.name),
      node('p', { className: 'hint' }, node('span', { className: 'mono' }, match.time || '—'),
        match.fieldId ? [' · ', formatMatchField(match.fieldId)] : null),
      Array.from(new Set([match.teamA, match.teamB])).filter(team => teamMap.has(team)).map(team => {
        const present = groups.get(match.id)?.has(team) || false;
        return node('div', { className: 'queue-row' }, teamDisplay(team, (match.teamA === team ? match.wildcardA : match.wildcardB) === true),
          button(present ? 'Present' : 'Mark present', event => setArrival(event, match, team, !present), {
            variant: present ? 'primary' : '', iconName: present ? 'check' : undefined, 'aria-pressed': String(present),
            'aria-label': 'Team ' + team + ' present for ' + match.name
          }));
      }))));
    if (!visible.length) cards.append(node('p', { className: 'empty' }, 'No matches fit this search.'));
  }
  fill();
  return node('div', { className: 'stack' },
    node('section', { className: 'panel panel-pad' }, panelHeading('Team arrivals'),
      node('p', { className: 'hint' }, 'Confirm arrivals here. The venue desk receives the latest check-ins when it syncs.'),
      node('label', { className: 'extra-actions' }, 'Find a match or team', filter)),
    cards);
}

async function setArrival(event, match, teamNumber, present) {
  if (mutating) return;
  const control = event.currentTarget;
  const accessibleName = control.getAttribute('aria-label');
  control.disabled = true;
  try {
    latestEvent(await write(() => eventApi('/queue', { method: 'PUT', data: { matchId: match.id, teamNumber, present } })));
    setMessage(present
      ? 'Team ' + teamNumber + ' marked present in Spark Cloud.'
      : 'Team ' + teamNumber + ' arrival cleared in Spark Cloud.');
    if (page === 'queuing') {
      render();
      const replacement = Array.from(app.querySelectorAll('.queue-row button'))
        .find(element => element.getAttribute('aria-label') === accessibleName);
      replacement?.focus({ preventScroll: true });
    }
  } catch (error) {
    setMessage(error.message, true);
    if (error.status === 409) void refreshEvent();
  } finally {
    control.disabled = false;
  }
}

function inviteRoles() {
  switch (eventRole()) {
    case 'organizer': return ['volunteer', 'scorekeeper', 'queueLead', 'queuer'];
    case 'scorekeeper': return ['queueLead', 'volunteer', 'queuer'];
    case 'queueLead': return ['queuer'];
    default: return [];
  }
}
function accessPanel() {
  const role = eventRole();
  const roles = inviteRoles();
  const description = role === 'queueLead'
    ? 'Invite and manage the queuers on your crew.'
    : role === 'scorekeeper'
      ? 'Invite a lead queuer or volunteer for this event.'
      : 'Give each volunteer an individual account and role for this event.';
  const invites = access?.invites || [];
  const users = access?.users || [];
  const email = field('Volunteer email address', 'email', '', {
    type: 'email', required: true, autoComplete: 'off', maxLength: 254, placeholder: 'volunteer@example.org'
  });
  const select = selectField('Role', 'role', roles[0], roles.map(value => [value, roleLabels[value]]));
  return node('div', { className: 'stack' },
    node('section', { className: 'panel panel-pad' }, panelHeading('Invite a volunteer', description),
      node('form', { className: 'form-grid', onsubmit: issueInvite },
        email, select,
        node('div', { className: 'form-wide actions' },
          button('Create invitation', null, { type: 'submit', variant: 'primary', iconName: 'plus' }))),
      issuedInvite ? readonlySecret('Invitation link',
        eventShareLink() + '#invite=' + encodeURIComponent(issuedInvite.token),
        'Send this one-time link privately to ' + issuedInvite.email + '. Expires ' + timeLabel(issuedInvite.expiresAt) + '.') : null),
    panel('Active volunteers', null, null, table(['Email', 'Role', 'Actions'], users.map(entry => [
      entry.email, roleLabels[entry.role],
      node('div', { className: 'actions' }, button('Revoke access', event => revokeAccess(event, 'volunteers', entry),
        { size: 'small', variant: 'danger', 'aria-label': 'Revoke access for ' + entry.email }))
    ]), access ? 'No active volunteers you can manage.' : 'Loading volunteer access…')),
    panel('Pending invitations', null, access ? null : button('Refresh', loadAccess, { size: 'small' }),
      table(['Email', 'Role', 'Expires', 'Actions'], invites.map(entry => [
        entry.email, roleLabels[entry.role], timeLabel(entry.expiresAt),
        node('div', { className: 'actions' }, button('Cancel invitation', event => revokeAccess(event, 'invites', entry),
          { size: 'small', variant: 'danger', 'aria-label': 'Cancel invitation for ' + entry.email }))
      ]), access ? 'No pending invitations you can manage.' : 'Loading invitations…')));
}

async function loadAccess() {
  if (!canManageAccess()) return;
  const epoch = requestEpoch;
  try {
    const result = await eventApi('/invites');
    if (epoch !== requestEpoch) return;
    access = result;
    if (page === 'volunteers') render();
  } catch (error) {
    if (epoch !== requestEpoch) return;
    if (error.status === 401) endSession();
    else setMessage(error.message, true);
  }
}

async function issueInvite(event) {
  event.preventDefault();
  if (mutating) return;
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const details = Object.fromEntries(new FormData(form));
  submit.disabled = true;
  try {
    issuedInvite = { ...await write(() => eventApi('/invites', { method: 'POST', data: details })), email: details.email };
    setMessage('Invitation created.');
    if (page === 'volunteers') {
      render();
      await loadAccess();
    }
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    submit.disabled = false;
  }
}

async function revokeAccess(event, kind, entry) {
  const title = kind === 'invites' ? 'Cancel invitation' : 'Revoke access';
  const prompt = kind === 'invites' ? 'Cancel the invitation for' : 'Revoke Spark Cloud access for';
  const control = event.currentTarget;
  const eventId = selectedEventId;
  if (!await confirmAction(title, prompt + ' ' + entry.email + '?') || eventId !== selectedEventId) return;
  control.disabled = true;
  try {
    await write(() => eventApi('/' + kind + '/' + encodeURIComponent(entry.id), { method: 'DELETE' }));
    if (issuedInvite?.email.toLowerCase() === entry.email.toLowerCase()) issuedInvite = null;
    setMessage(kind === 'invites' ? 'Invitation canceled.' : 'Volunteer access revoked.');
    await loadAccess();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    control.disabled = false;
  }
}

async function refreshEventList() {
  if (!user || inviteToken || mutating || selectionPending || document.visibilityState === 'hidden') return;
  const epoch = requestEpoch;
  try {
    const result = await api('/events');
    if (epoch !== requestEpoch || JSON.stringify(events) === JSON.stringify(result.events)) return;
    events = result.events;
    if (selectedEventId && !events.some(event => event.eventId === selectedEventId) && eventView) {
      await selectEvent(selectedEventId, 'replace');
      return;
    }
    if (selectionUnavailable && events.some(event => event.eventId === selectedEventId)) {
      await selectEvent(selectedEventId, 'replace');
      return;
    }
    const picker = document.querySelector('.event-picker');
    if (picker?.contains(document.activeElement)) {
      const select = picker.querySelector('select');
      const updated = eventPicker().querySelector('select');
      select.replaceChildren(...updated.options);
      select.value = events.some(event => event.eventId === selectedEventId) ? selectedEventId : '';
    } else picker?.replaceWith(eventPicker());
  } catch (error) {
    if (epoch === requestEpoch && error.status === 401) endSession();
  }
}

async function initialize() {
  try { await openSession((await api('/session')).user); }
  catch (error) { showFailure(error, initialize); }
}
void initialize();
setInterval(refreshEvent, 8000);
setInterval(refreshEventList, 30000);
document.addEventListener('visibilitychange', refreshEvent);
window.addEventListener('popstate', () => {
  linkedEvent = eventFromLocation();
  if (user && !inviteToken) void selectEvent(linkedEvent || events[0]?.eventId || null, 'replace');
});
