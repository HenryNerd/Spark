# Spark Event Operations

Connect Bitfocus Companion to the Spark event server to control matches and the audience display.

1. Generate a random Companion API token of at least 32 characters. For example, run `openssl rand -hex 32`.
2. Set `SPARK_COMPANION_TOKEN` to that value in the terminal where you start Spark. For an event made with the Spark CLI, then run `spark run event` with the saved event ID if needed.
3. Add a **Spark Event Operations** connection. Enter the Spark URL and the same token. Use `http://127.0.0.1:4173` when both apps run on the same computer. For another computer, enter the address that Spark shows for its web UI.

Keep the token private. It grants access to event controls. Use HTTPS if the connection crosses an untrusted network.

## Actions and feedback

- **Load Match** selects one of the event's matches and a destination field.
- **Up Next**, **On Deck**, **Hide Match**, **Ready**, **Unready**, **Start Match**, and **Stop Match** operate on the loaded match for the selected field.
- **Set Audience Source** switches the audience display using Spark's source rules.
- **Ready** and **Start Match** respect warnings from Spark. The **Accept Spark match warnings** checkbox is off by default. If an action is blocked, open the Companion log to read Spark's reason.
- Match controls and audience source presets are available in the **Presets** tab. Companion feedback can highlight buttons when a field changes status, its display connects, or the audience source changes.
- Connection variables include the event name, audience source, and each field's status, match, display connection, and seconds remaining. Use Companion's variable picker to add them to button text.
