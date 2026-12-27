const app = document.querySelector('#app');
const currentUrl = new URL(location.href);
const eventFromLocation = () => {
  const locationUrl = new URL(location.href);
  return locationUrl.pathname.match(/^\/event\/([a-zA-Z0-9_-]+)\/?$/)?.[1] || locationUrl.searchParams.get('event');
};
let linkedEvent = eventFromLocation();
const signInFragment = new URLSearchParams(currentUrl.hash.slice(1));
let devicePassToken = signInFragment.get('device');
let inviteToken = devicePassToken ? null : signInFragment.get('invite');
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
  queuer: ['Queuer view', 'people'],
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
const requestableRoles = ['queuer', 'queueLead', 'scorekeeper', 'volunteer'];
let showDeviceForm = Boolean(linkedEvent);
let deviceRequest = null;
let devicePoll = false;
let loginBusy = false;
let loginViewRevision = 0;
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
let issuedDevicePass = null;
let pendingDeviceRequests = null;
let pendingDeviceRequestsError = false;
let readingDeviceRequests = false;
let editingDialog = null;
let mutating = false;
let reading = false;
let requestEpoch = 0;
let cloudOffline = false;
let queueFilter = '';
let queueFieldFilter = '';
let queueCompleted = false;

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
const canOrganizeQueue = () => ['organizer', 'scorekeeper', 'queueLead'].includes(eventRole());
const canQueue = () => canOrganizeQueue() || eventRole() === 'queuer';
const queueAssignmentField = () => organizer() ? null : eventView?.assignment?.fieldId || null;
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

const wantsQueuerView = () => new URLSearchParams(location.search).get('view') === 'queuer';

function setEventLocation(id, mode, queuerView = false) {
  linkedEvent = id;
  const path = id ? '/event/' + encodeURIComponent(id) : '/';
  const search = id && queuerView ? '?view=queuer' : '';
  if (location.pathname === path && location.search === search) return;
  if (mode === 'push') history.pushState(null, '', path + search);
  else history.replaceState(null, '', path + search);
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
  resetDeviceAccessView();
  queueFilter = '';
  queueFieldFilter = '';
  queueCompleted = false;
  cloudOffline = false;
  requestedFirstName = '';
  requestedRole = 'queuer';
  requestEpoch++;
  editingDialog?.close();
}

function renderLogin(title, hint, ...contents) {
  app.removeAttribute('aria-busy');
  app.replaceChildren(node('main', { className: 'login-page' },
    node('section', { className: 'panel login-card', 'aria-labelledby': 'login-title' }, brand(),
      node('div', {}, node('h1', { id: 'login-title' }, title), node('p', { className: 'hint' }, hint)),
      notice(), ...contents)));
}

function changeLoginMode(useDevice) {
  showDeviceForm = useDevice;
  loginViewRevision++;
  setMessage('');
  showLogin();
  if (useDevice && deviceRequest) void refreshDeviceRequest();
  else if (useDevice) void resumeDeviceRequest();
}

async function resumeDeviceRequest() {
  const revision = loginViewRevision;
  try {
    const { request } = await api('/device-requests');
    if (revision !== loginViewRevision || user || loginBusy || !showDeviceForm) return;
    if (request) {
      deviceRequest = request;
      showLogin();
      if (request.status === 'approved') void refreshDeviceRequest();
    }
  } catch { /* The volunteer can still submit a new request. */ }
}

function deviceFirstNameField() {
  return field('First name', 'firstName', '', { required: true, maxLength: 80, autoComplete: 'given-name', placeholder: 'Alex' });
}

function clearDevicePass() {
  if (devicePassToken) history.replaceState(null, '', location.pathname + location.search);
  devicePassToken = null;
}

async function useDeviceSession(result) {
  deviceRequest = null;
  requestedFirstName = '';
  requestedRole = 'queuer';
  clearDevicePass();
  loginViewRevision++;
  if (result.eventId) setEventLocation(result.eventId, 'replace', wantsQueuerView());
  await openSession(result.user);
}

function showDevicePassLogin() {
  if (user) return renderLogin('Use a device pass', 'Sign out of your current Spark Cloud account before using this pass.',
    button('Sign out to use this pass', signOut, { variant: 'primary' }),
    button('Back to event', () => {
      if (mutating) return;
      clearDevicePass();
      void openSession(user);
    }, { variant: 'quiet' }));
  const form = node('form', { className: 'form-stack', onsubmit: async event => {
    event.preventDefault();
    if (loginBusy) return;
    loginBusy = true;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    setMessage('');
    try {
      await useDeviceSession(await api('/device-pass/redeem', { method: 'POST', data: {
        token: devicePassToken, firstName: new FormData(form).get('firstName').trim()
      } }));
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      loginBusy = false;
      submit.disabled = false;
    }
  } }, deviceFirstNameField(), button('Sign in on this device', null, { type: 'submit', variant: 'primary' }));
  return renderLogin('Sign in with a device pass', 'Enter your first name to use the role and field your lead selected.',
    form, button('Back to sign in', () => {
      if (loginBusy) return;
      clearDevicePass();
      setMessage('');
      if (user) void openSession(user);
      else changeLoginMode(Boolean(linkedEvent));
    }, { variant: 'quiet' }));
}

