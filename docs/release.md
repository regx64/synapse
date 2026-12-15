# Releasing

Phase 4 scaffolding. The unsigned builds run end to end: on 15 December
2026 the workflow, started by hand on a branch, built all four platforms
(Linux x64 with .deb and .rpm, macOS arm64 and x64, Windows x64 installers)
without publishing. Not yet run: signing and notarization (they need the
maintainer's certificates as repository secrets) and the update host.

## What a release produces

`.github/workflows/release.yml` runs on a `v*` tag:

| Platform | Artifacts | Signing (when secrets are set) |
| --- | --- | --- |
| macOS arm64, x64 | `Synapse-darwin-<arch>-<v>.zip` | Developer ID codesign with upstream's entitlements, notarization, stapling |
| Windows x64 | `SynapseUserSetup-x64-<v>.exe`, `SynapseSetup-x64-<v>.exe`, `Synapse-win32-x64-<v>.zip` | Authenticode (signtool, SHA-256, timestamped) |
| Linux x64 | `synapse-linux-x64-<v>.tar.gz`, `.deb`, `.rpm` | none (add repository signing when packages are hosted) |

**Linux requirements.** Upstream builds its native modules against a glibc
2.28 sysroot; Synapse's release builds them on Ubuntu 22.04, so the packages
need glibc 2.34 or newer (the .rpm asks for `GLIBC_2.34`, the .deb for
`libc6 (>= 2.29)`) and `libstdc++6`: Ubuntu 22.04, Debian 12, Fedora 35,
RHEL 9 or newer. The packages declare this, so older systems refuse to
install them rather than fail at start. The dependency step warns that its
list differs from upstream's reference (patch 0006); that is expected.

Then it writes `SHA256SUMS` and the auto-update feed, and creates a **draft**
GitHub release.

Secrets: `MACOS_CERTIFICATE` (base64 .p12), `MACOS_CERTIFICATE_PASSWORD`,
`MACOS_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD`,
`WINDOWS_CERTIFICATE` (base64 .pfx), `WINDOWS_CERTIFICATE_PASSWORD`. Without
them the builds are unsigned (macOS will refuse to open them without
right-click → Open).

## Auto-update

Code - OSS clients ask `<updateUrl>/api/update/<platform>/<quality>/<commit>`
and expect `204` when current, or JSON describing the latest build. Synapse
implements that protocol with two small scripts, so updates need **no core
patch**:

- `build/update-feed.mjs` writes `update-feed/<quality>/<platform>.json`
  (url, version, sha256) from the release assets;
- `build/update-server.mjs` serves it (no dependencies; `node
  build/update-server.mjs --feed update-feed --port 8080`).

The commit clients compare is the one `build/prepare.mjs` creates inside
the Code - OSS checkout ("Synapse <version>"), so every Synapse release is distinct even on
the same upstream tag.

To turn auto-update on:

1. Deploy `build/update-server.mjs` somewhere with HTTPS.
2. Set `"updateUrl": "https://<host>"` and `"quality": "stable"` in
   `product.json`. Upstream's updater does nothing without a quality.
   Setting it also turns on the build step that pre-generates the Node.js
   compile cache by launching the built app, which plain Code - OSS builds
   skip. On Linux CI that needs unprivileged user namespaces (`sudo sysctl -w
   kernel.apparmor_restrict_unprivileged_userns=0`) and a display
   (`xvfb-run`), so check the release workflow before tagging.
3. On each release, unpack the draft's `update-feed.tar.gz` into the server's
   feed directory, then publish the release.

Linux builds do not self-update (the same as upstream); they are notified.

## Checklist

1. `npm run build && npm test && npm run check`.
2. Bump `version` in the root `package.json` (it becomes `synapseVersion`).
3. Tag `vX.Y.Z` and push the tag.
4. Check the draft release; install on each OS.
5. Deploy the update feed, then publish.
