# Self-hosting Wolfpack on a Linux host

> **Optional and advanced.** You do not need this for the [quickstart](quickstart.md). It describes running or releasing Wolfpack on your own hosts.

This guide sets up the server side of a pack on one Linux machine with systemd: the hub (`hubd`), the worker daemon (`workerd`), the web console, and optionally wolves running `wolfd`. Everything uses placeholders; replace them with your own values.

| Placeholder | Meaning | Example |
|---|---|---|
| `my-hub` | the machine's name (`WOLFPACK_MACHINE`) | `my-hub` |
| `my-hub.example.ts.net` | the name your browsers reach the console at | `my-hub.example.ts.net` |
| `<tailnet-ip>` | the host's Tailscale IPv4 address (or `127.0.0.1` without Tailscale) | `100.x.y.z` |
| `<install-dir>` | where release bundles unpack | `/opt` (each component lives in `<install-dir>/wolfpack-<component>`) |
| `<data-dir>` | per-component state | `/var/lib/<component>` |
| `<version>` | a release version | `X.Y.Z` |

The `setup.sh` scripts and the unit files under `deploy/<component>/` use `/opt/wolfpack-<component>` and `/var/lib/<component>` literally. Keeping those defaults is the supported path; a different `<install-dir>` or `<data-dir>` means editing the script, the unit and the env file consistently.

## What runs where

| Component | User | Listens on | State |
|---|---|---|---|
| `hubd` | `hubd` | `HUBD_HOST:HUBD_PORT` (default port 3150) | `/var/lib/hubd` (mode 0700) |
| `workerd` | `workerd` | `127.0.0.1:7142` (loopback only) | `/var/lib/workerd` |
| console | `console` | `127.0.0.1:3200` (loopback only) | `/var/lib/console` |
| `wolfd` (one per wolf) | `wolf-<name>` | a unix socket in the wolf's home | the wolf's home |

Port 3141 is reserved by the local agent and must not be used for any of these. hubd refuses to bind a wildcard address, so it is never on the open internet by accident: bind it to the Tailscale address or to `127.0.0.1`.

## 1. Prerequisites

- A Linux host with systemd, root access, `bash`, `curl`, `sha256sum`, GNU `tar`, Node.js 22 (the bundles run on the system `node`).
- Optional: Tailscale, to reach the hub and console from your devices without opening ports. Without it, bind hubd to `127.0.0.1` and put your own reverse proxy with TLS in front.
- Optional, for the hub's knowledge-base curator: an Ollama instance for embeddings and a model credential. The curator is on unless you set `HUBD_CURATOR=0`. Without them it skips its ticks with one warning and keeps backing off, so the hub still runs.

## 2. Get a release

Releases are tagged per component (`hubd/v<version>`, `workerd/v<version>`, `console/v<version>`, `wolfd/v<version>`); those releases carry notes only. The code ships in one pack bundle, `wolfpack-bundle.tar.gz`, on the `install-bundle-stable` release, with a `.sha256` file next to it. Download both, then, from a checkout of this repository, verify, unpack and lay out the directory each `setup.sh` expects:

```sh
sha256sum -c wolfpack-bundle.tar.gz.sha256
mkdir -p /tmp/pack && tar -xzf wolfpack-bundle.tar.gz -C /tmp/pack
B=/tmp/pack/wolfpack
for c in hubd workerd console; do
  mkdir -p /tmp/$c-bundle/$c
  cp $B/VERSION deploy/$c/setup.sh deploy/$c/RUNBOOK.md /tmp/$c-bundle/$c/
done
cp $B/hubd/hubd.mjs deploy/hubd/hubd.service deploy/hubd/hubd.env.example /tmp/hubd-bundle/hubd/
cp $B/workerd.mjs deploy/workerd/workerd.service deploy/workerd/workerd.env.example /tmp/workerd-bundle/workerd/
cp -r $B/console /tmp/console-bundle/console/app
```

