# @wolfpack/gateway

Connects to MCP services over HTTP with a key, signs in to one through the browser, decides whether a tool may be called, and calls it. It knows nothing about Wolfpack, so a separate process can reuse it.

## Entry points

`.` (`src/index.ts`) only:

- `connectService(options)`: connect, list tools with their definition hashes, call a tool, close. `callTool` takes the tool's rule, the pack blocks and the current hash, runs `decide`, and sends nothing when refused (`not_sent` with `refusal`).
- `guardedRequester({ allowedOrigins, approvedPrivateOrigin })`: one GET, POST, PUT, PATCH or DELETE at a time, for sign-in and REST traffic. It adds no key; the caller gives the headers, size cap and time limit. Every status except a redirect is returned, 5xx included, unless the answer is compressed; a failure says in `sent` whether the request may have arrived.
- `startSignIn(options)`: browser sign-in (OAuth with PKCE) for a `service`, discovered from the service itself (with a pre-made `client`, or by registering), or for a fixed `provider`. Returns the address for the browser, the sign-in server (`issuer`) and the origin that will receive the code (`tokenOrigin`) to show the owner, and an `attempt` the caller keeps. A pre-made client names its `issuer` and is refused anywhere else.
- `finishSignIn(attempt, pastedAddress, options)`: the whole `http://127.0.0.1:47814/?…` address the browser ended on; returns the tokens, the `session` renewal needs, and `grantedScopes`, the permissions as the service sent them (undefined when it sent none). The caller drops the attempt after one use.
  - Every required permission must be granted, or the sign-in is refused with `wrong_permissions`. With a `provider` those are all its `scopes`, compared by exact name in a space-separated list; with a `service`, only the ones its 401 answer names. A provider that grants under other names than it was asked for does not work.
  - `check` runs after that, before the tokens are returned. It gets the granted list and can only refuse more, not allow less. Anything but `true` refuses, a throw included.
  - `revokeRefused` asks the server to end the new access of a refused sign-in. A failure of that is not reported. Set it only when no older sign-in exists.
  - The error's `permissions` holds the required ones as `requested`, and `granted` as the server sent it.
  - Renewal does not check permissions again.
- `refreshTokens(session, refreshToken, limits)` and `revokeToken(session, token, hint, limits)`. A renewal fails with `needs_sign_in` only on `invalid_grant`; the returned refresh token replaces the old one. The host stores tokens.
- `tokenKeeper(store)`: keeps each connection's sign-in in the host's `TokenStore` and hands out access tokens: `accessToken` renews one that is about to expire or was `rejected`, `keep` stores a new sign-in, `forget` deletes. Renewed tokens are saved before use; only `needs_sign_in` marks a sign-in dead.
- `decide(input)` and `definitionHash(definition)`: whether a tool may be called.
- `describeSchema(definition, { path, maxBytes })`: a tool's description and input schema as text within a byte limit, whole or in parts named by path. `createDeliveryRecord()` notes which parts a connection was given, per definition hash, and `checkDelivered(parts, definition, args)` refuses a call that relies on one it was not.
- `GatewayError`, and the `KeyStore`, `RuleStore` and `TokenStore` interfaces a host implements.
- `createGoogleBackend(options)` and `LOCKED_TOOLS`: Gmail and Calendar tools over Google's REST API (see Google).
- `googleProvider(client, choice)` and `googleScopes(choice)`: the fixed `provider` for a Google sign-in, and the permissions a choice of Gmail and Calendar asks for.
- `googleScopesGranted(requested, granted)`: true only when `requested` is not empty and both are the same set; for `finishSignIn`'s `check`.
- `gatewayOn(network)`: for tests only. The same `connectService`, `guardedRequester`, `startSignIn`, `finishSignIn`, `revokeToken` and `tokenKeeper` over a given name lookup, connection step and certificate authority, so fixed addresses can reach a fake. Address, https and redirect checks still apply to what the lookup returns; the other exports always use the real network, and no setting or environment variable changes that.
- `ApprovalRequest`, `ApprovalPort` and `RunApproved` (`src/approval.ts`, types only): what a call that needs the owner's OK is filed with, and how it runs after a yes. An ask can come from a service's own check (a calendar event with guests) even when the tool's rule is allow. `summary`, `precondition` and `emailGuests` are part of what the owner approves: a `RunApproved` uses exactly those values and never works out `emailGuests` again. It applies the blocks and the current rule again, re-reads the event, and refuses when its ETag has changed. If `signal` is aborted before the write goes out, it sends nothing and answers `not_sent`: it checks after re-reading the event, right before the write, and passes the signal to the request. Once the write may have left, an abort answers `unknown`, and nothing is retried. `summary` is plain text built from the arguments, escaped, with any service text marked as such.

