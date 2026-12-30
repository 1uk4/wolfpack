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

## Imports

No other `@wolfpack/*` package (lint rule `gateway-standalone`).

## Tests

`wolfpack run test -- run packages/gateway/src/<file>.test.ts`. Tests reach fake servers through `connectServiceOn` (`src/client.ts`), `guardedRequesterOn` (`src/guarded-fetch.ts`) and the `…On` functions in `src/oauth/`, none exported from the package, which take the name lookup and the last connection step as a parameter; the address checks still apply.
