# Fixed worker protocol

Requires independent Node.js 22+. Both entry points accept optional
`--identity <opaque-id>`. They print one ready message, await one run grant,
and print one result. All messages use UTF-8 JSON Lines; stdout contains no logs.

```json
{"v":1,"type":"ready","pid":123,"identity":"...","runtimeVersion":"1"}
{"v":1,"type":"run","requestId":"...","nonce":"...","payload":{}}
{"v":1,"type":"cancel","requestId":"...","nonce":"..."}
{"v":1,"type":"result","requestId":"...","nonce":"...","ok":true,"actionState":"completed","data":{},"cleanup":{"inputReleased":true}}
```

Failed results replace `data` with `error: {code, message}`. `actionState` is
`not_started`, `completed`, or `unknown`. Completed operations, including
read-only observations, use `completed`. A structured navigation readiness
timeout can use `ok:true` in the worker envelope with `actionState:unknown`
when dispatch occurred but commit is unconfirmed; the controller maps this to
a public tool failure while retaining its observation and navigation metadata.
The runner must also check process exit, protocol uniqueness, and output limits.

`bootstrap.mjs` payload:

```text
{ dataRoot, profileDir?, browserExecutable?, timeoutMs? }
```

The only permitted profile is `<dataRoot>/profile`. The result is the identity
also atomically stored in `browser.json`: `pid`, `generation`, `profileDir`,
`executable`, `startedAt` (ISO string), `wsUrl`, `browserId`, `version`.
`launch.lock` excludes parallel startup; `browser-starting.json` records an
incomplete launch. No existing live endpoint is adopted without matching
recorded identity and profile evidence. After grant, cancellation and parent
EOF do not interrupt bootstrap; its own timeout still applies.

Before a fresh launch, bootstrap can remove a stale `DevToolsActivePort` file
if the recorded browser has exited, the old endpoint no longer responds, and
the file still exactly matches that browser. The launch lock covers this check.

`worker.mjs` payload:

```text
{
  browser: {wsUrl, browserId, generation},
  scope?: {agentId, spaceId, pageId, targetId, browserGeneration, controlEpoch},
  operation: {...}, timeoutMs?, snapshotLimit?
}
```

Management operations are `targets` and `create` (`nonce` required). `targets`
is an internal inventory for the controller to filter by ownership; it is not
directly exposed to an Agent. Creation only opens `about:blank#paseo-init-<nonce>`.

Page operations require the complete scope: `snapshot`, `info`, `navigate`,
`click`, `fill`, `press`, `select`, `scroll`, `wait`, `close`. Parameter names
match the shared tool schemas. Element actions and element waits additionally
receive `expectedDocument: {frameId, loaderId}` from the controller's saved
snapshot. The controller has already checked the snapshot ID, ownership,
control epoch and observed locator candidate.

Navigation accepts `url` and optional `waitUntil: "domcontentloaded" | "load"`.
The default is `domcontentloaded`, including the navigation phase of
`ego_new_tab` when a URL is supplied. Explicit `load` remains strict. Lifecycle
notifications must belong to the fixed session and the navigation's top-frame
and loader IDs. A read-only fallback checks the same document before and after
reading `document.readyState`: `complete` satisfies either mode; `interactive`
only satisfies `domcontentloaded` when Navigation Timing also confirms a
positive `domContentLoadedEventStart`. This prevents pending deferred scripts
from being mistaken for a finished DOMContentLoaded phase. A different loader
or an already-ready old document cannot satisfy the requested navigation.
Same-document navigation additionally confirms the requested URL.

Navigation returns `navigation: {status:"ready"|"timed_out",waitUntil,committed,
timeoutMs}` with the snapshot or observation error. `timeoutMs` is the effective
navigation budget after reserving observation time within the whole operation
deadline. `committed:true` and `actionCompleted:true` require confirmation of the
navigation's document and retain `actionState:completed` even if readiness times
out. An unconfirmed dispatched navigation retains `actionState:unknown` and
`actionCompleted:false`. Failure before dispatch retains `not_started`.
The controller maps `timed_out` to `ok:false` and `NAVIGATION_TIMEOUT`, preserving
the page and any available snapshot. Neither navigation nor tab creation is
replayed to repair a wait; observe the existing page instead. Cancellation and
the whole-operation deadline retain their own error codes and known action state.

Snapshots return `data.snapshot: {url,title,document,text,candidates,truncated}`;
each candidate has `{locator,description,matchCount,unique}`. Optional snapshot
`scope` is `full_page` (default), `main`, `viewport`, or `region`; region requires
the controller-validated `locator` and `expectedDocument`. Filtering precedes
output budgets. Returned `scope` and `truncation: {text,candidates,omittedLines,
omittedCandidates}` describe the observation. Structured locators are also printed
beside their text nodes; only unique candidates authorize actions, with uniqueness
measured across the top document even for scoped observations.

Click accepts optional `waitFor` (the same element/URL shape as `wait.condition`)
and `waitTimeoutMs` (default 5000, bounded by the whole request deadline with time
reserved for observation). This read-only postcondition may name a new element
and follows the fixed page across navigation. The click target still requires
the controller-validated observed locator and document. After dispatch completes,
return `actionCompleted:true` and `wait:{status:"satisfied"|"timed_out",condition,
timeoutMs}` alongside the snapshot or observation error. The controller maps
`timed_out` to `ok:false`, `WAIT_TIMEOUT`, preserving `actionState:completed` and
the fresh snapshot. The click is never replayed to satisfy a wait. Cancellation
and whole-operation timeout preserve the completed action state when known.

Mutation succeeds before a later
observation fails: return `actionState: completed` plus
`data: {actionCompleted:true,observationError:{code,message}}`. No mutation is
repeated to repair observation. Native input brings the fixed page forward;
background native input is not assumed reliable.

Ordinary workers revoke on cancel or parent EOF. Every CDP send checks the
local revoked flag. The sole exception is bounded release of an already held
mouse button/key during shutdown; the result reports whether release was
confirmed. The runtime's operation limit remains 60 seconds. The controller's
outer process budget adds two seconds, and the runner allows that 62-second
ceiling so its own cancellation does not erase the intended reporting margin
at the maximum operation timeout. No runtime task-space file, arbitrary script, ref, URL-based target
recovery, session retry, or synthetic input fallback is used.
