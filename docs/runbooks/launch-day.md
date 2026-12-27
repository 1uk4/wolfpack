# Launch day: Wolfpack 0.2.0, public open-source launch (work-wolfpack-z5J2sg4)

Launch: **Mon 28 Dec 2026**. Ships wolfd, workerd, hubd and console at **0.2.0** (one tag set). Desktop stays on its own 0.4.x line. Part of Launch C (work-wolfpack-vBwHKFk).

**Owner-only steps are marked `[OWNER]`.** Agents never merge to stable, push tags, change repo visibility or run `gh pr merge` (docs/releases.md). Anything marked **check** could not be verified from the repo.

## 1. Roles, timeline, go/no-go
- **Owner** (`[OWNER]`): merges the release PR, pushes the rollback tag, changes repo visibility, announces, makes the go/no-go call.
- **Agent (home thread)**: dry runs, verification checks, dispatches `release-main` (`wolfpack run release -- publish`), triage drafts. Never merges or tags on stable.

| When | What |
|---|---|
| T-6 d (Tue 22 Dec) | Scope set. Release notes drafted. Private-repo check (section 4). |
| T-3 d (Thu 24 Dec, morning) | Release PR open (`wolfpack run pr -- prepare`), CI green. Fresh-machine install check. |
| T-2 d (Sat 26 Dec) | Rollback rehearsal on a scratch copy (section 7). |
| T-1 d (Sun 27 Dec) | Fixes-only freeze on `wolf/1uk4` starts. Re-pair every machine. Go/no-go checklist below. |
| T-0 (Mon 28 Dec) morning | Section 2 backups and the rollback tag, before the merge. hubd is down for the copy (a minute or two): take it before announcing. Then section 3. |
| T+0 to T+72 h | Monitoring (5), triage (6). Fixes-only freeze until Mon 4 Jan. |

### Go/no-go (all must be yes)
- [ ] CI (`ci` check) green on the release PR and on `stable` HEAD (full suite, eval).
- [ ] PR #391 (0.2.0 + retiredVersions) merged to wolf/1uk4 and in the release; until then the dry-run lines below fail.
- [ ] Privacy check clean on the public export: `node scripts/check-private-terms.mjs --denylist .github/privacy-denylist.txt` (run from the repo root; the script reads `--denylist <file>` or the `WOLFPACK_PRIVATE_TERMS` env; last run: `3402 files clean`, exit 0) (plus the private denylist via `WOLFPACK_PRIVATE_TERMS` if the owner has one). Exit 0, no `file:line` output.
- [ ] `node scripts/auto-tag.mjs --dry-run` on stable lists `*/v0.2.0` for every component. `node scripts/auto-tag.mjs --dry-run --channel main` lists `*/v0.2.0-main.1`. (`scripts/release-components.json` `releaseVersion` must be `0.2.0`; see open questions in the hand-off.)
- [ ] [OWNER] Every machine re-paired at T-1 (owner decision): per [self-hosting.md, Pair your first device](../self-hosting.md), a fresh code from `hubd.mjs pair --kind worker --host-id <host>` (as the `hubd` user), then `workerd pair http://<hub-address>:3150 <code>` on each worker; browsers and the console with `--kind browser` / `--kind console`, plus `--owner` for the owner's own devices (without it a device cannot change the pack or wolf settings). Revoke the old device tokens from the console afterwards.
- [ ] Release notes ready: removals, export-only rollback, upgrade steps.
- [ ] Fresh-machine install checked per docs/self-hosting.md (sections 2, 3, 5, 8 checklist) from the release assets.
- [ ] Private-repo check done (section 4).
- [ ] Repo-history rewrite done, or explicitly waived (docs/releases.md, "Before the repository goes public").
- [ ] Backups taken (section 2).

## 2. Backups before anything
1. `[OWNER]` Rollback tag on stable HEAD, at T-0 morning, before merging:
   ```
   git fetch origin stable
   git tag -a rollback/pre-launch-2026-12-28 origin/stable -m "stable before 0.2.0 launch"
   git push origin rollback/pre-launch-2026-12-28
   ```
2. On sfo-01 as root: stop hubd, back up the whole state dir (holds the ledger `/var/lib/hubd/ledger`, tokens, KB) and the env file, restart hubd (deploy/hubd/RUNBOOK.md section 6; `hubd export` does not work on sfo-01):
   ```
   systemctl stop hubd
   ( umask 077; tar --one-file-system -C /var/lib -cpf /root/hubd-state-2026-12-28.tar hubd ); rc=$?
   ( umask 077; cp -a /etc/wolfpack/hubd.env /root/hubd.env.2026-12-28 )
   systemctl start hubd
   [ "$rc" -eq 0 ] && echo "backup ok" || echo "BACKUP FAILED (tar rc=$rc)" >&2
   ```
   - [ ] `ls -l` both files (0600), `tar -tf` lists `hubd/ledger`. Never print `hubd.env`. Copy both off the host.
   - [ ] Check wolf work outboxes are empty (RUNBOOK, work write idempotency note).
