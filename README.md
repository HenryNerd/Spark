# Spark event operations

Spark is a React app with a shared SQLite database. Event settings, fields, teams, matches, awards, and display state are saved on the server in the event's database. Every screen loads the same event, and committed changes are broadcast live.

After you create the first Scorekeeper for a new event, Spark guides you through entering the event name, choosing its date and time zone, and adding fields. **Set up later** saves your step and entries to the event database. Choose **Resume event setup** in Match control or Settings to continue on any device signed in as a Scorekeeper.

Set the event date and time zone under **Settings → Event Settings** to anchor scheduled countdowns and breaks. If the date is blank, Spark uses the day in the event time zone when the countdown starts. Existing events use the server's time zone until you choose one. Match timers and countdowns use Spark's server clock across displays.

## Install the Spark CLI

Install Node.js 22.13 or later. In macOS Terminal, Windows PowerShell, or Command Prompt, open the folder with the downloaded package and run:

```sh
npm install -g ./spark-event-ops-1.1.0.tgz
spark --help
```

In PowerShell, use `npm.cmd` and `spark.cmd` if script execution is blocked. If the command is missing, make sure npm's global executable folder is on your PATH. Run `npm prefix -g` to find the prefix. On macOS, the executable folder is `bin` inside that prefix. On Windows, it is the prefix itself.

| Command | What it does |
| --- | --- |
| `spark new event` | Create a blank event and open its live status dashboard in the terminal. Open the Web UI address shown there to create the first Scorekeeper. |
| `spark list events` | List event IDs and database paths. |
| `spark run event [event-id]` | Reopen a saved event. You can omit the ID when there is only one saved event. |
| `spark status` | Check the server and its services. |
| `spark stop event` | Stop the server from a second terminal. You can also press Ctrl+C in the dashboard terminal. |
| `spark delete event <event-id> [--yes]` | Permanently delete a saved event and its uploaded media. |

If the port already serves a different event, `spark run event` reports the mismatch. Leave that event running and use a different port to open the requested event separately.

The default port is `4173`. To use another port, set `PORT` for both the start and stop commands. In macOS Terminal, use `PORT=8080 spark new event`. In PowerShell, run `$env:PORT = '8080'` before running Spark. In Command Prompt, run `set "PORT=8080"` before running Spark.

The CLI stores each event's database and uploaded media in its own directory under `.spark/events` in your home directory, such as `/Users/you/.spark/events` or `C:\Users\you\.spark\events`. Set `SPARK_DATA_DIR` in both terminals if you want to use another data directory. To open an existing database directly, set `SPARK_DB_PATH` to its path and run `spark run event`.

To delete an event, find its ID with `spark list events`, stop its server if it is running, then run `spark delete event <event-id>` and confirm. For scripts, pass `--yes` to confirm without a prompt. Deletion uses the saved ID under `SPARK_DATA_DIR` and removes the event's database, sponsor images, and sounds.

## Create a new event from the source checkout

With Node.js 22.13 or later installed, run this from the Spark folder:

```sh
npm run new event
```

Spark checks for a compatible npm update and installs it into your npm global prefix if needed. If the update fails, Spark uses the existing npm. It then installs the dependencies from the lockfile, builds the website, and starts a blank event. Each new event gets its own folder under `data/events/` for its SQLite database and any uploaded sponsor images and sounds. Open the Web UI address printed in the terminal to set up the first Scorekeeper.

Press Ctrl+C to stop Spark. To reopen the same event, use the `SPARK_DB_PATH=… npm run event` command printed during setup. If another service is using port 4173, stop it or choose another port with `PORT=8080 npm run new event`.

If Node reports that `node:sqlite` is missing, run `node -v` in the same terminal. With nvm, you can switch to a supported version with `nvm install 24` before retrying. If you already have a supported version, check whether `NODE_OPTIONS` includes `--no-experimental-sqlite`.

## Run for an event

1. Use Node.js 22.13 or later and install dependencies once with `npm install`.
2. Start the event with `npm run event` (or `node spark.mjs start` / `./spark.mjs start`).
3. Leave the terminal running. The Spark console shows a star banner, live service statuses (green for ready/running, red for problems), and local/network Web UI URLs. Open the network address on the control desk, field devices, and audience display. Press Ctrl+C to stop the server.

The console builds the production website before starting. The website, API, SQLite database, live updates, field display detection, and match timers all run in the event server; Vite is optional and does not need to run for an event.

```sh
npm run event                 # Build, start, and monitor the event server
npm run status                # Show statuses without starting services
npm run spark -- start --no-build  # Start with the existing production build
npm run spark -- --help        # Show commands and configuration
```

The console will report an already-running Spark server rather than launch a duplicate. It only stops the server it started; checking status does not affect running services. A failed build prevents startup and prints the error. `PORT=8080 npm run event` starts on a different port.

The app uses port `4173`. After building, use `PORT=8080 npm run start` for another port. Set `SPARK_DB_PATH=/absolute/path/event.sqlite` to choose a different database file. SQLite is included with Node; no separate database server or account is needed.

