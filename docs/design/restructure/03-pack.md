# Step 3: Pack, wolves, machines

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F5, F12. See [14-plan.md](14-plan.md).

See 13-console.md § Hub-optional: the hub's token-signing key, and its public key cached on machines.

The pack is the owner's whole setup. This step fixes how it is written down, where it lives, who does what, and how presence works.

## 1. Config files

| File | Owner | Holds |
|---|---|---|
| `pack.yaml` | the hub | everything shared. No secrets. |
| `local.yaml` | one machine | cwd, ports, sandbox, key references |
| `wolf.yaml` | generated | one per wolf, built from the two above. Never hand-edited. |

```yaml
version: 1
pack: {id: demo, name: "Demo pack", owner: owner}
hub:  {url: https://hub.example}            # all-local: http://127.0.0.1:7420
devices: [{id: phone-1, kind: browser, label: iPhone}]
machines:
  hub-host: {roles: [hub, worker], channel: stable}
  mac:      {roles: [worker, console], channel: main}
models:
  providers: {anthropic: {keyRef: anthropic}}
  table: {main: anthropic/claude-sonnet-5-5, smart: anthropic/claude-sonnet-5-5, fast: anthropic/claude-haiku-4-5}
  deny: ["claude-fable-*"]
keys: {anthropic: {machines: [hub-host, mac]}}   # where keys live, never values
plugins: {my-provider: {source: plugins/my-provider}}
channels: {telegram: {enabled: false}, relay: {enabled: true}}
wolves:
  alpha:
    machine: mac
    persona: {identity: wolves/alpha/AGENTS.md, color: amber}
    models: {main: anthropic/claude-sonnet-5-5}
    budget: {mode: soft, perDay: 150}        # mode: none | soft | hard
    roles: {wolfpack: owner-assistant, acme: contributor, personal: librarian}
    plugins: [my-provider]
    runtime: {tools: [coding], subagents: 3, memory: {consolidation: {trigger: hybrid}}}
```

**Budget** is a per-wolf user setting:
- `none`: no limit. The default, and today's behaviour.
- `soft`: warn, and show it in usage.
- `hard`: pause the wolf at the limit.

**Roles are defined here, once.** A wolf's `roles` map (workspace to role) in `pack.yaml` is the source of truth. The vocabulary is reader, contributor, owner-assistant, librarian. They replace domains, subscriptions and the `memory.librarian` flag. `workspace.yaml` (`01-workspace.md`) may show a `roles` block, but it is derived output of this map and is never edited. The role-to-permission table is written in F6.

**Interim read access (until F6 lands roles).** Today a wolf's `domains:` subscription is the only read access control (`work-proxy.ts`). F5 keeps that as a per-wolf read allow-list in `pack.yaml` (`reads: [workspace, ...]`), with the same effect; F6 replaces it with roles.

**Paths.** Relative paths in `pack.yaml` (`persona.identity`, `plugins.source`) are resolved on the machine that runs the wolf, against its `local.yaml` base. The hub never opens them.

## 2. Where it lives and how it syncs

- File: `<dataDir>/pack/pack.yaml`, with a revision number. It replaces `registry.json` and `domains.yaml`. F5 ships a one-shot importer that builds `pack.yaml` from `registry.json`; F18 deletes the old file (owner decision).
- The token-signing key lives in `pack.yaml` (`06-contract.md` §1 Auth). Host-scoped worker tokens stay accepted until F18, next to the new per-wolf tokens.
- F5 does only the rename: the cwd-meaning `workspace:` field in `wolf.yaml` is renamed away (section 6.6; touches `engine/wolfconfig`, `harness/loader.ts`, `wolfd/run.ts` and the registry seed), and `domain:` becomes `workspace:`. Workspace semantics (roles, adapters, kinds, stages) belong to F6.
- An all-local hub uses the same file and the same contract.
- Writes go only through `PUT` and `PATCH /v1/pack`.
- workerd fetches it with an ETag, merges it with `local.yaml`, and generates each wolf's `wolf.yaml`. New in F12: today there is no ETag in workerd, no config watcher, and no config-triggered restart; registry changes reach wolfd only at hello, and only `color` applies live.
- **What restarts.** `devices`, `budget`, `channels` and `roles` apply live (or at the next thread) and restart nothing. `models`, `plugins`, `runtime` and `persona` restart only the affected wolf, through the command channel (owner decision). Pairing a phone therefore restarts no one.
- `local.yaml` is the only place that names which key a machine holds; `pack.yaml` `keys` only says which machines should hold one. On a mismatch `local.yaml` wins and presence shows the gap.
- All-local: workerd (inside the desktop app) writes `wolf.yaml`, as on any machine.
- The hub stores where keys are held, never the values.
- A plugin is installed once per pack and enabled per wolf.

## 3. Roles and presence

