# Dev sandbox: a production-like pack on this Mac

> **Optional and advanced.** You do not need this for the [quickstart](quickstart.md). It describes running or releasing Wolfpack on your own hosts.

The snapshot sandbox (started by hand, see "Running it") runs workerd, which supervises every wolf in `~/wolves/dev`. Two
durable wolves there run **exactly like production, fully sandboxed**:

| wolf | role | what it does |
|---|---|---|
| `howler-dev` | the durable twin of howler | memory on; real work items; your real den; `promote` emits contributions |
| `librarian-dev` | a dev librarian (`memory.librarian: true`) | sweeps `howler-dev`'s inbox on a 1-minute timer into the **KB copy**; chat with it and use `kb_status`, `kb_inbox`, `kb_sweep_status`, ... |

The loop closes locally: `howler-dev` talks, `consolidate`, `promote` (contribution lands in `ops/inbox/howler-dev/`), then
`librarian-dev` sweeps it into `kb-base/` and writes `ops/receipts/howler-dev/<topic>-<hash>.md`, and the next promote (or a
restart) runs `reconcileDen`, which archives the absorbed den topic into `memory/archive/`.

## Layout: one shared root, `~/wolves/dev/sandbox`

```
sandbox/
  snapshot.json            manifest: sources, counts, den path, ledger sha256 (also the "this is a sandbox" marker)
  ledger/work-events.jsonl ONE ledger copy      \  served by ONE work server: an in-process hubd on the root
  base/domains/<d>/work/*.md  work item files   /  (loopback, owner token in run/work-server.json, written by the sandbox, mode 0600)
  kb/base -> ../base       the link that shows hubd the work item files where it looks for them
  auth/ pack/ ...          the sandbox hub's own state (its token store, pack file, caches)
  kb-base/                 COPY of the KB base  -> KB_BASE   (the librarian writes here; no work/ dirs: the work server owns them)
  ops/{inbox,receipts,parked}/<wolf>/             -> KB_OPS    (lanes are named by wolf NAME: howler-dev, librarian-dev)
  dens/<wolf>/             a separate den per wolf -> WOLF_DEN; den-local KB state at dens/<wolf>/kb (KB_DEN_LOCAL)
  run/work-server.{json,lock}  the single writer's run file + lock (names kept on purpose after the work-server package was removed: persisted files)
  .staging-*/ .replaced-*/     snapshot working dirs (see "Refreshing")
```

A single-wolf root (`den/` instead of `dens/<wolf>`, no `kb-base/`) still works: `resolveSandbox` uses `dens/<wolf>` only
when `dens/` exists, and sets `KB_BASE` only when `kb-base/` exists (otherwise `KB_BASE` stays ambient and read-only, and a
librarian is refused).

`~/wolves/dev/{howler-dev,librarian-dev}/wolf.yaml` point at it with `sandbox: {root: ~/wolves/dev/sandbox}`. `howler-dev` has
`extensions: [memory]`, the three real domains (`personal`, `acme`, `wolfpack`), `memory.defaultDomain: wolfpack` and
pi's consolidation defaults (trigger hybrid, 4h; threshold 20000, poolTarget 10000). `librarian-dev` is the same plus
`memory.librarian: true` and `sweepInterval: 1m`. The bundles in `dens/<wolf>/extensions/` are built from this checkout by
`wolfpack run sandbox -- snapshot` / `add-wolf` / `install-extensions` (rerun after editing an extension).

## Safety guarantees

* **Nothing outward points at a live location.** `startSandbox` resolves every root into the sandbox and `assertSandboxed`
  proves it (fails closed): den, KB_OPS, KB_DEN_LOCAL, a loopback WORK_ENDPOINT, and **KB_BASE once a KB copy exists**
  (unset or live is refused). The sandbox env overrides ambient `KB_BASE/KB_OPS/WORK_*/WOLF_DEN` (checked with decoy dirs).
* **Librarian only on a copy.** `librarian: true` is allowed only when `<root>/kb-base` exists and KB_BASE, KB_OPS, the
  den-local state, the sweep lock, vectors and both ledgers all resolve inside the root
  (`assertLibrarianSandboxed`, enforced in `startSandbox` and the memory gate). Otherwise it is refused.
* **Exactly one work-ledger writer.** The work server is hubd's `work-server` child process (spawned through `spawnWorkServer` in `@wolfpack/engine`; it takes the
  writer lock itself and exits when its stdin closes); each start revokes the previous sandbox token and mints a new owner token. It is started once per root: workerd starts it before the wolves and every
  wolfd attaches via `run/work-server.json` (pid + url + token). Without workerd the first wolf starts it. A second writer
  fails loudly (`<root>/run/work-server.lock`, exclusive create + pid liveness; stale locks are taken over).