You can also build the bundle from a checkout: `pnpm build:packages && node scripts/install/build-install-bundle.mjs`.

## 3. hubd

```sh
sudo bash /tmp/hubd-bundle/hubd/setup.sh --dry-run setup --bind <tailnet-ip> --port 3150   # prints every action
sudo bash /tmp/hubd-bundle/hubd/setup.sh setup --bind <tailnet-ip> --port 3150
sudo bash /tmp/hubd-bundle/hubd/setup.sh install --bundle /tmp/hubd-bundle/hubd
```

`setup` creates the `hubd` user, the state directory, `/etc/wolfpack/hubd.env` (only if missing) and the systemd unit. `install` unpacks a release into `<install-dir>/wolfpack-hubd/releases/<version>`, flips the `current` symlink and restarts the unit. `setup.sh rollback` flips back to the previous release.

`/etc/wolfpack/hubd.env` (root-owned, mode 600). No secrets are needed by default; clients authenticate with device tokens from `wolfpack device pair`:

```sh
HUBD_HOST=<tailnet-ip>          # never 0.0.0.0
HUBD_PORT=3150                  # 1024-65535, not 3141
HUBD_DATA_DIR=/var/lib/hubd
WOLFPACK_MACHINE=my-hub         # the card name in the console; default: the OS hostname
HUBD_PUBLIC_URL=https://my-hub.example.ts.net/hub   # base URL phones and browsers use (pairing links)
WOLFPACK_KB_WRITER=1            # the hub writes the knowledge base; never set this on workers
#HUBD_CURATOR=0                 # unset = on (needs Ollama and a model credential); 0 turns the KB curator off
#HUBD_PLUGINS=my-plugin          # comma list of provider plug-in folders (in the plug-ins folder) loaded before the curator resolves its models
#HUBD_EMBED_URL=http://127.0.0.1:11434
#HUBD_EMBED_MODEL=nomic-embed-text
```

The unit (outline of `deploy/hubd/hubd.service`):

```ini
[Unit]
After=network-online.target tailscaled.service
[Service]
Type=notify                     # hubd sends READY and a watchdog heartbeat
WatchdogSec=30s
User=hubd
EnvironmentFile=/etc/wolfpack/hubd.env
ExecStart=<node> <install-dir>/wolfpack-hubd/current/hubd.mjs serve --data-dir ${HUBD_DATA_DIR} --host ${HUBD_HOST} --port ${HUBD_PORT}
Restart=on-failure
StateDirectory=hubd
StateDirectoryMode=0700
# <node> is the absolute path of your Node.js 22 binary; setup.sh fills it in
# plus the hardening block: NoNewPrivileges, ProtectSystem=strict, ProtectHome, PrivateTmp, a syscall filter
```

Check it: `systemctl status hubd` and `curl -s http://<tailnet-ip>:3150/healthz`.

**Back up the hub** by stopping hubd, tarring `/var/lib/hubd`, and starting it again.

### Pair your first device

Create a pairing code as the `hubd` user, then redeem it from the console or a browser (`--kind` is `worker`, `console` or `browser`; a code is single-use and valid for 10 minutes). Add `--owner` for your own console or browser: only an owner device can change the pack, workspaces or wolf settings:

```sh
sudo runuser -u hubd -- <node> <install-dir>/wolfpack-hubd/current/hubd.mjs pair --kind console --owner --data-dir /var/lib/hubd
```

For a worker machine use `--kind worker --host-id <host-name>`; on that machine run `workerd pair http://<hub-address>:3150 <code>`. Codes are short-lived and single-use.

## 4. workerd

The shipped workerd unit runs in link-only mode: it keeps the link from a machine to the hub and mirrors the knowledge base, and spawns nothing. Install it like hubd (`workerd/setup.sh setup [--announce <wolf-name>]... [--port N] [--wolf-unit <unit>]`; without `--announce` it reuses `WORKERD_ANNOUNCE` from an existing env file, else announces nothing and you set it, then `install --bundle`). The unit refuses to start unless the env file below sets the link-only variables.

