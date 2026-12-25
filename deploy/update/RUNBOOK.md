# Cutover runbook: the production server on the one update path

Plan: `docs/design/one-update-path-root-cutover.md` (work-wolfpack-KpWRQGm). Every step below needs the owner's confirmation, one at a time. `$S` is `deploy/update` of the release checkout. `$BUNDLE` and `$SHA` are the first bundle tarball and its sha256 from the release manifest. `<name>` is a wolf name from `/etc/wolfpack/wolves/`.

What to know first:
- The workerd user can start `wolfpack-update@run.service` and `@rollback.service` through polkit and nothing else. That means it can trigger an update or a rollback of the version already published. This is accepted.
- The request file (`/var/lib/workerd-wolves/update-request.json`: channel, force, clearFailed) is parsed, never executed. It is read once, without following links, at most 1 KiB, owned by the workerd user, and deleted as it is read. A start with no request file is a plain run (no force).
- `setup.sh install` takes the bundle TARBALL, verifies its sha256 (from the manifest, or the `--sha256` you pass), unpacks it into a root-only staging dir and only then copies `updater-root-core.mjs` out. Root never runs code that was not verified. After a release that changes the core, run `setup.sh install` again.
- Paths a root host uses inside the real pack bundle (`/opt/wolfpack/wolfpack/`): `hubd/hubd.mjs`, `console/`, `workerd.mjs`, `workerd/wolfd-unit.sh`, `workerd/updater-root-core.mjs`, `wolfd/launch.sh` (which execs `wolfd/wolfd.mjs` and refreshes the den extensions from `extensions/`). The last three come from `deploy/update/bundle/` via `scripts/install/build-install-bundle.mjs`.
- The server runs one wolf, so `wolfd@` is one shared template: `setup.sh unit wolfd` changes what every wolf runs on its next start.
- The oneshot restarts the wolves that run now or are enabled: a wolf that is enabled but stopped IS started by an update. A wolf that is stopped and disabled is left alone.

## Before you start
```
mkdir -p /root/cutover-backup && cp -a /etc/systemd/system/hubd.service /etc/systemd/system/workerd-wolves.service /etc/systemd/system/wolfd@.service /etc/polkit-1/rules.d /etc/wolfpack /root/cutover-backup/
readlink -f /opt/wolfpack-hubd/current /opt/wolfpack-workerd-wolves/current /opt/wolfpack-console/current > /root/cutover-backup/exec-paths.txt
systemctl list-timers 'wolfpack-auto-update*' --no-pager
```

## 1. Prepare (nothing live restarts)
Stop the old timer first, so it cannot fire mid-cutover, and keep it stopped until step 8:
```
systemctl disable --now wolfpack-auto-update.timer
$S/setup.sh --dry-run install --bundle-file $BUNDLE --sha256 $SHA    # read what it would do
$S/setup.sh install --bundle-file $BUNDLE --sha256 $SHA              # or no options: the channel manifest gives the bundle and its sha256
```
Check: `systemctl cat wolfpack-update@.service`, `ls -l /opt/wolfpack /opt/wolfpack/update`, `readlink /opt/wolfpack/wolfpack` (the seeded version), and `systemctl status hubd workerd-wolves` unchanged.
Rollback: `$S/setup.sh uninstall && systemctl enable --now wolfpack-auto-update.timer`. The saved units and the original polkit rule stay in `/opt/wolfpack/update/unit-backup/`; to put the polkit rule back, copy `unit-backup/50-workerd-wolves.rules` over `/etc/polkit-1/rules.d/50-workerd-wolves.rules`.

## 2. Dry run of the oneshot (everything but the switch and the restarts)
```
$S/setup.sh dry-run-update
cat /opt/wolfpack/update/status.json     # state idle, step "dry run: ..."
```
Expect: the manifest read, the bundle downloaded, verified and unpacked, no restart (`systemctl show -p InvocationID --value hubd` unchanged).
Rollback: nothing was switched. Be careful if you clean up: do NOT delete the seeded active version. Remove only a version dir `readlink /opt/wolfpack/wolfpack` does not name.

## 3. hubd onto the bundle path
```
$S/setup.sh unit hubd
systemctl restart hubd
curl -fsS http://$HUBD_HOST:$HUBD_PORT/healthz; curl -fsS http://$HUBD_HOST:$HUBD_PORT/ | head -c 200   # the console index is served
journalctl -u hubd -n 30 --no-pager -p err
```
Rollback: `$S/setup.sh unit hubd --revert && systemctl restart hubd && systemctl enable --now wolfpack-auto-update.timer`.

