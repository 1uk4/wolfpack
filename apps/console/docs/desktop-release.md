> Applies to `apps/console` and `apps/desktop`.

# Desktop release

The desktop app is the console static export plus the bundled runtime (hubd, workerd, wolfd), packaged with electron-builder for Apple silicon. Everything is driven by `.github/workflows/desktop.yml`.

## Jobs

- **build**: runs on pull requests that touch `apps/desktop`, the workflow, or the embedding-model fetch script, and on manual dispatch. Unsigned, no secrets. Uploads the dmg, zip, blockmaps and `latest-mac.yml` as a CI artifact.
- **release**: runs in the protected environment `desktop-release`. Triggered by manual dispatch, and for stable automatically from `release-stable.yml` after the component tags exist. Tag pushes do not trigger it. It runs on `macos-26` with Xcode 26 selected, because the icon asset needs the macOS 26 asset compiler.

## Channels

| Channel | Runs from | Version | Published as | Feed file |
|---|---|---|---|---|
| stable | `stable` | next patch above the highest `desktop/vX.Y.Z` tag or release | release `desktop/vX.Y.Z` (not latest) | `latest-mac.yml` |
| main | `stable` or `wolf/1uk4` | `X.Y.Z-main.<run number>` | pre-release `desktop/vX.Y.Z-main.N` | `main-mac.yml` |

The version is stamped on the runner only; nothing is committed. Both channels refresh the rolling `desktop-latest` pre-release, which the app's updater reads: binaries first, the feed file last, so a client that sees the new feed finds its zip. A stable run never touches `main-mac.yml` and a main run never touches `latest-mac.yml`. All release runs share the concurrency group `desktop-feed` and are never cancelled.

## Signing

Secrets live in the `desktop-release` environment: `CSC_LINK` (base64 Developer ID Application `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (the App Store Connect `.p8` contents), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`. The key is written to a temp file for the build and deleted afterwards. The build signs, notarises and staples, then checks the built app. For a local signed build, use the `dist:signed` script of `apps/desktop`.

## Artifacts

| File | Use |
|---|---|
| `*.dmg` | macOS installer |
| `*.zip` | updater payload |
| `*.blockmap` | differential update data |
| `latest-mac.yml` / `main-mac.yml` | updater feed per channel |

## Build order

1. Build the workspace packages and the bundled runtime.
2. Build the static console export (`apps/console/static-shell/out`), which the app's hubd serves. There is no console server.
3. Stamp the version into the runtime and the export.
4. Run electron-builder.

The runtime carries native binaries of the build machine, so it is never cross-built. Support goes through [GitHub Issues](https://github.com/1uk4/wolfpack/issues).
