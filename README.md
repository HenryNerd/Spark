# Spark 2

Spark is a React app with a shared SQLite database. Event settings, fields, teams, matches, awards, and display state are saved on the server in the event's database. Every screen loads the same event, and committed changes are broadcast live.

After you create the first Scorekeeper for a new event, Spark guides you through entering the event name, choosing its date and time zone, and adding fields. **Set up later** saves your step and entries to the event database. Choose **Resume event setup** in Match control or Settings to continue on any device signed in as a Scorekeeper.

Set the event date and time zone under **Settings → Event Settings** to anchor scheduled countdowns and breaks. If the date is blank, Spark uses the day in the event time zone when the countdown starts. Existing events use the server's time zone until you choose one. Match timers and countdowns use Spark's server clock across displays.

## Install the Spark CLI

For a host migration, device setup, and a test match rehearsal, follow the [new laptop setup guide](SETUP.md).

Install Node.js 22.13 or later. In macOS Terminal, Windows PowerShell, or Command Prompt, open the folder with the downloaded package and run:

```sh
npm install -g "./spark-event-ops-2.0.1.tgz"
spark --version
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

Select `up-next` before `ready`, including after replacing a match. For actions on a loaded match, include `{"matchId":"m1"}` to reject the action if a different match is now loaded. A Ready or Start blocked by a disconnected field display or missing announcer approval returns `409` with `warnings`. To explicitly acknowledge those warnings, use `{"acceptWarnings":true}`. This does not bypass the requirement to ready a match before starting it or the single-active-match rule.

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

In **Awards**, open **Setup Awards**, select the presets you want, and choose **Add selected awards** to append them to the ceremony list. Use **New award** for a custom award.

Click an arrow beside an award to move it one place, or hold either enabled arrow and drag up or down. Release to save the new ceremony order. Press Escape during a drag to cancel. The **Presenter** dropdown follows that order. Choose an award, then use **Show award name**, **Reveal recipient** or **Reveal team**, and **Hide lower third** to control the audience output. The lower third can be hidden as soon as the title is visible.

For a two-team award, choose the winning team and a different **Second-place team**. The Presenter dropdown lists that award twice, once for **Finalist** and once for **Winner**. Select the Finalist entry and click **Reveal Finalist**. When the announcer is ready, select the Winner entry and click **Reveal Winner**. Switching between those entries keeps the current graphic on air until you cue the next reveal. The audience sees a silver Finalist badge with a medal for second place and a gold Winner badge with a trophy for first place. Choose **Show award name** to show the selected badge beside the title while keeping the team hidden. The team appears below when revealed. Choosing **Show award name** or **Hide lower third** resets the reveal order.

## Displays

- Control desk: `/`
- Field setup: `/?screen=field`
- Direct field display: `/?screen=field&field=f1` (use an actual field ID from the event)
- Silent broadcast window: `/?screen=audience`
- Audience display with match sounds: `/?screen=audience&audio=1`

Open **Audience display** from the desk header or choose **Open audience window with sound** in Match control. In the new window, use **Test sound** to check the speaker output, then click **Enable match sounds**. Enable sounds again after reloading. The window follows the active field and uses the event's sound choices and volume. If an uploaded cue fails, check the file under **Settings → Sounds**. The other cues continue to play.

On sound-enabled displays, the warning is scheduled for 0:30 on the match clock. A display joining after 0:30 skips the warning and can still play the end buzzer.

For a feed without audio controls or match sounds, choose **Open silent broadcast window** in Match control. The desk preview is also silent. Enable sound on only one display per speaker system to avoid duplicate cues.

Use **Sponsors** in the sidebar to add, edit, remove, and reorder sponsors. Each sponsor needs an image and name; a tagline is optional. PNG, JPG, WebP, and GIF images up to 5 MB are supported. Choose **Sponsors** under Match control’s Audience display, or **Show sponsors** on the Sponsors page, to run the looping slideshow. The time per sponsor can be set on the Sponsors page. Active matches and breaks keep their display priority.

In **Settings → Audience background**, upload an image to replace the green circles on the pre-match and sponsor screens. Use **Restore default** to bring back the original background.

Use **Settings → Season logo** and **Awards logo** to upload PNG, JPG, WebP, GIF, or SVG images up to 5 MB. The Season logo appears on field displays in Awards mode and is the default logo for the audience awards display. Spark stores the images in `event-logos` beside the database. On upgrade, existing embedded logos move there after their files are written successfully.

Only one field can run or count down at a time. Active fields cannot have their match replaced or unloaded. End a running break before using Ready or Start. Stop a running match or countdown before switching fields to Awards. A start captures the match length for that run. Settings changes apply to subsequent runs. The audience display follows the active field. These rules are checked by the server before committing a change.

During a running break, click **Sponsors** under **Audience display** to play the sponsor reel. Click **Break** to show the timer again. The break clock keeps running throughout.

Scorekeepers can open **Match control → Quick Actions → Open Match Controller** in a separate landscape window. Tap a field to offer its next scheduled match, or tap a schedule card to choose a specific match. **Load** stages it Hidden. Double-tap a schedule card to load it Hidden on its assigned field when that field is empty. Scroll within the schedule to reach later matches. Use the main desk to unload a match before it finishes.

Only one field can be **Up Next**. The other can be **On Deck**. Select **Ready** and then **Start** to use the event countdown and match length (2:30 by default). Confirm **Abort Match** to reset the clock and return to Up Next. Matches started from the controller stay **Finished** until you tap **Clear**. The audience controls follow the same source rules as the desk. Open audience windows from the desk.

Loading a second match keeps the current audience scene and leaves the new match Hidden. Use the field card’s **Up Next** or **On Deck** button to stage it. **Up Next** selects the match and keeps the current audience source. Click **Pre-match** to show the matchup. Replacing a loaded match keeps the current audience scene. Use **Up Next** on the field card to stage the replacement before marking it Ready.

## Development

Run `npm run start` for the database/API server, then `npm run dev` in another terminal. Vite proxies `/api` to the event server on port 4173. Run `npm test` for the event-rule and SQLite persistence checks, and `npm run build` for a production build.

Run `npm pack` to build the downloadable CLI archive. Run `npm run test:package` on macOS and Windows to check a temporary global installation. You can pass an existing archive with `npm run test:package -- ./spark-event-ops-2.0.1.tgz`.

## Show Robot Round scores from FLL Nexus

Nexus score presentation is experimental and off by default for each event. As a Scorekeeper, open **Settings → Nexus results · Experimental → Enable Nexus score presentation**. The environment variable `SPARK_DISABLE_NEXUS=1` overrides the event setting. Set it before starting Spark to disable Nexus for that server.

Connect the public Nexus leaderboard URL for your event. Use **Open leaderboard** to verify the event, team numbers, and published scores before presenting. Spark reads the public data used by the leaderboard and depends on its availability and data format. The server checks every 10 seconds and slows down after errors. Live scores become stale after 30 seconds without a successful refresh or immediately on a fetch error. The last complete scores remain in the desk for reference. Refresh or import current scores before revealing.

For offline use, open **Paste scores offline** and paste tab-separated spreadsheet rows (TSV) with a **Team** column and columns such as **Round 1** and **Round 2**. Check that the table comes from the current event and leave unpublished cells empty. Importing replaces the local scores and stops live updates. Use **Disconnect** or **Clear pasted scores** to clear the source. The source, cached scores, and saved round assignments live in the event database. Portable exports omit them. Keep the leaderboard URL, a current TSV and a record of manual round assignments separately. A copied or restored database receives a new event generation, so its old Nexus cache and round assignments may be inaccessible. Reconnect or paste scores and confirm rounds again after recovery.

In **Match control → Results queue**, select a completed Robot Round. Spark suggests attempts from schedule order. Under **Confirm Nexus rounds**, manually choose the actual round for each team and click **Confirm both rounds**. Verify the teams and scores in the desk preview before choosing **Reveal scores**. An active match or break takes priority over scores. The audience and broadcast windows show the scoreboard, while field displays keep showing field status.

The amber **Event High Score** badge marks the first scheduled match to reach the highest published score across all teams and rounds. Both sides can share it. If Spark cannot place a tied attempt in the schedule, it withholds the badge.

If scores change while on air, verify the new values and choose **Reveal corrected scores**. Use **Hide results** or select another audience source to take the scoreboard off air. On restart, Spark clears the on-air result. Select and reveal the score again when you are ready to show it.

### Volunteer access

In Match Controller, hold the event name for one second to return to the Spark desk while staying signed in. Tap your avatar three times within one second to sign out of this browser session. The next Scorekeeper who signs in on that tab goes straight to Match Controller.

New volunteers sign in with their lowercase first name and last initial together, such as `alexm` for Alex M. If a code is in use or retired, Spark adds the first available number starting at 2, such as `alexm2`. Anyone who knows a volunteer’s name may be able to guess their code, so keep the event server on a trusted network. Existing codes continue to work after upgrading.

In **Volunteers**, Scorekeepers can add other Scorekeepers or Announcers. Copy the exact code shown after setup or after adding a volunteer and share it privately with that volunteer. Use **Replace code** to issue a fresh code and expire the previous code and active sign-ins. Editing a name keeps the current code until you replace it.

Volunteers sign in at `/login`. Hover or focus the account area in the sidebar to sign out. Sign-ins expire after seven days and survive ordinary server restarts. Announcers receive the schedule and match readiness information and can approve Up Next and Ready matches. Audience and field displays open without signing in. A public audience display receives an award's recipient only during that award's reveal. Field display controls that change the event require a Scorekeeper session.

Upgrading keeps existing volunteer accounts, roles, unexpired sign-ins, and codes saved as hashes. Codes stored as plain text by older versions are retired during upgrade. A signed-in Scorekeeper can use **Replace code** to issue a code in the current format. If no Scorekeeper can sign in, use the local terminal on the Spark computer to issue a replacement for an existing Scorekeeper.

```sh
spark recover access <event-id>
```

Use `--volunteer <id>` if recovery lists multiple Scorekeepers. With `SPARK_DB_PATH` set, omit the event ID to select that database. From a source checkout, run `npm run spark -- recover access` against the default database, or set `SPARK_DB_PATH` to select a different one. Keep the code printed in the terminal private. Recovery leaves the schedule and results in place and signs that account out on its previous devices.

## Spark Cloud

Spark Cloud is an optional, volunteer-only companion to the local event server. Each organization can host one instance for multiple events and switch between them on the cloud site. The cloud site serves volunteer browsers directly. The venue server connects out to sync, so it does not need a public address or an open inbound port.

### Host Spark Cloud

Use Node.js 22.13 or later and a persistent directory for the cloud SQLite database. This example is for a local trial. Supply a unique organizer password through your host's secret manager for a deployed instance. The bootstrap credentials create the organizer on the first start. Keep those credentials available because the first release has no password reset screen.

```sh
SPARK_CLOUD_ORGANIZER=organizer@example.org \
SPARK_CLOUD_PASSWORD='replace-with-a-unique-password' \
SPARK_CLOUD_DB_PATH=./data/spark-cloud.sqlite \
SPARK_CLOUD_HOST=127.0.0.1 \
SPARK_CLOUD_PORT=4183 \
npm run start:cloud
```

For a hosted instance, put Spark Cloud behind an HTTPS reverse proxy and keep the Node port private. Forward requests at the root of the chosen host. Set `SPARK_CLOUD_ORIGIN` to the public HTTPS origin, without a trailing slash. Use that same origin when the scorekeeper connects the venue server. Plain HTTP is accepted for loopback testing.

You can build a container from the repository root with `docker build -f cloud/Dockerfile -t spark-cloud .`. Mount a persistent volume at `/data` and provide `SPARK_CLOUD_ORIGIN` and the organizer credentials through the deployment environment. Put the container behind your HTTPS proxy. Back up the cloud and venue databases separately using the stopped-server procedure. Cloud sync copies selected event records and does not serve as a portable database backup.

### Prepare and hand off an event

1. Sign in to Spark Cloud as the organizer. Open the event switcher and choose **New event**, or select an existing draft. Add the event details, fields, teams, and schedule. Invite volunteers individually and share the signed-in event link.
2. Generate a setup code and give it to the scorekeeper privately. The setup code connects a venue server. Volunteer invites and the event link serve different purposes.
3. On the venue server, start a new, empty Spark event. Sign in as Scorekeeper. In **Event setup** or **Settings → Spark Cloud**, enter the cloud site's HTTPS address and the setup code, then select **Download event**.
4. Check the roster, fields, and schedule on the desk. In **Settings → Spark Cloud**, verify that sync reports **Synced**. Continue editing event data in local Spark after handoff. The cloud remains available for volunteer access management and check-ins.

Cloud sync publishes event details, fields, team numbers and names, and the schedule. Local accounts, sessions, credentials, media, unpublished results, and match controls stay on the venue server. Test matches stay out of the cloud schedule.

#### Import teams and the schedule from CSV

In an event draft, open **Teams → Import CSV** or **Schedule → Import CSV**. Choose a CSV file or paste the text. Each import accepts up to 512 KiB and saves only after all rows pass validation.

- Teams use two columns (`Team Number,Team Name`). Reusing an existing number updates its name. Team numbers keep leading zeros.
- Schedule rows use six columns (`Name,Type,Time,Field,Team A,Team B`). Add the fields and import the teams first. Include AM or PM in times, use an existing field name, and keep the team numbers as written in the roster. The import appends to the schedule.
- Headers are optional. Quote values that contain commas. Use `TBD` in either team column when its assignment is still open. For a `Non Break Item`, leave the field and both team columns blank.

#### TBD and Wildcard slots

Choose **TBD** for either team on a draft match, or use `TBD` in its CSV row. Install Spark 2.0.1 or later on the venue computer before downloading that schedule. Local Spark can stage the match, but the scorekeeper must assign both TBD slots before marking it Ready or starting it.

In local Spark, edit a match and select **Wildcard** beside either assigned team. The team stays visible and can play. That slot does not count toward the team's match total or Nexus scoring rounds. Its normal assignments elsewhere in the schedule still count. The cloud schedule shows the Wildcard label after sync.

### Volunteer roles and connection status

Organizers have full access to cloud features across all events, including queuing. Invite a scorekeeper to the selected event so they can give a lead queuer access. An account can join more than one event and can have a different role in each. Volunteers can switch between events they were invited to. Removing someone from one event leaves their other event access in place. Cloud sign-ins are separate from venue accounts. The cloud scorekeeper can manage volunteer access and the queue. Lead queuers can invite queue volunteers for the event. On the **Volunteers** page, set each volunteer's first name and assign them to a field or **All fields**. The field assignment limits which matches they can update.

#### Device sign-in

On a volunteer’s phone, open the event link, enter a first name and select a role, then choose **Request access**. Keep that browser open while an authorized volunteer approves the request in **Volunteers → Device sign-in requests**. Lead Queuers can approve requests for Queuer access. A lead assigned to a field can grant access only for that field.

The lead can also open **Volunteers → Device sign-in** and choose **Generate QR pass**. The volunteer scans it and enters their first name. Each pass is short-lived and works once. The pass grants the role and field shown when it was created, so share it with the intended volunteer. Device access belongs to the browser used to sign in. Organizers and other authorized volunteers can revoke that access in the volunteer list.

### Live queuing

Open **Queuing** on the local scorekeeper desk or in Spark Cloud. Filter by field and use **Show completed** to review matches already through the queue. Each field summary shows the current match, On Deck slot, and Queuing slot.

Call a match with **Queue**, move it **On deck**, then **Send to field** and **Complete**. Each field has one Queuing slot, one On Deck slot, and one On Field slot. Queue actions track where the teams are. Use **Match control** to load, Ready, start, and stop the match. The desk still shows field activity and active timers while you work in Queuing.

Queue volunteers can mark a team **Here**, or open **Queuer view** to see the next waiting team for their field. **On their way** and **Can’t find them** update the board for the lead queuer. An unassigned TBD slot has no arrival action.

If the venue loses internet, continue running the event in local Spark. Volunteers see the latest synced schedule on the cloud site, along with the last sync time. Cloud queue updates reach the desk after it reconnects if the match and team assignment still apply. Local queue actions require a cloud connection. If a lineup or team number changes, have the queue volunteer re-confirm the current assignment. Use radio or paper if the field crew needs arrival confirmation during an outage.

Every event uses its own link and setup code. Each local Spark event remains connected to its own cloud event regardless of which event someone opens in the browser. If you replace a local event database, Spark pauses that database’s previous cloud connection. Check the cloud and venue event records before reusing their data.

When updating an earlier single-event deployment, back up its cloud database before the first startup. Spark Cloud automatically carries the existing event, setup and sync connection, volunteer access, and check-ins into the new version.