## What it guarantees

- Every address a name resolves to is checked, and the connection goes to a checked address. Public services use https. Private network addresses need the exact origin approved. Loopback, link-local, metadata, unspecified and multicast addresses are always refused, and so is any address on this machine's own interfaces (a service on the same host cannot be reached).
- A guarded request only goes to a listed origin, is never sent twice, and its errors carry no header value, body or query. The caller cannot set `host`, `accept-encoding`, `connection`, `content-length` or `transfer-encoding`.
- A sign-in server must answer to the name it was looked up by, support S256, and give https addresses (or the approved private origin). The pasted address is checked (redirect, state, `iss`) before the code is sent, and the code is sent once. A sign-in error carries no code, state, verifier, secret or token, and of the server's words only a known OAuth error code.
- A service that registers us could hand out a client id belonging to someone's account at an honest sign-in server; this cannot be fully prevented here, so show the owner who they are signing in with.
- A refused sign-in is revoked only with `revokeRefused` (some providers would revoke the whole grant). Otherwise the unused grant stays at the service.
- No redirect is followed. Answers are size capped and every operation has a time limit.
- A tool call is sent at most once. After a failure the outcome says `not_sent` or `unknown`; after `not_sent` it is never sent.
- A listing drops a tool nested too deeply to hash and every tool whose name appears twice, and names them in `dropped`. Numbers are compared as JavaScript reads them, so a change below its precision is not seen; the caller never sees it either.
- The service's own words reach an error message only on a failed tool call, capped and introduced by "the service said:".
- The exact key is removed from results, tool definitions and error messages. A key the service returns encoded or in pieces is not recognised.
- No server-initiated stream is opened, so list-change notices are not received.
- Proxy environment variables are ignored.

## Google

`createGoogleBackend` has the `listTools` and `callTool` of a service connection, with a fixed tool set in place of Google's own MCP server. It applies `decide` before anything else.

The host passes:

- `http` (`Requester`): what `guardedRequester` returns, created with exactly `https://gmail.googleapis.com` and `https://www.googleapis.com` as `allowedOrigins`. An error it throws that is not a `GatewayError` counts as sent.
- `accessToken`: the current token. It is removed from every result and error.

Every request is one of a fixed list of method, host and path (`src/google/api.ts`). There is no address for sending, deleting mail, trash, labels or settings, and an id cannot add a path segment or a query. Google's addresses are fixed and public, so a refused or private address (`refused_address`, `private_network`) is reported as `unreachable`, with nothing to approve. `LOCKED_TOOLS` (send, reply, forward) are for a console to show as locked: they are not listed, and calling one is refused whatever its rule says.

