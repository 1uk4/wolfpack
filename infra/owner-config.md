# Owner config map (private; infra/ is excluded from the public export)

Values the owner's own setup must supply now that the public repo carries only neutral defaults (work-wolfpack-2NeIn4c, feature work-wolfpack-Smedsw7).
`<unknown>` = the owner's real value was not findable from the repo; fill it in. The `/opt/wolfpack-*`, `/etc/wolfpack`, `/home/wolf-<name>` layout is generic convention and is not configurable.

| Setting | Where | Owner's value | What breaks without it |
|---|---|---|---|
| `WORKERD_ANNOUNCE` | `/etc/wolfpack/workerd.env`, or `deploy/workerd/setup.sh setup --announce NAME` (`setup.sh:8-9`, `:114-124`) | `hal` | workerd (link-only) announces no wolf: the hub shows the host with no wolves. setup refuses a link-only workerd with an empty list. An existing env file wins over the flag. |
| `WORKERD_WOLF_UNIT` | same env file, or `setup.sh --wolf-unit UNIT` (also `uninstall --purge --wolf-unit`) (`setup.sh:10`, `:21`) | `wolf-ETAy7b` | setup skips the existing-wolf unit check and the mirror-group add; `uninstall --purge` cannot read that unit's `EnvironmentFile=`. |
| `WOLFPACK_AUTO_UPDATE_WOLVES` | `/etc/wolfpack/auto-update.env` | `<unknown>`. How to find it: on each host run `systemctl list-units 'wolfd@*' --no-legend` (the part after `@` is the name), or `ls -d /home/wolf-*/release`. Names must match `^[a-z0-9][a-z0-9-]{0,26}$`, space or comma separated (`scripts/auto-update.mjs:501`). | Each name becomes a unit `wolfd@<name>` (version file `/home/wolf-<name>/release/VERSION`). Empty = wolfd is never auto-updated. Invalid names are dropped silently. |
| `WOLFPACK_AUTO_UPDATE_UNITS` | `/etc/wolfpack/auto-update.env` | `<unknown>`. How to find it: `systemctl list-unit-files 'hubd*' 'workerd*' 'console*' 'wolfd@*'` on each host. The example now matches the code default (`scripts/auto-update.mjs:500`): `hubd workerd workerd-wolves wolfd console`. | Drop `workerd-wolves` if the host does not run it; list exactly what the host runs. |
| `hubd kb-backfill --librarian-ledger <file>` | CLI flag (renamed from `--dewey-ledger`) | path to the old librarian ledger: `<unknown>`. How to find it: `ls /root/librarian-events.*.jsonl` or `find / -name 'librarian-events*.jsonl' 2>/dev/null` on the hub host (`packages/hubd/src/cli.ts:100-102`, `:154`). | Old command lines using `--dewey-ledger` fail. Without the flag canonical ids fall back to entry ids and ledger-only items cannot be joined. |
| `KB_DEN_LOCAL` | env, read by `extensions/wolfpack-memory/unified.ts:111` and `:119`, and `unified-crawl.ts:42`; the launchd plist for the local librarian writes it (`packages/cli/src/local-librarian.ts:97`). | `<unknown>`. How to find it: `grep -R KB_DEN_LOCAL ~/Library/LaunchAgents /etc/wolfpack 2>/dev/null` on the machine that runs the KB sweep. | Default is `<wolf den>/kb`; set it only when the local KB den lives elsewhere. |
| `color: "#f59e6c"` on the `snapjack` domain | `domains.yaml` `color` (KB base); read by `apps/console/src/core/graph/kb-graph-model.ts:112`. The colour is data, not in this repo; confirm it is still in the KB base. | `#f59e6c` | The graph picks an automatic palette colour for the domain instead of the owner's. |
| `WOLFPACK_PACK_HUB_HOST` | console env (`/etc/wolfpack/console.env`), read at runtime by `apps/console/src/core/pack/pack-map.ts` | `<unknown>` (default `my-hub`, `pack-map.ts:39`). How to find it: the `WOLFPACK_MACHINE` value in the hub's `/etc/wolfpack/hubd.env` (`grep WOLFPACK_MACHINE /etc/wolfpack/hubd.env`). | The pack panel names the hub's machine card `my-hub`; set it to the machine name hubd reports (`WOLFPACK_MACHINE`). Optional. |
| `WOLFPACK_AUTO_UPDATE_HOST` | `/etc/wolfpack/auto-update.env` (`scripts/auto-update.mjs`) | `<unknown>`; `hostname -s` on each host is the default (`scripts/auto-update.mjs:603`) | The name the host uses in the status file; default is the short lowercased OS hostname. Optional. |
| `WOLFPACK_PROTECTED_HOST_DIRS` | env, comma list of plain directory names (`packages/cli/src/commands/sandbox.ts`) | `<unknown>` (`packages/cli/src/commands/sandbox.ts:118`). How to find it: any private directories under the home dir you want kept out of sandbox snapshots (`ls -d ~/*/`). | Extra host directories the sandbox snapshot treats as protected; without it only built-in ones are. Optional. |
| `WOLFPACK_HEALTH_WORKERDS` | `/etc/wolfpack/console.env` (now commented out in the example) | `workerd-wolves=http://127.0.0.1:7143` if the owner runs that unit | Without it the console probes the default `workerd=http://127.0.0.1:7141` and may show a missing workerd. |
| `HUBD_HOST`, `WOLFPACK_HUB_URL`, `HUBD_PUBLIC_URL` | `hubd.env`, `console.env` (examples now say `CHANGE-ME`) | tailnet IP of the hub: `<unknown>`. How to find it: `tailscale ip -4` on the hub host. | Existing env files are never overwritten by setup, so the live host is unaffected; only fresh installs need these filled in. |

## Added this round

| Setting | Where | Owner's value | What breaks without it |
|---|---|---|---|
| `release.publishRef` | `~/.wolfpack/config.yaml` | `wolf/1uk4` | None: the built-in fallback is still `wolf/1uk4`. `--ref` wins over config. |
| `WOLFPACK_PREVIEW_MERGED_INTO` | env of `wolfpack run preview` (scripts/runtime-preview-worktree.mjs; the script does not read config.yaml) | not needed | Optional extras. The default already counts origin's default branch (else `stable`) and every local `wolf/*` branch as merged-into targets, so `wolf/1uk4` is covered. Set it only for another integration branch. |
| `WOLFPACK_UPDATE_REPO` | `auto-update.env` / Mac plist env | not needed: the default is the owner's own repo (`1uk4/wolfpack`) | Only for a fork; must be `owner/name` (no `.` or `..` segment), else it falls back and logs. |
| `DEPLOY_BASE_URL`, `DEPLOY_OPT_ROOT` | env of `deploy-release.sh` | not needed | Overrides now honoured without `DEPLOY_TEST=1` (https only; `DEPLOY_OPT_ROOT` an existing root-owned real directory, no `..`, whitespace or `//`, not group/world-writable). Without `--sha256` a custom base URL is trusted for tarball and checksum. The default release URL in the script is still the owner's GitHub repo. |
| `remote.wolfUserPrefix` | `~/.wolfpack/config.yaml` | default `wolf-` | `wolfpack kb` now honours it; unchanged for the owner. |

## Follow-ups outside this task

- The global CLI in `workspaces/wolfpack/1uk4` needs `pnpm --filter @wolfpack/cli build` after the merge, or `wolfpack run release -- publish` and the help text keep the old behaviour.
- `infra/release/deploy-proof-inner.sh` was updated for the https override (http refused, https used in the dry run, test seams still ignored). `bash -n` passes; the Docker proof was not run.