3. Mac (take it at T-0 morning, before the merge): stop the stack with `pnpm stack stop`, copy the `.wolfpack` directory in your home folder to a dated backup next to it (name it with 2026-12-28), then `pnpm stack start`.
   - [ ] Confirm the copy exists and is complete. Never print secrets from it.
4. The rollback tag (step 1) and both backups (steps 2 and 3) are all taken at T-0 morning, before step 1 of section 3.

## 3. Go-live order
1. `[OWNER]` Merge the release PR into `stable` with a **merge commit** (never squash). Only after section 2 is complete.
2. `release-stable.yml` runs: `tag` (`scripts/auto-tag.mjs`) tags `*/v0.2.0`, `build` calls `release.yml` per tag, then the stable manifest is rewritten; `desktop` runs in parallel and needs the `desktop-release` environment approved (`[OWNER]`). Watch with one `gh run watch <id> --exit-status`.
3. Verify stable: GitHub Releases `wolfd/v0.2.0`, `workerd/v0.2.0`, `hubd/v0.2.0`, `console/v0.2.0` exist, are not drafts or prereleases, each has its `.sha256`; `stable.json` on release `stable-manifest` lists 0.2.0 for all four:
   `curl -fsSL https://github.com/1uk4/wolfpack/releases/download/stable-manifest/stable.json`
4. Dispatch the main channel: `wolfpack run release -- publish --ref stable` (runs `release-main.yml`; it shares the `release-stable` concurrency group, so wait for step 2 to end). Verify `*/v0.2.0-main.1` prereleases and `main.json` on `main-manifest`.
5. **Stable hosts** move when the owner presses Update on the machine's card (or `wolfpack update apply <machine>`); a user install with the auto switch on moves by itself. Check, don't wait blind:
   - Hub: `GET /v1/updates` or `wolfpack update status` (one row per machine).
   - Root host: `cat /opt/wolfpack/update/status.json`, `journalctl -u 'wolfpack-update@run.service'` (see `deploy/update/RUNBOOK.md`; a host not yet on the bundle path is set up from it first).
   - Mac: `pnpm stack status`.
   - A failed machine shows why on its card; Retry there once the cause is fixed.
6. **Main-channel hosts** on the retired `0.9.0-main` line compare above `0.2.0-main.1`, so they stay idle. Move each once, after the section 2 backups, by switching its channel to stable on the machine's card: an explicit channel switch may install a lower version.
7. Desktop: the `desktop` job of step 2 publishes `desktop/v0.4.x` and refreshes `desktop-latest` (`latest-mac.yml` last). Check the run is green and `latest-mac.yml` shows the new version (docs/releases.md, "Desktop feed"). The app bundles its own console, so it reaches 0.2.0's console only through this release. Do this before the hubs are relied on by the Mac app.
8. **Public step (placeholder, `[OWNER]`).** How the public repo is cut and published: see Launch A (work-wolfpack-DS4peCA). The announcement: work-wolfpack-ysFfEIF. Do not flip visibility or announce until steps 1 to 7 are verified. Check the updaters still work after the flip (section 4).

## 4. Private-repo caveat
Updaters and the hub read GitHub **unauthenticated** from one repo, hard-coded:
- `RELEASE_REPO = "1uk4/wolfpack"` (`packages/client/src/runtime/updates.ts`), used by hubd release notes (`packages/hubd/src/services/updates/release-notes.ts`: `api.github.com/repos/<repo>/releases/tags/<tag>`) and the update route (`packages/hubd/src/server/routes/updates.ts`).
- The updater (`packages/workerd/src/services/updater`): the `stable.json` / `main.json` manifests and the bundle download (override for tests: `WOLFPACK_UPDATE_MANIFEST_URL`), and `deploy/update/setup.sh` for the first install.
- Desktop: the `desktop-latest` release feed.

If the source repo is **private**, all of these get 404/401: no host updates, no release notes in the console, desktop cannot self-update, fresh installs cannot fetch assets. Options: (a) host releases in a public repo (`RELEASE_REPO`, the manifest and bundle urls, and the desktop feed must point at it: a code change and a new release), or (b) a token on every host (the updater sends none as read: **check**). (a) is the safe one.