Mail tools: `search_messages`, `read_message`, `read_thread`, `list_drafts`, `create_draft`, `update_draft`. Drafts are plain text; an update replaces the whole draft, so it reads the draft first and writes nothing if the read fails. It refuses a draft with attachments, any part that is not plain text, or a Reply-To; a call that leaves out an existing To, Cc, Bcc or reply header (References included); and a Bcc address the draft did not have. A refusal for fields left out gives their current values as quoted outside text. It also refuses a stored draft with more than one To, Cc, Bcc, From, Reply-To, In-Reply-To or References header, an address field with a comment, or an entry that cannot be read as an address. Messages and drafts that are read or listed show To, Cc, Bcc and In-Reply-To. The draft's From (an alias, say) and a thread without reply headers are kept. The result lists the recipients and what changed, including a kept recipient that loses its display name. Gmail has no ETag for drafts, so an edit made between the read and the write is lost. Header values with line breaks or control characters are refused. Addresses are ASCII; names and subjects may be anything else. Attachments are named, never fetched. HTML-only mail is shown with tags removed, entities decoded and link targets added, up to 500,000 characters of HTML. A message gone between list and read is skipped and counted.

Calendar tools, main calendar only: `list_events`, `get_event`, `add_event`, `invite_people`, `update_event`, `delete_event`. Add and update take no guests and reject unknown arguments; guests go through `invite_people`, so a console can give inviting its own row. Times are a date (all day, end not included) or a time with an offset. A cancelled event is not updated, invited to or deleted. When the outcome of an add is unknown, the error names the event id to check.

`sendUpdates` is on every calendar write and is `none` unless an approved invitation emails the guests. An added event gets an id made here before it is sent.

What asks the owner, even where the rule says allow:

- `invite_people` and `delete_event`: always.
- `update_event`: unless everything read from the event is known safe (`src/google/guest-check.ts`): no guests and a complete guest list, you as organiser, not part of a series, an ordinary event, and, when more than the time changes, no attachments or video call. Otherwise it writes with `If-Match`, and a 412 refuses with "the event changed".

An event that cannot be read, or has no ETag, is not moved, updated, deleted or invited to, and nothing is filed: an approval without an ETag could never be checked. Inviting is also refused when the guest list cannot be read in full.

A call whose check says `ask` (the owner set the tool to Ask first) always files, whatever the tool. To ask, the backend files an `ApprovalRequest` on its `approvals` port and answers `not_sent` with text saying it waits for the owner's OK. Without a port it answers "This needs the owner's OK, and asking first isn't available yet. Nothing was sent." The summary escapes control, bidi, newline, invisible and non-ASCII space characters, writes runs of 8 or more spaces and line breaks as a count such as `[600 spaces]` (every other invisible character is escaped one by one), and marks text that came from Google. It shows in full everything to be written and every new guest; for an existing event also its guests, start, end, zone and location, and for an invitation its description, conference details, attachment names and links, and whether new guests may change the event, invite others or see the other guests (Google's defaults: no, yes, yes). Nothing is cut: over 20,000 characters, or with something guests would be emailed that cannot be shown, the call is refused, naming the longest field when too long, and nothing is filed.

`runApproved` (`RunApproved`) runs a filed request after the owner's yes. It reads the rules and blocks fresh from `rules` (a `RuleStore`, read by `connectionId`), so a tool switched off or blocked since is refused, and validates the arguments again. A change to an existing event needs a precondition naming that event; the event is read again, refused if its ETag differs, and written with `If-Match`. `sendUpdates` is `all` only for an `invite_people` request with `emailGuests` true. A request that does not fit (another connection, `emailGuests` on a tool that invites nobody, a precondition for a new or other event) is refused. It does not remember what it ran: running a request once, and its expiry, are the host's job.

Text from mail, events and Google's errors is quoted line by line, so it cannot end the quote or pass as ours. Results are capped.

A write is sent once. A lost answer or a server error says `unknown`; a 4xx answer is a `done` result with `isError`.

## Imports

No other `@wolfpack/*` package (lint rule `gateway-standalone`).

## Tests

`wolfpack run test -- run packages/gateway/src/<file>.test.ts`. Tests reach fake servers through `connectServiceOn` (`src/client.ts`), `guardedRequesterOn` (`src/guarded-fetch.ts`) and the `…On` functions in `src/oauth/`, none exported from the package, or through `gatewayOn` from the entry point. They take the name lookup and the last connection step as a parameter; the address checks still apply.
