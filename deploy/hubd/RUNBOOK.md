# Deploy hubd on my-hub (ticket work-wolfpack-gctZOIO)

Prepared, NOT yet run. Run only after owner confirmation. Never print `/etc/wolfpack/hubd.env` or tokens.

The standalone `hubd.mjs` bundle on the host still takes `hubd serve|pair|tokens|export|import|kb-backfill|kb-retire|rebuild`, and the commands below use it. The `wolfpack` CLI equivalents are `wolfpack hub serve|export|import|kb-backfill|kb-retire|rebuild` and `wolfpack device pair|ls|revoke|owner` (docs/architecture/cli.md).

## Target state
| | |
|---|---|
| user / group | `hubd` / `hubd` (system, nologin). Never a wolf user |
| bind | Tailscale IP `<tailnet-ip>` only, port **3150** (3141 was the legacy wolfpack-agent, retired 2026-11-06; never use 3141) |
| unit | `/etc/systemd/system/hubd.service`: `After=tailscaled`, `Type=notify` with `WatchdogSec=30s` (a hub whose event loop stops pinging is killed and restarted), `Restart=on-failure`, hardened (see file). Install the bundle that sends READY=1 BEFORE this unit: an older hubd never sends it, so its start times out after `TimeoutStartSec=300`. Order and rollback: section 4b |
| env | `/etc/wolfpack/hubd.env`, root:root 600 |
| code | `/opt/wolfpack-hubd/releases/<ts>-<sha>/hubd.mjs`, symlinks `current` and `previous` (node: `/usr/bin/node` v22) |
| data | `/var/lib/hubd` (0700): ledger, registry, tokens, `kb-rev`, `run`, hub-owned `kb/base`, `kb/ops` |
| KB | `/var/lib/hubd/kb/base/domains`, a real hubd-owned directory (the hub curator writes it; no wolf home is involved) |
| contributions / receipts | `/var/lib/hubd/kb/ops/{contributions,receipts}/<wolf>/` (curator lanes, under the data dir) |

> **The separate librarian wolf is gone (deleted 2026-11-06); if your host still has its unit (`<librarian-wolf-unit>`), it should stay stopped.** KB curation runs inside hubd (`HUBD_CURATOR=1`, section 8). The unit and `setup.sh` no longer mention any wolf path: no `/home` binds, no inbox/receipts lanes, no `--hub-writes` / `wolfpack-work` group, no `--wolf` / `--work-user` (the flags are accepted and ignored with a warning, so old command lines still run).

