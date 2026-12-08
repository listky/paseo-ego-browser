# Paseo ego browser

<img src="docs/images/ego-browser-icon.png" width="96" height="96" alt="Ego browser icon">

English · [简体中文](README.zh-CN.md)

Ego browser gives Paseo agents tools to use Chrome or Edge on the daemon host.
The plugin embeds a JavaScript runtime based on ego-lite's MIT-licensed code.

Each Paseo agent manages its own tabs. Browser operations run one at a time in
a dedicated profile. Reloading the plugin preserves the browser and sign-in
state. Primary agents, subagents created by Paseo, and background agents use
the same tools.

## Installation

- Use Paseo **0.19.2 or later** on both the daemon and the client.
- Install standalone **Node.js 22 or later** and **Chrome or Edge** on the
  daemon host. The plugin includes its runtime and requires no separate ego-lite
  application or DSH.
- The initial desktop target is Windows. Browser path discovery is implemented
  for macOS and Linux and still needs testing on those platforms.
- Enable plugins and agent tools in Paseo. The plugin runs as trusted code
  with access to host files and processes.

Install the published release from GitHub:

```sh
paseo plugin install github:listky/paseo-ego-browser --ref v0.1.2
```

To install from a source checkout, run:

```sh
npm ci --ignore-scripts
npm run check
paseo plugin install /absolute/path/to/paseo-ego-browser
paseo plugin ls
```

The runtime is embedded in the server bundle. The package requires no
`postinstall` script or browser download and can run from a different working
directory.

The plugin built from source follows Paseo's language. In **Settings → Language**,
choose English or Simplified Chinese.

## Usage

Ask an agent to open a site and complete a task. It can call `ego_status` to
check dependencies and `ego_navigate` to open a page.

Use the plugin settings to check dependencies. The agent panel shows the
browser state and controls for manual interaction:

1. Select **Pause browser operations** and wait for confirmation.
2. Complete sign-in, human verification, or other manual work in the dedicated
   browser window on the **daemon host**.
3. Select the page you used and resume automation. You can also tell the agent
   which page to resume.

Pause automation before interacting with the Chrome window. The published
browser panel offers pause and resume from remote or mobile clients. Manual
mouse and keyboard input goes through the host's browser window.

### Tools

| Tool                                         | Purpose                                                                                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `ego_status`                                 | Check dependencies, browser health, and the current agent session without starting a browser |
| `ego_navigate`                               | Open an HTTP(S) page and return a snapshot                                                   |
| `ego_snapshot` / `ego_page_info`             | Read page content and metadata                                                               |
| `ego_click` / `ego_fill` / `ego_press`       | Click, fill an input, or press a key                                                         |
| `ego_select` / `ego_scroll`                  | Select an option or scroll                                                                   |
| `ego_wait`                                   | Wait for a URL or element condition                                                          |
| `ego_tabs` / `ego_new_tab` / `ego_close_tab` | Manage the current agent's tabs                                                              |
| `ego_handoff` / `ego_resume`                 | Pause for manual input or resume on a selected page                                          |

Element actions require the current `pageId` and `snapshotId`, plus a locator
copied from the snapshot. The runtime validates unique CSS, role and name,
exact text, label, and test ID locators. Obtain a fresh snapshot after
navigation, an action that changes the page, or resume.

`actionState` is `not_started`, `completed`, or `unknown`. A website may have
received an action before cancellation. Read the page before retrying an
action with unknown status. If an action succeeds and its snapshot fails, the
result includes a separate observation error.

`ego_navigate` and `ego_new_tab` with a URL default to
`waitUntil: "domcontentloaded"`. The browser can return once the document has
been parsed and deferred scripts have run. Use `waitUntil: "load"` when you
need all page resources to finish loading. Readiness checks track the top-level
document for that navigation.

Navigation returns `data.navigation` with `status` (`ready` or `timed_out`),
`waitUntil`, `committed`, and the readiness budget in `timeoutMs`. A readiness
timeout returns `NAVIGATION_TIMEOUT` with an available snapshot. A confirmed
navigation retains `committed: true` and `actionState: "completed"`. If the
command was dispatched and commit is unconfirmed, it returns `committed: false`
and `actionState: "unknown"`. Inspect the snapshot or call `ego_snapshot`
before taking further action.

Add `waitFor` to `ego_click` to wait for the resulting content before reading
the snapshot:

```json
{
  "pageId": "returned-page-id",
  "snapshotId": "returned-snapshot-id",
  "locator": { "kind": "role", "role": "link", "name": "Repositories 34" },
  "waitFor": {
    "kind": "element",
    "locator": {
      "kind": "role",
      "role": "searchbox",
      "name": "Find a repository…"
    },
    "state": "visible"
  },
  "waitTimeoutMs": 5000
}
```

