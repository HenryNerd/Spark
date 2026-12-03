import { combineRgb, InstanceBase, InstanceStatus } from '@companion-module/base';

const defaultUrl = 'http://127.0.0.1:4173';
const modes = {
  live: 'Live', prematch: 'Pre-match', schedule: 'Schedule', sponsors: 'Sponsors',
  awards: 'Awards', blank: 'Blank', break: 'Break'
};
const fieldActions = {
  'up-next': 'Up Next', 'on-deck': 'On Deck', hide: 'Hide Match',
  ready: 'Ready', unready: 'Unready', start: 'Start Match', stop: 'Stop Match'
};
const fieldStates = {
  empty: 'Empty', idle: 'Idle', loaded: 'Loaded', next: 'On Deck', current: 'Up Next',
  ready: 'Ready', countdown: 'Countdown', running: 'Running', stopped: 'Stopped', done: 'Done'
};
const fieldVariables = {
  name: ['Field name', field => field.name],
  status: ['Field status', field => field.status],
  match: ['Loaded match', field => field.match?.name],
  seconds: ['Seconds remaining', field => field.remainingSeconds],
  display: ['Field display connected', field => field.displayConnected ? 'Yes' : 'No']
};
const variableId = id => `field_${id.replaceAll(/[^a-z0-9_]/gi, '_')}`;
const activeStyle = { color: combineRgb(255, 255, 255), bgcolor: combineRgb(0, 112, 66) };
const choices = values => Object.entries(values).map(([id, label]) => ({ id, label }));
const dropdown = (id, label, values) => ({
  type: 'dropdown', id, label,
  choices: values.length ? values : [{ id: '', label: `No ${label.toLowerCase()} available` }],
  default: values[0]?.id ?? ''
});
const rows = items => items.map(({ id, name }) => [id, name]);

export default class SparkInstance extends InstanceBase {
  session = null;
  fields = [];
  matches = [];
  snapshot = null;

  async init(config, _isFirstInit, secrets) {
    await this.configUpdated(config, secrets);
  }

  getConfigFields() {
    return [
      { type: 'textinput', id: 'url', label: 'Spark URL', default: defaultUrl, width: 12 },
      { type: 'secret-text', id: 'token', label: 'Companion API token', width: 12 }
    ];
  }

  async configUpdated(config, secrets) {
    this.reset();
    this.updateDefinitions();
    this.publish(null);
    let url;
    try {
      url = new URL(config.url || defaultUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('Invalid Spark URL.');
      }
    } catch {
      this.updateStatus(InstanceStatus.BadConfig, 'Enter an HTTP or HTTPS Spark URL.');
      return;
    }
    const token = secrets?.token?.trim();
    if (!token || token.length < 32 || !/^\S+$/.test(token)) {
      this.updateStatus(InstanceStatus.BadConfig, 'Enter the Spark Companion API token.');
      return;
    }
    this.updateStatus(InstanceStatus.Connecting);
    const session = {
      base: `${url.href.replace(/\/+$/, '')}/api/companion/v1`,
      token, abort: new AbortController(), timer: undefined, nextMatchesAt: 0, actionsApplied: 0
    };
    this.session = session;
    void this.poll(session);
  }

  async destroy() {
    this.reset();
  }

  reset() {
    if (!this.session) return;
    this.session.abort.abort();
    clearTimeout(this.session.timer);
    this.session = null;
    this.fields = [];
    this.matches = [];
    this.snapshot = null;
  }

