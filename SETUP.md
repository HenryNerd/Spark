# Set up Spark on a new laptop

Use this guide on the laptop that will host Spark. The scorekeeper, announcer, field displays, and audience display connect to that laptop through a browser. Spark runs on the venue network without internet access once Node.js and Spark are installed.

## 1. Install Spark

Install Node.js LTS with the macOS or Windows installer. Spark requires Node.js 22.13 or newer. After installation, open a new terminal so it picks up Node and npm. [Download Node.js](https://nodejs.org/en/download)

Put `spark-event-ops-1.3.1(Nexus-Stable).tgz` in your Downloads folder. Get it from whoever maintains your Spark installation. If you prepare an installer from source, run `npm ci` and then `npm pack` on a development computer. Copy the resulting `.tgz` and use its actual filename in the install command. If you are upgrading an existing host, stop Spark and back up the whole event folder before installing. Keep `spark-event-ops-1.3.0(Nexus).tgz` available for rollback.

**macOS Terminal**

```sh
cd ~/Downloads
node --version
npm --version
npm install -g "./spark-event-ops-1.3.1(Nexus-Stable).tgz"
spark --help
```

**Windows PowerShell**

```powershell
Set-Location "$HOME\Downloads"
node --version
npm.cmd --version
npm.cmd install -g ".\spark-event-ops-1.3.1(Nexus-Stable).tgz"
spark.cmd --help
```

The remaining examples use `spark`. In PowerShell, use `spark.cmd` in its place.

## 2. Start a new event or move an existing one

### Start a new event

Run `spark new event` and keep the terminal open. On the host laptop, open the **Web UI** address shown in the terminal, usually `http://localhost:4173`.

Create the first Scorekeeper using your first name and last initial. Save the generated login code privately, then click **Continue to event**. Complete the setup wizard with the event name, date, time zone, and fields. Check the match length under **Settings → Event Settings**, add or import teams and matches, and create any additional volunteer accounts under **Volunteers**.

### Move an existing event

1. On the old laptop, run `spark list events` and note the event ID and database path. Finish any running match or break and stop the old Spark server before copying its files. Press **Ctrl+C** in the terminal running Spark, or run `spark stop event` from a second terminal configured with the same port and data directory.
2. Copy the whole folder containing that event’s `spark.sqlite` file. Keep the `sounds`, `sponsors`, `audience-backgrounds`, and `event-logos` folders next to the database if present. A full folder copy carries over existing volunteer accounts and saved Companion settings.
3. Place the copied folder under `~/.spark/events/` on macOS or `%USERPROFILE%\.spark\events\` in Windows File Explorer. Create the `events` directory if needed and keep the copied folder’s original name. Run `spark list events` on the new laptop to verify that Spark sees it.
4. Start the restored copy using the command for your platform below. Replace `EVENT_ID` with the ID from `spark list events`. Open the Web UI and confirm that your existing Scorekeeper code, fields, schedule, and uploaded media work before pointing devices at the new laptop.

**macOS Terminal**

```sh
SPARK_RESTORE_GENERATION=1 spark run event EVENT_ID
```

**Windows PowerShell**

```powershell
$env:SPARK_RESTORE_GENERATION = '1'
spark.cmd run event EVENT_ID
Remove-Item Env:SPARK_RESTORE_GENERATION
```

On Windows, clear the variable after stopping this first run. For ordinary starts on either platform, use `spark run event EVENT_ID`.

## 3. Connect the event devices

Put the host and display devices on the same venue network. On other devices, use the **Web UI (network)** address printed by Spark, such as `http://192.168.1.25:4173`. `localhost` is the address for the host laptop itself. Keep the host plugged in and awake during the event. If you use Bitfocus Companion, update its Spark URL to the new host address.

| Device | What to open |
| --- | --- |
| Scorekeeper or announcer | Open the base address and sign in with that volunteer’s code. |
| Field display | Add `/?screen=field` to the base address, select the field, and click **Connect field**. Select **Enable sounds** before connecting if this device supplies audio. |
| Audience screen with match audio | Open **Audience display** from the desk, or add `/?screen=audience&audio=1` to the base address on the other computer. Use **Test sound** to check the speakers and click **Enable match sounds**. Enable audio again after reloading. |
| Silent audience or broadcast graphics | In Match control, choose **Open silent broadcast window**, or add `/?screen=audience` to the base address. |

Use one audible display per shared speaker system to avoid playing each cue twice.

## 4. Run a rehearsal

Test from a second device on the venue network before using Spark for live matches. From **Match control → Quick Actions → Custom Match**, choose **Test Match**, pick an empty field, and click **Load Match**. On the field card, select **Up Next**, choose **Ready**, and click **Start match**. Check that both displays follow the clock and that the intended speakers play the cues. Let one run finish, then stop a second run before expiry to check the abort cue. Test matches stay off the published schedule.

When you’re done, press **Ctrl+C** in the Spark terminal. For event day, reopen the saved event with `spark run event EVENT_ID`. Use `spark status` to check that the service is running.

## If something doesn’t open

| Symptom | What to check |
| --- | --- |
| `spark` is missing | Run `npm prefix -g` on macOS or `npm.cmd prefix -g` in PowerShell. The executable lives in the `bin` folder under that prefix on macOS, or directly in the prefix on Windows. Make sure that folder is on your PATH, then reopen the terminal. |
| macOS reports a permission error during npm install | From Downloads, run `npm install -g --prefix "$HOME/.local" "./spark-event-ops-1.3.1(Nexus-Stable).tgz"`, then run `export PATH="$HOME/.local/bin:$PATH"` in terminals where you use Spark. |
| The host opens Spark but other devices can’t | Check the current Network address and confirm both devices are on the same LAN. If the host firewall blocks Node, allow incoming connections on the trusted venue network. Ask venue IT whether the Wi-Fi isolates devices if they still can’t reach it. |
| Port 4173 is already in use | Use the running event if it’s the correct one. To open a different event on port 8080, run `PORT=8080 spark run event EVENT_ID` on macOS. In PowerShell, run `$env:PORT = '8080'` and then `spark.cmd run event EVENT_ID`. Use the same port for `status`, `stop event`, and all browser URLs. |

See the [Spark README](README.md) for account recovery, event backups, and Bitfocus Companion setup.
