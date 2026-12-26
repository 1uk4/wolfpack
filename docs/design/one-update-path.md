# One update path for the whole pack (work-wolfpack-7jeDQ9o)

Status: built; the old update paths are removed (work-wolfpack-JqZGgBO). Approved by the owner on 24 Dec 2026. Decisions: wolfd restarts wait for idle, with a Restart now button to force them; root servers switch before the 27 Dec freeze; updates are whole-machine; auto-update is off by default; each machine can switch between stable and main.

## Inventory: every update path today

| # | Path | Where | Still used by |
|---|---|---|---|
| 1 | Root server auto-updater | `scripts/auto-update.mjs` (runAutoUpdate l.256, verifier l.512): reads the stable/main manifest, checks the GitHub digest and .sha256, spawns `deploy-release.sh --sha256` (l.669) | the production server timer and run-now/retry units; copied into the hubd/workerd tarballs by `scripts/release-build.sh:23` |
| 2 | Server deploy script | `deploy/release/deploy-release.sh` (751 l.): download, sha256, tar inspect, `releases/<ts>-<ver>` with current/previous (wolfd: release/release.prev), restart, health (active, serving line, no err, InvocationID stable, /healthz), rollback exit 3/4, prune | path 1, `deploy/console/wolfpack-rollback@.service`, `deploy/release/deploy-set.sh`, runbooks, `scripts/deploy-release.integration.test.ts` |
| 3 | Server updater install | `deploy/auto-update/setup.sh`, `install-updater.sh`, `updater-lib.sh`: /opt/wolfpack-auto-update, units `wolfpack-auto-update{.service,.timer,-now,-now@,-retry,-retry@}`, polkit rule, `/var/lib/wolfpack-auto-update/status.json` | the production server; `scripts/updater-install.integration.test.ts` |
| 4 | Mac auto-updater | `scripts/auto-update-mac.mjs` (buildPlist l.191, main l.239): launchd `com.wolfpack.auto-update` runs from the source checkout, pulls and builds; own status.json/run.lock under `$WOLFPACK_HOME/auto-update`; reads `release-channel.json {channel, mode: off/button/auto}` | owner's Mac |
| 5 | Dev runtime update | `packages/devtools/src/preview/runtime-update.mjs` (pnpm install, turbo build, worktree switch) via `scripts/runtime-update.mjs` and `scripts/runtime-preview.mjs` | development on the Mac; stays as the explicit source-mode tool |
| 6 | workerd command side | `packages/workerd/src/router/commands.ts:89-105,321,417-419`: `update.run` and `update.apply` on systemd hosts (canRestartSelf), only `update.run` on a Mac; `services/mac-update.ts`; `services/host-update.ts` reads the /var/lib status; `update.rollback` answers unsupported | console; CLI `machine update apply/rollback/status` (`packages/cli/src/commands/machine-update.ts`) |
| 7 | Artifacts | per component: `{wolfd,workerd,hubd,console}-v<ver>-linux-x64.tar.gz` + .sha256 (`scripts/release-components.json`, tags `<c>/vX.Y.Z[-main.N]`); and the bundle `install-bundle-{stable,main}/wolfpack-bundle.tar.gz` + .sha256 (`scripts/install/build-install-bundle.mjs`: CLI, workerd, wolfd, prompts, agents, standards, extensions, VERSION from `git describe`, bin/wolfpack) | servers use the per-component tarballs; user installs use the bundle |
| 8 | Manifests | `stable-manifest/stable.json`, `main-manifest/main.json` (`scripts/stable-manifest.mjs`): `{schema:1, components:{c:{version,tag,sha,publishedAt,notesUrl}}}`, with no url or sha256 | hubd `/v1/updates` (`services/updates/update-view.ts`, `server/routes/updates.ts`), path 1, client update notices |
| 9 | Fresh install | hubd `server/pages/install-script.ts` (curl installer: bundle + sha256, Node if older than 22.18, `~/.local/share/wolfpack`, then `wolfpack join`); `cli/src/commands/join.ts` registers the systemd --user `wolfpack-workerd.service` or a LaunchAgent; the root `install.sh` is a source build | new machines |
| 10 | Desktop app | electron-updater: `latest-mac.yml`/`main-mac.yml` on `desktop-latest`, sha512, tags `desktop/vX.Y.Z`; ships its own hubd/workerd/wolfd/console runtime (`apps/desktop/scripts/build-runtime.mjs`) | desktop users |
| 11 | Console | `apps/console/src/systems/pack/views/sections.tsx:186-203` runs update.run on arrival with `?update=` (nothing in the repo builds that link); the row button (`machines.tsx:~255`) needs `next && component` and `update.run`; workerd reports a single version in presence (`core/run.ts:395`) | owner |

