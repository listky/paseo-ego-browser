# Runtime provenance and local changes

The sole vendored implementation is `ego/snapshot.mjs`, from
`omdsh-dev/dsh-ego-browser`, version 0.15.3, commit
`7802c586cb1067c1b721e01c2cdbe6b082900216`, path
`runtime/ego-linux/src/snapshot.mjs`.

The earlier source is CitroLabs/ego-lite PR #234, head
`3c55b851b8e167a1d7c107a8b16e54ac5c85d19f` in `opencue/agenticbrowser`, path
`package/ego-linux/src/snapshot.mjs`, contributed by NagyVikt. That PR was open
and unmerged on 2026-12-07. Its root license and package declaration both say MIT.
The community initially copied that file unchanged. Its only later change before
the selected revision is password-value masking by toma hane in commit
`9bc628d9e39e16b4d26bbcab5edb5ae70f5c01c1`; that revision also expressly retains
MIT for `runtime/ego-linux/*`.

The upstream `THIRD_PARTY_NOTICES.md` identifies `runtime/ego-linux/*` as the
MIT-licensed CitroLabs ego-lite CDP host (including PR #234). The MIT notice
is included in this directory. No GPL plugin source, FFmpeg, generic CLI,
task-space service, or browser executable is included.

Local changes:

- Add a file-level MIT/source header and retain the original CitroLabs copyright
  line as well as the community attribution in the runtime license.
- Replace the imported session resolver with a fixed-target implementation.
- Return top-document backend IDs internally to ensure AX candidates belong
  to the same document. These IDs are never exposed as action references.
- Disable stable-locator marks in rendered snapshots and remove raw refs in
  the public snapshot adapter. Produce validated structured candidates instead.
- Expose internal line-to-node metadata for inline structured locators, preserve
  nested links in named headings, and filter main/observed-region/viewport scopes
  before applying public output budgets. Report truncation explicitly.

All other runtime modules are original MIT code. They provide the bounded
JSON Lines worker/bootstrap protocol, a connect-only CDP transport, persistent
managed browser startup, strict single-node actions, and explicit cancellation.
They intentionally do not import the old harness, whose implicit target
selection, session retry and synthetic input fallback conflict with this plugin.

Navigation readiness is implemented in the original `navigation.mjs` module.
It defaults to DOMContentLoaded while preserving explicit full-load waits,
checks lifecycle events against the fixed session/top frame/loader, and falls
back to document-identity-checked readyState and Navigation Timing reads.
Interactive documents still running deferred scripts do not satisfy
DOMContentLoaded. Readiness timeouts preserve confirmed commit state and return
`NAVIGATION_TIMEOUT` with any available observation, without replaying navigation
or creating another tab. The wait reserves time for that observation.

Final snapshot reads also finish before the operation's cancellation deadline.
A stalled observation returns its own error while retaining the completed
action and navigation/post-click wait result. It cannot overwrite a structured
readiness timeout with a generic operation timeout. Explicit caller cancellation
still revokes the connection. A worker-protocol regression exercises the full
execution path with a committed navigation and a stalled final snapshot.

Navigation also trusts its allocated CDP readiness timer when it fires a
fraction before the monotonic clock reaches the same deadline. Rechecking the
clock could discard the structured timeout despite a confirmed commit. A
controlled-clock regression covers this boundary while preserving cancellation,
pre-dispatch failures and unrelated browser errors.

These changes address two confirmed defects in the previous implementation:
navigation readiness depended exclusively on receiving the expected lifecycle
notification, and the parent runner's 60-second cap discarded the controller's
two-second reporting margin at the runtime's maximum timeout. The former had no
fallback for an already-ready document; the latter could replace the runtime's
timeout result with cancellation. The parent ceiling is now 62 seconds while
the runtime operation limit remains 60 seconds. A delayed-resource regression
test demonstrates one failure pattern, but does not establish slow images as
the cause of an online failure; missing lifecycle events and changing document
identities require evidence from the affected navigation.