### How access works
- hubd runs as `hubd` and owns everything it touches under `/var/lib/hubd` (0700): ledger, registry, tokens, `kb/base/domains` (KB and work dirs), `kb/ops` (contribution lanes and receipts), `sections/`. The unit's only writable path is `ReadWritePaths=/var/lib/hubd`; `ProtectSystem=strict` + `ProtectHome=tmpfs` hide the rest. Nothing is bound from a wolf's home, so no wolf-owned path can make the start fail with `226/NAMESPACE`.
- **UMask=0022**; the data dir is 0700 so nothing inside it is reachable by other users; `tokens.json` is written 0600 explicitly.
- `setup.sh setup` creates `kb/base/domains` as a real hubd-owned directory and **refuses** if `kb/base` or `domains` is a symlink (the old layout into a wolf's home; migrate by section 8 step 2).
- **Unit and drop-ins.** `setup` writes the unit and removes the obsolete drop-ins: `work-writes.conf`, `work-writes.conf.disabled-*` / `.off-*`, and `curator-local.conf` (only if it contains nothing but `BindReadOnlyPaths=` / `BindPaths=` / `ReadWritePaths=` lines; if it has anything else it is kept and a warning prints). `install` (what a release deploy runs) does the same **once**, when the installed unit still has a `/home` path in `BindReadOnlyPaths=` / `BindPaths=` / `ReadWritePaths=`: it replaces the unit from the bundle's `hubd.service`, deletes those drop-ins, runs `daemon-reload`, and the restart that `install` already does applies it. A unit without `/home` paths is left untouched, so a hand-tuned unit is not overwritten on every deploy.
- Legacy non-curator mode (hub-written lanes in a wolf's inbox, `HUBD_INBOX_ROOT` / `HUBD_RECEIPTS_ROOT`) is gone from setup. If `/etc/wolfpack/hubd.env` still sets them, `setup` warns; remove both lines (the curator refuses to start with them).

**Migrating an existing my-hub unit (as root, once; a hubd release deploy does this by itself, this is the manual equivalent):**
```
/opt/wolfpack-hubd/setup.sh --dry-run setup --bind <tailnet-ip> --port 3150   # shows the unit rewrite and the drop-ins it removes; changes nothing
/opt/wolfpack-hubd/setup.sh setup --bind <tailnet-ip> --port 3150
systemctl restart hubd
systemctl cat hubd | grep -E '/home|ReadWritePaths|BindPaths'                   # only ReadWritePaths=/var/lib/hubd
systemctl show hubd -p DropInPaths                                              # empty (curator-local.conf and work-writes.conf* gone)
journalctl -u hubd -n 20 --no-pager                                             # listening, no errors
```
**Roll back the unit:** restore the previous unit/drop-ins from the copy noted before the change (`cp -a /etc/systemd/system/hubd.service /root/hubd.service.bak-<date>` and `cp -a /etc/systemd/system/hubd.service.d /root/hubd.service.d.bak-<date>` first), then `systemctl daemon-reload && systemctl restart hubd`. The old the librarian `/home` binds only work if that home still exists; without it use the saved `curator-local.conf` drop-in instead.
- Machine name: `WOLFPACK_MACHINE` (my-hub: `my-hub`) names the machine hubd runs on; it is shown on `/healthz` so the console's pack panel puts the hub on that machine's card. Set the same value in workerd's env. Default: the OS hostname.
- Contributions: hubd stores them in `/var/lib/hubd/kb/ops/contributions/<wolf>/`, the hub curator sweeps them and writes receipts to `/var/lib/hubd/kb/ops/receipts/<wolf>/` (the link relays them to workers). Other env hubd reads: `HUBD_PUBLIC_URL`, `HUBD_CONSOLE_URL`, KB poll/settle (`kbPollMs`, `kbSettleMs`) and relay/link timers are code options with defaults, not env vars. **Removed in ticket 11:** `HUBD_API_KEY` and the `X-Wolfpack-Actor` header no longer exist; `hubd serve` refuses to start while `HUBD_API_KEY` is set, so delete it from `/etc/wolfpack/hubd.env`. Only per-device tokens (`hubd pair`) authenticate; clients use `WOLFPACK_HUB_TOKEN`.

## 0. Build (Mac)
```
ONNXRUNTIME_NODE_INSTALL=skip npm ci && npx tsc --build
node deploy/hubd/build-bundle.mjs /tmp/hubd-bundle     # prints the sha256 of hubd.mjs
node /tmp/hubd-bundle/hubd.mjs | head -2               # expect "usage:"
```
## 1. Preflight (read-only, ssh as in your ops notes)
```
node --version; command -v node                       # /usr/bin/node, >= 22
tailscale ip -4; systemctl is-active tailscaled
ss -ltnp | grep -E ':(3141|3150)\b'                   # 3141 must be empty (agent retired 2026-11-06); 3150 free before first start
id hubd; ls -d /etc/wolfpack /opt/wolfpack-hubd /var/lib/hubd   # all absent on first run
stat -c '%a %U %n' /var/lib/hubd /var/lib/hubd/kb/base/domains            # hubd-owned, 700 / 755 (a symlink here is the old layout: setup refuses)
```
A symlink at `/var/lib/hubd/kb/base/domains` means the old layout into a wolf's home: migrate it first (section 8 step 2).

## 2. Copy (staging only)
```
S="ssh -i ~/.ssh/wolfpack -o IdentitiesOnly=yes -o IdentityAgent=none"
rsync -a --delete -e "$S" /tmp/hubd-bundle/ root@<tailnet-ip>:/root/hubd-stage/bundle/
rsync -a --delete -e "$S" deploy/hubd/ root@<tailnet-ip>:/root/hubd-stage/deploy/
```
## 3. Dry run, then real (on my-hub as root)
```
cd /root/hubd-stage/deploy
./setup.sh --dry-run setup --bind <tailnet-ip> --port 3150 --wolf <wolf>
./setup.sh --dry-run install --bundle /root/hubd-stage/bundle
# review; any "WOULD FAIL" line must be resolved. Then:
./setup.sh setup --bind <tailnet-ip> --port 3150 --wolf <wolf>      # add --hub-writes only if the owner wants work writes
./setup.sh install --bundle /root/hubd-stage/bundle
systemctl start hubd
```
`setup` stops with an error, before it creates users, dirs or the unit, if node is not in /usr/bin|/usr/local/bin, port 3150 is held by anything but hubd, an existing env file has a bad port/host, or `kb/base` / `kb/base/domains` is a symlink (the symlink check runs after the hubd user and the data dir are created, but before `domains/`, the env file and the unit). It then creates the hubd user, the data dirs and an empty hubd-owned `domains/`, writes the unit (`ReadWritePaths=/var/lib/hubd`, no `/home` binds) and deletes obsolete drop-ins. `install` smoke-tests the bundle; on an unit that still has `/home` paths it first backs up the unit (`hubd.service.bak-<ts>`) and the drop-ins (`/opt/wolfpack-hubd/unit-backup-<ts>/`), replaces the unit (fatal on any error; drop-ins are removed only after the new unit is verified), then flips `current` atomically (rename), keeps 5 releases, restarts hubd only if already active.

## 4. Verify
`WOLFPACK_KB_WRITER=1` (in `hubd.env`, from `hubd.env.example`) turns off the worker-mirror write guard (`@wolfpack/kb` mirror-guard): hubd (and, until its retirement on 2026-11-06, the my-hub `wolfpack-agent`) writes the KB tree on purpose. Never set it on Mac workers.
```
systemctl is-active hubd; journalctl -u hubd -n 30 --no-pager        # "hubd listening on http://<tailnet-ip>:3150"
journalctl -k | grep -i seccomp                                      # nothing about hubd (a filtered call would show up here); also check journalctl -u hubd -p err
ss -ltnp | grep -E 'hubd|:3150'                                      # ONLY <tailnet-ip>:3150; no 0.0.0.0, *, or [::]
ps -o user= -p "$(systemctl show -p MainPID --value hubd)"            # hubd (never a wolf user)
stat -c '%U:%G %a' /etc/wolfpack/hubd.env                            # root:root 600
curl -s -o /dev/null -w '%{http_code}\n' http://<tailnet-ip>:3150/v1/wolves                # 401: up, tokens enforced (no unauthenticated health route)
curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3150/v1/wolves                # 000: not on loopback
# as the hubd user (outside the sandbox these test plain file permissions)
runuser -u hubd -- test -w /var/lib/hubd/kb/base/domains && echo kb-write ok
systemctl cat hubd | grep -c /home                                  # 0: no wolf paths in the unit; also no drop-ins (systemctl show hubd -p DropInPaths)
# the unit file itself:
systemd-analyze verify /etc/systemd/system/hubd.service              # no output = ok (warnings about /opt/.../current before install are expected)
systemctl is-active <librarian-wolf-unit>                                     # unit gone (the separate librarian wolf is deleted): expect inactive / 'could not be found'
```
After the first contribution: `stat -c '%U %a' /var/lib/hubd/kb/ops/contributions/<wolf>/*` (or `_processed/`) is `hubd 644`.

## 4b. Notify/watchdog deploy and rollback (ticket work-wolfpack-94pN3co)
The unit moves from `Type=simple` to `Type=notify` + `WatchdogSec=30s` + `WatchdogSignal=SIGKILL` + `NotifyAccess=all`. hubd spawns `systemd-notify READY=1` once it listens, then `systemd-notify WATCHDOG=1` every 15 s from its main event loop. A frozen loop stops the pings and systemd kills hubd and restarts it. Restarts repeat forever by design (see the unit comments). On my-hub as root, in this order.

**Which setup.sh.** Every `setup.sh` call in this section, deploy and rollback, uses the staged copy from section 2: `D=/root/hubd-stage/deploy` (copied from the NEW checkout), never a `setup.sh` lying around in `/opt/wolfpack-hubd/`. Reason: `setup` writes the unit from `$HERE/hubd.service`, the template in the same directory as the `setup.sh` you run (`HERE` at setup.sh line 25, `write_unit "$HERE/hubd.service"` at line 170). `install` copies only `hubd.mjs`, `RUNBOOK.md` and `VERSION` into a release, so nothing keeps `/opt/wolfpack-hubd/setup.sh` up to date: it can be stale and would write the old `Type=simple` unit. `rollback` reads no template (it only swaps the `current`/`previous` symlinks), so any copy would do. The staged one is used there too, so there is only one copy to think about.

**Deploy**
1. **Staged check first** (the live hub is untouched). `systemd-notify` must exist, and a throwaway unit with the same user and the same hardening as `hubd.service` must be able to notify from a child process. The `-p` list below is every `[Service]` sandboxing line of `deploy/hubd/hubd.service` (user, capabilities, filesystem, devices, kernel, namespaces, address families, syscall filter). Left out on purpose: `ReadWritePaths=/var/lib/hubd`, `StateDirectory`, `EnvironmentFile`, `UMask` and the `ExecStartPre` guards, because none of them affects how `systemd-notify` reaches `/run/systemd/notify`. If the unit gains a hardening line, add it here too.
   ```
   command -v systemd-notify && systemd-notify --version | head -1    # systemd >= 246 (sd_notify_barrier)
   systemd-run --unit=notify-check -p Type=notify -p NotifyAccess=all -p WatchdogSec=30s -p User=hubd -p Group=hubd \
     -p NoNewPrivileges=yes -p CapabilityBoundingSet= -p AmbientCapabilities= \
     -p ProtectSystem=strict -p ProtectHome=tmpfs -p PrivateTmp=yes -p PrivateDevices=yes \
     -p ProtectKernelTunables=yes -p ProtectKernelModules=yes -p ProtectKernelLogs=yes -p ProtectControlGroups=yes \
     -p ProtectClock=yes -p ProtectHostname=yes -p RestrictSUIDSGID=yes -p RestrictNamespaces=yes -p RestrictRealtime=yes \
     -p LockPersonality=yes -p 'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX' -p SystemCallArchitectures=native \
     -p SystemCallFilter=@system-service -p SystemCallErrorNumber=EPERM \
     sh -c 'systemd-notify READY=1; sleep 5'
   systemctl is-active notify-check     # "active" within the 5 s; systemd-run itself returns only once READY arrived
   journalctl -u notify-check --no-pager   # no "Got notification message from PID ..., but reception only permitted for ...", no EPERM
   ```
   Check the `-p` names against `man systemd-run` / `man systemd.exec` / `man systemd.service` on the host before running (written on a Mac, not run). If the unit hangs in `activating` and then times out, stop: the notify path is broken, and installing this unit would make hubd restart forever. The unit cleans itself up after `sleep 5`.
2. **Install the bundle:** `$D/setup.sh install --bundle /root/hubd-stage/bundle` (the new hubd sends READY only when it runs under `Type=notify`; under the old `Type=simple` unit it has no `NOTIFY_SOCKET` and sends nothing, so this step is safe on its own). `install` does **NOT** refresh the unit. `migrate_old_unit` (`setup.sh` lines 178-196) rewrites the unit only when it still has a `/home` path in `BindReadOnlyPaths=` / `BindPaths=` / `ReadWritePaths=` (the grep at line 181). It returns early for the current unit, so the unit stays `Type=simple` after `install` (the calls are at lines 207 and 216).
3. **Back up the unit, confirm the template, then rewrite the unit** with the staged `setup.sh` (see "Which setup.sh" above):
   ```
   D=/root/hubd-stage/deploy
   grep '^Type=' "$D/hubd.service"                                  # must print Type=notify; anything else is a stale copy: stop
   cp -a /etc/systemd/system/hubd.service /root/hubd.service.bak-$(date -u +%Y%m%dT%H%M%SZ)
   "$D/setup.sh" --dry-run setup --bind <tailnet-ip> --port 3150  # review: it must name $D/hubd.service as the template
   "$D/setup.sh" setup --bind <tailnet-ip> --port 3150            # rewrites the unit from $D/hubd.service, runs daemon-reload
   grep '^Type=' /etc/systemd/system/hubd.service                   # Type=notify
   ```
4. **Reload and restart:** `systemctl daemon-reload && systemctl restart hubd`. With `Type=notify` the restart returns only once hubd sent READY, or once 300 s have passed.
5. **Verify:**
   ```
   systemctl show hubd -p Type,WatchdogUSec,NotifyAccess,WatchdogSignal   # notify, 30s, all, 9 (SIGKILL)
   systemctl status hubd --no-pager                                          # active (running)
   journalctl -u hubd -n 30 --no-pager | grep -E 'listening|systemd notify'  # "hubd: systemd notify: READY=1 sent; watchdog every 15s"
   ```
   hubd logs that line once, after the first notify that succeeded. A `hubd: systemd-notify ... failed: ...` line means the path is broken: roll back (below).
6. **Start time against `TimeoutStartSec=300`.** Measure from the journal of recent deploys: the time from systemd's `Starting ...` line to `hubd listening on`, e.g. `journalctl -u hubd -o short-precise --since -14d | grep -E 'Starting .*Wolfpack hub|hubd listening on'` (older systemd logs `Starting Wolfpack hub (hubd)...`, newer `Starting hubd.service - Wolfpack hub (hubd)...`; the pattern matches both). Write the worst case here: **start-to-listening: unmeasured** (not run yet; replace with the measured seconds). If it gets anywhere near 300 s, raise `TimeoutStartSec` before deploying.
7. Optional freeze test: `kill -STOP $(systemctl show -p MainPID --value hubd)`. Within ~30 s the journal shows `Watchdog timeout (limit 30s)!`, then `Killing process ... with signal SIGKILL` and a restart. `systemctl is-active hubd` is back to `active`.

**Rollback** (the unit and the bundle together). An older bundle never sends READY. Under the new unit every start then waits the full 300 s, times out, restarts and loops. So never roll back only the bundle while the notify unit is installed, and keep this order: unit first, then `daemon-reload`, then the bundle. `setup.sh rollback` restarts hubd itself when it is active (setup.sh lines 227-236). Run before the reload, that restart would still use the loaded notify unit: the old bundle never sends READY, the start hangs 300 s and loops.
```
D=/root/hubd-stage/deploy                                              # same staged setup.sh as the deploy (see "Which setup.sh")
cp -a /root/hubd.service.bak-<ts> /etc/systemd/system/hubd.service     # 1. the Type=simple unit saved in step 3
systemctl daemon-reload                                                 # 2. load it BEFORE anything restarts hubd
systemctl show hubd -p Type                                             #    simple
"$D/setup.sh" rollback                                                  # 3. bundle: swap current and previous; restarts hubd only if active
systemctl is-active hubd || systemctl start hubd                        # 4. rollback skips the restart when hubd is not active: start it by hand
```
If only the unit is the problem (keep the new bundle), skip step 3 and run `systemctl restart hubd` after step 2. A hub caught in the start loop shows `activating`, not `active`, so `rollback` will not restart it; step 4 covers that.
The other way round works: a notify-aware bundle under the old `Type=simple` unit runs fine, because without `NOTIFY_SOCKET` it sends nothing.

## 5. Register, pair, go online (host `<mac-host>`, wolf `<wolf>`, domains personal, acme, wolfpack)
workerd announces wolves by **name** (`<wolf>`), not by id (ddkyhT). Wolves must be registered, with their domains, before the Mac connects; order: domains → host → wolves → pair → workerd.

1. A console (owner) token for the pack calls. On my-hub (single-use, 10 minutes):
```
umask 077; runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs pair --kind console --data-dir /var/lib/hubd
H=http://<tailnet-ip>:3150
TOKEN=$(curl -sS -H 'Content-Type: application/json' -X POST $H/v1/pair -d '{"code":"<code>","label":"<admin-user>","kind":"console"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')   # keep in the shell, never echo
A="Authorization: Bearer $TOKEN"; J='Content-Type: application/json'
```
2. Register (each returns 201):
```
for d in personal acme wolfpack; do curl -sS -H "$A" -H "$J" -X POST $H/v1/workspaces -d "{\"name\":\"$d\"}"; echo; done
M="If-Match: $(curl -sS -D - -o /dev/null -H "$A" $H/v1/pack | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"   # pack writes send the pack ETag; re-read it after each write
curl -sS -H "$A" -H "$J" -H "$M" -X POST $H/v1/machines -d '{"name":"<mac-host>"}'
M="If-Match: $(curl -sS -D - -o /dev/null -H "$A" $H/v1/pack | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
curl -sS -H "$A" -H "$J" -H "$M" -X POST $H/v1/wolves -d '{"name":"<wolf>","machine":"<mac-host>","roles":{"personal":"contributor","acme":"contributor","wolfpack":"contributor"}}'
curl -sS -H "$A" $H/v1/wolves
```
3. Pair the Mac (single-use code for exactly this host id). On my-hub:
```
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs pair --kind worker --host-id <mac-host> --data-dir /var/lib/hubd
```
   On the Mac, within 10 minutes: `workerd pair http://<tailnet-ip>:3150 <code>` (writes `~/.wolfpack/workerd/hub.json`, mode 0600; plain http is accepted inside Tailscale only; workerd prints a warning).
4. Start workerd on the Mac as usual. `runWorkerd` reads `hub.json` at startup (`packages/workerd/src/core/run.ts:61-71`, called from `bin/workerd.ts`) and opens the link.
5. Online check (there is no GET for presence):
   - `curl -sN -m 20 -H "$A" $H/v1/events` shows a `wolf.state-changed` frame (`data: {wolf: "<wolf>", machineId, state: "online"}`) when the Mac links up; for a Mac that is already linked, read `GET /v1/wolves/<wolf>` (its `state`);
   - `journalctl -u hubd --since "5 min ago"` has no `rejected wolves` / `not registered` lines for `<mac-host>`; workerd on the Mac logs `hub link: online (host <mac-host>)`, and `ss -tnp state established '( sport = :<HUBD_PORT> )'` on the hub host (the `HUBD_PORT` you set; 3150 on my-hub) lists the Mac's connection.

## 5b. Pair a phone or laptop, revoke a device (P2)
Each device gets its own revocable `browser` token. Set `HUBD_PUBLIC_URL` (hubd.env or the shell running `hubd pair`) to the base URL the PHONE reaches the hub at, including any prefix, e.g. `https://my-hub.example.ts.net/hub`; set `HUBD_CONSOLE_URL` on the serve side so the hub's `/pair` page hands the token to the console (`<console>/pair#token=...`; the fragment never reaches a server or a log).
```
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs pair --kind browser --label "My iPhone" --data-dir /var/lib/hubd
```
It prints a QR code and the plain link `<HUBD_PUBLIC_URL>/pair?code=<one-time code>`. Scan it (or open the link), tap Pair. The code is single-use and expires after 10 minutes; `--label` names the device (default `Browser <date>`) and shows in `hubd tokens list` with kind `browser`, `lastUsed`. `--url` overrides `HUBD_PUBLIC_URL` for one call. The code is a secret until used: do not paste the QR into chats. The hub's pairing page posts to the relative path `v1/pair`, so it works behind a proxy that strips `/hub`.
Revoke a lost device (effective on its next request; open event streams are closed):
```
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs tokens list --data-dir /var/lib/hubd
runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs tokens revoke tok-xxxxxxxxxx --data-dir /var/lib/hubd
```
**Pair rate limit and the proxy:** failed exchanges are limited per socket peer address (10 failures per minute, then 429). Behind `tailscale serve` (or any local reverse proxy) every request arrives from 127.0.0.1, so the bucket is GLOBAL: someone guessing codes can lock out your own pairing for a minute. Codes are 96-bit random, so guessing is not a real risk; just retry after a minute. `X-Forwarded-For` / `Tailscale-User-Login` are deliberately not trusted (no trusted-proxy flag yet).
The hub warns at startup when `HUBD_CONSOLE_URL` is plain http on a non-loopback host.
The console is a static app served by hubd (next section): each browser calls `/v1` with its own paired token, and there is no console server with a `WOLFPACK_HUB_TOKEN` of its own (the old server's `GET /api/health` is gone; probe hubd's unauthenticated `/healthz`). A browser without (or with a revoked) token gets 401 and is sent to `/pair`.

### Hosting the console (`HUBD_STATIC_DIR`, work-wolfpack-HGo7YBr)
hubd serves the static console at `/` from `/opt/wolfpack-console/current` (the `console` release; no console service). The unit file sets `Environment=HUBD_STATIC_DIR=/opt/wolfpack-console/current`. hubd no longer refuses to start when the directory has no `index.html` (a hub-first deploy, or a console rollback or uninstall, cannot take the hub down): it logs one warning, serves the API normally and answers `/` with 503 "Console not installed" until the files appear (checked per request, no restart). **Owner step by hand on switch day:** (1) copy the new `hubd.service` to `/etc/systemd/system/` (replace `@NODE@` as setup does), `systemctl daemon-reload && systemctl restart hubd`; (2) install the console release (`deploy/console/RUNBOOK.md`: `setup.sh setup`, `setup.sh install --bundle`); (3) `curl -s http://<HUBD_HOST>:<HUBD_PORT>/` returns the html shell. **The old Node `console.service` runs from the same `/opt/wolfpack-console/current`**, so installing the static bundle replaces what that service runs: stop it first (`systemctl disable --now console`). Rollback to the Node console = flip `current` back to the Node release (`setup.sh rollback`, while it is still `previous`) and start `console.service`. `hubd pair --kind browser` then prints `<url>/#/pair?code=...`.

### Ordered tag-set deploy (`deploy-set.sh`, work-wolfpack-bw18V6v)
`deploy/release/deploy-set.sh <X.Y.Z> [--wolf <name>]... [--skip <component>]... [--dry-run]` (as root) deploys one tag across the host in dependency order: hubd, then workerd, then each wolfd, then console. Each step runs `deploy-release.sh`, then probes: hubd = `GET /healthz` answers 200 (no auth), console = `GET /` on the hub answers 200 with html (no console service), the others = `systemctl is-active`. A failed hubd, workerd or console probe points that component's `current` back at `previous`, restarts its unit (the console has none) and stops (exit 3); later components are never touched. A failed wolfd probe exits 4 (`deploy-release.sh` already swapped its `release` dirs back). A failing `deploy-release.sh` stops the run with its own exit code. Old hubd releases also serve `/healthz`, so rolling back through the script works.

## 6. Rollback / removal
- Bad release: `./setup.sh rollback` (swaps `current` and `previous`). If the `Type=notify` unit is installed and `previous` predates the watchdog, revert the unit FIRST and `daemon-reload` before running `rollback` (section 4b, Rollback): `rollback` restarts an active hubd under whatever unit is loaded.
- Remove hubd (no wolf dirs are involved): `./setup.sh --dry-run uninstall`, then `./setup.sh uninstall`. It keeps `/var/lib/hubd`, the env file and the user; `uninstall --purge` removes them too (stop first and back the state up if it matters). **`hubd export` does not work on my-hub**: its tree walk refuses symlinks (`refusing to export a symlink: kb/base/domains`, `export.ts walk`), so it fails safely and never reads the librarian's KB, but it also produces no backup. Back up with the service stopped; hubd is always restarted, even if tar fails:
```
systemctl stop hubd
( umask 077; tar --one-file-system -C /var/lib -cpf /root/hubd-state.tar hubd ); rc=$?
systemctl start hubd
[ "$rc" -eq 0 ] && echo "backup ok" || echo "BACKUP FAILED (tar rc=$rc); hubd restarted" >&2
```
(GNU tar stores the `domains` symlink as a link, not its contents; the tar holds tokens, so it is created 0600.) Restore, with hubd stopped and `/var/lib/hubd` moved aside: `tar -xpf /root/hubd-state.tar -C /var/lib` as root (`-p` and root's default `--same-owner` keep owner hubd:hubd and the 0700/0600 modes), then `systemctl start hubd`.
- **Work write idempotency is not exported.** `hubd export` skips `link/`, so `link/work-idempotency.jsonl` (the first answer per `Idempotency-Key`, kept 7 days, `work-idempotency.ts`) is lost on export/import or a move to a new data dir. A wolf whose outbox (`<den>/factory/work-outbox`) still holds a write that already landed before the move would then apply it a second time. Before exporting or migrating, check every wolf's outbox is empty (hub reachable, no `*.json` left in it). The tar backup above keeps `link/`, so a restore from it keeps the keys.
- Setup sets no ACLs and touches no wolf dirs, so there is nothing outside `/var/lib/hubd`, `/opt/wolfpack-hubd` and `/etc/wolfpack` to undo.

## 7. Merge the legacy work store into hubd (`hubd work-import`, ticket work-wolfpack-MMeb8jJ)
Until the old wolves are repointed to the hub, work is written in two places: hubd's store (`/var/lib/hubd/ledger/work-events.jsonl` + the work dirs behind the `kb/base/domains` symlink) and the legacy store (`/var/lib/workerd-kb/domains/<d>/work/*.md` + `/var/wolfpack/kb/work/ledger/work-events.jsonl`, written by the legacy wolfpack-agent, retired 2026-11-06; the store is archived at `/root/archive-work-20261106`, so no new legacy writes). `work-import` merges legacy into hubd; the legacy paths are only read. What it does:
- **Ledger:** legacy migration duplicates are collapsed first (exact copies; the same note text on the same item, first one kept; an event equal to the previous one of the item ignoring `at`; a `staged` to the stage the item already has; a stage change is never dropped; an item whose folded state would change is kept whole). The result is diffed against hubd's ledger (sha256 of the canonical event, as a multiset) and the missing events are merged in: each source keeps its own order, the heads are compared by `at`, hubd's 5+ events are never touched or reordered. Events with a non-date `at` are skipped and counted (they would make the fold throw).
- **Files:** legacy-only `.md` are copied; for items in both, the file with the newer effective `updated` wins (tie: the one matching the merged ledger's stage, else hubd's is kept and listed as a conflict); hubd-only files are never deleted.
- **Seed:** a file whose id the merged ledger never mentions gets synthetic events (`by: hubd-work-import-seed`) so hubd's ledger-only write path knows it. On the 2026-11-03 data this is 0 items (the legacy ledger already covers all 459 hubd-only files), the step is a safety net. A file whose id is in the ledger (even deleted) is never seeded.
- It takes the work-writer lock (even for `--dry-run`), so it **refuses while hubd runs**. Run it as the `hubd` user so new files get the right owner. Unreadable files abort the run; malformed ones are skipped and counted. A dry run writes exactly one file, the list of dropped duplicates (`/var/lib/hubd/backups/work-import-dryrun-<stamp>-dropped.tsv`); a real run puts it in its backup dir (`dropped-duplicates.tsv`).
All commands on my-hub as root:
```
N="runuser -u hubd -- /usr/bin/node /opt/wolfpack-hubd/current/hubd.mjs"
LEG_L=/var/wolfpack/kb/work/ledger/work-events.jsonl; LEG_D=/var/lib/workerd-kb/domains
ARGS="--from-domains $LEG_D --from-ledger $LEG_L --data-dir /var/lib/hubd --domains personal,wolfpack"

# 0. read-access pre-checks AS hubd (a permission problem aborts the import anyway; find it first)
runuser -u hubd -- test -r $LEG_L && echo ledger readable
runuser -u hubd -- ls $LEG_D/wolfpack/work $LEG_D/personal/work >/dev/null && echo work dirs readable

# 1. stop hubd
systemctl stop hubd

# 2. back up. The tar of /var/lib/hubd holds only the kb/base/domains SYMLINK, so also copy the real work dirs and the ledger
B=/root/hubd-pre-work-import-$(date +%Y%m%d-%H%M%S); mkdir -p "$B"
( umask 077; tar --one-file-system -C /var/lib -cpf "$B/hubd-state.tar" hubd )
for d in personal wolfpack; do mkdir -p "$B/work/$d"; cp -a /var/lib/hubd/kb/base/domains/$d/work/. "$B/work/$d/"; done   # cp follows the symlink
ls "$B/work/wolfpack" | wc -l                                                          # expect ~484 (before import)
# (the import also makes its own copy under /var/lib/hubd/backups/work-import-<stamp>/ before writing)

# 3. dry run: writes nothing but the dropped-duplicates list
$N work-import $ARGS --dry-run
# expected on the 2026-11-03 data:
#   legacy events in scope: 3926; after collapsing migration duplicates: 3824 (dropped: exact 58, note 43, adjacent 0, noop-stage 1)
#   dedupe check ...: 0 difference(s)
#   events to append: 3824      0 events out of scope      files to add: 46      files to update: 22      conflicts ...: 1
#   seed: 0 events for 0 file-only items      malformed ledger lines: 0      skipped files: 0      items bound ... : 0
# (numbers move a little if the legacy wolves wrote since; skipped files must be 0, a non-zero value names the file)

# 4. import. The consistency check compares the ledger-only fold (what hubd writes see) with every work file on stage, title, assignee, partOf, graduated and log length
$N work-import $ARGS                       # expect: consistency check: ~530 files, 0 mismatch(es)

# 4b. idempotence: a second run, hubd still stopped, must show events to append: 0 / files to add: 0 / files to update: 0
$N work-import $ARGS --dry-run | grep -E "^(events|files)"

# 5. start hubd
systemctl start hubd

# 6. checks
systemctl is-active hubd; journalctl -u hubd -n 20 --no-pager
wc -l /var/lib/hubd/ledger/work-events.jsonl      # 5 + 3824 = 3829 (+ seed events, if any)
ls /var/lib/hubd/kb/base/domains/wolfpack/work/*.md | wc -l   # ~530 (484 + 46)
# through the console/API: work-wolfpack-0HuY8Al is a shipped feature with its ~17 children; a PATCH (note/stage) to a formerly file-only item returns 200, not 404; the 38 items the legacy ledger deleted are not listed
```

**Rollback** (only valid BEFORE hubd takes new writes; after that, writes made since would be lost). With hubd stopped:
```
systemctl stop hubd
ls /var/lib/hubd/backups                                   # the import's own backup: work-import-<stamp>/ (ledger/ + kb/base/domains/<d>/work/)
S=/var/lib/hubd/backups/work-import-<stamp>                # fill in the stamp
cp -p $S/ledger/work-events.jsonl /var/lib/hubd/ledger/work-events.jsonl                 # the pre-import ledger (5 events)
for d in personal wolfpack; do
  W=/var/lib/hubd/kb/base/domains/$d/work
  cp -a "$B/work/$d/." "$W/"                                # restore replaced files (and anything else that was there)
  for f in "$W"/*.md; do [ -e "$B/work/$d/$(basename "$f")" ] || rm -v -- "$f"; done   # remove files the import ADDED (not in the pre-import copy)
done
systemctl start hubd
```
(`cp -a` keeps owners and modes. The tar in `$B` is the full-state fallback.)

**Catch-up re-run** (until the old wolves are repointed; the legacy writer stays live): repeat steps 0-5 with a fresh backup in step 2. Only events and files that are new or newer in legacy are applied; events already imported, and the duplicates the collapse dropped, are not re-added, and writes made through hubd are never lost (its ledger is only added to). A few `MISMATCH` lines right after an import while legacy is live just mean "re-run". On a catch-up run a `MISMATCH` can also be legitimate: an item hubd has advanced since (its ledger is ahead of its file, or a kept hubd file is ahead of the legacy ledger) differs from its file by design; check that the ledger side is the newer one.

**Crash mid-run:** safe to re-run. Files are written first (each tmp + rename, tmp files are removed on error), the ledger last (tmp + rename), and every step is idempotent. A leftover `.<pid>.<ts>.import.tmp` in a work dir after a hard kill can be deleted.

## 8. Hub curator: KB curation inside hubd (ticket work-wolfpack-tPBXKuJ). default ON since F8
hubd can run the KB sweep itself (`packages/hubd/src/curator.ts`): `runSweepTick` on the lane `<data-dir>/kb/ops/contributions`, entries / `_registry.md` / `_digest.json` / `INDEX.md` written through `commitKb` (actor `system`, under the KB writer lock; the lock is held only around each write, never during a model or embedding call), the other KB files (ledger events, `_sections.json`, entry versions, Delivered-list rewrites) inside the same writer queue, receipts into `<data-dir>/kb/ops/receipts/<wolf>/` (the link relays them back), handled files into `_processed/`. Events on `/v1/events`: `sweep_started`, `sweep_item`, `sweep_finished` (always paired, `error` on a failed tick), plus `kb.changed` per commit. A failed commit (conflict, engine error) leaves the item in the lane with no receipt; the sweep's normal attempt counting then parks it after 3 tries. No `git commit` is made (the hub KB is not a repo).

> **DEPLOY NOTE (F8, work-wolfpack-s6JUi4E): the curator is now ON by default.** Before, hubd curated only when `HUBD_CURATOR` was set. Now an unset `HUBD_CURATOR` means on (only `0`/`off`/`false`/`no` turn it off). A hub that never set it will start curating when updated (without model credentials or Ollama a tick is skipped with one warning and failed ticks back off; a hub with custom lanes stays off unless `HUBD_CURATOR=1`). Set `HUBD_CURATOR=0` in `/etc/wolfpack/hubd.env` before the update to keep it off, or announce the flip. KB settings (`GET/PATCH /v1/kb/settings`, `knowledge.enabled`) are in `docs/architecture/knowledge.md`.

Env (`hubd.env.example`): `HUBD_CURATOR` (default on; 0 = off), `HUBD_CURATOR_POLL_MS` (60000; 0 = no timer), `HUBD_CURATOR_MODELS` (models.json path), `HUBD_EMBED_URL` / `HUBD_EMBED_MODEL`.

**Exclusion:** `<lane>/.sweep-lease` (`{owner, pid, host, at}`, O_EXCL, mtime heartbeat; stale after 2 x the tick budget or when the pid is dead on the same host). The hub takes it while the curator is on. hubd refuses to start (and skips a tick) while a fresh WOLF lease exists; a wolf-side `runSweepTick` (The librarian's timer, `kb sweep`) skips silently while the hub lease is fresh and holds a wolf lease while it runs. Dotfiles in a lane are never read as contributions.

**Startup refuses** when `HUBD_INBOX_ROOT` / `HUBD_RECEIPTS_ROOT` are set to anything but the hub defaults, or in `hubd dev`.

**Lease details and limits.**
- The lease file is published whole (temp file + `link`), never empty; an unparseable one counts as HELD for 10 s after its mtime, then as stale. A stale lease is taken over under a mutex (`.sweep-lease.takeover`), so two takers cannot both win.
- Staleness assumes ONE host and ONE clock: age is mtime vs. `Date.now()` and the dead-pid shortcut applies only when the lease's hostname is this host. `.sweep-lease*` must never be synced: add `.sweep-lease*` to the Syncthing ignores of any folder that contains a KB lane (`kb/ops/inbox`, `kb/ops/contributions`). The repo ships no ignore rules for the KB itself (add-wolf.sh copies `roles/workspace/files/stignore`, which is not in the tree), so check the live `.stignore` files by hand.
- **Restart after a crash:** a lease left by the crashed hubd is cleared at once only when its pid is dead on this host. systemd normally restarts hubd with a new pid; the old lease is then dead-pid stale and taken. A lease from a LIVE other pid or from another hostname (a restored copy, a second hubd, a wolf sweep) blocks the start with `could not take the sweep lease` until it is 2 x the tick budget old (about 40 minutes), or until you remove `<data-dir>/kb/ops/contributions/.sweep-lease` by hand after checking nobody sweeps.
- The lease covers the two kinds of SWEEP only. `kb reorg`, retire, split-fat and the sweep's tryRecoverAndRender are NOT covered: they take only the den-local KB lock and write the KB directly, bypassing `commitKb`. Do not run them against the hub's KB while the hub is live.
- **Section rebuild is a hub command and needs no stop.** hubd must be running with the curator on; all commands run on the hub host as the hubd user and talk to `127.0.0.1` (they mint a short-lived console token in the data dir and revoke it afterwards):
  1. `hubd rebuild preview <domain> --data-dir /var/lib/hubd --wait [--allow-kmeans-fallback ...]`: plans in the background (model + embedding calls, no KB lock, reads only) and writes `/var/lib/hubd/rebuild-plans/<domain>-<stamp>.json` plus the proposal `.md` beside it. Read the `.md`: it starts with the engine outcome. A section whose namer call failed is auto-titled and fails the preview (a `WARNING:` line heads the `.md`) unless `--allow-kmeans-fallback` is given; partitioner fallbacks to k-means are refused the same way. The plan JSON records the same under `engine`.
  2. `hubd rebuild apply <planId> --data-dir /var/lib/hubd`: applies EXACTLY that plan under the hub's KB lock with the curator paused (no model calls; the API keeps answering; workers and the Mac mirror get a new KB revision). It refuses (409) if the domain's entries were added, removed or edited since the plan; It also refuses (409) a malformed plan file or one whose sections base changed (a reorg) since the plan. Give the preview's flag options to `apply` (or `--expect-flags`) and they are sent as the expected flags: a plan made with other flags is refused; with none, the plan's own flags are used. If a curator tick will not stop within its wait, apply answers 409 `busy`: retry. The embedding vectors for the new sections' centroids are warmed before the lock; the result says `centroids: "missing"` with a count when some were not cached. Apply keeps an extra copy of the domain in `/var/lib/hubd/rebuild-backups/<stamp>/` (newest 5; restore does NOT read it) and prints the restore command with the `stamp` the apply returned (the `commitRebuild` restore point).
  3. `hubd rebuild restore <domain> <stamp> --data-dir /var/lib/hubd`: puts the domain's sections back. Since flat entries (work-wolfpack-N4HRh1U) a restore point is a copy of `_sections.json`; apply and restore change only that file, never an entry. Old-format restore points (made before flat entries, they carry `section:` lines) still restore. `_sections.json` is not byte-identical afterwards (member counts, the dirty flag and ordering may differ).
  `hubd rebuild list` shows plans, preview jobs and restore points. The standalone `wolfpack-kb rebuild` (offline copies only) now refuses while the hub holds the curator lease or `run/kb-writer.lock` (held whenever hubd runs, curator on or off). The commit is synchronous file work: expect the hub to be unresponsive for the length of the write (a fraction of a second for ~1000 entries).
- **Leftovers:** a crash can leave `.sweep-lease.<pid>.<hex>` and `.sweep-lease.takeover*` files in the lane directory. They are harmless (dotfiles are never read as contributions) and safe to delete; a stale `.sweep-lease.takeover` clears itself after 60 s.
- **Shutdown:** `close()` stops the timer and refuses writes that would OPEN a new item (a new entry commit, a patch, a quarantine, a reject receipt, a duplicate move) while an item that already committed is allowed to finish (its ledger append, Delivered sync, receipt and `_processed` move), so a routine restart never leaves a live entry whose contribution is unseen. It waits up to 15 s (under `TimeoutStopSec=20`), and keeps the lease until that tick has ended.
- **Commit intent (closes the old commit→append window, work-wolfpack-hHgbann / work-wolfpack-2rZ14NO):** before it commits an entry, sweep.ts writes `<dataDir>/kb/ops/pending-commit.json` (hash, entry, the exact ledger events, digests of the entry before and after the commit) and removes it after the ledger append. A crash or restart in between leaves the file; the next tick replays it under the sweep lease before it drains the lane: the events are appended if the entry is on disk as the commit wrote it (or was rewritten since, which is logged), and the file is discarded, with a log line, if the hash is already seen or the commit never landed. A corrupt or invalid file is renamed to `pending-commit.json.corrupt-<ts>`. If the replay's append itself fails, the file stays and the tick is blocked (log line `BLOCKED: could not replay the pending commit intent`) until the ledger is writable; fix that, no manual step. The file is in `kb/ops`, so it is not exported or synced. A twin-entry check after a crash is no longer needed; a `.corrupt-` file or a `discarded` log line is worth a look.

### Flat entries: `_sections.json` is the only record of the tree (work-wolfpack-N4HRh1U)
- Entries no longer carry a `section:` frontmatter line. `_sections.json` (a bare array of sections, each with `entryIds`) is the only record of which section an entry belongs to. Readers fall back to an old `section:` line when an entry still has one.
- Mirrors (workerd kb-mirror) have no `_sections.json`; they read membership from each domain's `_digest.json`.
- The digest lists entries that no section lists in an "Unplaced" bucket (`sec-<domain>-unplaced`). The sweep places them. Nothing is ever dropped.
- Moves, reorg, split, and rebuild apply/restore change only `_sections.json`. Tree saves start from the file on disk and apply only the writer's own moves, so concurrent changes are kept.
- **There is no `wolfpack kb flatten` command.** The hub strips old `section:` lines itself on idle curator ticks, and only when a domain's membership is complete. It backs up the entries first (a backup directory with a marker file), works in small chunks per tick under the KB writer lock, removes exactly the one line atomically, and verifies each file; on a mismatch it restores from the backup and stops. It is idempotent (a rerun is a no-op) and writes one summary log line per tick.
  - Backup: `<den-local>/section-line-backup/<run id>/` (run id is a UTC timestamp such as `2026-12-01T00-00-00-123Z`, with `-N` appended if the directory exists). Files are `<domain>__<entryId>.md` (`-N` before `.md` on a collision). The marker file `STRIP-BACKUP.json` is written before any file is copied. 20 entries per tick.
  - Summary log line: `sweep: stripped the section: line from N entries (backup: <dir>)`. On a mismatch: `sweep: strip stopped: <domain>/<id> did not equal its original minus the section: line; restored from <dir>` (or `RESTORE FAILED, copy it back`).
- **Rollback caveat:** after the hub has stripped the `section:` lines, rolling hubd back to main.6 requires restoring the entry backup first (main.6 reads the line). A main.6 binary restoring a new-format restore point does not restore entry lines.
- **Verify after deploy:** the entry count is unchanged; each stripped file differs from its backup only by the `section:` line; the digest is intact; a rerun is a no-op.

### Cutover (owner steps on my-hub, in this order; first run for real 2026-11-05/06, ticket work-wolfpack-cd7SyRt)

The F18 cutover tooling (`hubd cutover`, `wolfpack cutover dens`): flags, step order and what each step writes are in `docs/architecture/cutover.md`, section Steps.
**Done on my-hub 2026-11-05/06; the librarian (user, home and wolf unit) was deleted 2026-11-06.** The steps below are the record of that cutover and mention the librarian's paths only as sources to copy from; they cannot be repeated now that his home is gone. Since then `setup.sh` / `install` no longer need or write any the librarian path, and a hubd release deploy replaces an old unit that still has `/home` binds and removes `curator-local.conf` / `work-writes.conf*` by itself (step 5 below is then automatic).
`<librarian-wolf>` = the librarian's wolf user (its systemd unit is `<librarian-wolf-unit>`). Check each write before the next. Before anything: `cp -a /etc/wolfpack/hubd.env /etc/wolfpack/hubd.env.bak-<date>`, `cp -a /var/lib/hubd/ledger /var/lib/hubd/ledger.bak-<date>` (hubd stopped for the copy, or accept a tiny race), and note the current drop-ins in `/etc/systemd/system/hubd.service.d/`.

1. Stop the librarian's sweep so only the hub sweeps: stop the librarian wolf's sweep timer (or the whole wolf) and any `kb sweep` cron. Let it finish its tick first (`ls /home/<librarian-wolf>/librarian/inbox/*/` must be empty or you accept those items staying for the librarian). Re-run the final `hubd kb-backfill` (contributions/entries/decisions) before any curator write.
2. **Make the KB the hub's, as a real directory (not a symlink into the librarian's home).** `/var/lib/hubd/kb/base/domains` is a symlink to the librarian's tree and the unit binds it read-only. With hubd stopped:
   ```
   cd /var/lib/hubd/kb/base
   mv domains domains.librarian-link-<date>          # keep the symlink for rollback
   mkdir domains
   rsync -a /home/<librarian-wolf>/knowledge/base/domains/ domains/
   chown -R hubd:hubd domains
   for d in domains/*/ domains.librarian-link-<date>/*/; do echo "$d $(ls $d/entries | wc -l)"; done   # per-domain entry counts must match before/after
   ```
3. **Copy the librarian's section tree BEFORE enabling the curator.** the librarian's tree is `/home/<librarian-wolf>/den/kb/sections/_sections.json`; the curator reads `<dataDir>/sections/_sections.json`. If it is missing the curator starts with an empty tree, invents junk top-level sections named after entry summaries, and the domain `_digest.json` collapses.
   ```
   install -d -o hubd -g hubd /var/lib/hubd/sections
   install -o hubd -g hubd -m 640 /home/<librarian-wolf>/den/kb/sections/_sections.json /var/lib/hubd/sections/_sections.json
   ```
   Recovery if missed: `hubd kb-rehome --data-dir /var/lib/hubd --move <entryId>=<sectionId> ... --remove-section <id> ... [--apply]` (dry run by default; hubd MUST be stopped: it needs the KB writer lock and the sweep lease). Do the alias backfill (step 4) before any rehome.
4. **Copy the librarian's topic links (aliases) and retire records.** The earlier `hubd kb-backfill` writes only contribution / entry_written / decision events. Without the librarian's `aliased` and `entry_retired` events a re-promoted topic is routed by similarity and can duplicate, and `_registry.md` renders empty alias lists. With hubd stopped and `ledger/` backed up (above):
   ```
   cp /home/<librarian-wolf>/den/kb/ledger/events.jsonl /root/librarian-events.<date>.jsonl
   hubd kb-backfill --aliases --librarian-ledger /root/librarian-events.<date>.jsonl --data-dir /var/lib/hubd --dry-run
   hubd kb-backfill --aliases --librarian-ledger /root/librarian-events.<date>.jsonl --data-dir /var/lib/hubd
   ```
   It skips keys the hub curator already aliased and retires for entries the curator rewrote; idempotent. It must run BEFORE any kb-rehome (rehome's writes count as curator writes for the skip rule). The dry run will list alias targets with no file and no survivor (entries the owner retired): harmless. Other files in the librarian's `den/kb` (`sweep-attempts.json`, `split-cache.json`, `emitted*`, `work-links.jsonl`, vectors) need no copying.
5. **Unit: remove ALL `/home` binds at once.** Removing only some of `BindReadOnlyPaths=` / `BindPaths=` / `ReadWritePaths=` into the librarian's home makes hubd fail with `226/NAMESPACE` ("Failed to set up mount namespacing: .../librarian/inbox: No such file or directory"). Use a drop-in (my-hub: `/etc/systemd/system/hubd.service.d/curator-local.conf`):
   ```
   [Service]
   BindReadOnlyPaths=
   BindPaths=
   ReadWritePaths=
   ReadWritePaths=/var/lib/hubd
   ```
   Disable the old work-writes drop-in by renaming it (e.g. `mv work-writes.conf work-writes.conf.off-<date>`; not `.conf~`). Then `systemctl daemon-reload` (do not restart yet).
6. **Model access for user `hubd`, tested in the sandbox first.** Put a copy of the librarian's models.json at e.g. `/etc/wolfpack/curator-models.json` (`root:hubd`, 640). The Claude Agent SDK comes from the host's global install (`/usr/lib/node_modules/@anthropic-ai/claude-agent-sdk`); the sandbox must resolve it. Test with a transient unit carrying the same properties before touching the live hub (hubd stopped or on other paths; use the unit's `User=`, `EnvironmentFile=`, `ProtectHome`/`ProtectSystem` and `ReadWritePaths=/var/lib/hubd` as in `systemctl cat hubd`):
   ```
   systemd-run --wait --pipe -p User=hubd -p EnvironmentFile=/etc/wolfpack/hubd.env -p ProtectSystem=strict -p ProtectHome=yes -p ReadWritePaths=/var/lib/hubd \
     /bin/sh -c '<check>'
   ```
   `<check>` covers: (a) `node -e "require.resolve(\"@anthropic-ai/claude-agent-sdk\")"` resolves (set `NODE_PATH=/usr/lib/node_modules` if needed); (b) Ollama embeddings: POST to `$HUBD_EMBED_URL` with `$HUBD_EMBED_MODEL` (`nomic-embed-text`) returns a 768-dim vector; (c) a one-shot haiku call through the SDK with `CLAUDE_CODE_OAUTH_TOKEN` succeeds; (d) `/var/lib/hubd/kb` and `sections` are writable. Check `RestrictAddressFamilies`/`SystemCallFilter` still allow the engine.
7. **Env** in `/etc/wolfpack/hubd.env` (backup taken above; names only here): set `HUBD_CURATOR=1`, `HUBD_CURATOR_POLL_MS`, `HUBD_CURATOR_MODELS` (the path from step 6), `HUBD_EMBED_URL`, `HUBD_EMBED_MODEL`, `CLAUDE_CODE_OAUTH_TOKEN` (the subscription token; never echo it). REMOVE `HUBD_INBOX_ROOT` and `HUBD_RECEIPTS_ROOT` (startup refuses otherwise). Workers keep contributing over the link; files already in the librarian's inbox are NOT migrated (drain them first, step 1).
8. Install the new bundle if not yet (`setup.sh install`), `systemctl restart hubd`. Check `systemctl status hubd`, `journalctl -u hubd -f` for `[curator]` lines, and `ls /var/lib/hubd/kb/ops/contributions/.sweep-lease`. **The first tick can take ~4 min** (cold vector cache); do not restart during it.
9. Verify: push one test contribution (a worker `contribute`); see `sweep_started` -> `sweep_item` -> `sweep_finished` and `kb.changed` on `/v1/events`, the entry under `kb/base/domains/<d>/entries/`, the receipt in the worker, and the item (incoming, in progress, then decided) on `/v1/kb/activity` and the console's /kb-activity page, without any backfill. Re-compare per-domain entry counts and check `<domain>/_digest.json` still has the real section tree (no junk top-level sections) and `_registry.md` shows alias lists.

**Roll back:** (all with hubd stopped where noted)
1. `systemctl stop hubd`.
2. Env: restore `/etc/wolfpack/hubd.env` from the backup (this also drops `HUBD_CURATOR=1` and restores the two lane vars).
3. Unit: remove `curator-local.conf`, rename the old work-writes drop-in back, `systemctl daemon-reload`.
4. KB: `cd /var/lib/hubd/kb/base; mv domains domains.hub-<date>; mv domains.librarian-link-<date> domains` (entries the curator wrote live only in `domains.hub-<date>`; copy back what you need).
5. Ledger: restore the backed-up `ledger/` dir (`mv ledger ledger.bad; cp -a ledger.bak-<date> ledger`). `sections/` may stay.
6. `systemctl start hubd`; re-enable and start the librarian wolf unit / sweep timer. If you only need to pause the curator without the full revert: set `HUBD_CURATOR=0`, restart hubd (the lease is removed on a clean stop; a stale one is ignored after 2 x the tick budget or when its pid is gone), restart the librarian's sweep; entries the curator wrote stay.

`setup.sh --dry-run setup --curator` prints the env and unit changes above as `DRY-RUN:` lines. Without `--dry-run` it refuses: the cutover is an owner step.

## Retire KB entries (hubd running or stopped)

`hubd kb-retire --data-dir <dir> --id <entryId> [--id ...] [--dry-run] [--port 3142] [--host 127.0.0.1]`. Dry run lists the entries and the sections that would go and writes nothing. With hubd stopped it takes the KB writer lock and retires directly; with hubd running it calls the owner route `POST /v1/kb/entries/retire` with a temporary owner token: one atomic batch (versions snapshot, `retired/`, `RETIRED.md`, delete, sections, an `entry_managed` ledger line with actor and reason "kb-retire"), and the hub emits `kb.changed`. Sections still present afterwards are reported as kept. Anchored entries are refused unless `--force`. Unknown ids are an error and nothing is written.

## Retired entries migration (F8-9, work-wolfpack-U94V704)

Before the first deploy that carries `retired/`, entries retired earlier exist only in `versions/`. Run the migration by hand on the hub host (hub stopped, or under the KB writer lock): dry run first with `migrateRetiredFromVersions(roots, domain, { dryRun: true })` from `@wolfpack/kb/librarian`, check the list, then run it for real per domain and restart the hub. It is safe to repeat. Snapshots whose anchor a live entry holds are skipped and listed (`skipped`); decide those by hand. If a crash leaves `RETIRED.md` stale, re-run the same `kb-retire` (it rebuilds the index for the domain even when the ids are gone) or call `rebuildRetiredIndex(roots, domain)`; `retired/` is the truth. The operator command is `hubd kb-migrate-retired --data-dir <dir> [--dry-run]` (hub stopped; the dry run lists what would be indexed). Details: `docs/architecture/knowledge.md`, ADR 0010.

## Cutover switches (tokens and client versions)

Both are hub environment settings and both default to off, so nothing changes until you set them.

- `HUBD_REFUSE_LEGACY_TOKENS=1`: refuse a legacy host-scoped worker token (one issued without a `scope`) with 401 `unauthorized`, `details.reason: "repair_required"` and a message telling the user to re-pair the machine. Turn it on only after every machine is re-paired with a scoped token. Unset or `0`: legacy tokens keep working, and hubd logs one `scope-less worker token used id=… label=…` warning per token id. Safe order: leave it off, read those warnings to list the hosts still on legacy tokens, re-pair each (`wolfpack machine update`/pair mints `machine:<name>`), confirm a day with no warnings, then set `1`.
- `HUBD_MIN_CLIENT_VERSION=<semver>`: clients that send `X-Wolfpack-Client: name/semver` below this version get 426 `version_mismatch`. Unset: no floor (the client header is not checked at all).

An old protocol version (HTTP `X-Protocol-Version`, or a link `hello.v`) always gets `version_mismatch` with `details.supported`. The link version is the single `LINK_PROTOCOL_VERSION` in `@wolfpack/protocol` (bump it only for a change an older peer cannot ignore).
