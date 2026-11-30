# Step 3: Pack, wolves, machines

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`

The pack is the owner's whole setup. This step fixes how it is written down, where it lives, who does what, and how presence works.

## 1. Config files

| File | Owner | Holds |
|---|---|---|
| `pack.yaml` | the hub | everything shared. No secrets. |
| `local.yaml` | one machine | cwd, ports, sandbox, key references |
| `wolf.yaml` | generated | one per wolf, built from the two above. Never hand-edited. |

```yaml
version: 1
pack: {id: 1uk4, name: "Luka's pack", owner: luka}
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
  1uk4:
    machine: mac
    persona: {identity: wolves/1uk4/AGENTS.md, color: amber}
    models: {main: anthropic/claude-sonnet-5-5}
    budget: {mode: soft, perDay: 150}        # mode: none | soft | hard
    roles: {wolfpack: owner-assistant, snapjack: contributor, personal: librarian}
    plugins: [my-provider]
    runtime: {tools: [coding], subagents: 3, memory: {consolidation: {trigger: hybrid}}}
```

**Budget** is a per-wolf user setting:
- `none`: no limit. The default, and today's behaviour.
- `soft`: warn, and show it in usage.
- `hard`: pause the wolf at the limit.

**Workspace roles** (reader, contributor, owner-assistant, librarian) replace domains, subscriptions and the `memory.librarian` flag.

## 2. Where it lives and how it syncs

- File: `<dataDir>/pack/pack.yaml`, with a revision number. It replaces `registry.json` and `domains.yaml`.
- An all-local hub uses the same file and the same contract.
- Writes go only through `PUT` and `PATCH /v1/pack`.
- workerd fetches it with an ETag, merges it with `local.yaml`, generates each wolf's `wolf.yaml`, and restarts wolfd through the command channel.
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
- A wolf is online only when its machine link is up and its wolfd is reporting.
- **The live wolf of a work item is derived from thread focus.** It is never stored on the item (see step 2).

**Retiring a wolf** reassigns its open items to the owner in the same write.

## 4. Routes

| Old | New |
|---|---|
| registry/hosts*, inventory, inventory/report | GET /v1/machines, PATCH /v1/machines/:id, GET /v1/presence (the report becomes a link frame), PUT /v1/presence/consoles/:id |
| machines/:id/commands, keys, key/ack | keep |
| registry/wolves* and GET /v1/wolves | one /v1/wolves: list, create, PATCH, DELETE, retire. Declared and live state together. |
| wolves/:name/settings* | PATCH /v1/wolves/:name (reveal and restart stay as commands) |
| registry/subscriptions* | dropped; set roles instead |
| registry/domains* | workspace routes (step 1) |
| (new) | GET, PUT /v1/pack |

## 5. CLI

- `wolfpack pack show|edit|apply|export`
- `wolfpack machine ls|add|rm|cmd|key-ack`
- `wolfpack wolf ls|add|set|retire|restart|models`
- `wolfpack presence`

## 6. Broken today

1. Three names for a machine: hosts, machines, hostId.
2. Two wolf lists.
3. Subscriptions duplicate `wolf.domains`.
4. Wolf config lives in three places: `wolf.yaml`, the registry and the settings routes.
5. Models are split three ways: tiers, models, `memory.model`.
6. `wolf.yaml` `workspace:` means a cwd. That clashes with the new meaning of workspace; rename it.
7. Three presence systems. A wolf shows online when only its machine is.
8. Placement is implicit: a wolf's machine is adopted from its first hello, and the inventory is in memory only.
9. `kbFlags` exist only over the link.
10. Defensive hacks around loose schemas.

## 7. Decisions

Settled by the owner on 2026-11-30:
1. `pack.yaml` is hub-owned, `local.yaml` is per machine, `wolf.yaml` is generated from both.
2. Budget is `{mode: none|soft|hard, perDay}` per wolf. Default `none`.
3. Retiring a wolf reassigns its open items to the owner in the same write.
4. The hub stores where keys are held, never the values.
5. A plugin is installed once per pack and enabled per wolf.

Note: `01-workspace.md` still names holder routes and the `holder_busy` refusal. Step 2 drops the holder, so graduation's "holder" becomes the assignee (the intended wolf). To be fixed in the contract step.
