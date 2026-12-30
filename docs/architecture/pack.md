# Pack, machines, wolves, presence, identity

Status: stub, opened by F5 (`work-wolfpack-xCLLW91`). F5's tasks fill it in as they land; F6 and F12 update it.

This page will describe, as built, how the pack is written down and served: `pack.yaml`, `local.yaml` and the generated `wolf.yaml`; the pack, machine, wolf and presence routes; link frames; and identity (pairing, signed tokens and their scopes).

Related as-built pages: [contract.md](contract.md) (routes, errors, events), [reliability.md](reliability.md) (revisions, ETags, idempotency), [sdk.md](sdk.md).

## As built: pack.yaml as the registry store (F5-3)

- `<dataDir>/pack/pack.yaml` is the only store for hosts (`machines`), wolves and domains (`workspaces`). Files: `packages/hubd/src/ports/pack-file.ts` (read, write with revision bump), `registry.ts` (the in-memory view of the pack, its one write queue, the seed and the one-time `registry.json` import); the pack routes (`pack-routes.ts`: `/v1/pack`, `/v1/machines`, `/v1/wolves`; `workspace-routes.ts`: `/v1/workspaces`) are the HTTP surface. `/v1/registry/*` is gone (F18): hosts are `/v1/machines`, domains are `/v1/workspaces`, and a subscription is a wolf role (`PATCH /v1/wolves/:name` with `roles`, `null` removes one). `POST /v1/machines` and `POST /v1/wolves` also create the pack on a hub that has none. A wolf's `machine` is optional on create: the first signed-in machine to report an unassigned wolf takes it. Wolves retire with `POST /v1/wolves/:name/retire`. Release notes: [next 0.9.x](../releases/0.9.x.md).
- First start with no `pack.yaml` and an old `registry/registry.json`: `importRegistryToPack` builds the pack once (id and name are the hub's pack id, owner is `owner`). A rerun never overwrites. `registry.json` is left on disk and never written again (F18 deletes it).
- Every registry write re-reads the pack, merges the change (pack-only fields such as machine roles, budgets and roles of kept domains are kept), writes it with revision + 1, then bumps `pack.revision`.
- There is no `domains.yaml` (F18). hubd's KB readers read `pack.yaml` `workspaces` (`declaredWorkspaces`); each wolf reads `<kbBase>/workspaces.json`, which KbSync writes from `GET /v1/workspaces` after each domain sync (a wolf without a usable file skips its sweep tick). See [decision 0014](decisions/0014-generated-domains-yaml.md), superseded in part.
- An invalid `pack.yaml` at start is logged, hubd keeps serving, and registry writes are refused until it is fixed.
- wolf.yaml `workspaces:` is overloaded: a list = KB workspaces, a mapping = worktree config (`root`, `autosquash`). The engine loader and wolfd's `readWorkspacesConfig` each take their own form and ignore the other. F12 must move the worktree block (root, autosquash) to local.yaml or another key before generated wolf.yaml replaces hand-written ones (the generator writes only the list).
- A wolf's `workspace` path lives in `pack/wolf-cwd.json` until `local.yaml` readers land.
- Registry list and get reload the pack when it changed on disk (F5-4), so a pack route write is visible to them at once. Decision 0004 covers the ETag, If-Match and the retire hand-over.

## Services with a key

Full page: [connections.md](connections.md).

- `pack.yaml` `serviceBlocks` lists what no wolf may use, over any allow: `{service: "posthog" | <origin>, tool?}`; with no `tool`, the whole service. The hub reads it from the file on every call, and the rules read fails if the file cannot be read.
- Hub routes, under `/v1/wolves/:name`. Owner: `GET`, `POST connections`, `GET`, `DELETE connections/:id`, `PUT connections/:id/key`, `PUT connections/:id/rules`, `POST connections/:id/sign-in`, `POST connections/:id/sign-in/finish`, `POST connections/:id/sign-out`. That wolf's own token or its machine's: `POST`, `GET tool-asks`, `POST tool-asks/:id/claim`, `POST tool-asks/:id/result`, `PUT connection-key`, `GET connection-changes`, `POST connection-changes/:changeId/ack`, `PUT connections/:id/status`, `PUT connections/:id/catalogue`, `GET connection-rules`.
- State: `<dataDir>/connections/<wolf>/` (settings, rules, tool lists), `<dataDir>/connections/asks.json` (calls filed for [Ask first](connections.md#ask-first)) and `<dataDir>/connections-sealed/` (sealed keys and pasted sign-in addresses until the wolf acknowledges; keep it out of backups). Retiring or removing a wolf deletes both.

## As built: identity and token scopes (F5-6)

- Tokens carry a scope: `owner`, `device`, `wolf:<name>@<machine>`, `machine:<id>`. Issue with `POST /v1/tokens` (owner) or a scope-bound pairing code; the reply has the opaque token and a signed one. `GET /v1/tokens` shows each device's scope; `DELETE /v1/tokens/:id` revokes it.
- `pack.yaml` `signing` holds the public key and kid only; hubd publishes it at start. The private key stays in `auth/signing-key.json`.
- `scope-policy.ts` is the one scope check. Retiring a wolf or removing a machine revokes the matching scoped tokens. Legacy host worker tokens stay valid until F18. Gate-marked device tokens (5 min) are issued by `POST /v1/tokens/:id/gate`.
- Decision [0016](decisions/0016-token-signing-key.md) has the full rules and the route table.

## As built: pack settings fields (F5-7)

- A wolf's `budget` defaults to `{ mode: "none" }` and is shown by `GET /v1/wolves/:name`. Nothing enforces it until F10.
- `runtime.subagents` (the subagent cap) reaches wolfd through the generated wolf.yaml once the F12 fetch loop runs.
- A wolf's access to a workspace is decided only by its `roles` map (workspace -> reader, contributor, owner-assistant or librarian); the one role-to-permission table is `packages/work/src/roles.ts`. The Work proxy, KB sync and the generated wolf.yaml `workspaces` list read the workspaces a wolf holds a role in. A `PATCH /v1/pack` that changes roles applies at once. A pack.yaml that still has `reads` loads with each listed workspace as `reader` (decision [0027](decisions/0027-roles-and-permission-table.md)).
- Reporting a key-location mismatch is F12.

## As built: presence (F5-5)

- `packages/hubd/src/services/registry/live-state.ts` is the one store: link state, each machine's last link report (`entries`, `wolves[]` with thread focus) and console heartbeats. `live-state.ts` (`machineLink`, `wolfState`) is a view over it, so `/v1/machines`, `/v1/wolves` and `/v1/presence` agree.
- `GET /v1/presence` returns `{machines, wolves, consoles, hub}`. `PUT /v1/presence/consoles/:id` is a console heartbeat. Changes go out on SSE as the typed events below.
- TTL: machines 90 s, consoles 45 s; workerd reports every 30 s, on welcome, on wolf add/remove and about 1 s after a wolfd changes state (it probes each wolfd's `/healthz`). An expired machine stays listed `offline` with its last wolves and focus for 7 days.
- No inventory route exists. See [decision 0017](decisions/0017-presence-routes.md).

## As built: pack, machine, presence and wolf events (F5-8)

- Five typed v1 events, all pack-wide (no workspace), actor `system` except `pack.revision` (the writer): `pack.revision {revision, previous}`, `machine.online {machineId}`, `machine.offline {machineId, lastSeenAt}`, `wolf.state-changed {wolf, machineId, state}`, `presence.changed {subject, kind: device|machine|wolf, online, focus}`. Payloads live in `packages/protocol/src/v1/events.ts`; `emitV1` validates before minting and drops an invalid one (logged).
- `pack.revision` fires once per pack write that changed the pack (registry `onWrite` hook: pack routes, registry writes, the signing publish, startup seed or import); never for a no-op or a refused write.
- `machine.*`, `wolf.state-changed` and `presence.changed` are diffs of the presence store (`presence-events.ts`), so a repeated report emits nothing. Wolf state is online or offline only; `unknown` is in the schema but not emitted yet. Consoles are `presence.changed` subjects of kind `device`.
- Scope: a worker token with an explicit `machine:<id>` scope reads the stream as the `machine` scope; every other worker token (explicit `wolf:<name>@<machine>` or a legacy host token) stays `wolf` until F18. The machine row has no `work` group and no `presence` group. That is accepted: nothing consumes approvals with an explicit machine token yet (workerd uses legacy tokens until F12).

Where the code deviates from the design decisions, the reason is a decision record in `docs/architecture/decisions/`.

## Static console hosting

- With `HUBD_STATIC_DIR` set, hubd serves the console export at `/` with no token: a public exemption for GET/HEAD paths no protocol route owns and outside `/v1` (`isStaticPublicPath` in `scope-policy.ts`). Headers come from the hub: CSP `frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`, `X-Frame-Options: DENY`, `nosniff`; `no-cache` for html, `/sw.js`, `/sw-rules.js` and `/manifest.webmanifest`. The `index.html` fallback serves navigations only (`Accept` has `text/html`); other misses are 404. Off when unset. See decision 0064.

## Design decisions

These are the design decisions as built. Where a decision record in [decisions](decisions/) says otherwise, the record wins.

### Pack

- `pack.yaml` is hub-owned, `local.yaml` is per machine, `wolf.yaml` is generated from both.
- Budget is `{mode: none|soft|hard, perDay}` per wolf. Default `none`.
- Retiring a wolf reassigns its open items to the owner in the same write.
- A plugin is installed once per pack and enabled per wolf.