  async request(session, path, body) {
    const headers = { authorization: `Bearer ${session.token}` };
    if (body) headers['content-type'] = 'application/json';
    const response = await fetch(session.base + path, {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      headers,
      redirect: 'error',
      signal: AbortSignal.any([session.abort.signal, AbortSignal.timeout(3000)])
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
      const message = [result?.error || `Spark returned HTTP ${response.status}.`, ...(result?.warnings ?? [])].join(' ');
      throw Object.assign(new Error(message), { status: response.status });
    }
    return result;
  }

  async poll(session) {
    const actionsApplied = session.actionsApplied;
    try {
      const snapshot = await this.request(session, '/status');
      if (this.session !== session) return;
      if (session.actionsApplied === actionsApplied) this.publish(snapshot);
      this.updateStatus(InstanceStatus.Ok);
      if (Date.now() >= session.nextMatchesAt) {
        session.nextMatchesAt = Date.now() + 5000;
        const { matches } = await this.request(session, '/matches');
        if (this.session !== session) return;
        const available = matches.filter(match => !['done', 'cancelled'].includes(match.status) && match.type !== 'Non Break Item');
        if (JSON.stringify(rows(available)) !== JSON.stringify(rows(this.matches))) {
          this.matches = available;
          this.updateActions();
        }
      }
    } catch (error) {
      if (this.session !== session) return;
      this.publish(null);
      if (error.status === 401) this.updateStatus(InstanceStatus.AuthenticationFailure, 'Spark rejected the API token.');
      else if ([404, 409].includes(error.status)) this.updateStatus(InstanceStatus.BadConfig, error.message);
      else this.updateStatus(InstanceStatus.ConnectionFailure, 'Could not read Spark status.');
    } finally {
      if (this.session === session) session.timer = setTimeout(() => void this.poll(session), 1000);
    }
  }

  publish(snapshot) {
    this.snapshot = snapshot;
    if (snapshot && JSON.stringify(rows(snapshot.fields)) !== JSON.stringify(rows(this.fields))) {
      this.fields = snapshot.fields;
      this.updateDefinitions();
    }
    const values = {
      event_name: snapshot?.eventName ?? '',
      audience_source: snapshot?.audience.mode ?? ''
    };
    for (const knownField of this.fields) {
      const field = snapshot?.fields.find(item => item.id === knownField.id);
      for (const [key, [, get]] of Object.entries(fieldVariables)) {
        values[`${variableId(knownField.id)}_${key}`] = field ? get(field) ?? '' : '';
      }
    }
    this.setVariableValues(values);
    this.checkFeedbacks('field_status', 'field_display', 'audience_source');
  }

  async send(path, body) {
    const session = this.session;
    if (!session || !this.snapshot) {
      this.log('warn', 'Spark has no live event connection.');
      return;
    }
    try {
      const snapshot = await this.request(session, path, body);
      if (this.session !== session) return;
      if (!this.snapshot || snapshot.revision >= this.snapshot.revision) {
        session.actionsApplied++;
        this.publish(snapshot);
      }
    } catch (error) {
      if (this.session === session) this.log('warn', `Spark action failed: ${error.message}`);
    }
  }

  updateActions() {
    const fieldOption = dropdown('field', 'Field', this.fields.map(field => ({ id: field.id, label: field.name })));
    const actions = {
      load: {
        name: 'Load Match',
        options: [fieldOption, dropdown('match', 'Match', this.matches.map(match => ({ id: match.id, label: match.name })))],
        callback: ({ options }) => {
          if (!options.field || !options.match) { this.log('warn', 'Select a Spark field and match.'); return; }
          return this.send(`/fields/${encodeURIComponent(options.field)}/load`, { matchId: options.match });
        }
      },
      audience: {
        name: 'Set Audience Source',
        options: [dropdown('mode', 'Source', choices(modes))],
        callback: ({ options }) => this.send('/audience', { mode: options.mode })
      }
    };
    for (const [action, name] of Object.entries(fieldActions)) {
      const canAcceptWarnings = action === 'start' || action === 'ready';
      actions[action] = {
        name,
        options: [
          fieldOption,
          ...(canAcceptWarnings ? [{ type: 'checkbox', id: 'acceptWarnings', label: 'Accept Spark match warnings', default: false }] : [])
        ],
        callback: ({ options }) => {
          const matchId = this.snapshot?.fields.find(field => field.id === options.field)?.match?.id;
          if (!matchId) { this.log('warn', 'Spark has no loaded match on the selected field.'); return; }
          const body = { matchId };
          if (canAcceptWarnings && options.acceptWarnings === true) body.acceptWarnings = true;
          return this.send(`/fields/${encodeURIComponent(options.field)}/${action}`, body);
        }
      };
    }
    this.setActionDefinitions(actions);
  }

  updateDefinitions() {
    this.updateActions();
    const fieldOption = dropdown('field', 'Field', this.fields.map(field => ({ id: field.id, label: field.name })));
    this.setFeedbackDefinitions({
      field_status: {
        type: 'boolean', name: 'Field Status', defaultStyle: activeStyle,
        options: [fieldOption, dropdown('status', 'Status', choices(fieldStates))],
        callback: ({ options }) => this.snapshot?.fields.some(field => field.id === options.field && field.status === options.status) ?? false
      },
      field_display: {
        type: 'boolean', name: 'Field Display Connected', defaultStyle: activeStyle, options: [fieldOption],
        callback: ({ options }) => this.snapshot?.fields.some(field => field.id === options.field && field.displayConnected) ?? false
      },
      audience_source: {
        type: 'boolean', name: 'Audience Source', defaultStyle: activeStyle,
        options: [dropdown('mode', 'Source', choices(modes))],
        callback: ({ options }) => this.snapshot !== null && this.snapshot.audience.mode === options.mode
      }
    });
    const variables = {
      event_name: { name: 'Event name' },
      audience_source: { name: 'Audience source' }
    };
    for (const field of this.fields) {
      for (const [key, [name]] of Object.entries(fieldVariables)) {
        variables[`${variableId(field.id)}_${key}`] = { name: `${field.name} – ${name}` };
      }
    }
    this.setVariableDefinitions(variables);
    this.updatePresets();
  }

  updatePresets() {
    const presets = {};
    const makeButton = (id, name, text, actionId, options, feedbackId, feedbackOptions) => {
      presets[id] = {
        type: 'simple', name,
        style: { text, size: 'auto', color: combineRgb(255, 255, 255), bgcolor: combineRgb(21, 35, 50) },
        steps: [{ down: [{ actionId, options }], up: [] }],
        feedbacks: [{ feedbackId, options: feedbackOptions, style: activeStyle }]
      };
      return id;
    };
    const sections = [{
      id: 'audience', name: 'Audience',
      definitions: Object.entries(modes).map(([mode, label]) => makeButton(
        `audience_${mode}`, label, label, 'audience', { mode }, 'audience_source', { mode }
      ))
    }];
    const presetActions = { 'up-next': 'current', 'on-deck': 'next', ready: 'ready', start: 'running', stop: 'stopped' };
    for (const field of this.fields) {
      const id = variableId(field.id);
      const definitions = Object.entries(presetActions).map(([action, status]) => makeButton(
        `${id}_${action}`, `${field.name} – ${fieldActions[action]}`, `${field.name}\n${fieldActions[action]}`,
        action, { field: field.id }, 'field_status', { field: field.id, status }
      ));
      sections.push({ id, name: field.name, definitions });
    }
    this.setPresetDefinitions(sections, presets);
  }
}