## Bitfocus Companion module

1. In Spark, sign in as a Scorekeeper and open **Settings → Bitfocus Companion**. Select **Enable**, then copy the Spark URL and API token. If Companion runs on another computer, save a Spark URL that computer can reach.
2. In Companion 4.3 or later, open **Modules**, choose **Import module package**, and select `companion-module/spark-eventops-0.1.0.tgz`.
3. Open **Connections**, add **Spark Event Operations**, and paste the Spark URL and token.

Use **Rotate token** to replace the credential immediately, then paste the new token into each Companion connection. **Disable** revokes access. These settings are saved with the event and apply while Spark is running. Anyone with the token can operate live matches, so keep it private.

The module provides match controls, audience source buttons, field and timer variables, and feedback for field status and display connectivity. Field buttons and match choices appear after Companion connects to an event with fields and matches.

For local development, run `npm ci`, `npm test`, and `npm run package` from the `companion-module` folder with Node.js 22.20 or later in the 22.x series. This builds a private package for Companion's manual import.

## Bitfocus Companion API

The API is off by default. Use the token from Spark Settings for the plugin or for other API clients. Existing deployments can continue to set `SPARK_COMPANION_TOKEN` when starting Spark. After you rotate or disable the token in Settings, the event’s saved choice takes precedence. Prefer loopback when both apps run on the same machine, or HTTPS across devices.

