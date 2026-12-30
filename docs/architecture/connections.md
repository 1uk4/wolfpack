# Outside services

How a wolf uses an online MCP service with a key the owner gives it (work-wolfpack-28qdgue) or a browser sign-in (work-wolfpack-mWfqXUc). Owner guide: [connections.md](../connections.md). Why it works this way: [decision 0128](decisions/0128-outside-services-with-a-key.md) and, for sign-in, [decision 0129](decisions/0129-browser-sign-in-for-outside-services.md).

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

## Path of a sign-in

1. The owner's browser asks the hub to start. wolfd picks the change up, finds the service's sign-in server, registers wolfpack there as a client and answers with the address to open, the server's name (`issuer`) and the origin that will receive the code (`tokenOrigin`). The one-time `state` is part of that address. The PKCE verifier stays in wolfd's memory; a restart ends the attempt.
2. The owner signs in. The browser ends on `http://127.0.0.1:47814/`, where nothing listens, and the owner pastes that address into the console.
3. The browser seals the whole address to the wolf, bound to the wolf, change ID, attempt, connection ID, address and any private-network approval. The hub stores and hands on the sealed text only. It deletes it once the wolf answers. If the wolf never does, it goes the first time the hub looks at that wolf's connections more than five minutes after the attempt ended.
4. wolfd checks the address, exchanges the code once, lists the tools to check the access, and saves the tokens before the connection's record.

An attempt lasts ten minutes; the hub allows an hour at most. A failed new sign-in leaves a working one in use.

wolfd renews an access token shortly before it expires or after a 401, one renewal at a time per connection, and saves the new tokens before using them. A listing refused with a 401 is tried once more. A tool call is never sent again. When the service refuses the renewal or the renewed token, the wolf reports `needs_sign_in`.

Signing out deletes the local tokens first, then revokes them. wolfd leaves a sign-out unanswered, so that it is delivered again, until the tokens are gone, and answers `revoke_failed` when it cannot tell that the service ended the access.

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
| Owner's browser | The readable key, or the pasted sign-in address, while it is entered | |
| Hub | Settings, rules, sealed keys and sealed sign-in addresses; never tokens | It relays the wolf's public key, so a hostile hub could swap it; the remembered fingerprint flags a change. It also serves the rules, so a hostile hub could widen them |
| wolfd | The readable key or the tokens | |
| The wolf's shell, root, other wolves under the same OS user | Can read the key file and the token files | Neither is isolated from them |
| The service | The key and the call arguments | Its tool hints are its own claims. It also chooses its sign-in server, so the console shows who that is |
| The sign-in server | The code and the tokens | |
| Model provider | Tool descriptions, schemas, arguments and answers | |

## Files

On the wolf's computer, in `<den>/connections/` (folder 0700, files 0600): `keypair.json`, `used.json` (change IDs), `marks.json` (the newest accepted key per connection, disconnected IDs, which are never accepted again, and sign-outs; a first sign-in writes its entry before its record) and one `cn-….json` per service, which holds the key in the clear. A signed-in service has no key there; its tokens and client registration are in `tokens/<id>.json`, also in the clear, next to a lock file. wolfd adds `/connections` to the den's `.stignore`, so den sync skips it. Other backup tools need their own exclusion.

On the hub, in its data folder: `connections/<wolf>/` (`state.json`, `tools-<id>.json`) and `connections-sealed/<wolf>.<changeId>`. Retiring or removing a wolf deletes both. The wolf keeps its key file when the hub stops listing a connection, because a restored hub looks the same as a removal.

If `marks.json` is missing on a wolf that has had keys or sign-ins, or can't be read, the wolf loads no service and takes no key or sign-in, because an old key could otherwise be accepted again. Restore the file. If you can't, wait five minutes after the last key, sign-in or disconnect, then write `{}` to it with mode 600; the wolf picks it up by itself. Check the list of services afterwards, and disconnect again anything that came back.

`marks.json` holds at most 1000 connections. When it is full the wolf takes no key and no new sign-in (a known connection can still sign in again, sign out and disconnect), and a refused key is noted in its log. Remove old entries that only have `disconnectedAt`, at least five minutes after the last change.

A wolf that registers a different public key loses every Allow and must be given its keys again.

## Hub routes

All under `/v1/wolves/:name`.

| Caller | Routes |
|---|---|
| Owner device | `GET`, `POST connections`; `GET`, `DELETE connections/:id`; `PUT connections/:id/key`; `PUT connections/:id/rules`; `POST connections/:id/sign-in`, `…/sign-in/finish` and `…/sign-out` |
| That wolf's own token | `PUT connection-key`; `GET connection-changes`; `POST connection-changes/:changeId/ack`; `PUT connections/:id/status`; `PUT connections/:id/catalogue`; `GET connection-rules` |

Pack blocks come from `serviceBlocks` in `pack.yaml`, read on each request. A hand edit needs a hub restart ([decision 0015](decisions/0015-pack-etag-and-cwd.md)).

## Backups and moving the hub

See also the [hub runbook](../../deploy/hubd/RUNBOOK.md).

- Leave `connections-sealed/` out of hub backups.
- `hubd export` does not carry service settings. After moving a hub this way, add the services again.
- A restore brings back old settings. Check every wolf's Allows, and disconnect again anything disconnected since the backup.
