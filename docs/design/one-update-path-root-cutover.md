# Root servers on the one update path (work-wolfpack-KpWRQGm)

Companion to `one-update-path.md`. Status: historical; the old paths named here are removed (work-wolfpack-JqZGgBO). Planned on 24 Dec 2026. The host steps need the owner's confirmation one at a time.

## Facts that shape it
- The live root workerd is `workerd-wolves.service`. It runs as user `workerd-wolves`, keeps state in `/var/lib/workerd-wolves` and listens on loopback port 7143. `deploy/workerd/workerd.service` (user `workerd`, port 7142) is retired, so use `workerd-wolves` everywhere.
- hubd runs on its own port and serves the console static dir. There is no console unit.
- Wolves run as `wolfd@<name>.service`.

## Layout
- `/opt/wolfpack/versions/<v>/`, the `/opt/wolfpack/wolfpack` symlink for the active version, `/opt/wolfpack/previous`, and `/opt/wolfpack/update/{status.json,lock}`. Owned by root, mode 0755.
- Unit changes:
  - hubd: `ExecStart` points at `/opt/wolfpack/wolfpack/hubd/hubd.mjs`, and `HUBD_STATIC_DIR=/opt/wolfpack/wolfpack/console`.
  - workerd-wolves: `ExecStart` points at `/opt/wolfpack/wolfpack/workerd/workerd.mjs`.
  - `wolfd@`: `@RELEASE@` becomes `/opt/wolfpack/wolfpack/wolfd`.
- These never move: `/var/lib/hubd`, `/var/lib/workerd-wolves` (including kb-mirror), `/home/wolf-*`, `/etc/wolfpack/*.env`, and the network guard.
- The existing hardening stays (`ProtectSystem=strict` leaves `/opt` read-only to the services).

## Privileges: a root oneshot
- A new root-owned template `wolfpack-update@.service` (`Type=oneshot`) runs the updater as root. Its only instances are `run` and `rollback`.
- polkit lets `workerd-wolves` start only those two instances, the same way it starts `wolfpack-auto-update-now` today. workerd gets no write access to `/opt` and no right to restart hubd or wolfd.
- workerd writes a request file (`channel`, `force`, `clearFailed`) into its own state dir. The oneshot parses it strictly and never runs it. The bundle URL and sha256 come from the manifest. A URL override for tests is honoured only from a root-owned env file.
- The oneshot is the process outside workerd. It runs the watchdog itself, in its own cgroup.
- workerd checks that every wolf is idle (or that `force` is set) before it writes the request. The oneshot only switches, restarts and checks health.

## Adapter and health checks
- `systemdSystemAdapter` covers `hubd.service`, `workerd-wolves.service` and every `wolfd@*` unit. It restarts them in order: hubd, then the wolves, then workerd last. The watchdog gets a system probe branch (`systemctl` without `--user`).
- Health, after a settle period with `InvocationID` and `NRestarts` unchanged:
  - hubd: active, `/healthz` returns 200, and the console index is served.
  - workerd: `/healthz` reports `bundle == to`.
  - wolfd@*: active, and its serve socket exists.
- Unpack, restarts and health probes run one after another, never in parallel, because the production server has one CPU.

## Proof before the host
Extend the systemd proof harness (the release and wolves proof harnesses) to run the oneshot, the polkit rule, a normal update and a forced rollback. `rollback-unhealthy` is tested only there.

## Cutover on the production server, one confirmed step at a time
Before starting, back up the units and `/etc/wolfpack`, record the current symlink targets, and disable the old auto-update timer if a run is due.
1. Prepare: install `/opt/wolfpack`, the oneshot and the polkit rule. Nothing live changes. Rollback: remove them.
2. Dry run of the oneshot (everything except restarts).
3. Switch hubd to the bundle path. Check `/healthz` and the console. Rollback: restore the saved unit and restart.
4. Switch each `wolfd@<name>` while its wolf is idle. Rollback: restore the unit and restart.
5. Switch workerd-wolves last. Its link to the hub reconnects on its own. Rollback: restore the unit and restart.
6. Forced rollback: a bundle whose hubd exits at start, served from loopback through the root env override. Expect `rolled-back`, the symlink back on the previous version and every service healthy. Then remove the override.
7. A real update from the console's Update button reaches `healthy`.
8. After one healthy cycle: disable the old timer and mask the `wolfpack-auto-update*` units. The old directories stay until the cleanup task removes them.

## Repo work
1. `systemdSystemAdapter`, the system probe kind and its tests.
2. The watchdog's system branch and its integration test.
3. `deploy/update/`: the `wolfpack-update@.service` unit, the `updater-root.mjs` entry point, `setup.sh`, an env example and the polkit rule.
4. Unit templates for hubd, `wolfd@` and workerd-wolves on the bundle path.
5. The proof harness scenario and a cutover runbook.
