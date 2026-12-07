# Contributing

Use Node.js 22+ and the checked-in lockfile. Run `npm ci --ignore-scripts` and `npm run check`. Runtime changes also require `npm run build:runtime` and `npm run test:integration` with Chrome or Edge. Packaging changes require `npm run test:package` with Paseo 0.19.2+.

Keep server, shared, and client modules in their corresponding directories. Use public Paseo APIs, typed inputs, and React Native primitives. Workers must remain connect-only and scoped to one owned target. Do not add action retries or active-tab fallbacks.

Test observable behavior and meaningful failure modes. Do not log form values, cookies, or page content. Preserve MIT notices and record vendored changes in `runtime/PATCHES.md`. Regenerate the embedded runtime after edits.

Do not commit profiles, local daemon configurations, logs, or credentials. Describe behavior changes and validation in pull requests.
