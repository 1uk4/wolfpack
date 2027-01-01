# Outside services

How a wolf uses an online MCP service with a key the owner gives it (work-wolfpack-28qdgue) or a browser sign-in (work-wolfpack-mWfqXUc). Owner guide: [connections.md](../connections.md). Why it works this way: [decision 0128](decisions/0128-outside-services-with-a-key.md), for sign-in [decision 0129](decisions/0129-browser-sign-in-for-outside-services.md) and, for Ask first, [decision 0130](decisions/0130-ask-first-for-service-calls.md).

| Part | Code |
|---|---|
| Wire shapes | `packages/protocol/src/schema/connections/connections.ts` |
| Network client and call rules; imports no other `@wolfpack/*` package | [`packages/gateway`](../../packages/gateway/README.md) |
| Hub state and routes | `packages/hubd/src/services/connections/`, `packages/hubd/src/server/routes/connections.ts` |
| Key and sign-in stores, sync, calls to a service and the record of asks; imports no daemon | [`packages/connections`](../../packages/connections/README.md) |
| The wolf's two tools, Ask first cards and wiring into wolfd | `packages/wolfd/src/wolfd/connections/` |
| Screens and PostHog rows | `apps/console/src/systems/pack/` (`views/connections/`, `model/posthog-rows.ts`) |
| The card for a waiting call | `apps/console/src/shared/tool-ask/` |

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

wolfd renews an access token shortly before it expires or after a 401, one renewal at a time per connection, and saves the new tokens before using them. A listing refused with a 401 is tried once more. A tool call is never sent again. A call answered 401, with a key or a sign-in, was not run: it is reported as not done, an approval for it is used up, and a renewed sign-in serves only the next call. When the service refuses the renewal or the renewed token, the wolf reports `needs_sign_in`.

Signing out deletes the local tokens first, then revokes them. wolfd leaves a sign-out unanswered, so that it is delivered again, until the tokens are gone, and answers `revoke_failed` when it cannot tell that the service ended the access.

## Path of a call

The model has two tools. `service_tools` lists services and switched-on tools and returns a tool's schema; `service_call` calls one. On each call wolfd:

