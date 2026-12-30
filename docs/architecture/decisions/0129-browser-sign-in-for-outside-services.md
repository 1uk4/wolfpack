# 0129: Browser sign-in for outside services

Date: 2026-12-30. Status: Accepted (work-wolfpack-mWfqXUc).

## Context

Some MCP services give no key: the owner signs in on their page (OAuth). The wolf may run on a computer without a screen, and the hub between them must not be able to use the access. [Decision 0128](0128-outside-services-with-a-key.md) covers keys, rules and calls, which stay the same.

## Decision

1. The wolf runs the sign-in, not the hub or the browser. The verifier, the code exchange and the tokens stay in wolfd.
2. The sign-in ends on `http://127.0.0.1:47814/`, where nothing listens. The owner pastes that address into the console, which seals it to the wolf. This works for a wolf on any computer.
3. Each wolf signs in for itself. Tokens are never shared or moved.
4. wolfpack registers itself at the service's sign-in server. Before the owner signs in, the console shows the sign-in page, who runs it and who receives the code.
5. Tokens are files only the wolf's user can read, left out of den sync. A sign-in is refused if the den would sync them.
6. A code is used once and a tool call is sent once. When it is unclear what happened, the owner signs in again.
7. Signing out deletes the wolf's copy first, then asks the service to end the access, and says so when that is not confirmed.

Rejected: a listener on the wolf's computer, which the owner's browser on another computer cannot reach; a public redirect page, which would see the code; and the exchange on the hub, which would then hold tokens.

## Consequences

- "Not protected" also holds for a sign-in: the wolf's shell, other wolves under the same user and the computer's administrator can read the tokens.
- A hostile service can name an honest sign-in server and use a client ID that belongs to someone else there. This cannot be fully prevented when wolfpack registers itself. The owner's check of the names shown is the defence.
- When a new sign-in is refused, for example because permissions are missing, the wolf asks the service to end it, if the service has a way to. It does not ask when it has an older sign-in there, because some providers would end that one too; the new access then stays unused at the service. After signing in again, the old access can stay open there in the same way.
- Some services end every access of an account when one is ended. Signing one wolf out can then sign out another that uses the same account. Neither the wolf nor the hub knows which account was used, so neither can warn.
- Services that do not publish where to sign in, or do not let wolfpack register, need a key.
- Pasting an address is clumsy. Catching it automatically can be added later without changing where tokens live.
- A hub older than this change cannot read a wolf's connections once one of them is a sign-in.

How it works: [connections.md](../connections.md).
