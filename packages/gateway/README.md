# @wolfpack/gateway

Connects to MCP services over HTTP with a key, decides whether a tool may be called, and calls it. It knows nothing about Wolfpack, so a separate process can reuse it.

## Entry points

`.` (`src/index.ts`) only:

- `connectService(options)`: connect, list tools with their definition hashes, call a tool, close. `callTool` takes the tool's rule, the pack blocks and the current hash, runs `decide`, and sends nothing when refused (`not_sent` with `refusal`).
- `decide(input)` and `definitionHash(definition)`: whether a tool may be called.
- `describeSchema(definition, { path, maxBytes })`: a tool's description and input schema as text within a byte limit, whole or in parts named by path. `createDeliveryRecord()` notes which parts a connection was given, per definition hash, and `checkDelivered(parts, definition, args)` refuses a call that relies on one it was not.
- `GatewayError`, and the `KeyStore` and `RuleStore` interfaces a host implements.
- `ApprovalRequest`, `ApprovalPort` and `RunApproved` (`src/approval.ts`, types only): what a call that needs the owner's OK is filed with, and how it runs after a yes. An ask can come from a service's own check (a calendar event with guests) even when the tool's rule is allow. `summary`, `precondition` and `emailGuests` are part of what the owner approves: a `RunApproved` uses exactly those values and never works out `emailGuests` again. It applies the blocks and the current rule again, re-reads the event, and refuses when its ETag has changed. If `signal` is aborted before the write goes out, it sends nothing and answers `not_sent`: it checks after re-reading the event, right before the write, and passes the signal to the request. Once the write may have left, an abort answers `unknown`, and nothing is retried. `summary` is plain text built from the arguments, escaped, with any service text marked as such.

## What it guarantees

- Every address a name resolves to is checked, and the connection goes to a checked address. Public services use https. Private network addresses need the exact origin approved. Loopback, link-local, metadata, unspecified and multicast addresses are always refused, and so is any address on this machine's own interfaces (a service on the same host cannot be reached).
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

`wolfpack run test -- run packages/gateway/src/<file>.test.ts`. Tests reach fake servers through `connectServiceOn` (`src/client.ts`, not exported), which takes the name lookup and the last connection step as a parameter; the address checks still apply.
