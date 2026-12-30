# 0128: Outside services with a key

Date: 2026-12-29. Status: Accepted (work-wolfpack-28qdgue).

## Context

Owners want a wolf to use online services that speak MCP. The service is not trusted, the key is valuable, and the wolf that uses it runs a shell as the same user.

## Decision

1. The owner adds a service by address with a key, per wolf. Every tool starts off. An Allow is tied to the hash of the definition the owner saw; a changed definition pauses the tool until the owner reviews it.
2. The hub holds the rules and wolfd enforces them. wolfd reads them for every call and never caches them; no answer means no call. A pack block always wins.
3. The key is sealed in the browser to one wolf. The hub only stores and relays the sealed text. wolfd keeps the readable key in a private folder in the den.
4. A sealed key must be under five minutes old and newer than the last key accepted for that connection. A disconnected connection ID is never used again.
5. The model gets two tools, `service_tools` and `service_call`, not one per service tool. A call is refused unless the model was given the parts of the schema it uses.
6. Loops, and anything started from them, cannot use services. A conversation that cannot be shown to belong to an owner's thread is refused.
7. The network code is its own package, `packages/gateway`, with no other wolfpack package in it. It refuses the wolf's own computer and metadata addresses, asks before private networks, follows no redirect and sends a call at most once.
8. PostHog tools are offered in fixed rows of read-only tools. Charts and totals have their own row with a warning, because they can look up one person and return emails.

Rejected: giving the key to the hub in readable form; one model tool per service tool, because hundreds of definitions would fill every prompt; and trusting a service's own "read-only" hints.

## Consequences

- "Not protected" means what it says: the wolf's shell, other wolves under the same user and the computer's administrator can read the key. A limited key, and revoking it at the service, are the real protection.
- A hostile hub cannot read a key, but it can widen rules. If it swaps the wolf's public key, only the browser's remembered fingerprint shows it.
- While the hub is down, no service can be used.
- Clocks matter: a key saved while the wolf is offline expires, and a second device with a slow clock can have its replacement refused.
- A pack block works by address or kind. A proxy on another domain is not recognised as PostHog.
- Added later: browser sign-in ([decision 0129](0129-browser-sign-in-for-outside-services.md)) and "Ask first" ([decision 0130](0130-ask-first-for-service-calls.md)).
- Not built: local command servers and a key store the shell cannot read.

How it works: [connections.md](../connections.md).
