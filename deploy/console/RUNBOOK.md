# Wolfpack console (static export)

The console is a static export (Next `output: "export"`, `apps/console/static-shell`). **There is no console service.** hubd serves the files at `/` with no token when `HUBD_STATIC_DIR` names the directory (decision 0064); the app routes by hash (`/#/pair`, ...).

Release component `console` (`console/vX.Y.Z` tag, asset `console-vX.Y.Z-linux-x64.tar.gz`; the files are platform neutral). Bundle: `console/{setup.sh,deploy-release.sh,RUNBOOK.md,VERSION,app/}`; `app/` is the export (`index.html`, `_next/`).

## Install and upgrade
- First time, as root, after unpacking: `bash console/setup.sh setup`, then `bash console/setup.sh install --bundle console`. Files land in `/opt/wolfpack-console/releases/<stamp>-<version>` and `current` flips to it (the old one becomes `previous`; 5 kept).
- Upgrades: `deploy/release/deploy-release.sh console X.Y.Z` (sha256 check, same install, then checks `current/index.html` and the VERSION). No restart: hubd reads `current` per request.
- Rollback: `bash /opt/wolfpack-console/setup.sh rollback` (swaps `current` and `previous`).

## hubd side (owner step, by hand on switch day)
hubd starts without an `index.html` there (warns, API up, `/` answers 503 until the files appear). Set `HUBD_STATIC_DIR=/opt/wolfpack-console/current` (the updated `deploy/hubd/hubd.service` sets it; or put it in `/etc/wolfpack/hubd.env`) and `systemctl daemon-reload && systemctl restart hubd`. Check: `curl -s http://<HUBD_HOST>:<HUBD_PORT>/` returns the html shell (200).
Pairing: `hubd pair --kind browser --url <base>` prints `<base>/#/pair?code=...` once the console is hosted.

## Retiring the old Node console
The old `console.service` (Next standalone) runs from the SAME `/opt/wolfpack-console/current`: installing this bundle replaces what it runs, so stop it first (`systemctl disable --now console`); rolling back to it = `setup.sh rollback` (while the Node release is `previous`) then `systemctl start console`. This release does not touch the unit. After the switch: `systemctl disable --now console` and drop its `tailscale serve` route to port 3200.
