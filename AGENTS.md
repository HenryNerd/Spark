# Working on Spark

Spark runs live FIRST robotics events on a venue network. A scorekeeper stages matches and controls the show, an announcer follows the schedule and signals readiness, and field devices show teams their status and clock. The audience window also supplies chroma-key graphics for broadcast. A delayed cue, accidental source switch, or stale Ready button can affect a match in progress.

## Start here

| If you are changing… | Read first |
| --- | --- |
| A desk control, modal, login, field screen, or audience scene | `index.html` loads `src/main.jsx`. Search by component, especially `AuthGate`, `App`, `ControlPage`, `FieldSetup`, `FieldScreen`, and `AudienceScreen`. |
| A match rule or schedule operation | `src/event-state.mjs` owns event transitions. `src/schedule-state.mjs` handles schedule generation, ordering, breaks, and time-zone calculations. |
| A stale screen, failed save, or timer discrepancy | Trace `src/use-event.jsx` and `src/use-server-clock.jsx` through `server.mjs`, `database.mjs`, and `src/server-timing-state.mjs`. |
| An audience source, sponsor slide, or field cue | `src/audience-state.mjs`, `src/sponsor-state.mjs`, `src/sounds.mjs`, and the display components in `src/main.jsx`. |
| Settings, files, or uploads | `SetupPage` and `EventSetup` in `src/main.jsx`, plus `src/event-files.jsx`, `event-files.mjs`, `src/event-image-upload.mjs`, and `src/image-state.mjs`. |
| Accounts or external control | `auth.mjs`, `companion-api.mjs`, `src/companion-settings.jsx`, and `companion-module/src/main.js`. |
| Startup, shutdown, or distribution | `spark.mjs`, packaged entry point `bin/spark.mjs`, `spark-control.mjs`, and `scripts/package-smoke.mjs`. |

Use `README.md` for operator procedures, platform-specific CLI examples, backups, and the Companion API action table. Check the implementation and its tests before editing a workflow.

## Run and validate from source

Use Node.js 22.13 or newer with built-in `node:sqlite` available. The root package is ESM. React, React DOM, Vite, and the React plugin are build-time installations. The packaged event server uses Node built-ins and serves the compiled site. There is no separate database service.

| From the repository root | Purpose |
| --- | --- |
| `npm ci` | Install the resolved versions in `package-lock.json`. Include dev dependencies for building. |
| `npm run start` | Start the HTTP API, database, and timer service. Also serves the existing production build. |
| `npm run dev` | In a second terminal, start Vite with hot reload. `vite.config.js` proxies /api to 127.0.0.1:4173. |
| `npm test` | Run the Node test runner, including temporary SQLite, HTTP server, and CLI integration tests. |
| `node --test tests/event-state.test.mjs` | Run one suite during development. Substitute the relevant test file. |
| `npm run build` | Compile the UI into dist/. |
| `npm run event` | Build, start, and monitor the production event server. Use Ctrl+C in its console to stop it. |
| `npm run status` | Inspect the running service. The server also exposes GET /api/health. |
| `npm pack` | Build via prepack and create the distributable CLI archive. |
| `npm run test:package` | Pack and install into a temporary prefix, then exercise the installed CLI and served assets. Pass an existing archive after `--` to test that artifact. |

For routine development use the two-terminal workflow. The source command `npm run new event` also checks for a global npm update, reinstalls dependencies, builds, and creates a new database. Reserve it for exercising new-event setup.

The Bitfocus module is a separate npm package with its own lockfile. From `companion-module/`, run `npm ci`, `npm test`, and `npm run package`. Follow the README's Node 22.20+ within 22.x guidance for this workflow. Module tests drive a temporary Spark server. The package is imported into Companion 4.3 or later.

Neither package defines lint, format-check, or type-check scripts. The app uses JavaScript and JSX with runtime checks. A Vite build checks bundling. Use targeted tests and review the actual payloads and UI behavior for correctness.

## Runtime and data boundaries

- `server.mjs` is a single Node HTTP process serving dist/, JSON APIs, media, and Server-Sent Events (SSE). Vite is a development convenience. Keep event operation independent of venue internet.
- The server defaults to HOST=0.0.0.0 and PORT=4173. Overriding PORT for development also requires a matching Vite proxy target. Use the same port and data directory for CLI start/status/stop operations.
- Direct server startup defaults to data/spark.sqlite. SPARK_DB_PATH selects a specific file. Source-created new events live under data/events/ by default. The installed CLI keeps managed events under ~/.spark/events/ by default, with SPARK_DATA_DIR overriding the CLI data root.
- Use a temporary database and loopback host for development and manual validation involving writes. Confirm the database path printed at startup before exercising controls.
- SQLite holds one schema-3 JSON event with a revision. Fields, teams, matches, awards, and sponsors have SQL views for inspection. Event mutations go through `EventDatabase.write`.
- Volunteer accounts and sessions, and saved Companion credentials, live outside the public event snapshot. Keep secrets out of state, SSE frames, logs, fixtures, and export files.
- Uploaded media bytes live in sounds/, sponsors/, and audience-backgrounds/ beside the selected database. Portable database export includes event data. Copy media separately when moving events. Follow the stopped-server backup procedure for a filesystem copy because SQLite uses WAL.

