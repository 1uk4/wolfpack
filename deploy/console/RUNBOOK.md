# Wolfpack console (static export)

The console is a static export (Next `output: "export"`, `apps/console/static-shell`). **There is no console service.** hubd serves the files at `/` with no token when `HUBD_STATIC_DIR` names the directory (decision 0064); the app routes by hash (`/#/pair`, ...).

The export ships in the pack bundle as `wolfpack/console/` (`index.html`, `_next/`); the `console/vX.Y.Z` release carries notes only. `setup.sh install --bundle <dir>` wants `<dir>/app/` (the export) and `<dir>/VERSION`: see `docs/self-hosting.md` section 2.

## Install and upgrade
- First time, as root, after staging: `bash deploy/console/setup.sh setup`, then `bash deploy/console/setup.sh install --bundle <dir>`. Files land in `/opt/wolfpack-console/releases/<stamp>-<version>` and `current` flips to it (the old one becomes `previous`; 5 kept).
- Rollback: `bash /opt/wolfpack-console/setup.sh rollback` (swaps `current` and `previous`).

## hubd side (owner step, by hand on switch day)
hubd starts without an `index.html` there (warns, API up, `/` answers 503 until the files appear). Set `HUBD_STATIC_DIR=/opt/wolfpack-console/current` (the updated `deploy/hubd/hubd.service` sets it; or put it in `/etc/wolfpack/hubd.env`) and `systemctl daemon-reload && systemctl restart hubd`. Check: `curl -s http://<HUBD_HOST>:<HUBD_PORT>/` returns the html shell (200).
Pairing: `hubd pair --kind browser --url <base>` prints `<base>/#/pair?code=...` once the console is hosted.