## 4. wolfd@ onto the bundle path, while the wolf is idle
The template is shared; there is one wolf. Check in the console that it is idle.
```
$S/setup.sh unit wolfd
systemctl restart wolfd@<name>
systemctl is-active wolfd@<name>; test -S /run/wolfd-<name>/serve.sock && echo socket ok
```
Rollback: `$S/setup.sh unit wolfd --revert && systemctl restart wolfd@<name> && systemctl enable --now wolfpack-auto-update.timer`.

## 5. workerd-wolves last
```
$S/setup.sh unit workerd
systemctl restart workerd-wolves
curl -fsS http://127.0.0.1:$WORKERD_PORT/healthz       # bundle == the active version
ls /opt/wolfpack/update/cutover-complete                # written now that all three units run the bundle path
```
Its link to the hub reconnects on its own. Only now does workerd's `update.run` go through the oneshot. Rollback: `$S/setup.sh unit workerd --revert && systemctl restart workerd-wolves && systemctl enable --now wolfpack-auto-update.timer` (reverting any unit removes the marker, so update.run is back on the old path).

## 6. Forced rollback test (on the production server: a broken hubd only)
The rollback-unhealthy case (both versions broken) is tested only in the Docker proof (the update proof harness), never on the production server.
Serve a bundle whose hubd exits at start from loopback: put `WOLFPACK_UPDATE_MANIFEST_URL=http://127.0.0.1:<port>/manifest.json` in `/etc/wolfpack/update.env` (loopback or github.com only, root-owned 0600; it is never taken from the request file). Then, as the owner from the console's Update button or by hand:
```
sudo -u workerd-wolves sh -c 'printf "{\"channel\":\"stable\",\"force\":true,\"clearFailed\":false}\n" > /var/lib/workerd-wolves/update-request.json && systemctl --no-ask-password --no-block start wolfpack-update@run.service'
journalctl -fu 'wolfpack-update@run.service'
```
Expect `state: rolled-back` in `/opt/wolfpack/update/status.json`, `readlink /opt/wolfpack/wolfpack` back on the previous version, hubd, every `wolfd@*` and workerd-wolves active. Then delete the override line from `/etc/wolfpack/update.env`.
Recovery if it ends `failed` with `rollback-unhealthy` (a real failure of both versions): `ln -sfn versions/<last-good> /opt/wolfpack/wolfpack && systemctl restart hubd wolfd@<name> workerd-wolves`, then the per-step rollbacks above.

## 7. A real update from the console
The console offers Update only when the channel has a bundle newer than the running one: past the cutover, workerd checks the channel at start and every 30 minutes (read-only), and the hub compares the machine with the channel's bundle version. If the seeded bundle predates those two, run one update by hand first (`sudo -u workerd-wolves systemctl --no-ask-password --no-block start wolfpack-update@run.service`), then wait for a newer release. Press Update on the machine in the console. Expect `healthy`. Rollback: the console's rollback, or `systemctl start wolfpack-update@rollback.service` as root.

## 8. After one healthy cycle: retire the old timer for good
`systemctl mask` refuses a unit whose file lives in `/etc/systemd/system` ("File ... already exists"), which is where the old installer put these, so move the files aside first:
```
U="wolfpack-auto-update.timer wolfpack-auto-update.service wolfpack-auto-update-now.service wolfpack-auto-update-retry.service"
systemctl disable --now wolfpack-auto-update.timer
mkdir -p /root/cutover-backup/old-units
for u in $U; do if [ -f /etc/systemd/system/$u ]; then mv /etc/systemd/system/$u /root/cutover-backup/old-units/; fi; done
systemctl daemon-reload
systemctl mask $U
```
The old directories stay until the cleanup task (work-wolfpack-JqZGgBO) removes them. Rollback (set the same `U` again in a new shell): `systemctl unmask $U`, move the files back from `/root/cutover-backup/old-units/`, `systemctl daemon-reload && systemctl enable --now wolfpack-auto-update.timer`.

## Notes
- `update.apply` still works on the old path until the cleanup task. `update.run` and `update.rollback` use the oneshot once `cutover-complete` exists.
- Only one oneshot runs at a time (`flock` plus the updater's own lock); a second start exits at once.
- The oneshot's timeout (60 min) is the worst case of restarts, health and a second leg back; the arithmetic is in `wolfpack-update@.service`.
