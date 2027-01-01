# @wolfpack/helper

The locked helper: a Node service that runs under its own Linux user, keeps service keys and tool rules, calls the services for the wolves, and changes keys and rules only on a hub-signed statement. On Linux it is installed by hand, see [install.md](install.md). It is not released or offered to users yet. Why it is built this way: [decision 0131](../../docs/architecture/decisions/0131-a-locked-helper-for-service-keys.md).

**No wider access to connections in the helper without confirmation on the computer.**
**This only protects when the wolf's account has no administrator rights.**

Connections in the helper read "Not protected" in the console: Wolfpack does not check whether the computer really keeps the wolf away from the key. The installer, `status` and the confirmation screen warn about administrator groups; [install.md](install.md#the-administrator-warning) says what that warning does not see.

## Run

`main.js init` creates the state once; `main.js serve` runs the service; `enrol` (the three answers on standard input) connects it to a hub, and `fingerprint` prints its key fingerprint. `serve --confirm-fd <n>` also serves the root-only socket that systemd passes in; without it nothing can be confirmed. All take `--config`, `--state`, `--run`, `--groups` and `--config-owner` (defaults in `src/platform.ts` and `src/run.ts`).

- Config (owned by root): `{format: 1, hostId, helperId, hubKey, wolves: [{user, wolfIds}]}`, `hubKey` an Ed25519 public key in PEM. The folder it is in belongs to root too, and only root can write either.
- State folder (the helper's, 0700): `state.json`, `machine-key.pk8`, the calls that wait for the owner (`asks/`) and the hub link. If the state or the key is missing or unreadable, every call and change is refused; `status` says why. `state.spare` is written ahead to more than the state's size: a save overwrites it and renames it over `state.json`. `status` shows `spare: "missing"` when the next one could not be made. A save that fails refuses everything until a restart; [install.md](install.md#failures) says what to check then.

## Sockets

One JSON object per line. The socket names the caller.

- `<run>/<user>/helper.sock`, group `wfh-<user>`: `status`, `list`, `tools`, `call` (Allow), `ask` (files an Ask first call) and `asked` (its state and result). A user whose group is missing gets no socket (`status` on the operator socket lists it in `noSocket`); with no user left, `serve` fails.
- `<run>/operator.sock`, the helper user only: `status` and `{op: "apply", statement, signature, sealed?}`.
- `/run/wolfpack-helper-confirm.sock`, root:root 0600: `list`, `approve`, `reject`, `disconnect`, `replaced`.

## Init

Every `init` needs a new `helperId` in the config: fresh state starts at version 0 with no used change IDs, so under an old `helperId` every statement signed before could be replayed.

`init` never replaces state. If it was interrupted, the state folder may hold `machine-key.pk8` without `state.json`, and both `init` and `serve` refuse it. Empty the state folder, set a new `helperId`, run `init` again and give the hub the new public key.

## Changes

A statement names a `user` and its `wolves` (sorted), both exactly as in the config. On `serve`, the stored keys and rules of a user who left the config, or whose list changed there, are dropped from the state, so changing the config back restores nothing. `blocks` apply to all users.

A change that widens access does not take effect: it is stored and waits up to 24 hours for an administrator. At most 16 wait, 4 MiB together. A tightening needs no confirmation: it applies as soon as the helper has fetched it (it asks the hub every 30 seconds, after failures up to 5 minutes apart) and drops the waiting changes it touches. So do a new hub key, a new helper ID and a changed wolves list, for all of them.

## Ask first

`ask` files the call with the hub. The hub signs the owner's approval; the helper then sends the call once, also when the wolf has stopped. A call waits 23 hours, at most 10 open per user. A lost answer is `unknown` and is not retried.

## Confirming

An administrator confirms with `/usr/local/lib/wolfpack-helper/confirm` (`list`, `approve <change id>`, `reject <change id>`, `disconnect <user> <service>`, `replaced <user> <service>`), a launcher that empties the environment and runs `confirm.mjs`. See [install.md](install.md#confirming).

## Entry points

`.` (`src/index.ts`): the service, state and hub link functions. `./main`: the program. `./install-main`: the installer. `./confirm-main`: the confirm program. Google connections are refused.

## Imports

`@wolfpack/client/runtime` (sealing), `@wolfpack/connections` (Ask first ledger and sending), `@wolfpack/gateway` (service calls), `@wolfpack/protocol` and `zod`. It is a daemon layer in `PACKAGE_LAYERS`: it imports no other daemon.