* **Snapshots never touch the sources.** Local sources are read-only copies (never `--delete`, never `mv`, symlinks
  skipped); the destination must not overlap the live KB, `~/wolves/{knowledge,librarian,local,my-hub}` or any den-backup Syncthing
  folder (paths read from `config.xml`, nothing else). Syncthing carries den backups only.
* **Nothing is deleted.** `--force` and `--refresh-work` move the previous parts to `.replaced-<ts>/`; a snapshot is
  staged in `.staging-<ts>/` and installed only after verification. A snapshot refuses to swap the ledger while the work
  server runs.
* **The remote part is read-only by construction** (below).

## What `howler-dev` copies from howler's den (pi den -> durable)

Compatible as-is: `memory/topics` + `memory/archive` (same frontmatter: `id/title/summary/updated/absorbed_into`),
`kb/` den-local state (`emitted.json`, `distill/`, ledgers; durable's `denLocal` is `<den>/kb`, the same place), `usage/`.
Not carried or unused by durable: pi's pending observation pool (status.json's `observations`/`poolTokens`: it lives in the
pi session, not the den), `tasks/active.md` (durable binds per conversation: `tasks/active.json` and `factory/conversations`
are stripped), `factory/sessions`, `memory/sessions.json` (durable uses `.memory/sessions/<wolf>/`), `session.sqlite*`
(a fresh conversation starts), `extensions/` (current bundles are installed instead). Bulk that durable ignores is copied
anyway (`crawls/`, `viz/`, `stale-*`).

## Building / refreshing

```sh
# 1. one-time: the sandbox from local sources (den + KB copy are local; the ledger stand-in is an empty local dir)
wolfpack run sandbox -- snapshot howler-dev --dev-root ~/wolves/dev/sandbox --shared --extensions memory \
  --den ~/wolves/local/howler/den --kb-base ~/wolves/knowledge/base --work-from <dir-with-ledger/work-events.jsonl>
wolfpack run sandbox -- add-wolf ~/wolves/dev/sandbox librarian-dev --extensions memory \
  --librarian-state ~/wolves/my-hub/librarian/den      # seeds librarian-dev's KB ledger/vectors/sections (read-only source)

# 2. the real work items: ONLY the ledger + work .md files come from my-hub (stop the dev stack first)
wolfpack run sandbox -- snapshot howler-dev --dev-root ~/wolves/dev/sandbox --refresh-work --ledger-from-host my-hub --print-plan  # prints, contacts nothing
wolfpack run sandbox -- snapshot howler-dev --dev-root ~/wolves/dev/sandbox --refresh-work --ledger-from-host my-hub --dry-run     # rsync -n: lists files
wolfpack run sandbox -- snapshot howler-dev --dev-root ~/wolves/dev/sandbox --refresh-work --ledger-from-host my-hub --yes         # the real pull
```

