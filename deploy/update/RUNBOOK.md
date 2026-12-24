# Cutover runbook: the production server on the one update path

Plan: `docs/design/one-update-path-root-cutover.md` (work-wolfpack-KpWRQGm). Every step below needs the owner's confirmation, one at a time. `$B` is an unpacked bundle directory that carries `workerd/updater-root-core.mjs`, `hubd/`, `wolfd/`, `workerd/` and `console/` (the first bundle from the new release). `<name>` is a wolf name from `/etc/wolfpack/wolves/`.

## Before you start
```
mkdir -p /root/cutover-backup && cp -a /etc/systemd/system/hubd.service /etc/systemd/system/workerd-wolves.service /etc/systemd/system/wolfd@.service /etc/wolfpack /root/cutover-backup/
for u in hubd workerd-wolves; do readlink -f $(systemctl show -p ExecStart --value $u | sed -n 's/.*path=\([^ ;]*\).*/\1/p') ; done > /root/cutover-backup/exec-paths.txt
readlink -f /opt/wolfpack-hubd/current /opt/wolfpack-workerd-wolves/current /opt/wolfpack-console/current >> /root/cutover-backup/exec-paths.txt
systemctl list-timers 'wolfpack-auto-update*' --no-pager
```
If the old auto-update timer fires within the hour: `systemctl stop wolfpack-auto-update.timer` (undone in step 8's rollback: `systemctl start wolfpack-auto-update.timer`).

## 1. Prepare (nothing live changes)
```
/path/to/deploy/update/setup.sh --dry-run install --bundle $B   # read what it would do
/path/to/deploy/update/setup.sh install --bundle $B
```
Check: `systemctl cat wolfpack-update@.service`, `ls /opt/wolfpack/update`, `systemctl status hubd workerd-wolves` unchanged.
Rollback: `/path/to/deploy/update/setup.sh uninstall` (removes the oneshot, the polkit rule and `/opt/wolfpack/update`; `rmdir /opt/wolfpack/versions /opt/wolfpack` if empty).

## 2. Dry run of the oneshot (everything but the switch and the restarts)
The first run has no `/opt/wolfpack/wolfpack` link yet, so seed it from the bundle you will switch to: `cp -a $B /opt/wolfpack/versions/<v> && ln -sfn versions/<v> /opt/wolfpack/wolfpack` (echo the version from `$B/versions.json`).
```
echo 'WOLFPACK_UPDATE_MANIFEST_URL=...' >> /etc/wolfpack/update.env   # only if the manifest is not published yet; loopback or github.com only
printf '{"channel":"stable","force":true,"clearFailed":false}\n' > /var/lib/workerd-wolves/update-request.json
/path/to/deploy/update/setup.sh dry-run-update
cat /opt/wolfpack/update/status.json     # state idle, step "dry run: ..."
```
Expect: the manifest read, the bundle downloaded, verified and unpacked, no restart (`systemctl show -p InvocationID --value hubd` unchanged).
Rollback: nothing was switched. `rm -rf /opt/wolfpack/versions/<v-unpacked-by-the-dry-run>` if you want it gone.

## 3. hubd onto the bundle path
```
/path/to/deploy/update/setup.sh unit hubd
systemctl restart hubd
curl -fsS http://$HUBD_HOST:$HUBD_PORT/healthz; curl -fsS http://$HUBD_HOST:$HUBD_PORT/ | head -c 200   # the console index is served
journalctl -u hubd -n 30 --no-pager -p err
```
Rollback: `/path/to/deploy/update/setup.sh unit hubd --revert && systemctl restart hubd` (the original unit is kept in `/opt/wolfpack/update/unit-backup/`).

## 4. Each wolfd@<name> onto the bundle path, while its wolf is idle
Do it once for the template, then restart wolves one at a time. The template is shared: `unit wolfd` changes what every wolf runs on its NEXT start, so change it only when you are ready to restart each of them.
```
# check idle: the console shows the wolf idle (no running turn)
/path/to/deploy/update/setup.sh unit wolfd
systemctl restart wolfd@<name>
systemctl is-active wolfd@<name>; test -S /run/wolfd-<name>/serve.sock && echo socket ok
```
Repeat per wolf. Rollback: `/path/to/deploy/update/setup.sh unit wolfd --revert && systemctl restart wolfd@<name>`.

## 5. workerd-wolves last
```
/path/to/deploy/update/setup.sh unit workerd
systemctl restart workerd-wolves
curl -fsS http://127.0.0.1:$WORKERD_PORT/healthz       # bundle == the active version
```
Its link to the hub reconnects on its own; check the machine shows online in the console. Rollback: `/path/to/deploy/update/setup.sh unit workerd --revert && systemctl restart workerd-wolves`.

## 6. Forced rollback test
Publish (or serve from loopback through `WOLFPACK_UPDATE_MANIFEST_URL` in `/etc/wolfpack/update.env`) a bundle whose hubd exits at start. Then, as the owner from the console's Update button (or by hand):
```
sudo -u workerd-wolves sh -c 'printf "{\"channel\":\"stable\",\"force\":true,\"clearFailed\":false}\n" > /var/lib/workerd-wolves/update-request.json && systemctl --no-ask-password --no-block start wolfpack-update@run.service'
journalctl -fu 'wolfpack-update@run.service'
```
Expect `state: rolled-back` in `/opt/wolfpack/update/status.json`, `readlink /opt/wolfpack/wolfpack` back on the previous version, hubd, every `wolfd@*` and workerd-wolves active. Then remove the override: delete the `WOLFPACK_UPDATE_MANIFEST_URL` line from `/etc/wolfpack/update.env`.
If it ends `failed` with `rollback-unhealthy`: `ln -sfn versions/<last-good> /opt/wolfpack/wolfpack && systemctl restart hubd; systemctl restart workerd-wolves`, then the per-step rollbacks above.

## 7. A real update from the console
Press Update on the machine in the console. Expect `healthy` in the machine's update state. Rollback: the console's rollback (`wolfpack-update@rollback.service`), or `systemctl start wolfpack-update@rollback.service` as root.

## 8. After one healthy cycle: retire the old timer
```
systemctl disable --now wolfpack-auto-update.timer
systemctl mask wolfpack-auto-update.service wolfpack-auto-update-now.service wolfpack-auto-update-retry.service
```
The old directories stay until the cleanup task (work-wolfpack-JqZGgBO) removes them. Rollback: `systemctl unmask ...; systemctl enable --now wolfpack-auto-update.timer`.

## Notes
- `update.apply` still works on the old path until the cleanup task; `update.run` and `update.rollback` use the oneshot once `/opt/wolfpack/update` exists.
- The oneshot's core (`/opt/wolfpack/update/core.mjs`) is copied by `setup.sh install` and not replaced by updates (root does not run code an update just unpacked). After a release that changes it, run `setup.sh install --bundle <new bundle dir>` again.
- Proof before the host: `deploy/proofs/update/update-proof.sh` (needs docker).