`/etc/wolfpack/workerd.env` (root-owned, mode 600; no secrets, the hub token lives in `/var/lib/workerd/hub.json` after `workerd pair`):

```sh
WORKERD_HOST=127.0.0.1          # loopback only
WORKERD_PORT=7142               # 1024-65535, not 3141, 3150 or 7141
WORKERD_CONFIG_DIR=/var/lib/workerd
HOME=/var/lib/workerd
WOLFPACK_MACHINE=my-hub
# Link-only mode: connect to the hub and sync the KB, spawn and supervise nothing.
WORKERD_LINK_ONLY=1             # required by the unit's start check
WORKERD_ANNOUNCE=<wolf-name>    # wolves registered on the hub for this host (comma-separated)
WORKERD_FEED=0                  # required by the unit's start check
WORKERD_KB_LAYOUT=base          # required by the unit's start check
WORKERD_KB_MIRROR_DIR=/var/lib/workerd-kb
WORKERD_KB_MIRROR_GROUP_READ=1  # the mirror is readable by the wolfpack-kb group
KB_OPS=/var/lib/workerd/ops
```

Register the host and its wolves on the hub first (domains, then host, then wolves), then pair, then start: `systemctl enable --now workerd`.

### Worker machine: one pasted line

A laptop or VPS that should run wolves for this hub (Debian 13, other Linux, macOS; no root, git, pnpm or build needed). Mint the line with `wolfpack machine add <name>` (or Add machine in the console) and paste it on the new machine:

```sh
curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <code>
```

The hub serves the installer. It downloads the prebuilt bundle (`wolfpack-bundle.tar.gz`, built by `scripts/install/build-install-bundle.mjs` and published as the `install-bundle-stable` / `install-bundle-main` GitHub release assets by release-stable.yml / release-main.yml), fetches Node 22 from nodejs.org into `~/.local/share/wolfpack/node` when the machine has none (>= 22.18), puts `wolfpack` in `~/.local/bin`, then runs `wolfpack join <hub> --code <code>`. `join` checks the hub is reachable (if not: is the machine on your Tailscale network? `tailscale up`), pairs, creates the key file `~/.wolfpack/workerd/keys.env` (mode 600, so console key.set works), installs a user service (Linux `systemctl --user` unit `wolfpack-workerd`, macOS LaunchAgent `com.wolfpack.workerd`) and starts it. Wolves live in `~/wolves/local`. On Linux, boot-time start without a login needs `sudo loginctl enable-linger $USER` (join tries it and says if it could not). Re-running the line is safe: an existing pairing is kept and the service is rewritten and restarted. A machine joined with an older version keeps its service flags on re-join; to opt in to the fresh-machine defaults, remove the service file before re-joining.

Trust model: the installer checks a pinned sha256 for Node and the bundle's published `.sha256`; that guards against corruption and transport tampering, while authenticity rests on the GitHub release the assets come from. A `--bundle-url` with a `?` query needs `--bundle-sha256 HEX` (otherwise `<url>.sha256` is fetched).

Flags: `--channel stable|main` (default tries stable, then main), `--bundle-url URL [--bundle-sha256 HEX]`, `--bundle-file PATH` (offline or testing), `--no-join` (install only). `wolfpack join` also takes `--wolves-dir`, `--port` (default 7142) and `--no-start`.

### After joining: add wolves, pair previews

`wolfpack join` turns the machine into a worker: it serves no wolves of its own until you add one. From an owner device (one paired to the hub), run `wolfpack wolf add <name> --machine <machine>`. The pack assigns the wolf to that machine, and workerd there creates the wolf directory, `wolf.yaml` and `models.json` (API-key transport), copies the pack's `models:` into the machine's `config.yaml` and starts the wolf, with no hand edits. Set an Anthropic API key for the machine first (console key.set, or the `keys.env` file `join` created).