`--refresh-work` re-pulls just the ledger and item files; dens, ops lanes and the KB copy (with the librarian's entries) stay. The
old ledger and items go to `.replaced-<ts>/`. To rebuild everything (e.g. a newer KB or den) rerun step 1 with `--force`
(old parts are again moved aside, other wolves' dens are left alone).

### The remote pull

* rsync with the remote path as **source only**; no `--delete*`, no `--remove-source-files`, no `--rsync-path`
  (`assertReadOnlyRsyncArgv` refuses them before spawning); explicit filter: only `/ledger/work-events.jsonl` under
  `/var/wolfpack/kb/work/`. The work item `.md` files are NOT pulled from the host: they are copied read-only from the local
  KB mirror (`--work-md-from`, default `~/wolves/knowledge/base`). After install the snapshot prints a cross-check of
  ledger ids vs `.md` files, and fails (installing nothing) if the ledger has events but no `.md` was found. No den, ops or KB comes from the host.
* The remote ledger is hashed over ssh before and after (`sha256sum -- <file>`, read-only). The snapshot fails loudly,
  installing nothing, if the copy's sha256 differs from the hash taken before, or the two remote hashes differ (a live
  append: just rerun). `--dry-run` runs `rsync -n --itemize-changes` only: nothing written, no hash.
* ssh uses the wolfpack key with `IdentitiesOnly`, `IdentityAgent=none`, `BatchMode`.

## Running it

Run the sandbox with `pnpm dev:stack [--app console|none]` (`packages/devtools/src/stack/dev-stack.mjs`). It builds this checkout (turbo;
`DEV_STACK_SKIP_BUILD=1` skips it), then starts workerd (`DEV_WORKERD_PORT`, default 7151) and, unless `--app none`, the
console (`DEV_CONSOLE_PORT`, default 3220) against the wolves folder `DEV_WOLVES_DIR` (default `~/wolves/dev-sandbox`).
If that folder holds no wolf it scaffolds one minimal wolf ("sandbox"); wolves already there (e.g. a snapshot taken above)
are used as they are. It refuses any path touching `~/wolves/local` and the live ports, runs with `HOME=<sandbox>/.home` and
no inherited `WOLF_*`/`WOLFPACK_*` vars, and Ctrl-C stops every process. Live ports refused: 7141, 3210, 3230 and the
preview slots 3231-3234. Without a terminal (a worker), use `pnpm dev:stack start [--app none]` / `status` / `stop`
(or `wolfpack run stack -- dev ...`): `start` detaches the same foreground runner, recording its pid in `<sandbox>/.dev-stack.json`
and logging to `<sandbox>/logs/dev-stack.log`, and fails (exit 1, pointing to the log) if the runner is gone after 1 s;
`stop` SIGTERMs it only after `ps` shows the pid is still this script running for this sandbox (`--sandbox <dir>` on its
command line), waits up to 10 s for it to exit, and keeps the pid file (exit 1) if it did not. `WOLFPACK_MODELS_FILE` overrides the scaffolded
`models.json`. It does not run the extension install below, the Ollama check or the api-key check. There is no
attach mode and there are no `sandbox:stack*` or `dev:stack:desktop` scripts; the desktop app is started by hand
(`pnpm --filter @wolfpack/desktop dev`).

A models file with transport `api` needs `ANTHROPIC_API_KEY` (e.g. in `~/.wolfpack/.env`); the dev `models.json` is
`subscription`: the Claude Agent SDK uses your local login. `librarian-dev` embeds with local Ollama
(`127.0.0.1:11434`, `nomic-embed-text`); start it first or its sweep backs off.
To keep model usage low while testing, add `tiers: {main: {model: claude-haiku-5-5}, smart: {model: claude-haiku-5-5}}` to
the wolves' `wolf.yaml`.

**Extension bundles.** wolfd loads each wolf's extensions from the installed bundle in its den
(`<sandbox>/dens/<wolf>/extensions/<ext>/index.js`), which nothing else rebuilds. Run `node packages/devtools/src/preview/dev-stack-extensions.mjs ~/wolves/dev` by hand before starting; it builds the
CLI from this checkout and runs `sandbox install-extensions` for each sandboxed wolf whose bundle is missing or older than
its sources (one line per wolf: installed / up to date). Non-sandbox dens are only
warned about, never written. Set `DEV_STACK_NO_EXT_INSTALL=1` to skip. Do not use a global `wolfpack` for this: the CLI
bundles the checkout it lives in.

**Desktop notifications.** The dev Electron app (`pnpm --filter @wolfpack/desktop dev`, by hand) is "Electron" in macOS: allow it under System Settings → Notifications →
"Electron" (it only appears there after the first notification attempt). Every notification decision (received, rejected
with the reason, shown, clicked) is written to the desktop main log.

### Debugging the live chat stream

Set `WOLFPACK_DEBUG_STREAM=1` in the environment of the wolf process (wolfd) to log, for every in-flight assistant
`message_update`, the sequence of engine change types, e.g. `[wolfd stream] message_update changes=[text_start,text_delta]`.
`text_start` / `thinking_start` / `block` / `message` entries are the restream shapes that used to be dropped; if a reply
looks truncated, grep the wolf's log for these lines. With the dev stack: `WOLFPACK_DEBUG_STREAM=1 on the workerd you start`.
Off by default.

## Services with a key, end to end

A throwaway stack (real hub, workerd, wolfd and console) against a made-up MCP service with a made-up key. Linux only; needs `bwrap`, `unshare`, `nsenter`, `setpriv` and unprivileged user namespaces, and a built workspace (`pnpm build:packages`). The wolves and the service run in their own network namespaces, so the gateway's refusal of loopback addresses stays as it is. It uses its own temp folder and free ports.

```sh
e2e=packages/devtools/src/stack/service-e2e/run.mjs
node $e2e check [--keep] [--only ask-0,ask-g]     # scripted cases, no model; --keep leaves the folder and logs
node $e2e check-sign-in [--keep]                  # browser sign-in against a fake sign-in server; the check plays the owner's browser
node $e2e check-google [--keep]                   # Google connection against a fake Google; needs openssl too
node $e2e check-sign-in-console [--keep]          # the same sign-in, clicked through the real console in headless Chromium (1440 and 390 wide)
node $e2e start [--console-port 3290] [--ask]     # the same stack with the console, to use by hand
node $e2e status | stop | change-tool | restore-tool | hub-down | hub-up
```

`check-google` makes a certificate authority per run for the fake's HTTPS, gives the test wolves a network that leads Google's four names to the fake (code in `scripted-wolfd.mjs`; the product has no setting for it), and first proves from inside each wolf that neither a public address nor a name lookup works. Run it in one memory scope: `systemd-run --user --scope -p MemoryMax=4G -p MemorySwapMax=0 node $e2e check-google`.

Its `invite` case can only prove that an invitation is refused and sends nothing, because nothing can ask the owner yet. When ask first is merged, add these steps to it: the call files a request and sends no write; the request shows every guest; after approval the invitation is sent exactly once, with `sendUpdates=all`; nothing is written after the owner declines, after the event changed, or after a disconnect. Step `h` then has to allow `sendUpdates=all` for that one approved write.

`start` prints the sign-in link, the service address and the fake key. The model is scripted: a chat line ``!calls [["service_tools",{}]]`` runs those tools.

**Ask first.** The `ask-*` cases count the `tools/call` requests the fake service got: approve, decline, repeat, forged approval or claim, switched off or changed before sending, wolf and hub restarts, disconnect, and what logs hold. `--only` takes name prefixes; the `ask-` cases need `ask-0`. By hand, `start --ask` leaves one call waiting in w1's home thread, and `hub-down` / `hub-up` make the hub fail and come back.

**What the wolves can see.** workerd, wolfd and everything they start run under `bwrap` (needed as well) with their own process list: the system folders and this checkout read-only, and the stack's temp folder read-write, without the hub's data. No home folder, other temp folders, `/run` or `/var`. Check `q` proves it.

**Real model.** `--real-model` starts the normal wolfd. It costs real usage.

```sh
node $e2e start --real-model [--model claude-haiku-5-5] [--second-model claude-sonnet-5-5] [--message-cap 12]
```

- Set one of `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` in the shell. No login file is read or shown to the wolves: they get a placeholder, and a proxy outside their view adds the real value. A login that only exists as a provider plug-in or a stored sign-in is not supported.
- `w1` uses `--model`, `w2` uses `--second-model` (default: the same).
- The proxy forwards only `POST /v1/messages` for those models, and at most `--message-cap` times per stack run, counted in `model-messages` in the stack folder.

## Updating the runtime checkout

`pnpm runtime:update [--dry-run]` brings the live stack up to `origin/stable` after the owner has merged a release PR:
it fetches `stable`, fast-forwards the `stable` runtime checkout (and refuses if it cannot), runs `turbo run build`,
rebuilds stale den extension bundles for non-sandbox wolves (old dir kept as `extensions.bak-<ts>`), and says whether to
reload the console (Cmd-R) or restart the stack. It never merges a branch, never rebases and never pushes; a branch argument
is refused (open a release PR with `wolfpack run pr -- prepare` instead). The `stable` worktree is found via `git worktree list`;
override with `RUNTIME_BRANCH`, `WOLVES_DIR`. It needs to reach `origin` to fetch; offline, only `--dry-run` works (it does not fetch).

### Preview a worktree's console in a browser tab

The fastest loop for UI work: pick a worktree, its live console opens in a browser tab, every save shows within seconds. The
desktop app's main window stays on your stable console, and **the wolves are not touched**: no build, no restart, no y/N.

```sh
wolfpack run preview                 # pick a worktree (arrow keys); its console opens in the browser
wolfpack run preview -- detach-chat     # or name it: a unique match on the worktree folder or the branch (a path works too)
wolfpack run preview -- status          # worktree, URL, console up or down, wolves on stable or moved
wolfpack run preview -- off             # stop the console
```

- **The picker** (the numbered list only when there is no terminal) has one line per worktree: the branch without `feat/` cut to its
  id and two words (`yu741qH-floating-chat…`), then the folder name; a worker's copy shows as `detach-chat (worker)`. The
  highlighted row's hint is the path. The current console's worktree is `active` and first, then the worktree you are in, then
  the newest commit. `stable`, the main checkout, detached heads and branches already merged into `wolf/<wolf>` or `stable` with no
  edits are hidden; "Show all worktrees…" lists them. The runtime checkout (`~/wolves/local/runtime/wolfpack`) is never offered.
- **A name** picks directly: an exact match on the folder or branch (with or without `feat/`) wins, else a substring. An ambiguous
  name lists the matches and exits 1; no match says so (a git ref with no worktree still previews the old way, see below).
- **What it does.** If `<worktree>/apps/console` has no `node_modules` it runs `pnpm install --frozen-lockfile --prefer-offline`
  there first (one status line, output in `~/.wolfpack/preview/last-run.log`). Then it serves `next dev static-shell` (behind the hub proxy) from
  `<worktree>/apps/console` on `127.0.0.1:3230` (`PREVIEW_CONSOLE_PORT`) against the local wolfd
  (`WOLFPACK_API_URL=http://127.0.0.1:7141`) under the launchd agent `com.wolfpack.preview-console` (log
  `~/.wolfpack/preview/console.log`), waits up to 90 s for `/api/wolves` to list a wolf (the first request compiles), and runs
  `open http://127.0.0.1:3230`. The console reads its Pack keys from `~/.wolfpack/preview/keys.env` (`WOLFPACK_KEY_FILE`; absent until a key is set), so they
  survive a switch. If port 3230 is held by something else (a hand-started `next dev`) it refuses.
- **All wolves, like stable.** If this Mac is paired with a hub (`~/.wolfpack/workerd/hub.json`, the file workerd links with; only its
  `hubUrl` is read, never the token), the preview console runs in hub relay mode: `WOLFPACK_HUB_URL` and `HUBD_PUBLIC_URL` are the
  paired hub, `WOLFPACK_CONSOLE_PUBLIC_ORIGIN=http://127.0.0.1:3230`, and no `WOLFPACK_API_URL`. `status` prints `hub: <url>`. With no
  hub it keeps the local-only env (only this stack's wolves), says so, and `status` prints `hub: none (local wolves only)`.
  **Signing in the preview tab.** The tab is a new origin, so it needs a hub token. After the console is up, `wolfpack run preview` mints a
  single-use *browser* pairing code with a token this Mac holds (`WOLFPACK_HUB_TOKEN`, a console or browser token), redeems it
  (`POST /v1/pair`, label `preview <host>`) and opens `http://127.0.0.1:3230/pair#token=…`, which stores the token in the tab's
  localStorage. The marker `~/.wolfpack/preview/paired.json` keeps only the paired token's *id*; later runs open `/`. Force a fresh
  pairing with `wolfpack run preview -- pair`. The token in workerd's `hub.json` is a **worker** token and the hub refuses it for minting
  (403), so without `WOLFPACK_HUB_TOKEN` the tab opens `/pair` and the output prints the `wolfpack device pair --kind browser` command to run on
  the hub host. In hub mode "console up" means `/api/wolves` answers 200 or 401 (unpaired); a 5xx or a refusal stops it.
- **Another worktree while one runs** switches the console in place and opens the URL again.
- **`preview dev [dir]`** is the same console for the worktree containing cwd (or `dir`), without opening the browser.
- **`off`** stops the console and clears the state. If the state shows the **wolves were moved** (now, or by an older run) it then
  asks y/N to put them back on stable. `--console` stops only the console; `--all` also restores the wolves without asking; with no
  terminal and no flag the wolves are left and the output says how to restore them. `--dry-run` prints the plan.
- A worker worktree is deleted when the worker finishes: `status` then says the dir no longer exists; pick another, or `off`.
- A branch literally named `dev` cannot be previewed by that name (use `origin/dev`).
- Older previews that pointed the app's `console.json` at the local console are still undone by `off`.

### Agent slots: a thread checks its own worktree's console

An agent that needs to look at its own worktree gets a private static-shell dev console (`next dev static-shell` behind a hub proxy), so the owner's preview on 3230 is never touched.

```sh
wolfpack run preview -- slot get detach-chat [--json]   # prints http://127.0.0.1:3231 (3231 and up), starting it if needed
wolfpack run preview -- slot list [--json]              # port, worktree, pid, start, last use
wolfpack run preview -- slot release <worktree|port>    # stop it
```

- `get` takes a worktree name or directory (same matching as `wolfpack run preview -- <name>`) and returns once the slot answers HTTP (the first page compiles on its first request). Asking again reuses the slot and resets its idle timer. `release` takes the port, the directory or the folder name (matched against running slots, so a slot whose worktree was deleted can still be released).
- **Keep it alive:** a slot stops and releases its port after 20 minutes without a `get` or an HTTP request through its port (`PREVIEW_SLOT_IDLE_MS`, in ms). Opening the page counts as use.
- **At most 3 slots** (`PREVIEW_SLOT_MAX`, never more than 4). A third worktree is refused at once with the busy slots and the `release` command; it does not wait.
- Each slot is a detached process group (a small runner plus `next dev` and its workers), log `~/.wolfpack/preview/slots/<port>.log`, state in `~/.wolfpack/preview/slots.json` under a lock file (two simultaneous `get`s never share a port; ports something else listens on are skipped). No launchd job per slot. A dead runner is dropped, and what it left behind stopped, on the next slot command. Only a pid that `ps` shows is a slot runner is ever signalled.
- **Idle stop:** the runner exits (stopping `next` and its workers) when its slot is idle or gone from `slots.json`, with no command needed.
- **Hub token:** a slot gets `WOLFPACK_HUB_TOKEN` from the caller's environment, else from the file `~/.wolfpack/preview/hub-token` (trimmed), so its pages load without `/pair`. One-time setup, in two steps (the token is never typed into a chat or printed):
  1. get a pairing code. A **browser token is enough and is preferred** (no ssh, fewer rights than a console or worker token): in the console open Settings → Connections → Pair a new device and copy the code, or on the hub host run `wolfpack device pair --kind browser --label "preview <hostname>"` (the form in `deploy/hubd/RUNBOOK.md` §5, with `--kind browser`). The code is single-use and lasts 10 minutes;
  2. here: `wolfpack run preview -- token`, then paste the code at the hidden prompt. Use the prompt rather than `echo <code> | …`: an echoed code lands in your shell history and the process list (`--code-stdin` exists for scripts and tests, and refuses to run on a terminal). It redeems the code (`POST <hub>/v1/pair` with no `kind`, so the hub takes it from the code and a browser or console code both work; a code that turns out to be a worker code is refused, nothing is saved, and the message names the token id to revoke), writes the token to `~/.wolfpack/preview/hub-token` (mode 600, atomically) and prints only `saved hub token for preview slots (id …)`. A bad or expired code prints the hub's status and leaves any existing file alone. Saving a new token does **not** revoke the old one: the id it prints is the new token's; revoke an old token on the hub host with `hubd tokens revoke <id>` (find ids with `hubd tokens list`).

  `slot get` prints these two steps (and `--json` carries them as `tokenSetup`, next to `noToken: true`) when it finds no token. It warns if the file is readable by group or other (and still uses it). The value goes only into the slot's environment: never into `slots.json`, the runner's command line, the logs or `--json`.
- **Old browsers are read-only here.** A browser that sends no `Sec-Fetch-Site` header (such as Safari before 16.4) can be refused with 403 when it saves through a local preview or `wolfpack up`.
- **Each browser pairs each slot port once.** The console keeps its hub token in the browser (localStorage, per origin), and `http://127.0.0.1:3231` is a different origin from 3232 and from 3230, so the server-side `hub-token` does not sign a page in; an unpaired slot page redirects to `/pair`. For your own browser run `wolfpack run preview -- slot pair <port>`: it mints a browser code with the hub token (`WOLFPACK_HUB_TOKEN`, else `~/.wolfpack/preview/hub-token`), redeems it as a browser token labelled `preview slot <port> <hostname>`, opens `/pair#token=…` in your default browser and prints only `signed in your browser on :<port> (token id …)`. The port must be a running slot (never 3230, which `wolfpack run preview` pairs itself). `--print-url` is the machine interface for the wolf browser extension: stdout is only the URL (one line), nothing is opened, messages go to stderr; **that URL is a secret**, so only a reader that never shows it should use it. Agents' browsers do this automatically. With no token able to mint (none saved, or the hub answers 401/403) it exits 1 and prints the same two setup steps as `slot get`. The token never goes into `slots.json`, logs or errors. Details of `pair`:
  - **Call it only when the page is on `/pair`.** Every call mints a new browser token on the hub, and nothing revokes old ones yet (revocation is a separate item, `work-wolfpack-O3U4Et5`), so do not call it on every page load or in a loop.
  - It tries the `hub-token` file first, then `WOLFPACK_HUB_TOKEN`, so a wolf shell's worker token (which the hub refuses to mint with) is not sent first. This differs on purpose from `slot get`, which hands a slot's server env `WOLFPACK_HUB_TOKEN` first.
  - It sends no `kind` when redeeming, like `token`: a code from `/v1/tokens/pairing-codes` is a browser code and redeems as one.
  - If the browser cannot be opened it exits 1 with a message that does not contain the URL.
  - It does not refresh the slot's `lastUsed`: only `slot get` keeps a slot alive against the 20-minute idle stop.
- **`get` only succeeds when the slot answers HTTP** (up to 90 s, `PREVIEW_SLOT_WAIT_MS`). If next exits first (for example "Another next dev server is already running") or never answers, the slot is released and `get` fails quoting the last useful log line. A worktree whose `apps/console` is already served by a `next dev` that is not a slot (such as the 3230 preview) is refused up front, found by a read-only `lsof` lookup of listeners' working directories, and that process is never signalled.
- The worktree needs `apps/console/node_modules` and built workspace packages; otherwise `get` refuses and says to run `pnpm install` / `pnpm build` there. Nothing is built for you.
- `wolfpack run preview -- status` adds a read-only `slots:` line when any are running. Port 3230 and the other commands are unchanged.

### Move the wolves onto a worktree (`--wolves`)

Only when the *backend* is under test: `wolfpack run preview -- --wolves [name]` opens the picker (or takes a name, a path) and runs the
wolves from the worktree. This is the old default and is unchanged. The picker here shows build state: one line per worktree with
a mark **● built, ◐ stale, ○ not built** plus `active` and `edited`; "builds first, ~3 min" is in the hint of a stale or not-built
row, and picking one builds it (install plus build, output in `~/.wolfpack/preview/last-run.log`) and then starts the preview. A
worktree is built when a stamp (`~/.wolfpack/preview/builds/<hash>.json`, kept outside the worktree so it never looks dirty) says
so, or, with no stamp, when its `workerd.js` and cli `dist` are newer than its HEAD commit.

Moving the wolves runs them **straight from the worktree**: no copy and no rebuild. `~/Library/LaunchAgents/com.wolfpack.stack.plist`
is rewritten so its working directory and `workerd.js` path point at the worktree (everything else is kept); the original bytes
are recorded in the state file and in `~/.wolfpack/preview/stack.plist.orig`, and restored exactly by `off --all` and by an
automatic rollback. The live console (`next dev static-shell`, as above) is served from the same worktree. The runtime checkout is
not touched. Because this restarts the wolves (and ends the wolf session running the command), it asks y/N first; with no terminal
it needs `--yes`. Explicit forms: `wolfpack run preview -- --wolves <name or worktree dir> [--build] [--yes]`; `wolfpack run preview -- <ref>` still works for a
commit with no worktree (it asks y/N too).

While a worktree preview runs:

- **Console edits** are live through `next dev static-shell`; nothing to do.
- **Backend edits** are rebuilt in the background by the launchd agent `com.wolfpack.preview-watch` (`tsc --build --watch` on the
  worktree, log `~/.wolfpack/preview/watch.log`). The wolves keep running the old code until you restart them: `status` (and
  `status --json`, field `restartNeeded`) says **restart needed** once a rebuild finished after the wolves started, and
  `wolfpack run preview -- restart` asks y/N, runs `launchctl kickstart -k gui/<uid>/com.wolfpack.stack` and waits for `/healthz`. There
  is no automatic restart: it would cut off the wolf making the edits.
- `wolfpack run preview -- off` stops the console, then asks y/N to put the wolves back on stable (the plist is restored, the watcher
  stopped). `--console` stops only the console; `--all` skips the question.
- **The `wolfpack` command follows the worktree.** The global `wolfpack` is a symlink (`.../lib/node_modules/@wolfpack/cli`) to the
  runtime's `packages/cli`, and stable's CLI has no `preview`. So starting a worktree preview records that link's target in the
  state file, then points it at `<worktree>/packages/cli` (which must be built); a switch repoints it, keeping the original, and
  `off --all` and rollback put the original target back. `off --console` leaves it. If the global `wolfpack` is a real install
  rather than a link, or neither the worktree's cli nor the checkout the preview script came from has the `PREVIEW_CLI` marker
  (a worktree branched before this feature has an older `preview` command that would misread the state: the link then goes to the
  script's own checkout, with a line saying so), it is not touched; use `node ~/.wolfpack/preview/bin/runtime-preview.mjs status|restart|off` instead.
- If the worktree is deleted while active (a worker's copy), `status` says so; `off --all` still restores the plist.

Every `wolfpack run preview` command refreshes `~/.wolfpack/preview/bin/`, and the CLI runs whichever of that copy and its own
checkout's script has the higher `PREVIEW_VERSION` (a copy is never overwritten by a lower version), so the copy never goes stale. Stable's CLI has no `preview` command until this is released: until then run
`node ~/.wolfpack/preview/bin/runtime-preview.mjs ...` from any checkout that has it.

### Preview a branch on the live stack

`wolfpack run preview -- <ref>` runs a branch on the Mac, `wolfpack run preview -- status` shows where you are, and `wolfpack run preview -- off`
returns to stable. `<ref>` is a branch or SHA. On `<ref>` it refuses a dirty runtime or a preview of another ref, fetches,
records `~/.wolfpack/preview/state.json`, then checks out the SHA (detached), installs and builds **while the wolves are still
up**. A failed build checks the previous ref back out and never stops the stack (state `build-failed`). After a good build a
detached helper (copied to `~/.wolfpack/preview/`) restarts `com.wolfpack.stack`, polls `/healthz` on 7141 for 60 s and logs to
`~/.wolfpack/preview/last-run.log`. Restarting ends the wolf session that ran the command: run `status` from Terminal.
`off` needs only the state file (it works after a crash at any phase): previous branch, fast-forward, install, build, restart,
clear state. Both take `--dry-run` (print the plan, change nothing). It never pushes or merges.

Beyond the switch itself:

- **Local console and the desktop app.** After a good switch the helper serves the preview build's static console shell
  (`apps/console/static-shell/out`, built with `pnpm --filter @wolfpack/console build:static`; `packages/devtools/src/preview/runtime-preview-shell.mjs`) on `127.0.0.1:3230`
  (`PREVIEW_CONSOLE_PORT`), with `WOLFPACK_API_URL=http://127.0.0.1:7141`. It runs as its own launchd agent,
  `com.wolfpack.preview-console` (plist in `~/Library/LaunchAgents`), so it outlives the wolf session and the CLI, and survives a
  reboot; its log is `~/.wolfpack/preview/console.log`. Then, in `~/Library/Application Support/Wolfpack Console`, if it exists, `console.json` is backed up (`console.json.preview-backup`), its old `consoleUrl` (or its
  absence) is recorded in the state file, and `consoleUrl` is set to the local console; other keys are kept. **Quit and reopen
  Wolfpack Console** (the app is never killed). `off` restores each file exactly (or removes the key), stops the agent and
  removes its plist. `PREVIEW_USERDATA_ROOT` overrides the userData root (tests use it).
- **Deep health check and rollback.** `/healthz` alone is not enough: the console must list at least one wolf on `/api/wolves`
  and return a list on `/api/chats` (wolfd's `/v1/wolves` only tells a dead console from a dead wolfd). If that fails within
  the timeout, the helper stops the console, checks out `previousRef`, builds, restarts and ends in phase `rolled-back` with
  the `reason` in the state (see `wolfpack run preview -- status`). A rollback that itself fails ends `stack-down`: use the manual way back.
- **`off` from an old branch.** Every preview command copies the preview scripts and their imports to `~/.wolfpack/preview/bin/`; `wolfpack
  preview` runs that copy when present. The guaranteed way back is `node ~/.wolfpack/preview/bin/runtime-preview.mjs off`.
- **Refs.** `origin/<ref>` is preferred, unless the local `<ref>` is ahead of it or has diverged: then the local one is used
  with a warning. A detached runtime is found at `WOLVES_DIR/runtime/wolfpack` (or `~/wolves/local/runtime/wolfpack`) and its
  previous branch defaults to `RUNTIME_BRANCH`. If local `stable` is ahead of `origin/stable`, `off` warns and stays on the local one.
- **Output.** Build output goes to `~/.wolfpack/preview/last-run.log` (one progress line on the terminal).
  `wolfpack run preview -- status --json` prints the state, `consoleUrl` and the last log lines. Use `pnpm runtime:update` for
the normal stable update, which still refuses a branch argument.

#### Manual way back

For a **worktree preview** the runtime checkout was never touched, so the way back is the saved plist (the helper prints this too):

```sh
cp ~/.wolfpack/preview/stack.plist.orig ~/Library/LaunchAgents/com.wolfpack.stack.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.wolfpack.stack.plist
rm -f ~/.wolfpack/preview/state.json
```

For a ref preview:

If `node ~/.wolfpack/preview/bin/runtime-preview.mjs off` does not work, or the helper reports `stack-down` or `unhealthy` (it prints this block too):

```sh
cd ~/wolves/local/runtime/wolfpack && git checkout stable && pnpm install --frozen-lockfile --prefer-offline && node scripts/turbo.mjs run build
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.wolfpack.stack.plist
rm -f ~/.wolfpack/preview/state.json   # when the stack is back on stable
```

The helper refuses to stop anything when the plist is missing (`plist-missing`), retries `launchctl bootstrap` five times
(2 s apart) after the bootout, and records `stack-down` if that never works.
