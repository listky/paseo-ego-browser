# Validation record

Date: 2026-12-07. This records observed results, not a promise that every website or provider behaves identically.

## Environment

- Windows; Node.js 22.19.0; Paseo CLI/daemon/SDK 0.19.2.
- Chrome 158.0.8127.108: full browser integration suite.
- Edge 146.0.3856.109: explicit browser-switch and navigation smoke test.
- All browser tests use disposable profiles; package tests use separate daemon homes and loopback ports.

## Automated checks

`npm run check` runs TypeScript (including unused-code checks), Prettier, deterministic embedded-runtime verification, server/shared/hook tests and runtime tests. These cover:

- Native Paseo hook registration, primary/child/background coverage, history exclusion and trusted caller identity.
- All 15 tool schemas, cancellation propagation and JSON result validation.
- FIFO dispatch, queued cancellation, global blocking after unconfirmed worker exit.
- Atomic state, corrupted-file preservation and exclusive runtime ownership.
- Node discovery, explicit path failures, environment cleanup and immutable asset extraction.
- Real child processes: registration before grant, protocol mismatches, output bounds, cooperative cancellation and forced worker exit.
- Fixed-target CDP, foreign-session rejection, revoked sends, exact locator uniqueness, input-as-data serialization and browser startup locks.
- Creation intent removal when nothing was sent; unresolved intents retained when an outcome is unknown, preventing replay.

`npm run test:integration` passed 27 concrete browser scenarios (31 TAP tests including their groups):

1. Diagnostics do not launch a browser.
2. Two agents own different pages; existing and first-time callers cannot use another agent's pageId.
3. Fill and native click produce actual page changes; stale snapshots fail.
4. Ambiguous names fail rather than choosing the first element.
5. Select, key press, scroll, URL/page information and element waits work on a local fixture.
6. Handoff stops an active wait; another agent remains usable.
7. Multi-tab resume requires an explicit page.
8. Plugin controller reload preserves the browser and page ownership while expiring snapshots.
9. Closing the last page leaves an empty space; an empty paused space can be explicitly resumed without creating a page.
10. A lost creation response is recovered only from its recorded nonce; an unmanaged tab is not adopted.
11. Restart with a stale debugging port file publishes a new endpoint and invalidates old pages.
12. A stopped Chrome instance can be changed explicitly to Edge.
13. Canceling cold startup leaves an idle browser without navigating the canceled URL.
14. EOF before a bootstrap grant creates no browser.
15. A granted bootstrap can finish after caller cancellation/EOF and only opens a blank page.
16. A second bootstrap validates and reuses the same browser identity.
17. A lost worker creation result leaves an exact marker recoverable by management inspection.
18. A click whose URL changes immediately waits for delayed SPA content before returning its snapshot.
19. A post-click wait timeout returns `WAIT_TIMEOUT`, a completed action and a usable observation; the click count stays at one.
20. A post-click element condition can observe a newly navigated document.
21. Main and observed-region scopes filter before output limits; missing observation and stale region snapshots are rejected.
22. Nested display-name and username links have distinct inline locators; ambiguity is measured globally even when another match is outside the selected region.
23. Viewport snapshots exclude text and action candidates below the fold.
24. Default navigation returns rendered content while a subordinate image remains unfinished.
25. Default new-tab navigation behaves the same way.
26. Explicit `waitUntil:load` navigation times out with a confirmed commit and usable snapshot, without replay.
27. Explicit `waitUntil:load` new-tab navigation preserves its created page, completed action and snapshot on timeout.

The observation regressions use local fixtures in real Chrome, including an immediate URL change with an 800 ms content delay, a navigation-heavy page, nested `Listky`/`listky` links and duplicate names. The old embedded runtime reproduced the stale Overview snapshot before the fix. Navigation unit regressions also cover missing lifecycle events, deferred scripts, top-frame/loader identity, cancellation and observation budget. A virtual parent clock with a real worker proves the 60-second operation retains its two-second cleanup grace. Windows startup tests cover transient `DevToolsActivePort` `EBUSY` while preserving permission failures and the original deadline.

The final full browser run passed all 26 server integration tests and all five runtime lifecycle tests. The temporary-profile cleanup now also closes a recorded incomplete browser startup, preventing locked profile removal from hiding the original failure.

Actual Google/GitHub testing used the plugin tools and embedded worker. Google navigation and input succeeded, but submitting the query triggered Google's human-verification page; successful Google search results are not claimed. GitHub's search → Users → exact `listky` → Repositories sequence succeeded. Clicking Repositories with an element postcondition returned the search field and list in 1.94 seconds. Main, viewport and observed-region snapshots, inline distinct username locators and completed-click wait timeout were exercised on those pages. See [LIVE_BROWSER_VALIDATION.md](LIVE_BROWSER_VALIDATION.md) for the evidence and public-profile summary.

`npm run test:package` verifies the actual npm archive, installed from a different working directory with neither source `runtime/` nor `node_modules/` in the extracted package. A real isolated Paseo daemon reports it running, compiles both bundles, serves settings/status/error RPCs, extracts and executes the embedded worker, and reloads successfully. See [PASEO_TESTING.md](PASEO_TESTING.md) for the reproducible procedure.

The actual local Paseo Web UI was also checked against a separate test daemon. The sidebar entry, diagnostics and settings rendered in the default dark theme at 697 px and 390 px widths. Diagnostics reported the installed Node/browser without starting Chrome. Two consecutive settings saves succeeded; an invalid 50 ms timeout produced a visible validation error; restoring 30,000 ms saved successfully. No browser agent was started for this UI check.

## Remaining validation scope

No real model/provider session was run. Hook routing, schema contracts and actual daemon installation passed, but Codex/Claude/ACP tool delivery must be exercised in the user's chosen provider before advertising those combinations as verified. Provider-internal subagents without distinct Paseo identities share the parent's space.

The full browser suite has not been run on macOS/Linux, and Edge received only a smoke test. Cross-frame interaction, visual model input and file transfers are intentionally outside version 0.1.2.

Agent panel buttons and multiple-page lists are covered by their contracts and controller integration, but were not exercised in a live model session. Native iOS/Android rendering and light-theme appearance were not visually checked.

The tests verify cancellation and held-input cleanup paths, but do not simulate every OS process-permission failure or browser crash timing. An unconfirmed stop blocks dispatch and reports the uncertainty.

## Release artifacts

The project includes an MIT license for original code, retained third-party terms, English/Chinese listing text, contributor notes, a lockfile and CI. The runtime is generated before distribution and requires no install-time build or lifecycle script. The source repository is [listky/paseo-ego-browser](https://github.com/listky/paseo-ego-browser). npm publication and registry submission are separate from publishing this Git repository.
