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
`not_started`, `completed`, or `unknown`; every successful request, including
read-only observation, uses `completed`.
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

Snapshots return `data.snapshot: {url,title,document,text,candidates,truncated}`;
each candidate has `{locator,description}`. Mutation succeeds before a later
observation fails: return `actionState: completed` plus
`data: {actionCompleted:true,observationError:{code,message}}`. No mutation is
repeated to repair observation. Native input brings the fixed page forward;
background native input is not assumed reliable.

Ordinary workers revoke on cancel or parent EOF. Every CDP send checks the
local revoked flag. The sole exception is bounded release of an already held
mouse button/key during shutdown; the result reports whether release was
confirmed. No runtime task-space file, arbitrary script, ref, URL-based target
recovery, session retry, or synthetic input fallback is used.
