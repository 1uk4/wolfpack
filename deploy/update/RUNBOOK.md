# Root hosts: updates

One update mechanism: the release bundle. The same download, verify, switch, restart, health check and rollback that user installs run; on a root host the root oneshot `wolfpack-update@.service` does it. `$S` is `deploy/update` of the release checkout. `<name>` is a wolf name from `/etc/wolfpack/wolves/`. Every host step needs the owner's confirmation.

## What to know
- The workerd user can start `wolfpack-update@run.service` and `@rollback.service` through polkit and nothing else. That means it can trigger an update or a rollback of the version already published. This is accepted.
- The request file (`/var/lib/workerd-wolves/update-request.json`: channel, force, clearFailed) is parsed, never executed. It is read once, without following links, at most 1 KiB, owned by the workerd user, and deleted as it is read. A start with no request file is a plain run (no force).
- `setup.sh install` takes the bundle TARBALL, verifies its sha256, unpacks it into a root-only staging dir and only then copies `updater-root-core.mjs` out. Root never runs code that was not verified. After a release that changes the core, run `setup.sh install` again.
- An update waits up to 30 minutes for working wolves (the oneshot drains them over `/run/wolfd-<name>/serve.sock`); "Restart now" ends the wait. Until `setup.sh install` has installed a core that does this, workerd still refuses an update while a wolf is busy.
- Paths inside the bundle (`/opt/wolfpack/wolfpack/`): `hubd/hubd.mjs`, `console/`, `workerd.mjs`, `workerd/wolfd-unit.sh`, `workerd/updater-root-core.mjs`, `wolfd/launch.sh` (which execs `wolfd/wolfd.mjs` and refreshes the den extensions from `extensions/`).
- `wolfd@` is one shared template: `setup.sh unit wolfd` changes what every wolf runs on its next start.
- The oneshot restarts the wolves that run now or are enabled: a wolf that is enabled but stopped IS started by an update. A wolf that is stopped and disabled is left alone.
- There is no auto-update on a root host: it updates when the owner asks.

## Set up a host
The host already runs hubd, `wolfd@<name>` and workerd-wolves. Nothing live restarts in these commands.
```
mkdir -p /root/update-backup && cp -a /etc/systemd/system/hubd.service /etc/systemd/system/workerd-wolves.service /etc/systemd/system/wolfd@.service /etc/polkit-1/rules.d /etc/wolfpack /root/update-backup/
$S/setup.sh --dry-run install          # read what it would do; the channel manifest gives the bundle and its sha256
$S/setup.sh install                    # or: install --bundle-file $BUNDLE --sha256 $SHA
$S/setup.sh dry-run-update             # manifest, download, verify, unpack; no switch, no restart
```
Then move the units onto the bundle path, one at a time, each while idle: `$S/setup.sh unit hubd && systemctl restart hubd`, `$S/setup.sh unit wolfd && systemctl restart wolfd@<name>`, and last `$S/setup.sh unit workerd && systemctl restart workerd-wolves`. When all three run the bundle path, `/opt/wolfpack/update/cutover-complete` is written and `update.run` and `update.rollback` work. Check `curl -fsS http://$HUBD_HOST:$HUBD_PORT/healthz` and `curl -fsS http://127.0.0.1:$WORKERD_PORT/healthz`.

To undo a unit: `$S/setup.sh unit <hubd|wolfd|workerd> --revert` and restart it (the marker is removed, so the host cannot be updated remotely until the unit is back). `$S/setup.sh uninstall` removes the oneshot and the polkit rule; `unit-backup/` and `versions/` stay.

## Update
Press Update on the machine's card in the console, or `wolfpack update apply <machine>`. By hand on the host:
```
systemctl start wolfpack-update@run.service
journalctl -fu 'wolfpack-update@run.service'
cat /opt/wolfpack/update/status.json
```

## Roll back
Before going back to a release without the locked helper, follow [Before you take Wolfpack back to 0.2.1](../../packages/helper/install.md#before-you-take-wolfpack-back-to-021): decline the waiting helper calls and remove every wolf's helper connections.

An unhealthy new version is rolled back automatically (`state: rolled-back`). To go back to the previous version yourself: Roll back in the console, `wolfpack update rollback <machine>`, or on the host:
```
systemctl start wolfpack-update@rollback.service
journalctl -u 'wolfpack-update@rollback.service' -n 50 --no-pager
readlink /opt/wolfpack/wolfpack        # the version now running
```
If it ends `failed` with `rollback-unhealthy` (both versions broken): `ln -sfn versions/<last-good> /opt/wolfpack/wolfpack && systemctl restart hubd wolfd@<name> workerd-wolves`.

## Notes
- Only one oneshot runs at a time (`flock` plus the updater's own lock); a second start exits at once.
- The oneshot's timeout (60 min) is the worst case of restarts, health and a second leg back; the arithmetic is in `wolfpack-update@.service`.
- A test manifest can be set with `WOLFPACK_UPDATE_MANIFEST_URL` in `/etc/wolfpack/update.env` (loopback or github.com only, root-owned 0600; never taken from the request file). The unhealthy cases are exercised by the Docker update proof.
- Leftover units from before the first switch: see step 8 of `docs/design/one-update-path-root-cutover.md`.
