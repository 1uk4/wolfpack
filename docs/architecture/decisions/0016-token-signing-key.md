# 0016. Token signing key, token scopes and gate marker

Status: accepted (work-wolfpack-kp46HVn, feature F5). Reconciles design 03 ("no secrets in the pack") with design 06 §1 ("signed by a key held in pack.yaml").

## Context

F4-7 added Ed25519 signed tokens with a key in `<dataDir>/auth/signing-key.json`. F5-6 issues tokens with scopes (`owner`, `device`, `wolf:<name>@<machine>`, `machine:<id>`) and has to say where the key lives.

## Decision

1. `pack.yaml` holds only the PUBLIC key: `signing: {alg: "ed25519", publicKey: <PEM>, kid}`. The private key stays in `<dataDir>/auth/signing-key.json` (0600) and never enters `pack.yaml` or a pack export. Machines cache the public key and verify offline. Backups must include `auth/` (tokens.json, signing-key.json).
2. At start hubd creates the key if needed and publishes `signing` through `registry.mutatePack`. It writes only when the key or kid differs, so a second start adds no revision. A hub with no pack yet, or an unreadable key, logs and keeps serving. Rotation is out of scope: a new key means a new kid and every issued token dies at its `exp` (72 h).
3. Issue: a pairing code may bind a `scope` (`hubd`'s store `mintPairingCode({scope})`), and the owner may call `POST /v1/tokens {scope, label}`. Both return the opaque token (the record that revoke acts on) and a signed token (`signedToken`, `kid`, `publicKey`). A wolf scope needs an active wolf whose pack machine equals the scope's machine; a machine scope needs the machine in the pack. The check runs at mint and again at redeem. Else 400 (401 at redeem).
4. Stored shape: owner = console token with the owner flag; device = browser token; wolf and machine = a worker token with `hostId` = the machine and an explicit `scope`. A signed token's `sub` is the record id, so revoking the record kills the signed token too.
5. Legacy host-scoped worker tokens (no `scope`) keep working unchanged and read as `machine:<hostId>` until F18. Machines re-pair one at a time.
6. One check point, `scope-policy.ts`: `ROUTE_SCOPES` maps a route name to the allowed scope kinds, and the dispatch calls `requireScope` before the handler. Handlers keep their finer checks (owner flag, console token for pack writes).

| Route | owner | device | machine | wolf |
|---|---|---|---|---|
| GET /v1/pack, /v1/machines(/:id), /v1/wolves/:name | yes | yes | yes | yes |
| PUT/PATCH /v1/pack, PATCH /v1/machines/:id, POST/PATCH/DELETE /v1/wolves, retire | yes | no | no | no |
| POST /v1/tokens, POST /v1/tokens/:id/gate | yes (owner flag) | no | no | no |

   Work and KB writes keep their rules, with one new limit in `wolfActorFor`: a wolf-scoped token acts only as its own wolf (a different `X-Wolf`/body wolf is 403, none named means its own); a machine-scoped or legacy token acts for any active wolf of its machine. Presence reads (F5-5) and event filtering by scope (F5-8) are not wired here.
7. Revocation follows the pack: on every registry change, tokens with an explicit wolf or machine scope are revoked when the wolf is retired, deleted or moved, or the machine is removed. Legacy host tokens are not touched.
8. Gate marker: `TokenClaims.gate: true`. `POST /v1/tokens/:id/gate` (owner) signs a 5-minute device token with it for a device-scoped record; `requireGate(identity)` is the check for the F10 gate routes. The phone carries a plain device token; the approval UX is F10.