In [Generic: HTTP Requests](https://bitfocus.io/connections/generic-http), set the Base URL to `http://127.0.0.1:4173` if Companion runs on the Spark computer. Otherwise use Spark's network address. Set the action's Header to `{"Authorization":"Bearer paste-token-here"}`. For POST actions select `application/json` as the Content Type.

| Method | URI | Body / result |
| --- | --- | --- |
| GET | `/api/companion/v1/status` | Event, audience source, and all field statuses |
| GET | `/api/companion/v1/fields/f1` | One field: status, loaded match, display connection, and remaining seconds |
| GET | `/api/companion/v1/matches` | Match IDs, names, and statuses |
| POST | `/api/companion/v1/audience` | `{"mode":"schedule"}`; also `blank`, `live`, `prematch`, `sponsors`, `awards`, or `break` |
| POST | `/api/companion/v1/fields/f1/load` | `{"matchId":"m1"}` |
| POST | `/api/companion/v1/fields/f1/up-next` | `{}`; also `on-deck` or `hide` |
| POST | `/api/companion/v1/fields/f1/ready` | `{}`; also `unready`, `start`, or `stop` |

Replace `f1` and `m1` with the IDs from Spark. Companion can save a GET response to a JSON custom variable for use in button text or triggers. Successful POSTs return the updated event/field status; errors return an `error` message. The audience selector follows the same rules as the control desk. `awards` selects the audience source only, and `stop` aborts a match or countdown rather than marking it completed.

For actions on a loaded match, include `{"matchId":"m1"}` to reject the action if a different match is now loaded. A Ready or Start blocked by a disconnected field display or missing announcer approval returns `409` with `warnings`. To explicitly acknowledge those warnings, use `{"acceptWarnings":true}`. This does not bypass the requirement to ready a match before starting it or the single-active-match rule.

## Storage and migration

The database survives browser refreshes, closed browsers, and server restarts. A complete event is stored as one atomic record with a revision number and a database generation. SQL views named `fields`, `teams`, `matches`, and `awards` expose individual records. The generation and revision prevent stale screens from overwriting a replacement event or newer changes.

An empty database can import an old server snapshot on startup with `SPARK_IMPORT_PATH=/absolute/path/snapshot.json npm run start`. This only runs if the database has no event yet. The snapshot must contain the old `/api/state` response. If no event has been imported, the first browser can migrate its previous local event once; an existing database always takes precedence. Legacy browser data is left untouched as a backup.

Edits require a connection to the event server. The UI shows “Saving…” until SQLite commits the write. If a response goes missing, Spark pauses the write queue, checks whether the server committed the action, and shows the confirmed state. Review any queued actions listed in the notice before submitting them again. “Polling event updates” means the server is reachable and the browser is checking for changes while the live stream recovers.

To back up the event, stop the server with Ctrl+C and copy the event SQLite database and the `sponsors`, `audience-backgrounds`, `event-logos`, and `sounds` folders beside it. To restore, stop the server and put the backup database and media folders back at their original paths. While the server runs, keep the `.sqlite-wal` and `.sqlite-shm` files alongside the database. A copy of only the main file from a running server can be incomplete.

Start Spark with `SPARK_RESTORE_GENERATION=1` once after a filesystem restore, then clear the variable for ordinary starts. This forces connected desks to reload the restored event even when a file copy overwrites the existing database in place. On macOS, use `SPARK_RESTORE_GENERATION=1 spark run event <event-id>`. In PowerShell, set `$env:SPARK_RESTORE_GENERATION = '1'`, run `spark run event <event-id>`, then clear it with `Remove-Item Env:SPARK_RESTORE_GENERATION`. Source users can set the same variable when running `npm run start`. Uploading a database in Settings renews its generation automatically.

Scorekeepers can also use **Settings → Event files**. Download the event database to save the event data in a standalone SQLite file, or download the JSON event config to reuse event settings, field setup, and sound choices. Uploading a database replaces the current event data. Uploading a config updates settings and adds or updates fields while keeping the schedule and results. Account access and Companion credentials stay on the server. Copy the event folder's uploaded media when moving an event to another machine.

## Schedule and ceremony

In **Schedule → Generate rounds**, set the first match time and gap between matches. Spark keeps the existing bookings and breaks, schedules one pairing at a time, and rotates fields after each match. Each start is at least one full match duration after the previous start, rounded up to a whole minute. Generated matches must fit on the event day.

Use **Schedule → Import CSV** to paste six columns in order (name, type, time, field name, team A, team B). Quote values with commas or line breaks and double any quote inside a quoted value. Use team numbers exactly as listed in the roster, including leading zeros. Spark reports the row with a problem and saves the import once every row passes validation. Editing a team number in **Teams** updates its match and award assignments in the same save.

Use **Schedule → Test matches** to find and edit an existing test match. Test matches can leave the time and either team blank and stay out of the published schedule.

A break's scheduled start and end determine whether it runs past midnight. If its scheduled end has passed when you choose **Start Break**, enter a new end time. To extend a running break, edit its end time in **Schedule**. Spark updates the deadline, completes the break when time runs out, and clears its field assignments even if the server restarts during the break.

In the **Awards** presenter, choose an award, then use **Show award name**, **Reveal recipient** or **Reveal team**, and **Hide lower third** to control the audience output. The lower third can be hidden as soon as the title is visible.

## Displays

- Control desk: `/`
- Field setup: `/?screen=field`
- Direct field display: `/?screen=field&field=f1` (use an actual field ID from the event)
- Audience display: `/?screen=audience`

Use **Sponsors** in the sidebar to add, edit, remove, and reorder sponsors. Each sponsor needs an image and name; a tagline is optional. PNG, JPG, WebP, and GIF images up to 5 MB are supported. Choose **Sponsors** under Match control’s Audience display, or **Show sponsors** on the Sponsors page, to run the looping slideshow. The time per sponsor can be set on the Sponsors page. Active matches and breaks keep their display priority.

In **Settings → Audience background**, upload an image to replace the green circles on the pre-match and sponsor screens. Use **Restore default** to bring back the original background.

Use **Settings → Season logo** and **Awards logo** to upload PNG, JPG, WebP, GIF, or SVG images up to 5 MB. The Season logo appears on field displays in Awards mode and is the default logo for the audience awards display. Spark stores the images in `event-logos` beside the database. On upgrade, existing embedded logos move there after their files are written successfully.

Only one field can run or count down at a time. Active fields cannot have their match replaced or unloaded. End a running break before using Ready or Start. Stop a running match or countdown before switching fields to Awards. A start captures the match length for that run. Settings changes apply to subsequent runs. The audience display follows the active field. These rules are checked by the server before committing a change.

## Development

Run `npm run start` for the database/API server, then `npm run dev` in another terminal. Vite proxies `/api` to the event server on port 4173. Run `npm test` for the event-rule and SQLite persistence checks, and `npm run build` for a production build.

Run `npm pack` to build the downloadable CLI archive. Run `npm run test:package` on macOS and Windows to check a temporary global installation. You can pass an existing archive with `npm run test:package -- ./spark-event-ops-1.1.0.tgz`.

### Volunteer access

On first use, enter the first Scorekeeper's first name and last initial and save the generated login code privately. In **Volunteers**, Scorekeepers can add other Scorekeepers or Announcers. Spark displays each new random code once so you can share it privately with that volunteer. Use **Replace code** if a code is lost or shared accidentally. The old code and existing sign-ins expire immediately.

Volunteers sign in at `/login`. Hover or focus the account area in the sidebar to sign out. Sign-ins expire after seven days and survive ordinary server restarts. Announcers receive the schedule and match readiness information and can approve Up Next and Ready matches. Audience and field displays open without signing in. A public audience display receives an award's recipient only during that award's reveal. Field display controls that change the event require a Scorekeeper session.

Upgrading keeps existing volunteer accounts, roles, and unexpired sign-ins. Previous name-based codes stop working. A signed-in Scorekeeper can use **Replace code** to issue new ones. If no Scorekeeper can sign in, use the local terminal on the Spark computer to issue a replacement for an existing Scorekeeper.

```sh
spark recover access <event-id>
```

Use `--volunteer <id>` if recovery lists multiple Scorekeepers. With `SPARK_DB_PATH` set, omit the event ID to select that database. From a source checkout, run `npm run spark -- recover access` against the default database, or set `SPARK_DB_PATH` to select a different one. Keep the code printed in the terminal private. Recovery leaves the schedule and results in place and signs that account out on its previous devices.