Token note: in hub-KB mode (the default `wolfpack join` writes into the service), every wolf on a joined machine gets the machine's worker token as `WOLFPACK_HUB_TOKEN` and `WORK_TOKEN`. Any process a wolf runs can read it, and it reaches the pack's KB and Work API. To opt out, set your own token in the wolf's env (a value already set wins), or turn off hub-KB in the service (remove `WOLFPACK_HUB_KB=1`).

To open a dev preview slot on a machine, save a browser hub token once: `wolfpack run preview -- token`, then paste a browser pairing code at the hidden prompt (the worker token `join` saved cannot mint browser codes). See `docs/dev-sandbox.md`.

To merge pull requests from a joined machine with `scripts/merge-green.mjs`, use GitHub CLI 2.50 or newer (it needs `gh pr checks --json`). Debian 13 packages 2.46, so install the release binary from github.com/cli/cli/releases into `~/.local/bin` and put that first on `PATH`.

## 5. Console

The console is a static export that hubd serves at `/` (`HUBD_STATIC_DIR=/opt/wolfpack-console/current`). There is no console service. Install the directory from section 2 as root:

```sh
bash /tmp/console-bundle/console/setup.sh install --bundle /tmp/console-bundle/console
```

Browsers pair once with `hubd pair --kind browser --url <base>` (add `--owner` for your own); the console then sends each browser's own device token to the hub. Put HTTPS in front of hubd.

### HTTPS with Tailscale (optional)

Enable MagicDNS and HTTPS certificates in your tailnet's admin console, then publish the two local listeners on the tailnet only (never `funnel`):

```sh
sudo tailscale serve --bg --https=443 --set-path=/hub http://<tailnet-ip>:3150
tailscale serve status
```

hubd serves the console at the root and its API under `/hub`. Check the syntax with `tailscale serve --help` for your Tailscale version, and confirm that `/hub/v1/events` (server-sent events) streams without buffering. Remove the routes later with `tailscale serve --https=443 --set-path=/hub off` and `tailscale serve --https=443 off`.

Without Tailscale, run any reverse proxy that terminates TLS and forwards `/hub/` to hubd (stripping the prefix) and everything else to the console, and set the two public URLs above to match.

## 6. Wolves (`wolfd`) on the host

A wolf is a long-lived `wolfd` process under its own user. For a hand-run wolf, build a `wolfd` tarball from a checkout (`scripts/build-wolfd-release.sh`, needs Docker); it contains `launch.sh`, a systemd unit template (`wolfd.service`) and config templates:

1. Create a user `wolf-<name>` with a home directory.
2. Unpack the tarball into the wolf's home (`~/release`) as that user, or have `workerd` do it for you.
3. Render the unit from the template: replace `@NAME@`, `@USER@`, `@HOME@`, `@RELEASE@` and `@MEMORY_MAX@`, install it as `wolfd@<name>.service`, and put the wolf's secrets (a model credential) in `~/.env`, mode 600, owned by the wolf user.
4. `systemctl enable --now wolfd@<name>`.

Never give a wolf the hub token or another wolf's files.

## 7. Updating

- Manually: get the new bundle (section 2) and run the component's `setup.sh install --bundle <dir>`; roll back with `setup.sh rollback`.
- A host on the one update path updates from the bundle itself (the console Update button, `wolfpack update apply <machine>`): `deploy/update/RUNBOOK.md`. It covers hubd, `wolfd@` and `workerd-wolves`, not the link-only `workerd.service`.
- A joined user machine (section 4) updates the same way, with an optional auto switch.

## 8. Checklist

- [ ] hubd active, `/healthz` answers, bound to the Tailscale or loopback address only
- [ ] first device paired; its token revocable from the console
- [ ] console reachable over HTTPS at `WOLFPACK_CONSOLE_PUBLIC_ORIGIN`
- [ ] workerd paired if you use more than one machine
- [ ] env files are root-owned, mode 600; no secrets in unit files
- [ ] a backup of `/var/lib/hubd` exists