1. checks the conversation is the home thread or a feature thread, or a subagent of one;
2. reads the rules and pack blocks from the hub (never cached; no answer means refusal). An Ask first tool is filed instead of sent ([below](#ask-first)), after steps 3 and 4;
3. compares the allowed definition hash with the service's tool list (cached up to five minutes);
4. checks the model was given the parts of the schema the call relies on;
5. connects through the gateway, which checks the address, follows no redirect and caps the answer;
6. once connected, reads the rules again and repeats the checks that depend on them, then sends the call at most once.

The answer is cut to size, stripped of the key and marked as outside text. Stripping covers the plain key and, for keys of 8 bytes or more, its base64, base64url and URL-encoded forms; other disguises (hex, reversed, encrypted) are not caught. A failure after sending is reported as unknown and not retried; a call stopped midway tells the model it may have happened. A disconnect drops requests that have not been sent yet. A tool switched off after the rules were read in step 6 can still be called that once. A tool that became Ask first by then is not sent. wolfd logs wolf, service ID, tool and outcome.

## Ask first

1. **File.** wolfd writes an intent to its ledger, then sends the action and its digest to the hub. The hub checks both against its own rules and answers with a `pending` ask. The same call filed while one is open gets that ask. The model is told to carry on.
2. **Decide.** An owner device approves or rejects it on the approvals routes. A batch can only reject tool calls.
3. **Claim.** wolfd polls about every five seconds. For an approved ask it claims with a new attempt ID; the hub moves it to `sending` for that attempt only.
4. **Send.** wolfd checks the claimed action against the digest it filed, lists the service's tools afresh, writes `sending` to the ledger, connects, reads the rules again and sends once. A changed definition, tool turned off, pack block, disconnect, sign-out, new sign-in, replaced key or a 401 to the call means `not_sent`.
5. **Outcome.** `done`, `not_sent` or `unknown` is reported to the hub and told to the thread. A send that does not answer in two minutes is aborted; if it cannot be stopped it is `unknown`. The hub also marks a claimed ask `unknown` after ten minutes with no result; a late result replaces that.

**Digest.** A SHA-256 over the whole action: wolf, connection ID, service, origin, tool, definition hash, credential generation (the change ID of the key or sign-in; renewing tokens keeps it), arguments as canonical JSON, summary, precondition (or null) and whether guests are emailed. The thread and expiry are not part of it. Arguments over 16 KiB, or that contain the key or a sign-in token, are not filed. Signing out and signing in again void the waiting asks, as replacing a key does, and the wolf answers only once a running approved call has stopped.

**Once.** An ask takes one claim. An attempt ID is reused only by the process that made it, to repeat a claim whose answer was lost. After a restart, an ask found claimed by the old process, or left `sending` in the ledger, ends `unknown` and is not sent. A claim that was never sent can therefore use up the approval.

**Ledger.** `<den>/connections/tool-asks.json` holds IDs, digests, phases, attempt IDs, and a result until the thread has it; not the arguments. It keeps 500 settled entries so an ID offered again does not run again. It sits in `/connections`, so den sync skips it and sandbox snapshots leave it out: a copy on another machine, or an old one put back, must not decide what has run. If it cannot be read or written, no approved call is filed or run.

**Hub state.** `<dataDir>/connections/asks.json`, one file for all wolves, holds the asks with their arguments. A claim after a disconnect is requested gets 409. A claim while the service is not connected, or a new key is waiting, also gets 409, and the ask stays approved until it expires.

**Compatibility.** wolfd asks for the rules with `include=ask`: without it the ask rules are left out, because an older strict reader would refuse the whole answer (to an older wolf those tools are off). `GET /v1/work/requests` and needs-you list tool calls only with `include=tool_call`, because an older client cannot parse a request with no work item. If `asks.json` is unreadable, that requests list fails with 502; needs-you leaves tool calls out and logs it. After a hub rollback to a version without these routes, open entries stay on the wolf until a hub that has them returns. A hub from before the locked helper refuses the whole `state.json` of a wolf that has a connection in the helper, so none of that wolf's connections work there. The steps to take before going back are in the [helper's guide](../../packages/helper/install.md#before-you-take-wolfpack-back-to-021).

**Stopping.** wolfd stops polling, stops running calls, then waits for what they still have to report. Hub requests are not cut short (20 seconds each), so with a hung hub this can take 30 seconds or more, while the workerd supervisor kills after 5 seconds by default. A killed call is still not sent twice.

A wolf that is stopping or restarting sends no further refresh token, and waits until those already sent are answered and saved (work-wolfpack-ZPiApP7). One renewal may take 30 seconds. What limits the wait is the cut-off, counted from the stop: workerd's supervisor kills after 5 s, or, while wolfd reports a sent renewal unsaved, after at most 15 s (the report is a byte on a pipe only wolfd holds, and one more says it is saved); a restart that wolfd does itself is cut off after 10 s, or at most 15 s; a `wolfd@` unit after its own stop timeout. Update workerd together with the wolves: an older workerd still kills at 5 s.

A renewed token can still be lost to power loss, SIGKILL or a crash, and to a service that takes longer than the cut-off to answer after a stop, or longer than 30 seconds at any time: it may already have replaced the token. `wolfpack up` ends its processes after 8 s. A sign-in whose one-time code is being exchanged when the wolf stops has to be done again.

## Who is trusted with what

| Party | Trusted with | Note |
|---|---|---|
| Owner's browser | The readable key, or the pasted sign-in address, while it is entered | |
| Hub | Settings, rules, sealed keys and sealed sign-in addresses; never tokens | It relays the wolf's public key, so a hostile hub could swap it; the remembered fingerprint flags a change. It also serves the rules and approvals, so a hostile hub could widen the rules or approve a filed call |
| wolfd | The readable key or the tokens | |
| The wolf's shell, root, other wolves under the same OS user | Can read the key file and the token files | Neither is isolated from them. This is about keys and sign-ins the wolf keeps: a key in the [locked helper](../../packages/helper/README.md) is not in these files ([0131](decisions/0131-a-locked-helper-for-service-keys.md)) |
| The service | The key and the call arguments | Its tool hints are its own claims. It also chooses its sign-in server, so the console shows who that is |
| The sign-in server | The code and the tokens | |
| Model provider | Tool descriptions, schemas, arguments and answers | |

## Files

On the wolf's computer, in `<den>/connections/` (folder 0700, files 0600): `keypair.json`, `used.json` (change IDs), `marks.json` (the newest accepted key per connection, disconnected IDs, which are never accepted again, and sign-outs; a first sign-in writes its entry before its record) and one `cn-….json` per service, which holds the key in the clear. `tool-asks.json` there records approved and waiting calls ([Ask first](#ask-first)). A signed-in service has no key there; its tokens and client registration are in `tokens/<id>.json`, also in the clear, next to a lock file. wolfd adds `/connections` to the den's `.stignore`, so den sync skips it. Other backup tools need their own exclusion.

On the hub, in its data folder: `connections/<wolf>/` (`state.json`, `tools-<id>.json`), `connections/asks.json` and `connections-sealed/<wolf>.<changeId>`. Retiring or removing a wolf deletes its folder, its sealed files and its calls in `asks.json`, arguments included, so a late claim or result is refused as unknown. An `asks.json` that can't be read is left as it is. The wolf keeps its key file when the hub stops listing a connection, because a restored hub looks the same as a removal.

If `marks.json` is missing on a wolf that has had keys or sign-ins, or can't be read, the wolf loads no service and takes no key or sign-in, because an old key could otherwise be accepted again. Restore the file. If you can't, wait five minutes after the last key, sign-in or disconnect, then write `{}` to it with mode 600; the wolf picks it up by itself. Check the list of services afterwards, and disconnect again anything that came back.

`marks.json` holds at most 1000 connections. When it is full the wolf takes no key and no new sign-in (a known connection can still sign in again, sign out and disconnect), and a refused key is noted in its log. Remove old entries that only have `disconnectedAt`, at least five minutes after the last change.

A wolf that registers a different public key loses every Allow and must be given its keys again.

## Hub routes

All under `/v1/wolves/:name`.

| Caller | Routes |
|---|---|
| Owner device | `GET`, `POST connections`; `GET`, `DELETE connections/:id`; `PUT connections/:id/key`; `PUT connections/:id/rules`; `POST connections/:id/sign-in`, `…/sign-in/finish` and `…/sign-out` |
| That wolf's own token, or its machine's | `POST`, `GET tool-asks`; `POST tool-asks/:id/claim`; `POST tool-asks/:id/result`; `PUT connection-key`; `GET connection-changes`; `POST connection-changes/:changeId/ack`; `PUT connections/:id/status`; `PUT connections/:id/catalogue`; `GET connection-rules` |

Owner devices decide an ask with the approvals routes under `/v1/work/requests`. A worker token, wolf or machine, cannot decide one.

Pack blocks come from `serviceBlocks` in `pack.yaml`, read on each request. A hand edit needs a hub restart ([decision 0015](decisions/0015-pack-etag-and-cwd.md)).

## Backups and moving the hub

See also the [hub runbook](../../deploy/hubd/RUNBOOK.md).

- Leave `connections-sealed/` out of hub backups.
- `hubd export` does not carry service settings. After moving a hub this way, add the services again.
- A restore brings back old settings. Check every wolf's Allows, and disconnect again anything disconnected since the backup.
