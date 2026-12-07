# Paseo package validation

Run `node scripts/test-package.mjs` after installing the development dependencies. The test needs Node.js 22+, Paseo on `PATH`, Chrome or Edge, and `tar`. On Windows it also uses PowerShell 7 (`pwsh.exe`) to invoke the npm and Paseo command shims.

The test builds no files. It checks TypeScript and verifies that the committed embedded runtime matches `runtime/`, then creates the actual npm tarball with lifecycle scripts disabled. It extracts that artifact into a new operating-system temporary directory and checks that neither `runtime/` nor `node_modules/` is present there.

Each run creates an independent daemon home at `.test-paseo/<run-id>`, enables plugins only in that home, binds a free loopback port, and disables relay and speech features. Every Paseo CLI call supplies that home explicitly. The test does not change, start, restart, or stop the user's normal daemon.

The installed artifact must pass these checks:

- Paseo reports the plugin as `running` and compiles its client bundle.
- Settings RPC reads defaults and saves an isolated runtime key.
- Status RPC discovers Node and the browser without launching a browser.
- The extracted worker starts from an unrelated working directory, completes its identity handshake, and exits when its parent closes stdin before granting work.
- A resume request for a nonexistent browser space returns the expected structured error.
- Reload succeeds and the status RPC still works.

The script stops its test daemon and removes its temporary tarball, installation directory, and isolated plugin runtime directory. Its daemon log and `result.json` remain in the ignored test home for diagnosis. A successful run on 2026-12-07 used Paseo 0.19.2 and Node.js 22.19.0 on Windows.

This test exercises real Paseo compilation, plugin installation, settings, RPC, reload, and packaged runtime extraction. It does not run a model or verify that every provider delivers the tools to its agents. Hook routing and tool schemas are covered by the unit tests; actual provider sessions and visual client behavior need their own checks before those combinations are advertised as tested.