## From a button press to every screen

1. A component calls the save function from `useEvent`, usually with a functional updater. Put coupled changes to field, match, and audience in one immutable transition. Returning the original object indicates a no-op to the caller.
2. The hook keeps a confirmed snapshot, a draft, and a serialized write queue. It prechecks `transitionError` and POSTs the full state, clientId, and baseRevision to /api/events. Ordinary edits can appear optimistically. Timer starts wait for confirmation. Use saveConfirmed when the next UI step depends on persistence.
3. The server checks the caller. The database validates state and revision, stamps browser timer transitions, checks event rules, and updates the one row inside BEGIN IMMEDIATE. The transaction rolls back on failure. A stale revision returns 409 and an invalid or missing revision returns 428.
4. Only after commit does the server broadcast the saved snapshot and acknowledge the write. GET /api/state and the GET /api/events SSE stream carry the same snapshot format. Field streams can include a field query parameter for presence.
5. Clients ignore old revisions. A competing write can invalidate pending drafts. Surface the latest confirmed state and a retry notice. Preserve the offline write guard and recovery on SSE open and periodic refresh. Avoid automatic replay of operator actions after reconnect.

The browser reads legacy local storage only to seed an empty database. SPARK_IMPORT_PATH can initialize an empty DB from an old server snapshot. Existing state wins. Field selection in session storage is a device preference.

File import is a different operation from startup recovery. The Scorekeeper-only /api/event-files/database and /api/event-files/config handlers require a quoted If-Match revision on upload and reject imports during an active match/countdown or break. Database import normalizes live state to a safe stopped presentation. Config import merges settings and field definitions while retaining the schedule. Preserve the accounts and credentials of the receiving server.

## Match lifecycle, clocks, and cues

- Trace load → Up Next → Ready → Start through the desk, the shared transition functions, and the server write. Protect a running or counting-down field from replacement, unload, or a second active field. Keep the selected audience field, staged match, and readiness flags consistent.
- Distinguish hard blockers from warnings. Acknowledging missing announcer approval or a disconnected field display does not authorize a second simultaneous match or a start without Ready. Preserve Test Match exceptions and the meaning of Stop (abort), Discard, and natural completion.
- Presence is transient. The server tracks connections per field in sets. Closing one of two screens must leave the field connected. Re-evaluate presence for readiness warnings. Keep it out of the persisted match record.
- The server timestamps new timers once and retains existing start times and deadlines on subsequent writes. Its 250 ms service loop advances countdowns and completes expired matches even with every browser closed. A late tick uses the original countdown deadline as the running start.
- `src/timing-state.mjs` derives displayed seconds. The clock hook samples /api/clock three times and uses the lowest round-trip estimate against performance.now(). It resamples periodically and when returning to the foreground. Preserve the unknown-clock display until a sample is available.
- Schedule-item and break deadlines use the event date and time zone. Exercise DST and overnight cases when editing deadline logic. Restore persisted timers on server restart. Rendering a zero or refreshing a tab must never write a completion.
- In `FieldSetup`, a user gesture enables Web Audio. In `FieldScreen`, observed transitions generate start, warning, stop, and error cues. Preserve field/run identity and monotonic observation so repeated snapshots or clock adjustments cannot retrigger a threshold.
- The end cue has a separate path. It is prepared ahead of a monotonic deadline, survives countdown → running, and is cancelled on an early stop or field/run change. Keep it out of transition-based playback. A late join must skip a missed deadline.
- Audio enablement is local to each field screen. Select one audible device per intended output. There is no cross-device cue election. Keep control previews and audience scene rendering free of match audio side effects.

## Operator controls and presentation

- `AuthGate` handles /login and public display access. The desk at / switches pages via React state. Scorekeepers control the event. Announcers see Announcer and Schedule and can submit scoped approval via /api/announcer-ready.
- /?screen=field opens field setup. Adding &field=<id> preselects a field. Preserve the Connect field gesture, audio/fullscreen choices, and field-presence registration. Signed-out field displays can view the event. Field mutation controls require a Scorekeeper.
- /?screen=audience renders the audience and broadcast output. Match control embeds the same AudienceScreen for its preview. Change the shared renderer and check both surfaces.
- Use `audienceDisplayMode` for scene priority. An active field wins, followed by schedule selection, awards-mode selection, then active break and the remaining source rules. Use `audienceSourceBlocker` for choices requiring a match, sponsor, or running item.
- Preserve the chroma background for keyed graphics. `useStage` fits a 960×540 stage, horizontally centered and bottom-aligned. The preview measures its container. Check lower thirds, opaque scenes, configurable backgrounds, field-color contrast, and outgoing animations at different aspect ratios.
- Operator pages use light panels, mint primary actions, text status labels, and monospace details. Reuse Button, Status, Icon, PageHeading, confirmation dialogs, and existing field cards. Preserve visible focus, disabled reasons, saving notices, and predictable control positions.
- Field screens prioritize a large clock and readable state banners. Keep empty fields, missing teams, absent images, unavailable clocks, and lost connectivity legible. Verify reduced-motion presentation when changing transitions.
- Settings include immediately saved controls and explicit confirmation flows. Keep save semantics visible and preserve resumable event setup across devices. Avoid closing or advancing a form before a required confirmed write succeeds.
- CSS is plain and global. Start with `src/styles.css`, `src/audience.css`, and `src/responsive.css`, then the feature stylesheet. Reuse existing custom properties, local font fallbacks, and contrast helpers. Check selectors against both preview and standalone output.

