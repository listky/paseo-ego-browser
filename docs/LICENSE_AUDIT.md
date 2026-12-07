# License audit for version 0.1.0

Version 0.1.2 addendum. Dependency versions and vendored sources are unchanged.
The update adds original navigation/observation logic, regression tests and
documented modifications to the existing MIT snapshot renderer. Attribution and
license files remain included; the distribution's runtime-patch link now points
to the v0.1.2 tag. The original audit below retains its historical scope.

Checked on 2026-12-07 against pinned upstream sources, the local implementation,
the lockfile, the decoded runtime archive and the actual npm distribution.

## Conclusion and license scope

The inspected reuse does not require licensing the whole project under GPL.
Original project code remains MIT. The vendored ego-lite snapshot remains MIT;
small portions adapted from the Paseo registration scaffold retain Apache-2.0.
The root license does not relicense those Apache portions. Both licenses permit
this distribution when their notices and applicable terms are preserved.

This conclusion is specific to version 0.1.0 and the files below. It must be
revisited if an update copies other upstream components or bundles dependencies.

| Material                   | Actual use                                                                    | Applicable license and handling                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| ego-lite Linux snapshot    | `runtime/ego/snapshot.mjs`, also embedded in the server asset                 | MIT; exact original copyright, permission and warranty retained                                                     |
| Community DSH plugin       | Reference behavior; its GPL plugin layer is not incorporated                  | GPL-3.0-only does not override its explicitly MIT runtime files                                                     |
| Paseo CLI scaffold         | Modified registration in `index.client.tsx`; generated configuration baseline | Apache-2.0 attribution, full terms and modification notice retained in `NOTICE`, `LICENSES/` and the modified entry |
| npm dependencies           | Development and host SDK imports; no dependency implementation in the archive | Their own licenses remain applicable; packages are installed separately                                             |
| Node, Chrome, Edge, FFmpeg | No binaries distributed; FFmpeg not used                                      | No binary redistribution included in this release                                                                   |

## MIT snapshot source chain

1. The official [CitroLabs license](https://github.com/citrolabs/ego-lite/blob/1d6c2e61c99f445f97c5ab1e91b47ee86f207ff9/LICENSE) is MIT and states `Copyright (c) 2026 CitroLabs`.
2. The Linux host was contributed by NagyVikt in [PR #234](https://github.com/citrolabs/ego-lite/pull/234), still open and unmerged when audited. Its head is `3c55b851b8e167a1d7c107a8b16e54ac5c85d19f` in `opencue/agenticbrowser`. Both the [root license](https://github.com/opencue/agenticbrowser/blob/3c55b851b8e167a1d7c107a8b16e54ac5c85d19f/LICENSE) and [`package/ego-linux/package.json`](https://github.com/opencue/agenticbrowser/blob/3c55b851b8e167a1d7c107a8b16e54ac5c85d19f/package/ego-linux/package.json) designate MIT.
3. The community's initial copy at `a77dee414fe331330cac9ce034bab518ae551cfe` is byte-identical to that PR's snapshot.
4. Its only subsequent snapshot change before the selected revision is [password masking by toma hane](https://github.com/omdsh-dev/dsh-ego-browser/commit/9bc628d9e39e16b4d26bbcab5edb5ae70f5c01c1). The [notice at that exact revision](https://github.com/omdsh-dev/dsh-ego-browser/blob/9bc628d9e39e16b4d26bbcab5edb5ae70f5c01c1/THIRD_PARTY_NOTICES.md) retains MIT for `runtime/ego-linux/*`.
5. The selected source is [snapshot.mjs at 7802c586cb1067c1b721e01c2cdbe6b082900216](https://github.com/omdsh-dev/dsh-ego-browser/blob/7802c586cb1067c1b721e01c2cdbe6b082900216/runtime/ego-linux/src/snapshot.mjs), package `dsh-ego-browser` 0.15.3. Its [notice](https://github.com/omdsh-dev/dsh-ego-browser/blob/7802c586cb1067c1b721e01c2cdbe6b082900216/THIRD_PARTY_NOTICES.md) explicitly separates the GPL plugin from the MIT runtime.
6. Our snapshot adds the MIT/source header and returns the top-document backend IDs. The imported session resolver is a separately written module. Other runtime modules were independently implemented. The local changes are recorded in the source tree's `runtime/PATCHES.md`, also present inside the embedded runtime.

| Downloaded source                               | SHA-256                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| PR-head snapshot and initial community snapshot | `2c2807e92d2768d4f7f85b45b5a18286900bcb9d1b20f19a40c10afe19d0c644` |
| Selected community snapshot                     | `f8b558e077a6d0ca7ea7fb7055bda931aeb7c980fd1972b6feb46d367d5400d1` |
| PR-head / official MIT license                  | `325b6f26ca9452fcfb81cc6f52e3889573a7c141e9d07ab35f678b7d95d48e52` |
| Selected community third-party notice           | `783a483593eee16e1af3273e12c639dbc49e6ae6349f6142a1d8b0a8c70d67c3` |

The community PATCHES summary omits its password-masking change; this audit uses
the file history and actual diff rather than relying solely on that summary.

## GPL plugin comparison and Paseo scaffold

The pinned community revision's 43 TypeScript files under `src/` were compared
with the 17 non-test plugin/client/shared/server entry files. A token comparison
ignoring whitespace, comments and quote style found no matching run of 30 tokens.
This is a corroborating check, not a general proof of originality. The reviewed
implementation history and imports also identify no copied GPL plugin module.

The initial project came from Paseo CLI 0.19.2. Its [scaffold source](https://github.com/getpaseo/paseo/blob/82ea12b251a8b69e3a88eaaa952e7d97edb9edae/packages/cli/src/commands/plugin/scaffold.ts)
has no separate output-license exception. The greeting implementation was removed,
but the sidebar registration pattern was adapted. We therefore retain the exact
`Copyright (c) 2025-present Mohamed Boudra` notice, the [full upstream license](../LICENSES/Paseo-Apache-2.0.txt)
and a modification notice rather than relying on whether such small fragments
meet a copyright threshold. The pinned Paseo tree has no additional root NOTICE.

## Dependencies and distribution

The lockfile contains 350 non-root packages, all development dependencies, with
license metadata present: MIT 291; ISC 28; Apache-2.0 13; BSD-3-Clause 11;
BSD-2-Clause 2; CC-BY-4.0 1; BlueOak-1.0.0 1; 0BSD 1; Unlicense 1;
`MIT OR CC0-1.0` 1. `caniuse-lite` is the CC-BY dataset; it is not redistributed
in this plugin's npm archive or runtime. Metadata was checked for all dependencies;
this was not a source-by-source audit of every development dependency.

The actual archive contains no `node_modules`, dependency bundle, browser/Node
binary or FFmpeg. The embedded worker imports only local files and Node built-ins.
Its MIT license and patch record are retained inside the asset. The distribution
also includes directly readable `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md` and
the full Paseo Apache-2.0 text. Provenance links use fixed upstream commits and
this release's tag so that they resolve from the npm package as well as GitHub.

## Corrections completed before publication

- Restored the exact original CitroLabs copyright line while retaining the
  community attribution and the project's own copyright.
- Added scoped Apache-2.0 attribution, full terms and modification notice.
- Replaced the community notice's full GPL/FFmpeg-specific prose with an original
  provenance reference containing its fixed URL and checksum.
- Replaced npm notice links to absent source files with release/source URLs.
- Rebuilt the embedded runtime so the corrected notices accompany the executable
  asset, and included the additional notices in the package file allowlist.