Use the role and name observed on the actual page. Element conditions support
`attached`, `detached`, `visible`, and `hidden`. For a URL condition, pass
`{ "kind": "url", "value": "?tab=repositories", "match": "contains" }`.
An element condition can confirm the resulting content is ready after the URL
changes. Take a new snapshot before acting on the wait target.

The default `waitTimeoutMs` is 5,000 ms and shares the call's overall
`timeoutMs` budget with the action and snapshot. A satisfied wait returns
`data.wait.status: "satisfied"`. An expired wait returns `WAIT_TIMEOUT`,
`actionState: "completed"`, `data.wait.status: "timed_out"`, and any available
snapshot. The click has already run, so inspect the page before acting again.
Omit `waitFor` for an immediate post-click observation.

`ego_snapshot` filters by scope before applying output limits:

| Scope                 | Contents                                                                                |
| --------------------- | --------------------------------------------------------------------------------------- |
| `full_page` (default) | Entire page                                                                             |
| `main`                | The unique main content region                                                          |
| `viewport`            | The current visible viewport                                                            |
| `region`              | A previously observed region, identified by its current `snapshotId` and full `locator` |

Actionable nodes include a structured `locator`, `matchCount`, and `unique`
flag. Unique locators are also available in `candidates`. Uniqueness is
checked against the entire top-level document. `truncated` and `truncation`
report text and candidate omissions. Use a narrower scope to read omitted
content.

## Settings and storage

| Setting                   | Default           | Purpose                                              |
| ------------------------- | ----------------- | ---------------------------------------------------- |
| `runtimeKey`              | `default`         | Profile name, owned by one plugin instance at a time |
| `nodeExecutable`          | Auto-detect       | Absolute path to standalone Node.js                  |
| `browserExecutable`       | Chrome, then Edge | Absolute path to the browser executable              |
| `includeBackgroundAgents` | `true`            | Enable tools for background agents                   |
| `defaultTimeoutMs`        | `30000`           | Operation timeout, up to 60 seconds                  |
| `maxSnapshotChars`        | `24000`           | Maximum snapshot text length                         |

Reload the plugin after changing the runtime name or executable paths. Close
the dedicated browser before changing its executable, and change profiles
between tasks.

On Windows, the plugin stores data in
`%LOCALAPPDATA%/paseo-ego-browser/<runtimeKey>/`. It contains the browser profile
(`profile/`), tab ownership (`state.json`), browser identity (`browser.json`),
and extracted runtime (`runtime/<hash>/`). Removing the plugin leaves the
profile on disk.

Agents using the same runtime share cookies and sign-ins. The plugin uses a
separate browser profile and does not import everyday browser cookies. Page
content returned by tools enters the selected agent's context and may be sent
to its model provider. Plugin logs omit form values and full page contents.

After the last managed tab is closed, explicitly create a new tab to continue.
Restarting the browser invalidates the old pages and snapshots. Manually
opened tabs remain unmanaged. If tab creation has an unknown outcome, the
runtime checks for the original tab's unique marker before creating another.

## Development and verification

```sh
npm ci --ignore-scripts
npm run build:runtime
npm run check
npm run test:integration
npm run test:package
npm pack --ignore-scripts
```

`npm run check` covers TypeScript, formatting, unit tests, worker protocol
tests, and embedded assets. The integration suite launches a real browser
using a disposable profile. The package test installs, runs, and reloads the
archive in an isolated Paseo daemon.

Run `npm run build:runtime` after modifying `runtime/` and commit
`server/generated/runtime-assets.ts`. The embedded runtime uses Node.js
built-ins. See [third-party notices](THIRD_PARTY_NOTICES.md) and
[runtime patches](runtime/PATCHES.md).

- `server/controller.ts` manages page ownership, snapshot validity, and manual handoff.
- `server/browser-owner.ts` and `server/worker-runner.ts` manage the browser and worker processes.
- `runtime/` contains the worker protocol, CDP operations, snapshot extraction, and locator validation.
- `shared/` and `server/tools.ts` define settings, RPC, and agent tools.
- `client/` contains the React Native diagnostics and controls.

## Current limits

Agent tools are limited to fixed browser operations in the top-level
document. The plugin does not expose arbitrary JavaScript, raw CDP,
coordinate actions, screenshot input for models, iframe interaction, file
transfer, a headless toggle, or a remote browser bridge. Handle native
browser dialogs manually after pausing automation.

Provider-internal subtasks share their parent's browser space when they have
no independent Paseo agent ID. Check `daemon.tools.enabled` and the provider's
`paseoTools` policy to enable the plugin's tools.
`daemon.tools.groups.browser` controls Paseo's built-in browser tools.

See [validation results](docs/VALIDATION.md) for the tested environments and
provider coverage.

## License

Original code is MIT-licensed. The ego-lite snapshot code retains its MIT
notice, and adapted Paseo scaffolding retains its Apache-2.0 terms and
attribution. See [NOTICE](NOTICE), [third-party notices](THIRD_PARTY_NOTICES.md),
and the [license audit](docs/LICENSE_AUDIT.md).
