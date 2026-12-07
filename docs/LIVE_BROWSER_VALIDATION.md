# Live browser validation

Date: 2026-12-07. Windows, Node.js 22.19.0, disposable managed Chrome profile,
with the user's global proxy enabled. The harness invoked the actual
`createBrowserTools` → `BrowserController` → embedded worker path. All webpage
actions used the plugin's observed locators and native input.

## Google

Opening `https://www.google.com/` completed in 3,223 ms and returned a usable
snapshot. Filling the search field with `github/listky` succeeded. Google's
suggestions then introduced a second “Google 搜索” button: the action correctly
returned `AMBIGUOUS_TARGET` before dispatch, and a fresh snapshot reported
`matchCount:2, unique:false`. Submitting through the unique search field with
Enter succeeded, but Google redirected to its unusual-traffic/reCAPTCHA page.
The challenge was not operated. This run therefore verifies navigation and
input, **not successful Google search results**.

An earlier run had returned `CANCELED` after 60,332 ms even though a subsequent
snapshot showed results. Its document timing reported DOMContentLoaded at
1,518.5 ms and load at 3,095.2 ms. This rules out claiming that slow images alone
caused that failure. The old implementation depended solely on a lifecycle
event; it had no document-bound readiness fallback. Separately, the parent
runner truncated its 62-second cleanup budget to 60 seconds, allowing its
cancel to replace the worker's own timeout result. Both defects now have
regressions. The earlier run did not capture enough event/loader tracing to
identify exactly why that lifecycle notification did not satisfy the wait.

## GitHub

The complete interactive sequence succeeded: open GitHub, open Quick search,
fill `listky`, submit, expand More, choose Users, open the exact `listky` link,
and click the user's Repositories tab.

| Check                                             | Observed result                                                                                                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open GitHub                                       | 10,562 ms; navigation ready and committed                                                                                                                   |
| Wait timeout after opening Quick search           | The requested name `Search` differed from the actual `Search or jump to`; returned `WAIT_TIMEOUT`, completed action and snapshot. No repeat click was sent. |
| Viewport snapshot                                 | Exposed the open dialog beyond the full-page output budget                                                                                                  |
| Observed dialog region                            | 599 ms; complete search form, no truncation                                                                                                                 |
| Main scope on search results                      | 379 ms; global navigation excluded, results preserved                                                                                                       |
| Choose Users, wait for username link              | 2,193 ms; satisfied condition and user results in returned snapshot                                                                                         |
| Inline username locators                          | `Listky` and `listky` were separate links, each `matchCount:1, unique:true`                                                                                 |
| Open exact username                               | 1,303 ms; reached `https://github.com/listky`                                                                                                               |
| Click Repositories, wait for `Find a repository…` | 1,937 ms; `wait.status:satisfied`, completed action, repository list in the same returned snapshot                                                          |
| Observed repository region                        | 489 ms; all 28 repository headings in 17,812 characters; no text lines omitted. Candidate cap explicitly reported 31 omitted alternatives.                  |

These operations used runtime `6906a85bf891`. After tightening the DOMContentLoaded
fallback around deferred scripts and hardening Windows startup, runtime
`42e68d52aa77` was reloaded in a fresh test process. Opening the real user profile
completed in 4,590 ms; clicking Repositories with the exact searchbox role/name
condition completed in 2,237 ms, with the searchbox and repository list in the
returned snapshot. Final-run evidence is under
`.test-artifacts/github-live-ddc16eb3-e38d-4080-8d1b-1f694931dd95/`.
The final validation record in [VALIDATION.md](VALIDATION.md) records the complete
automated and installed-package checks.

## Public profile summary

The observed [profile](https://github.com/listky) showed display name **Listky**,
username **listky**, **28 repositories**, **148 starred repositories**,
**2 followers**, and **5 following**. Counts describe this session and may change.

The [repository list](https://github.com/listky?tab=repositories) included
`paseo-ego-browser` (TypeScript, scoped browser tools for Paseo),
`dsh-ali-open-code-review` (JavaScript, DeepSeek Harness integration for Alibaba's
code review tooling), and `dsh-queue-message-merge` (JavaScript). Many other
entries were explicitly marked as forks, including AutoX/Auto.js tools, QtScrcpy,
RuoYi and Netty. These public projects suggest interests in agent tooling,
automation and Java/JavaScript development; fork listings do not establish
authorship of their upstream implementations.

Raw local tool evidence is retained under the ignored
`.test-artifacts/github-live-3b7f5dbc-ed66-4196-aa8f-ddc7cb707e12/` directory
(`01`–`19`). It is not shipped with the package.