## Integration and change discipline

- Browser mutation controls and read-only context are UX gates. Enforce permissions in the HTTP handler as well. Handlers dispatched before the general Scorekeeper guard need their own authorization.
- Companion uses a versioned bearer-token API under /api/companion/v1. Its actions use shared event transitions, persist the revision, and broadcast the result. Preserve optional matchId guards, warning responses, and explicit acceptWarnings handling when modifying desk actions.
- The module polls status to populate action choices, variables, and feedback. Coordinate response-shape changes with the module, its smoke test, and README examples. Saved enable/rotate/disable settings take precedence over SPARK_COMPANION_TOKEN.
- Follow the local ESM style. Hooks use use-prefixed names, React components use PascalCase, and shared domain modules use the *-state.mjs convention. Keep shared rules importable in Node and the browser. Leave browser APIs in UI or browser-only modules.
- Validate incoming JSON, IDs, revisions, optional legacy fields, and uploaded media at their existing boundaries. Return actionable operator messages and meaningful HTTP status codes. Log unexpected server failures with context using the existing console pattern.
- Keep npm lockfiles associated with their own manifests. The CLI package file allowlist includes src/*-state.mjs. When introducing a server import, check the actual packed installation and update the package smoke assertions if needed.
- Investigate the failing path before changing it. Prefer existing transitions and components. Keep edits focused and preserve working controls, client contracts, and saved events. Explain any necessary change in behavior.
- Keep unrelated edits, formatting, upgrades, generated archives, live data, and new runtime dependencies out of a fix. Preserve other contributors' changes. Commit, push, deploy, or perform destructive operations only with explicit authorization.
- Use subagents when independent exploration, separately owned implementation, tests, regression analysis, or review meaningfully reduces work. Assign disjoint scopes. Use Luna Low/Medium for routine reads, Sol Medium for deeper architecture, and reserve Sol High or Astra Light for primary synthesis or complex decisions. The primary agent owns integration and verification.

## Choose validation by change

| Change | Evidence to collect |
| --- | --- |
| Match lifecycle or schedule | Run `tests/event-state.test.mjs` and `tests/schedule-state.test.mjs` via node --test. Exercise Ready, Un-Ready, countdown, abort/re-ready, expiry, and a second field attempting to start. |
| Timers or persistence | Run `tests/timing-state.test.mjs`, `tests/database.test.mjs`, and `tests/server.test.mjs`. Include a late tick, unchanged deadline after another edit, stale revision, and restart across a deadline. |
| Sync or operator controls | Use two desks and a signed-out display on a disposable event. Submit competing changes, disconnect and reconnect one client, switch fields, then refresh. Compare the confirmed revision, field/match pairing, audience selection, and available actions. |
| Display routing or styling | Run `tests/audience-state.test.mjs` and relevant sponsor tests. Visually compare the desk preview and public window during rapid source changes, live match priority, blank, and a missing-data state. Verify no operator chrome leaks onto the output. |
| Sound | Run `tests/sounds.test.mjs`. Listen on an enabled field screen with a second silent screen. Check countdown → start → warning → end, abort just before expiry, refresh mid-run, and a changed field. Confirm one expected cue and silence where cancelled. |
| Roles, imports, media, or Companion | Exercise server integration tests, relevant volunteer/sponsor suites, and both authorized and rejected writes. Run the separate module smoke test for a changed API action or status payload. |
| Production UI or distribution | Run npm run build and serve the result with npm run start against a temporary DB. Check /api/health and open the desk, field, and audience routes. For CLI/package changes run npm test and npm run test:package. Check release artifacts on macOS and Windows per README. |

Node tests exercise domain logic, HTTP integration, and simulated audio scheduling. Browser layout, audible output, hardware controls, and multi-device venue behavior require direct checks. Record which checks actually ran and what environment they covered.

Finish when the requested behavior works, relevant workflows remain intact, the diff is scoped, and affected operator or API documentation is current. Report assumptions, tradeoffs, failed checks, unverified scenarios, and remaining risks explicitly.