function showRequestStatus() {
  const { firstName, role, code, status, expiresAt } = deviceRequest;
  const declined = status === 'denied';
  const approved = status === 'approved';
  return renderLogin(declined ? 'Request declined' : approved ? 'Request approved' : 'Waiting for approval',
    declined ? 'Talk to your volunteer lead before sending another request.'
      : approved ? 'Spark Cloud is signing in this device.'
        : 'Tell your volunteer lead you requested access. Keep this browser open.',
    node('div', { className: 'device-status' },
      node('strong', {}, firstName),
      node('span', {}, roleLabels[role] || role),
      !declined && code ? node('div', { className: 'device-status-code' }, node('small', {}, 'Request code'), node('b', { className: 'mono' }, code)) : null,
      !declined && expiresAt ? node('small', {}, 'Expires ' + timeLabel(expiresAt)) : null),
    node('div', { className: 'form-stack' },
      !declined ? button(approved ? 'Finish sign-in' : 'Check approval', event => void refreshDeviceRequest(event.currentTarget), { variant: 'primary' }) : null,
      button(declined ? 'Back to request access' : 'Cancel request', cancelDeviceRequest),
      button('Sign in with email', () => { if (!loginBusy) changeLoginMode(false); }, { variant: 'quiet' })));
}

let requestedFirstName = '';
let requestedRole = 'queuer';

function showDeviceRequestLogin() {
  const form = node('form', { className: 'form-stack', onsubmit: async event => {
    event.preventDefault();
    if (loginBusy) return;
    const fields = new FormData(form);
    requestedFirstName = fields.get('firstName').trim();
    requestedRole = fields.get('role');
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    loginBusy = true;
    loginViewRevision++;
    setMessage('');
    try {
      const result = await api('/device-requests', { method: 'POST', data: {
        eventId: linkedEvent, firstName: requestedFirstName, role: requestedRole
      } });
      deviceRequest = result.request;
      showLogin();
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      loginBusy = false;
      submit.disabled = false;
    }
  } }, deviceFirstNameField(),
  selectField('Requested role', 'role', requestedRole, requestableRoles.map(role => [role, roleLabels[role]])),
  button('Request access', null, { type: 'submit', variant: 'primary' }));
  form.elements.firstName.value = requestedFirstName;
  return renderLogin('Request access on this device', 'Enter your first name and choose a role. A volunteer lead can approve your request.',
    form, button('Sign in with email', () => { if (!loginBusy) changeLoginMode(false); }, { variant: 'quiet' }));
}

async function cancelDeviceRequest(event) {
  if (loginBusy) return;
  const control = event.currentTarget;
  control.disabled = true;
  loginBusy = true;
  loginViewRevision++;
  try {
    await api('/device-requests', { method: 'DELETE' });
    deviceRequest = null;
    setMessage('');
    showLogin();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    loginBusy = false;
    control.disabled = false;
  }
}

async function refreshDeviceRequest(control) {
  if (user || !deviceRequest || deviceRequest.status === 'denied' || !showDeviceForm || inviteToken || devicePassToken || loginBusy || devicePoll) return;
  if (!control && document.visibilityState === 'hidden') return;
  const revision = loginViewRevision;
  devicePoll = true;
  if (control) control.disabled = true;
  try {
    const { request } = await api('/device-requests');
    if (revision !== loginViewRevision || user) return;
    const changed = request?.status !== deviceRequest?.status;
    deviceRequest = request;
    if (deviceRequest?.status === 'approved') {
      if (changed) showLogin();
      loginBusy = true;
      try {
        await useDeviceSession(await api('/device-requests/claim', { method: 'POST', data: {} }));
      } finally {
        loginBusy = false;
      }
    } else if (changed) {
      setMessage(deviceRequest ? '' : 'This device request expired. You can send another request.', !deviceRequest);
      showLogin();
    } else if (control) setMessage('Still waiting for approval.');
  } catch (error) {
    if (revision === loginViewRevision && (control || deviceRequest?.status === 'approved')) setMessage(error.message, true);
  } finally {
    devicePoll = false;
    if (control) control.disabled = false;
  }
}

