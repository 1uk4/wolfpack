# Services with a key

How a wolf uses an online MCP service with a key the owner gives it (work-wolfpack-28qdgue). Owner guide: [connections.md](../connections.md). Why it works this way: [decision 0128](decisions/0128-outside-services-with-a-key.md).

| Part | Code |
|---|---|
| Wire shapes | `packages/protocol/src/schema/connections/connections.ts` |
| Network client and call rules; imports no other `@wolfpack/*` package | [`packages/gateway`](../../packages/gateway/README.md) |
| Hub state and routes | `packages/hubd/src/services/connections/`, `packages/hubd/src/server/routes/connections.ts` |
| Key store, sync and the wolf's two tools | `packages/wolfd/src/wolfd/connections/` |
| Screens and PostHog rows | `apps/console/src/systems/pack/` (`views/connections/`, `model/posthog-rows.ts`) |

## Path of a key

1. wolfd makes an X25519 keypair in its den and registers the public key on the hub.
2. The browser remembers the key's fingerprint and seals the service key to it. The seal is bound to the wolf, change ID, connection ID, address, header and any private-network approval. A sealed key is good for five minutes.
3. The hub stores the sealed text and hands it to wolfd, which polls for changes.
4. wolfd refuses a change ID it has seen, a disconnected connection ID, a key sealed more than five minutes from the wolf's own clock, and a key no newer than the last one it accepted for that connection. It opens the seal, lists the service's tools to check the key, and only then saves it. It acknowledges, and the hub deletes the sealed text. A failed check keeps the old key.

workerd does not handle service keys.

## Path of a call

The model has two tools. `service_tools` lists services and switched-on tools and returns a tool's schema; `service_call` calls one. On each call wolfd:

1. checks the conversation is the home thread or a feature thread, or a subagent of one;
2. reads the rules and pack blocks from the hub (never cached; no answer means refusal);
3. compares the allowed definition hash with the service's tool list (cached up to five minutes);
4. checks the model was given the parts of the schema the call relies on;
5. connects through the gateway, which checks the address, follows no redirect and caps the answer;
6. once connected, reads the rules again and repeats the checks that depend on them, then sends the call at most once.

The answer is cut to size, stripped of the exact key and marked as outside text. A failure after sending is reported as unknown and not retried; a call stopped midway tells the model it may have happened. A disconnect drops requests that have not been sent yet. A tool switched off after the rules were read in step 6 can still be called that once. wolfd logs wolf, service ID, tool and outcome.

## Who is trusted with what

| Party | Trusted with | Note |
|---|---|---|
| Owner's browser | The readable key, while it is entered | |
| Hub | Settings, rules, sealed keys | It relays the wolf's public key, so a hostile hub could swap it; the remembered fingerprint flags a change. It also serves the rules, so a hostile hub could widen them |
| wolfd | The readable key | |
| The wolf's shell, root, other wolves under the same OS user | Can read the key file | The key is not isolated from them |
| The service | The key and the call arguments | Its tool hints are its own claims |
| Model provider | Tool descriptions, schemas, arguments and answers | |

## Files

On the wolf's computer, in `<den>/connections/` (folder 0700, files 0600): `keypair.json`, `used.json` (change IDs), `marks.json` (the newest accepted key per connection, and disconnected IDs, which are never accepted again) and one `cn-….json` per service, which holds the key in the clear. wolfd adds `/connections` to the den's `.stignore`, so den sync skips it. Other backup tools need their own exclusion.

On the hub, in its data folder: `connections/<wolf>/` (`state.json`, `tools-<id>.json`) and `connections-sealed/<wolf>.<changeId>`. Retiring or removing a wolf deletes both. The wolf keeps its key file when the hub stops listing a connection, because a restored hub looks the same as a removal.

If `marks.json` is missing on a wolf that has had keys, or can't be read, the wolf loads no service and takes no key, because an old key could otherwise be accepted again. Restore the file. If you can't, wait five minutes after the last key or disconnect, then write `{}` to it with mode 600; the wolf picks it up by itself. Check the list of services afterwards, and disconnect again anything that came back.

`marks.json` holds at most 1000 connections. When it is full the wolf takes no new key and says so in its log. Remove old entries that only have `disconnectedAt`, at least five minutes after the last change.

A wolf that registers a different public key loses every Allow and must be given its keys again.

## Hub routes

All under `/v1/wolves/:name`.

| Caller | Routes |
|---|---|
| Owner device | `GET`, `POST connections`; `GET`, `DELETE connections/:id`; `PUT connections/:id/key`; `PUT connections/:id/rules` |
| That wolf's own token | `PUT connection-key`; `GET connection-changes`; `POST connection-changes/:changeId/ack`; `PUT connections/:id/status`; `PUT connections/:id/catalogue`; `GET connection-rules` |

Pack blocks come from `serviceBlocks` in `pack.yaml`, read on each request. A hand edit needs a hub restart ([decision 0015](decisions/0015-pack-etag-and-cwd.md)).

## Backups and moving the hub

See also the [hub runbook](../../deploy/hubd/RUNBOOK.md).

- Leave `connections-sealed/` out of hub backups.
- `hubd export` does not carry service settings. After moving a hub this way, add the services again.
- A restore brings back old settings. Check every wolf's Allows, and disconnect again anything disconnected since the backup.