Check before go-live (from a machine with no GitHub login, or `curl` with no auth header):
- [ ] `curl -fsSI https://github.com/1uk4/wolfpack/releases/download/stable-manifest/stable.json` returns 200 (or 302 then 200).
- [ ] `curl -fsS https://api.github.com/repos/1uk4/wolfpack/releases/tags/hubd%2Fv0.2.0` returns JSON (not 404).
- [ ] An asset and its `.sha256` download without auth.
- [ ] Repeat after any visibility change, and from sfo-01.

## 5. Monitoring (T+0 to T+72 h)
- [ ] CI on `stable` and on `wolf/1uk4`; `gh run list --workflow release-stable.yml`, `release-main.yml`, `desktop.yml`.
- [ ] Per host: Pack panel Machines, `GET /v1/updates`; on a root host `/opt/wolfpack/update/status.json`.
- [ ] Hubd: `curl -fsS http://<tailnet-ip>:3150/healthz` (run on sfo-01 or any tailnet machine; hubd binds the Tailscale IP only, RUNBOOK section 4), `systemctl status hubd`, `journalctl -u hubd`.
- [ ] Issues and PR inflow (`gh issue list`, `gh pr list`) at least morning and evening.
- [ ] [OWNER] **Fork-PR approval queue:** fork CI runs need maintainer approval for all outside collaborators (repo setting `all_external_contributors`, set 22 Dec; check with `gh api repos/1uk4/wolfpack/actions/permissions/fork-pr-contributor-approval`). Approve only after reading the diff; be strict with PRs that touch `.github/` or `scripts/`. Clear the queue at least twice a day.
- [ ] Security inbox: the repo Security tab (private vulnerability reports).

## 6. 72-hour triage
- Labels: the issue templates apply `bug` and `enhancement`. [OWNER] Create the severity labels (**check**: not in the repo): `sev1` (data loss, security, install or update broken for everyone), `sev2` (feature broken, workaround exists), `sev3` (cosmetic, question, request).
- No response-time targets (owner decision). Work sev1 first.
- **Fixes-only freeze from Sun 27 Dec until Mon 4 Jan:** only fixes land on `wolf/1uk4` and go out as 0.2.x patches. No features, no refactors, no new dependencies.
- **How a fix ships:** a one-commit fix with a test (git standard) lands on `wolf/1uk4` via a task branch; `wolfpack run pr -- prepare` opens or updates the release PR into `stable`; CI green; `[OWNER]` merges with a merge commit; `release-stable.yml` auto-tags `*/v0.2.1` (changed components, +1 patch); hosts update as in section 3 steps 3 to 5. Dry run first: `node scripts/auto-tag.mjs --dry-run`. Desktop gets its next patch from the same run. An urgent lone fix may take its own PR; otherwise batch on the `fixes` branch.
- **Security reports:** via SECURITY.md (GitHub private vulnerability reporting; its target is acknowledgement within 7 days, aim for 24 h during launch). Never discuss in public issues. Patch release as above, publish the advisory after.

## 7. Rollback
- [ ] **One machine** (a bad 0.2.0): Roll back on its card, `wolfpack update rollback <machine>`, or on a root host `systemctl start wolfpack-update@rollback.service`.
- [ ] **Full:** turn the auto switch off on every machine first, then roll each one back. `rollback/pre-launch-2026-12-28` marks the stable commit to cut a fix from (never force-push stable; revert the release with `git revert -m 1` on its merge commit, via a PR). If hubd state is damaged: `systemctl stop hubd`, move `/var/lib/hubd` aside, `tar -xpf /root/hubd-state-2026-12-28.tar -C /var/lib`, restore `hubd.env` from the backup, `systemctl start hubd`, check `http://<tailnet-ip>:3150/healthz`.
- [ ] **Export-only rollback:** 0.2.0 removes code (see the release notes); an older hubd may not read state written by 0.2.0, so going back past 0.2.0 means restoring the pre-launch backup and losing what was written since. The removals are listed in the Removals section of `docs/releases/0.2.0.md` (lands in a separate PR). hubd's startup import of the old `registry.json` is now skipped; old archives still import. Rehearse on a copy at T-2 (Sat 26 Dec): (1) copy the ledger backup (the tar from section 2) into a scratch dir; (2) extract the tar into the scratch dir and start a throwaway hubd on it with `hubd serve --data-dir <scratch>/hubd --port <unused port>` (`--data-dir` per the `hubd serve` usage in packages/hubd/src/cli/cli.ts; the service reads `HUBD_DATA_DIR` from `/etc/wolfpack/hubd.env`, so do not reuse that env file as is). deploy/hubd/RUNBOOK.md §6 restores onto the live data dir only: do not follow its restore line for a rehearsal, and never touch `/var/lib/hubd`.
- [ ] **Desktop:** no downgrade path. Ship a fixed 0.4.x patch (next patch from `release-stable.yml`).