function showLogin() {
  if (devicePassToken) return showDevicePassLogin();
  if (!inviteToken && showDeviceForm) {
    if (deviceRequest) return showRequestStatus();
    if (linkedEvent) return showDeviceRequestLogin();
  }
  const accepting = Boolean(inviteToken);
  const passwordAttrs = { minLength: accepting ? 12 : null, autoComplete: 'current-password' };
  const form = node('form', { className: 'form-stack', onsubmit: async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    if (loginBusy) return;
    const data = new FormData(form);
    submit.disabled = true;
    loginBusy = true;
    loginViewRevision++;
    setMessage('');
    try {
      const result = accepting ? await api('/invites/accept', { method: 'POST', data: {
        token: inviteToken, password: data.get('password')
      } }) : await api('/login', { method: 'POST', data: {
        email: data.get('email'), password: data.get('password')
      } });
      inviteToken = null;
      if (accepting && result.eventId) setEventLocation(result.eventId, 'replace', wantsQueuerView());
      await openSession(result.user);
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      loginBusy = false;
      submit.disabled = false;
    }
  } },
  accepting ? null : field('Email address', 'email', '', { type: 'email', required: true, maxLength: 254, autoComplete: 'username' }),
  field('Password', 'password', '', { type: 'password', required: true, maxLength: 256, ...passwordAttrs }),
  accepting ? node('p', { className: 'hint' }, 'Use your existing Spark Cloud password, or choose one of at least 12 characters if this is your first event.') : null,
  button(accepting ? 'Accept invitation' : 'Sign in', null, { type: 'submit', variant: 'primary' }));
  return renderLogin(accepting ? 'Volunteer invitation' : 'Volunteer sign in',
    accepting ? 'Accept access to this event with your individual Spark Cloud account.' : 'Sign in with your Spark Cloud account.',
    form, accepting ? button('Back to sign in', () => {
      if (loginBusy) return;
      inviteToken = null;
      setMessage('');
      if (user) void openSession(user);
      else changeLoginMode(Boolean(linkedEvent));
    }, { variant: 'quiet' }) : (linkedEvent || deviceRequest)
      ? button('Request access on this device', () => { if (!loginBusy) changeLoginMode(true); }, { variant: 'quiet' })
      : node('p', { className: 'hint' }, 'Have a device pass? Scan it with your camera. To request a role, open the event link from your lead.'));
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
  if (!user || inviteToken || devicePassToken) {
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
  if (!user || inviteToken || devicePassToken) return;
  if (mutating) {
    setEventLocation(selectedEventId, 'replace', page === 'queuer');
    return;
  }
  const showQueuer = id === linkedEvent && wantsQueuerView();
  const epoch = ++requestEpoch;
  editingDialog?.close();
  eventView = null;
  access = null;
  setupCode = null;
  issuedInvite = null;
  resetDeviceAccessView();
  queueFilter = '';
  queueFieldFilter = '';
  queueCompleted = false;
  cloudOffline = false;
  selectionError = '';
  selectionUnavailable = false;
  selectedEventId = id;
  selectionPending = !!id;
  setEventLocation(id, historyMode, showQueuer);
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
    page = canQueue() && (showQueuer || eventRole() === 'queuer' && next.phase === 'live') ? 'queuer'
      : isDraft() ? 'setup' : 'schedule';
    setEventLocation(id, 'replace', page === 'queuer');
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
  setEventLocation(selectedEventId, 'replace', page === 'queuer');
  setupCode = next === 'setup' ? setupCode : null;
  issuedInvite = next === 'volunteers' ? issuedInvite : null;
  if (next !== 'volunteers') issuedDevicePass = null;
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
    ...(canQueue() ? ['queuing', 'queuer'] : []),
    ...(eventRole() === 'organizer' ? ['setup'] : []),
    ...(canManageAccess() ? ['volunteers'] : [])] : [];
  return node('aside', { className: 'sidebar' }, brand(), eventPicker(),
    destinations.length ? node('nav', { className: 'nav-list', 'aria-label': 'Event pages' }, destinations.map(destination => {
      const [label, iconName] = menu[destination];
      return node('button', { className: 'nav-item', type: 'button', onclick: () => navigate(destination),
        'aria-current': page === destination ? 'page' : null }, icon(iconName), label);
    })) : null,
    node('div', { className: 'user-card' }, node('b', {}, user.email || eventView?.assignment?.firstName || 'Volunteer device'), node('small', {}, roleLabels[eventRole() || user.role]),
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
    schedule: schedulePanel, teams: teamsPanel, setup: setupPanel, queuing: queuePanel, queuer: queuerPanel, volunteers: accessPanel
  }[page]();
  document.title = `${menu[page][0]} · ${event.name} · Spark Cloud`;
  app.replaceChildren(node('div', { className: 'shell' }, showSidebar(),
    node('main', { className: 'main' },
      node('div', { className: 'topbar' }, node('span', { className: 'breadcrumb' }, `${event.name} / ${menu[page][0]}`),
        node('div', { id: 'sync', className: 'sync' })),
      node('div', { className: 'content' }, node('header', { className: 'page-heading' }, node('div', {},
        node('h1', { tabIndex: -1 }, page === 'schedule' ? event.name : menu[page][0]),
        date ? node('p', {}, date) : null)), notice(), panel))));
  const nav = app.querySelector('.nav-list');
  const selected = nav?.querySelector('[aria-current="page"]');
  if (selected && nav.scrollWidth > nav.clientWidth) {
    const bar = nav.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.left < bar.left) nav.scrollLeft -= bar.left - item.left;
    else if (item.right > bar.right) nav.scrollLeft += item.right - bar.right;
  }
  updateSync();
  updateQueueClocks();
}