Findings:
- A systemd --user workerd probably passes canRestartSelf, so it advertises update.run pointing at root units that don't exist on that machine. To verify.
- `-main.N` is not treated as a dev version. A missing version or a failed manifest fetch leaves no button.

## Design: one mechanism

- **One artifact.** The pack bundle per channel release: `wolfpack-bundle-<ver>.tar.gz` + .sha256. It is pure JS, so one bundle serves Mac and Linux. It carries `versions.json {channel, ref, sha, components:{cli, workerd, wolfd, hubd, console}}`. Phase 1 keeps today's contents (CLI, workerd, wolfd); phase 2 adds hubd and console, and the per-component tarballs stop.
- **One manifest.** stable.json/main.json schema 2 adds `bundle:{version, url, sha256}`; component versions come from versions.json. The desktop app keeps its electron feed (that format can't be shared); the manifest gets a display-only `desktop:{version}` entry.
- **One installer** in workerd (`services/updater/`): lock, download, verify (manifest sha256, the .sha256 file and the GitHub digest), inspect the tar, unpack to `<home>/versions/<v>`, switch `current` atomically, restart from a detached process, health check (the new version in the heartbeat plus local health), roll back to previous, prune (keep 3). Fresh installs (install-script) unpack into the same layout, so first install and update share it.
- **Service adapters.** launchd (Mac user), systemd --user (Linux user), systemd system (root hosts: workerd, wolfd@*, hubd, console). The restart runs in a detached child or transient unit so it survives workerd restarting itself.
- **One status file.** `<home>/update/status.json` (state, from, to, step, error, rolledBack, at), read by workerd presence. It replaces host-update.ts and the Mac status file.
- **One command.** `update.run {clearFailed?}` moves the machine to the channel's bundle; `update.rollback` is implemented; `update.apply` folds into update.run. The CLI `machine update` uses the same command.
- **One console flow.** Per-component versions against the manifest; a missing version shows "unknown"; Update applies to the whole machine; `?update=` arrival only scrolls to the machine and shows a confirm button.
- **Automatic updates (owner, 24 Dec): built in, off by default.** The same installer has a scheduler in workerd. It checks the channel manifest on an interval and runs the exact update.run flow when the machine's mode is `auto`. Modes come from `release-channel.json` `mode: off|button|auto`, default `button`: Update now works, nothing runs on its own. Auto never fires in source mode or while an update has failed and is unacknowledged. It replaces the Mac launchd poll and the root `wolfpack-auto-update.timer`. The console Pack panel gets a per-machine Auto-update toggle.
- **Channel switch, stable and main (owner, 24 Dec).** Each machine has a channel in `release-channel.json` (`channel: stable|main`, set through the existing workerd `subscription.get/set`). You switch it from the console Pack panel (per machine) or the CLI (`wolfpack channel stable|main`). A switch takes effect through the same update.run: it installs that channel's bundle. Main to stable is usually a downgrade, which the installer allows only for an explicit channel switch; normal and auto updates never go backwards. The previous version stays in `versions/` so switching back is quick. The hub fetches the main manifest whenever any machine is on main (it already does).
- **Dev switch.** `release-channel.json` gains `runtime: source|bundle`. In source mode update.run refuses and points to `wolfpack runtime update` (path 5). It is not a second updater.

## Contract (shared by all tasks)

- **Install root** (`<root>`): user installs use `$WOLFPACK_HOME` or `~/.local/share/wolfpack` (Mac and Linux); root hosts use `/opt/wolfpack`.
- **User-install channel file**: on Linux without `WOLFPACK_SUBSCRIPTION_FILE` and without `/var/lib/wolfpack-subscription`, the channel file is `<root>/release-channel.json`; `install.sh --channel` writes it (keeping an existing mode).
- **Layout:** `<root>/versions/<version>/` holds the unpacked bundle. `<root>/wolfpack` is a symlink to the active version, so it doubles as `current` and existing units and `~/.local/bin/wolfpack` keep working. `<root>/previous` is a symlink to the last good version. `<root>/update/status.json` and `<root>/update/lock` hold update state. The first updater run converts an existing plain `<root>/wolfpack` directory into `versions/<v>` plus the symlink.
- **versions.json** at the bundle root: `{schema:1, channel, version, ref, sha, builtAt, components:{cli, workerd, wolfd, hubd, console}}`, with each component's value being its version string. The bundle `version` is opaque to the updater; it is ordered with compareVersions from @wolfpack/client/runtime.
- **Bundle version scheme:** `<X.Y of releaseVersion>.<C>` on stable, `<X.Y>.<C>-main.1` on main, where C is the full commit count of the released commit (`git rev-list --count HEAD`). Example `0.2.1496`, `0.2.1500-main.1`. Stable releases are merges containing the main commits, so one counter orders both: a main build of commit X is below the stable release that merges X and above older stable releases. Main is monotonic only if wolf/1uk4 is never force-pushed. Code: `scripts/install/bundle-versions.mjs`. The bundle also carries `hubd/hubd.mjs` and `console/` (the static export, `HUBD_STATIC_DIR=<version>/console`).
- **Manifest schema 2** (stable.json / main.json) adds a top-level `bundle:{version, url, sha256, publishedAt}` (publishedAt = bundle build time) and keeps `components` exactly schema 1 (real per-component tag, version, sha, publishedAt, notesUrl), so scripts/auto-update.mjs keeps working until the cutover. versions.json is the bundle's own reporting, not the source of `components`.
- **status.json:** `{schema:1, state, trigger, channel, from, to, step, error, rolledBack, pendingIdle, startedAt, updatedAt}`.
  - `state` is one of idle, checking, downloading, verifying, installing, waiting-idle, restarting, checking-health, healthy, failed or rolled-back.
  - `trigger` is button, auto, channel or rollback.
- **Commands:**
  - `update.run {channel?, force?, clearFailed?}`: `channel` set means an explicit channel switch, which may move to a lower version. `force` means restart now even if wolves are busy.
  - `update.rollback`.
  - `update.status`, or the status carried in presence.
  - `subscription.set {channel, mode}`, where mode is off, button or auto (default button).
  - `update.apply` is removed.
- **Restart policy:** a wolfd restart waits until every wolf is idle (state waiting-idle, `pendingIdle: true`), with a timeout that leaves the update pending; `force` restarts at once. The restart itself runs in a detached process or transient unit, never in workerd's own process.
- **Adapters:** `{kind: "launchd"|"systemd-user"|"systemd-system", restart(units), unitsFor(root)}`, picked by platform and environment. A systemd --user workerd must pick systemd-user, never the root units.

## Phasing

Before the Sun 27 Dec freeze (all phases, owner chose servers before the freeze):
1. Bundle `versions.json` and manifest schema 2 (CI).
2. workerd updater core with the launchd and systemd --user adapters and the status file; workerd reports per-component versions; the auto-update scheduler (off by default) and the console toggle.
3. Mac opt-in migrate (rewrite the plist, keep a .bak, `--revert`); the owner's Mac first.
4. Console: channel switch per machine (and `wolfpack channel`), no auto-run, "unknown" for missing versions, per-component behind, Update per machine.
5. Delete: `scripts/auto-update-mac.mjs`, `services/mac-update.ts`, the `com.wolfpack.auto-update` plist (removed by migrate), the `?update=` auto-run.

After the freeze:
6. systemd system adapter on root hosts; hubd and console move into the bundle; the production server switched and verified with a forced rollback.
7. Delete: `scripts/auto-update.mjs`, `deploy/auto-update/*`, `deploy/release/deploy-release.sh` (with `deploy-set.sh` and `wolfpack-rollback@.service`), the per-component tarballs in `release-components.json`/`release-build.sh`, `services/host-update.ts`, `/var/lib/wolfpack-auto-update`, `update.apply`. Runbooks and integration tests are rewritten.

Stays: devtools runtime-update (development), the desktop electron-updater (its own feed), install-script (bootstrap into the shared layout).

## Open questions for the owner

1. Updating wolfd restarts running wolves: restart now, or wait for idle?
2. Root hosts after the freeze (proposed), or before?
3. Whole-machine bundle (proposed) or per-component updates?