| Part | Job |
|---|---|
| hubd | The only writer of the pack. |
| machine | A host running workerd. Declared in `pack.yaml`. |
| workerd | The per-machine supervisor: link, config, presence. |
| wolfd | One per wolf. |
| wolf | An identity plus a persona. |

**Presence**
- One frame per machine: `{machine, wolves: [{name, state, threads: [{id, focus}]}]}`.
- One store with a TTL, served by `GET /v1/presence` plus SSE.
- A wolf is online only when its machine link is up and its wolfd is reporting. workerd probes each wolfd as it does today (`proxy.ts`), so a hung wolfd shows offline.
- **The live wolf of a work item is derived from thread focus.** It is never stored on the item (see step 2).

**Retiring a wolf** reassigns its open items to the owner in the same write. Whether a person can hold an assignee value is open (`02-work-item.md`, F7).

## 4. Routes

| Old | New |
|---|---|
| registry/hosts*, inventory, inventory/report | GET /v1/machines, PATCH /v1/machines/:id, GET /v1/presence (the report becomes a link frame; today both `/v1/inventory` routes exist and the link already carries hello and report frames), PUT /v1/presence/consoles/:id |
| machines/:id/commands, keys, key/ack | keep |
| registry/wolves* and GET /v1/wolves | one /v1/wolves: list, create, PATCH, DELETE, retire. Declared and live state together. |
| wolves/:name/settings* | PATCH /v1/wolves/:name (reveal and restart stay as commands) |
| registry/subscriptions* | dropped; set roles instead |
| registry/domains* | workspace routes (step 1) |
| (new) | GET, PUT /v1/pack |

`PATCH /v1/wolves/:name` is sugar over `PATCH /v1/pack`: one write path, one revision.

### Per-host agent (until the machine channel carries logs)

Today's per-host agent (`cli/src/agent-client.ts`, plain HTTP for list, status, logs and restart) stays, behind SDK methods, until the machine channel carries logs. Callers use the SDK; the SDK picks the agent HTTP path or the `logs.fetch` and `wolves.restart` commands. It goes away when logs move to the channel (F12).

## 5. CLI

- `wolfpack pack show|edit|apply|export`
- `wolfpack machine ls|add|rm|cmd|key-ack`
- `wolfpack wolf ls|add|set|retire|restart|models`
- `wolfpack presence`

New in F5 and F12. Today the groups are `host add|list|status|sync|redeploy`, `add wolf`, `config`, `domain` and `mesh` (`07-cli.md` covers their retirement).

## 6. Broken today

1. Three names for a machine: hosts, machines, hostId.
2. Two wolf lists.
3. Subscriptions duplicate `wolf.domains`.
4. Wolf config lives in three places: `wolf.yaml`, the registry and the settings routes.
5. Models are split three ways: tiers, models, `memory.model`. The last is already deprecated (the CLI rejects it and sync strips it), so it is mostly legacy.
6. `wolf.yaml` `workspace:` means a cwd. That clashes with the new meaning of workspace; rename it.
7. Three presence systems. A wolf shows online when only its machine is.
8. Placement is implicit: an unplaced wolf's machine is adopted from its first hello, and the host row is created on first hello. Unknown wolves, and hellos from the wrong host, are already refused. The inventory is in memory only.
9. `kbFlags` exist only over the link.
10. Defensive hacks around loose schemas.

## 7. Decisions

Settled by the owner on 2026-11-30:
1. `pack.yaml` is hub-owned, `local.yaml` is per machine, `wolf.yaml` is generated from both.
2. Budget is `{mode: none|soft|hard, perDay}` per wolf. Default `none`.
3. Retiring a wolf reassigns its open items to the owner in the same write.
4. The hub stores where keys are held, never the values.
5. A plugin is installed once per pack and enabled per wolf.

## Verified against code

Date: 2026-12-01. Report: `verify/03.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- §2 no longer claims workerd restarts wolfd on every pack change: it is new in F12, with a live-apply list (devices, budget, channels, roles) and affected-wolf-only restarts (models, plugins, runtime, persona).
- Roles defined once here (source of truth), with the interim per-wolf read allow-list until F6; paths resolved on the machine.
- One-shot `registry.json` importer in F5, F18 deletes the file; F5 does the `workspace:` rename only; token-signing key and host-scoped worker tokens placed.
- Added the per-host agent subsection; CLI groups marked new (today's are `host`, `add wolf`, `config`, `domain`, `mesh`).
- §6 corrected (placement is not blind adoption; `memory.model` is legacy).

Open for the build:
- The role-to-permission table (F6).
- A person as assignee for "retire reassigns to the owner" (F5, F7).
- Budget is declared in F5 but enforced only when usage lands after the cutover (F5 ships the field unenforced).
- Per-wolf and `machine:<id>` token scope and retirement of host-scoped tokens (F5, F18).
- Presence frame source (workerd probes wolfd) and the link frame shape (F12).