async function refreshEvent() {
  if (!user || inviteToken || devicePassToken || !eventView || mutating || reading || document.visibilityState === 'hidden') return;
  reading = true;
  const epoch = requestEpoch;
  try {
    const next = await eventApi('/event');
    if (epoch !== requestEpoch) return;
    cloudOffline = false;
    const roleChanged = next.role !== eventView.role;
    const fieldChanged = next.assignment?.fieldId !== eventView.assignment?.fieldId;
    const phaseChanged = next.phase !== eventView.phase;
    const changed = phaseChanged || next.draftRevision !== eventView.draftRevision ||
      ['plan', 'queue', 'queueStages', 'queueTasks', 'liveFields', 'assignment'].some(key =>
        JSON.stringify(next[key]) !== JSON.stringify(eventView[key]));
    latestEvent(next);
    if ((phaseChanged || roleChanged) && editingDialog?.hasAttribute('data-event-draft') && !isDraft()) {
      editingDialog.close();
      setMessage(phaseChanged ? 'Handoff has started. Make any further edits in local Spark.' : 'Your access to this event has changed.');
    }
    if (roleChanged || fieldChanged) {
      access = null;
      issuedInvite = null;
      resetDeviceAccessView();
      if (eventRole() !== 'organizer') setupCode = null;
      if ((page === 'setup' && eventRole() !== 'organizer') || (['queuing', 'queuer'].includes(page) && !canQueue()) ||
          (page === 'volunteers' && !canManageAccess())) page = 'schedule';
    }
    if (phaseChanged || roleChanged || fieldChanged || (changed && !editingDialog && page !== 'volunteers')) {
      const focused = document.activeElement;
      const searchSelection = focused?.matches('[data-queue-search]') ? [focused.selectionStart, focused.selectionEnd] : null;
      render();
      if ((roleChanged || fieldChanged) && page === 'volunteers') void loadAccess();
      if (searchSelection) {
        const search = app.querySelector('[data-queue-search]');
        search?.focus({ preventScroll: true });
        search?.setSelectionRange(...searchSelection);
      }
    } else { updateSync(); updateQueueClocks(); }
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
      updateQueueClocks();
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
        node('p', { className: 'hint' }, 'Share this event link with volunteers so they can sign in or request a role on their device.'),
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

const stages = {
  soon: { label: 'Queuing soon', next: 'queuing', action: 'Queue' },
  queuing: { label: 'Now queuing', next: 'on-deck', action: 'On deck' },
  'on-deck': { label: 'On deck', next: 'on-field', action: 'Send to field' },
  'on-field': { label: 'On field', next: 'complete', action: 'Complete' },
  complete: { label: 'Completed' }
};
const fieldStatusLabels = {
  running: 'Match running', countdown: 'Starting soon', ready: 'Match ready',
  loaded: 'Match loaded', next: 'Up next', current: 'Current match', stopped: 'Match stopped',
  done: 'Match complete', error: 'Field needs attention'
};
const teamStatusLabels = {
  present: '✓ Here', waiting: 'Waiting', 'on-the-way': 'On their way', 'not-found': 'Can’t find them'
};
const queueFieldLabel = id => eventPlan().fields.find(field => field.id === id)?.name || 'Unassigned field';

function queueData() {
  const { matches, teams, fields } = eventPlan();
  const fieldIds = new Set(fields.map(field => field.id));
  const teamMap = new Map(teams.filter(team => team.number !== tbdTeam).map(team => [team.number, team.name]));
  const byMatch = new Map(matches.map(match => [match.id, match]));
  const stageMap = new Map((eventView.queueStages || []).filter(entry => Object.hasOwn(stages, entry.stage))
    .map(entry => [entry.matchId, entry.stage]));
  const stageFor = match => stageMap.get(match.id) || 'soon';
  const live = new Map((eventView.liveFields || []).map(entry => [entry.fieldId, entry]));
  const occupying = new Map();
  for (const [matchId, stage] of stageMap) {
    const match = byMatch.get(matchId);
    if (match) occupying.set(JSON.stringify([match.fieldId, stage]), match);
  }
  const occupyingStage = (fieldId, stage) => occupying.get(JSON.stringify([fieldId, stage]));
  const teamKey = (matchId, number) => JSON.stringify([matchId, number]);
  const present = new Set((eventView.queue || []).filter(entry => entry.present)
    .map(entry => teamKey(entry.matchId, entry.teamNumber)));
  const tasks = new Map((eventView.queueTasks || []).map(entry => [teamKey(entry.matchId, entry.teamNumber), entry.status]));
  const slotStatus = (match, number) => {
    const key = teamKey(match.id, number);
    return present.has(key) ? 'present' : tasks.get(key) || 'waiting';
  };
  const eligible = matches.filter(match => ['Robot Round', 'Practice'].includes(match.type)
      && fieldIds.has(match.fieldId))
    .sort((a, b) => scheduleTime(a.time) - scheduleTime(b.time));
  return { fields, teamMap, byMatch, live, occupyingStage, stageFor, slotStatus, eligible };
}

function currentFieldFilter() {
  return queueAssignmentField() || (eventPlan().fields.some(field => field.id === queueFieldFilter) ? queueFieldFilter : '');
}

function queueFieldFilters(selected, fields) {
  const assigned = queueAssignmentField();
  if (assigned) return node('span', { className: 'queue-assigned' }, 'Assigned to ', formatMatchField(assigned));
  function choice(id, name) {
    return button(name, () => {
      queueFieldFilter = id;
      render();
      Array.from(app.querySelectorAll('[data-queue-field]'))
        .find(control => control.getAttribute('data-queue-field') === id)?.focus({ preventScroll: true });
    }, { size: 'small', 'aria-pressed': String(id === selected), 'data-queue-field': id });
  }
  return node('div', { className: 'queue-filters', role: 'group', 'aria-label': 'Filter by field' },
    choice('', 'All fields'), fields.map(field => choice(field.id, field.name)));
}

function hasFreshFieldStatus() {
  return !cloudOffline && Number.isFinite(eventView?.lastSyncedAt) && Date.now() - eventView.lastSyncedAt < 30000;
}

function updateQueueClocks() {
  if (!['queuing', 'queuer'].includes(page) || !eventView) return;
  const fresh = hasFreshFieldStatus();
  for (const clock of app.querySelectorAll('[data-queue-deadline]')) {
    const seconds = Math.max(0, Math.ceil((Number(clock.dataset.queueDeadline) - Date.now()) / 1000));
    const value = fresh ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '—';
    if (clock.textContent !== value) clock.textContent = value;
  }
  for (const status of app.querySelectorAll('[data-queue-live-status]')) {
    const value = fresh ? status.dataset.queueLiveStatus : 'Field status delayed';
    if (status.textContent !== value) status.textContent = value;
  }
}

function fieldStatus(fieldId, view, compact = false) {
  const entry = view.live.get(fieldId);
  const current = entry && view.byMatch.get(entry.matchId);
  const label = entry?.status && fieldStatusLabels[entry.status]
    ? fieldStatusLabels[entry.status] : entry ? 'No match loaded' : 'Field status unavailable';
  const timed = ['running', 'countdown'].includes(entry?.status) && Number.isFinite(entry.deadlineAt);
  const attrs = { className: 'queue-position queue-position-live' };
  if (entry?.status === 'running' || entry?.status === 'countdown') attrs['data-active'] = 'true';
  return node('div', attrs,
    node('div', {}, compact ? formatMatchField(fieldId) : null,
      node('span', { className: 'queue-position-label', 'data-queue-live-status': label }, label),
      current ? node('strong', {}, current.name) : null),
    timed ? node('strong', { className: 'queue-clock mono', 'data-queue-deadline': entry.deadlineAt }) : null);
}

function queueFieldCard(field, view) {
  function position(stage, label) {
    const occupied = view.occupyingStage(field.id, stage);
    return node('div', { className: 'queue-position', 'data-stage': occupied ? stage : null },
      node('span', { className: 'queue-position-label' }, label),
      node('strong', {}, occupied?.name || 'Open'));
  }
  return node('article', { className: 'panel queue-field-card' }, node('h2', {}, formatMatchField(field.id)),
    node('div', { className: 'queue-positions' }, fieldStatus(field.id, view),
      position('on-deck', 'On deck'), position('queuing', 'Queuing')));
}

function blockedStage(match, stage, view) {
  const occupied = view.occupyingStage(match.fieldId, stage);
  if (!['soon', 'complete'].includes(stage) && occupied && occupied.id !== match.id) {
    return queueFieldLabel(match.fieldId) + ' already has ' + occupied.name + ' ' + stages[stage].label.toLowerCase() + '.';
  }
  const live = view.live.get(match.fieldId);
  if (stage === 'on-field' && ['running', 'countdown'].includes(live?.status) && live.matchId !== match.id) {
    return 'Wait for the active match on ' + queueFieldLabel(match.fieldId) + ' to finish.';
  }
  return '';
}

let queueBusy = false;
async function updateQueue(event, route, data, message) {
  if (mutating || queueBusy) return;
  const control = event?.currentTarget;
  const name = control?.getAttribute('aria-label');
  if (control) control.disabled = true;
  queueBusy = true;
  try {
    const result = await write(() => eventApi(route, { method: 'PUT', data: {
      ...data, ...(Number.isSafeInteger(eventView.revision) ? { revision: eventView.revision } : {})
    } }));
    latestEvent(result);
    setMessage(message);
    if (['queuing', 'queuer'].includes(page) && !editingDialog) {
      render();
      if (name) Array.from(app.querySelectorAll('button[aria-label]'))
        .find(button => button.getAttribute('aria-label') === name)?.focus({ preventScroll: true });
    }
  } catch (error) {
    if (!control) throw error;
    setMessage(error.message, true);
    if (error.status === 409) void refreshEvent();
  } finally {
    queueBusy = false;
    if (control) control.disabled = false;
  }
}

function queueStageAction(event, match, from, stage) {
  return updateQueue(event, '/queue-stage', { matchId: match.id, stage, ifStage: from },
    stage === 'soon' ? 'Queue stage cleared for ' + match.name + '.'
      : match.name + ' marked ' + stages[stage].label.toLowerCase() + '.');
}

function queueSlot(match, side, view, stage) {
  const number = match['team' + side];
  const assigned = view.teamMap.has(number);
  const status = assigned ? view.slotStatus(match, number) : 'waiting';
  const name = assigned ? view.teamMap.get(number) : '';
  const content = [node('span', { className: 'queue-side', 'aria-label': 'Side ' + side }, side),
    node('span', { className: 'queue-slot-team' },
      node('strong', { className: 'mono' }, number || 'Unassigned'),
      name ? node('small', {}, name + (match['wildcard' + side] === true ? ' · Wildcard' : '')) : null),
    assigned ? node('span', { className: 'queue-slot-status' }, teamStatusLabels[status] || teamStatusLabels.waiting) : null];
  const attrs = { className: 'queue-slot', 'data-arrival': status };
  if (!assigned || stage === 'complete') return node('div', attrs, content);
  return node('button', { ...attrs, type: 'button',
    'aria-label': 'Team ' + number + ' present for ' + match.name,
    'aria-pressed': String(status === 'present'),
    onclick: event => updateQueue(event, '/queue',
      { matchId: match.id, teamNumber: number, present: status !== 'present' },
      'Team ' + number + (status === 'present' ? ' arrival cleared.' : ' marked present.'))
  }, content);
}

function queueMatchRow(match, view, includeActions) {
  const current = view.stageFor(match);
  const stage = stages[current];
  const blocker = stage.next ? blockedStage(match, stage.next, view) : '';
  const primary = stage.next && button(stage.action, event => queueStageAction(event, match, current, stage.next), {
    variant: 'primary', size: 'small', disabled: Boolean(blocker), title: blocker || undefined,
    'aria-label': stage.action + ' ' + match.name
  });
  const options = button('···', () => openEditor('Queue stage for ' + match.name,
    selectField('Queue stage', 'stage', current, Object.entries(stages).map(([key, option]) => [key, option.label])),
    ({ stage: next }) => {
      if (next === current) return;
      const reason = blockedStage(match, next, queueData());
      if (reason) throw new Error(reason);
      return queueStageAction(null, match, current, next);
    }, null, { submitText: 'Update queue stage', eventDraft: false }),
  { size: 'small', 'aria-label': 'More queue options for ' + match.name });
  return node('article', { className: 'queue-match-row' },
    node('div', { className: 'queue-match-name' }, node('h3', {}, match.name),
      node('div', { className: 'queue-match-meta' }, formatMatchField(match.fieldId), node('span', { className: 'mono' }, match.time))),
    queueSlot(match, 'A', view, current), queueSlot(match, 'B', view, current),
    node('div', { className: 'queue-match-actions' }, node('span', { className: 'queue-stage', 'data-stage': current }, stage.label),
      includeActions ? node('div', { className: 'queue-row-controls' }, primary, options) : null,
      includeActions && blocker ? node('small', { className: 'queue-blocker' }, blocker) : null));
}

function queuePanel() {
  if (eventView.phase !== 'live') return panel('Team arrivals', null, null,
    node('p', { className: 'empty' }, 'Team check-ins open after the scorekeeper connects local Spark.'));
  const view = queueData();
  const field = currentFieldFilter();
  const includeActions = canOrganizeQueue();
  const visibleMatches = view.eligible.filter(match => !field || match.fieldId === field);
  const list = node('div', { className: 'panel queue-board-list', 'aria-label': 'Match queue' });
  const search = node('input', { value: queueFilter, type: 'search', placeholder: 'Match name or team number', oninput: event => {
    queueFilter = event.currentTarget.value;
    displayRows();
  } });
  function displayRows() {
    const filter = queueFilter.trim().toLowerCase();
    const rows = visibleMatches.filter(match => (queueCompleted || view.stageFor(match) !== 'complete') && (!filter ||
      [match.name, match.teamA, match.teamB, view.teamMap.get(match.teamA), view.teamMap.get(match.teamB)]
        .some(value => String(value || '').toLowerCase().includes(filter))));
    list.replaceChildren(...(rows.length ? rows.map(match => queueMatchRow(match, view, includeActions))
      : [node('p', { className: 'empty' }, filter ? 'No matches fit this search.' : 'No matches in this queue view.')]));
  }
  displayRows();
  const next = includeActions && visibleMatches.find(match => view.stageFor(match) === 'soon' && !blockedStage(match, 'queuing', view));
  return node('div', { className: 'stack queue-workspace' },
    node('div', { className: 'queue-board-tools' }, queueFieldFilters(field, view.fields),
      node('label', { className: 'queue-completed' }, node('input', { type: 'checkbox', checked: queueCompleted,
        onchange: event => { queueCompleted = event.currentTarget.checked; displayRows(); } }), 'Show completed')),
    node('div', { className: 'queue-fields', 'aria-label': 'Fields' },
      view.fields.filter(item => !field || field === item.id).map(item => queueFieldCard(item, view))),
    node('label', { className: 'queue-search' }, 'Find a match or team', search),
    list,
    next ? node('footer', { className: 'queue-next' },
      button('Queue ' + next.name, event => queueStageAction(event, next, 'soon', 'queuing'), { variant: 'primary' }),
      node('span', {}, queueFieldLabel(next.fieldId) + ' has an open queuing slot.')) : null);
}

function queuerPanel() {
  if (eventView.phase !== 'live') return panel('Your team', null, null,
    node('p', { className: 'empty' }, 'This view opens after the scorekeeper connects local Spark.'));
  const view = queueData();
  const field = currentFieldFilter();
  const priority = { 'on-deck': 0, queuing: 1 };
  const calls = view.eligible.filter(match => (!field || match.fieldId === field)
    && Object.hasOwn(priority, view.stageFor(match)))
    .sort((a, b) => priority[view.stageFor(a)] - priority[view.stageFor(b)] || scheduleTime(a.time) - scheduleTime(b.time));
  const next = calls.flatMap(match => ['A', 'B'].flatMap(side => {
    const team = match['team' + side];
    return view.teamMap.has(team) && view.slotStatus(match, team) === 'waiting' ? [{ match, side, team }] : [];
  }))[0];
  const fieldId = next?.match.fieldId || field || calls[0]?.fieldId;
  const initial = (eventView.assignment?.firstName || user.email || '?').trim().charAt(0).toUpperCase();
  const screen = node('section', { className: 'queuer-screen', 'aria-label': 'Your team' },
      node('header', { className: 'queuer-heading' }, node('h2', {}, 'Your team'), node('span', { 'aria-hidden': 'true' }, initial)),
      node('div', { className: 'queuer-content' },
        fieldId ? fieldStatus(fieldId, view, true) : null,
        next ? [node('article', { className: 'queuer-ticket' },
          node('p', { className: 'queuer-kicker' }, 'Go find them'),
          node('strong', { className: 'queuer-number' }, next.team),
          node('h3', {}, view.teamMap.get(next.team)),
          node('dl', {}, ['Match', next.match.name, 'Side', next.side, 'Starts', next.match.time].map((value, index) =>
            node(index % 2 ? 'dd' : 'dt', {}, value)))),
        node('div', { className: 'queuer-actions' },
          button('On their way', event => updateQueue(event, '/queue-task', {
            matchId: next.match.id, teamNumber: next.team, status: 'on-the-way'
          }, 'Team ' + next.team + ' is on their way.'), { variant: 'primary' }),
          button('Can’t find them', event => updateQueue(event, '/queue-task', {
            matchId: next.match.id, teamNumber: next.team, status: 'not-found'
          }, 'Team ' + next.team + ' marked as not found.')))]
        : node('p', { className: 'queuer-idle' }, 'No team needs finding right now. Check Queuing for the full board.')));
  const color = view.fields.find(definition => definition.id === fieldId)?.color;
  if (/^#[a-f\d]{6}$/i.test(color)) screen.style.setProperty('--queuer-field', color);
  return node('div', { className: 'queuer-workspace' }, queueFieldFilters(field, view.fields), screen);
}

function inviteRoles() {
  switch (eventRole()) {
    case 'organizer': return ['volunteer', 'scorekeeper', 'queueLead', 'queuer'];
    case 'scorekeeper': return ['queueLead', 'volunteer', 'queuer'];
    case 'queueLead': return ['queuer'];
    default: return [];
  }
}
function volunteerFieldOptions() {
  const fields = eventPlan().fields;
  const assigned = queueAssignmentField();
  return assigned ? [[assigned, queueFieldLabel(assigned)]]
    : [['', 'All fields'], ...fields.map(field => [field.id, field.name])];
}

function volunteerAssignmentFields(entry) {
  const options = volunteerFieldOptions();
  const fieldId = options.some(([id]) => id === entry?.fieldId) ? entry.fieldId : options[0][0];
  return [
    field('First name', 'firstName', entry?.firstName || '', {
      autoComplete: 'off', maxLength: 80, placeholder: 'Alex'
    }),
    selectField('Field', 'fieldId', fieldId, options)
  ];
}

function editVolunteer(entry) {
  openEditor('Edit volunteer access', volunteerAssignmentFields(entry), async ({ firstName, fieldId }) => {
    await write(() => eventApi('/volunteers/' + encodeURIComponent(entry.id), {
      method: 'PUT', data: { firstName: firstName.trim(), fieldId: fieldId || null }
    }));
    setMessage('Volunteer assignment saved.');
    await loadAccess();
  }, null, { eventDraft: false });
}

function resetDeviceAccessView() {
  pendingDeviceRequests = null;
  pendingDeviceRequestsError = false;
  issuedDevicePass = null;
}

function deviceRequestsPanel() {
  const requests = pendingDeviceRequests || [];
  const empty = pendingDeviceRequestsError ? 'Could not load device requests. Try refreshing.'
    : pendingDeviceRequests ? 'No device requests you can approve.' : 'Loading device requests…';
  return node('section', { className: 'panel', id: 'device-requests' },
    panelHeading('Device sign-in requests', 'Check the name and request code with the volunteer before approving.',
      button('Refresh', () => void loadDeviceRequests(), { size: 'small' })),
    table(['First name', 'Requested role', 'Code', 'Expires', 'Actions'], requests.map(entry => [
      entry.firstName, roleLabels[entry.role], node('b', { className: 'mono' }, entry.code),
      timeLabel(entry.expiresAt),
      node('div', { className: 'actions' },
        button('Approve', () => approveDevice(entry), { size: 'small', variant: 'primary', 'aria-label': 'Approve request from ' + entry.firstName }),
        button('Decline', event => void denyDevice(event, entry), { size: 'small', variant: 'danger', 'aria-label': 'Decline request from ' + entry.firstName }))
    ]), empty));
}

async function loadDeviceRequests(quiet = false) {
  if (!canManageAccess() || page !== 'volunteers' || readingDeviceRequests || mutating || document.visibilityState === 'hidden') return;
  const epoch = requestEpoch;
  readingDeviceRequests = true;
  try {
    const result = await eventApi('/device-requests');
    if (epoch !== requestEpoch || page !== 'volunteers') return;
    const changed = pendingDeviceRequestsError || JSON.stringify(result.requests) !== JSON.stringify(pendingDeviceRequests);
    pendingDeviceRequests = result.requests;
    pendingDeviceRequestsError = false;
    if (changed) document.querySelector('#device-requests')?.replaceWith(deviceRequestsPanel());
    if (!quiet) setMessage('Device requests refreshed.');
  } catch (error) {
    if (epoch !== requestEpoch || page !== 'volunteers') return;
    if (error.status === 401) endSession();
    else {
      pendingDeviceRequests = null;
      pendingDeviceRequestsError = true;
      document.querySelector('#device-requests')?.replaceWith(deviceRequestsPanel());
      if (!quiet) setMessage(error.message, true);
    }
  } finally {
    readingDeviceRequests = false;
  }
}

function approveDevice(entry) {
  const options = volunteerFieldOptions();
  openEditor('Approve device access', [
    node('p', { className: 'hint' }, entry.firstName + ' requested the role ' + roleLabels[entry.role] + '.'),
    node('p', {}, 'Request code ', node('b', { className: 'mono' }, entry.code)),
    selectField('Field', 'fieldId', options[0]?.[0], options)
  ], async ({ fieldId }) => {
    await write(() => eventApi('/device-requests/' + encodeURIComponent(entry.id), {
      method: 'PUT', data: { action: 'approve', fieldId: fieldId || null }
    }));
    setMessage('Approved the device for ' + entry.firstName + '.');
    await loadAccess();
  }, null, { submitText: 'Approve', eventDraft: false });
}

async function denyDevice(event, entry) {
  const control = event.currentTarget;
  if (!await confirmAction('Decline request', 'Decline device access for ' + entry.firstName + ' with code ' + entry.code + '?')) return;
  control.disabled = true;
  try {
    await write(() => eventApi('/device-requests/' + encodeURIComponent(entry.id), {
      method: 'PUT', data: { action: 'deny' }
    }));
    setMessage('Device request declined.');
    await loadDeviceRequests(true);
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    control.disabled = false;
  }
}

function devicePassDisplay() {
  const pass = issuedDevicePass;
  const expired = pass && pass.expiresAt <= Date.now();
  return node('div', { id: 'issued-device-pass', 'data-expired': expired ? 'true' : null }, pass
    ? expired ? node('p', { className: 'hint', role: 'status' }, 'This pass expired. Generate a new one to sign in another device.')
      : node('div', { className: 'device-pass' },
        node('div', { className: 'device-qr' }, pass.qr),
        node('div', {},
          node('strong', {}, roleLabels[pass.role] + ' · ' + (pass.fieldId ? queueFieldLabel(pass.fieldId) : 'All fields')),
          node('p', { className: 'hint' }, pass.qr ? 'Have the volunteer scan this QR code, then enter their first name.'
            : 'Have the volunteer open the one-use link, then enter their first name.'),
          readonlySecret('Device pass link', pass.link, 'One use. Expires ' + timeLabel(pass.expiresAt) + '.')))
    : null);
}

function expireDevicePass() {
  if (!issuedDevicePass || issuedDevicePass.expiresAt > Date.now() || page !== 'volunteers') return;
  const panel = document.querySelector('#issued-device-pass');
  if (panel && panel.dataset.expired !== 'true') panel.replaceWith(devicePassDisplay());
}

async function issueDevicePass(event) {
  event.preventDefault();
  if (mutating) return;
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const details = Object.fromEntries(new FormData(form));
  details.fieldId ||= null;
  submit.disabled = true;
  try {
    await write(async () => {
      const result = await eventApi('/device-pass', { method: 'POST', data: details });
      const link = new URL(eventShareLink());
      if (details.role === 'queuer') link.searchParams.set('view', 'queuer');
      link.hash = new URLSearchParams({ device: result.token }).toString();
      let qr;
      try { qr = (await import('./device-qr.js')).deviceQrSvg(link.href); }
      catch { /* Keep the one-use link available if the QR image cannot be generated. */ }
      issuedDevicePass = { ...details, link: link.href, expiresAt: result.expiresAt, qr };
    });
    setMessage('Device pass created.');
    document.querySelector('#issued-device-pass')?.replaceWith(devicePassDisplay());
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    submit.disabled = false;
  }
}

function deviceAccessPanel(roles) {
  const fields = volunteerFieldOptions();
  return node('section', { className: 'panel panel-pad' },
    panelHeading('Device sign-in', 'Share the event link for an approval request, or generate a one-use QR pass for a volunteer in front of you.'),
    readonlySecret('Device request link', eventShareLink()),
    node('form', { className: 'form-grid device-pass-form', onsubmit: issueDevicePass },
      selectField('Pass role', 'role', roles.includes('queuer') ? 'queuer' : roles[0], roles.map(role => [role, roleLabels[role]])),
      selectField('Pass field', 'fieldId', fields[0]?.[0], fields),
      node('div', { className: 'form-wide actions' },
        button('Generate QR pass', null, { type: 'submit', variant: 'primary' }))),
    devicePassDisplay());
}

const volunteerLabel = entry => entry.email || entry.firstName || 'volunteer device';

function accessPanel() {
  const role = eventRole();
  const roles = inviteRoles();
  const description = role === 'queueLead'
    ? 'Invite and manage the queuers on your crew.'
    : role === 'scorekeeper'
      ? 'Invite a lead queuer or volunteer for this event.'
      : 'Give each volunteer an individual account, role, and field assignment for this event.';
  const invites = access?.invites || [];
  const users = access?.users || [];
  const email = field('Volunteer email address', 'email', '', {
    type: 'email', required: true, autoComplete: 'off', maxLength: 254, placeholder: 'volunteer@example.org'
  });
  const select = selectField('Role', 'role', roles[0], roles.map(value => [value, roleLabels[value]]));
  const [firstName, fieldAssignment] = volunteerAssignmentFields();
  return node('div', { className: 'stack' },
    deviceRequestsPanel(),
    deviceAccessPanel(roles),
    node('section', { className: 'panel panel-pad' }, panelHeading('Invite a volunteer', description),
      node('form', { className: 'form-grid volunteer-invite-form', onsubmit: issueInvite },
        firstName, email, select, fieldAssignment,
        node('div', { className: 'form-wide actions' },
          button('Create invitation', null, { type: 'submit', variant: 'primary', iconName: 'plus' }))),
      issuedInvite ? readonlySecret('Invitation link',
        eventShareLink() + '#invite=' + encodeURIComponent(issuedInvite.token),
        'Send this one-time link privately to ' + issuedInvite.email + '. Expires ' + timeLabel(issuedInvite.expiresAt) + '.') : null),
    panel('Active volunteers', null, null, table(['First name', 'Sign-in', 'Role', 'Field', 'Actions'], users.map(entry => [
      entry.firstName || '—', entry.email || 'Device', roleLabels[entry.role], entry.fieldId ? formatMatchField(entry.fieldId) : 'All fields',
      node('div', { className: 'actions' },
        button('Edit', () => editVolunteer(entry), { size: 'small', 'aria-label': 'Edit access for ' + volunteerLabel(entry) }),
        button('Revoke access', event => revokeAccess(event, 'volunteers', entry),
          { size: 'small', variant: 'danger', 'aria-label': 'Revoke access for ' + volunteerLabel(entry) }))
    ]), access ? 'No active volunteers you can manage.' : 'Loading volunteer access…')),
    panel('Pending invitations', null, access ? null : button('Refresh', loadAccess, { size: 'small' }),
      table(['First name', 'Email', 'Role', 'Field', 'Expires', 'Actions'], invites.map(entry => [
        entry.firstName || '—', entry.email, roleLabels[entry.role], entry.fieldId ? formatMatchField(entry.fieldId) : 'All fields', timeLabel(entry.expiresAt),
        node('div', { className: 'actions' }, button('Cancel invitation', event => revokeAccess(event, 'invites', entry),
          { size: 'small', variant: 'danger', 'aria-label': 'Cancel invitation for ' + entry.email }))
      ]), access ? 'No pending invitations you can manage.' : 'Loading invitations…')));
}

async function loadAccess() {
  if (!canManageAccess()) return;
  const epoch = requestEpoch;
  try {
    const [result] = await Promise.all([eventApi('/invites'), loadDeviceRequests(true)]);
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
  details.firstName = details.firstName.trim();
  details.fieldId ||= null;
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
  if (!await confirmAction(title, prompt + ' ' + volunteerLabel(entry) + '?') || eventId !== selectedEventId) return;
  control.disabled = true;
  try {
    await write(() => eventApi('/' + kind + '/' + encodeURIComponent(entry.id), { method: 'DELETE' }));
    if (entry.email && issuedInvite?.email.toLowerCase() === entry.email.toLowerCase()) issuedInvite = null;
    setMessage(kind === 'invites' ? 'Invitation canceled.' : 'Volunteer access revoked.');
    await loadAccess();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    control.disabled = false;
  }
}

async function refreshEventList() {
  if (!user || inviteToken || devicePassToken || mutating || selectionPending || document.visibilityState === 'hidden') return;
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
  try {
    const { user: account } = await api('/session');
    if (!account && !inviteToken && !devicePassToken) {
      try {
        deviceRequest = (await api('/device-requests')).request;
        if (deviceRequest) showDeviceForm = true;
      } catch { /* Email sign-in remains available if request status is unavailable. */ }
    }
    await openSession(account);
    if (!account && deviceRequest?.status === 'approved') void refreshDeviceRequest();
  } catch (error) { showFailure(error, initialize); }
}
void initialize();
setInterval(refreshEvent, 8000);
setInterval(refreshEventList, 30000);
setInterval(updateQueueClocks, 1000);
setInterval(refreshDeviceRequest, 4000);
setInterval(() => void loadDeviceRequests(true), 5000);
setInterval(expireDevicePass, 1000);
document.addEventListener('visibilitychange', refreshEvent);
window.addEventListener('popstate', () => {
  linkedEvent = eventFromLocation();
  if (user && !inviteToken && !devicePassToken) void selectEvent(linkedEvent || events[0]?.eventId || null, 'replace');
  else if (!user && !inviteToken && !devicePassToken && !loginBusy) {
    showDeviceForm = Boolean(linkedEvent || deviceRequest);
    showLogin();
  }
});
