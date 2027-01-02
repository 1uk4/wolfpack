# 0131: A locked helper for service keys

Date: 2027-01-01. Status: Accepted (work-wolfpack-ufQHnok).

## Context

With [0128](0128-outside-services-with-a-key.md) the wolf keeps the service key, and its shell can read it. A wolf follows text it reads, so a key it can read, or a rule it can change, is not a limit.

## Decision

1. **Its own user.** A small service under its own Linux user keeps the keys and rules and makes the calls. The wolf's account gets a socket to ask through, not the key.
2. **Signed changes.** The helper reads no rules from the wolf. It takes keys, rules and approvals only when the hub has signed them for this helper, in order.
3. **Confirmation on the computer.** A change that gives more access waits for an administrator on the helper's computer, so the hub's signature alone is not enough. Taking access away needs no confirmation and applies once the helper has fetched it, normally within about 30 seconds. Only a disconnect on the computer itself works at once.
4. **No "Protected" label.** Connections in the helper read "Not protected". A label would claim that the computer keeps the wolf away from the key. That needs a check of the whole computer, which is not part of the product. The installer and screens only warn about administrator groups.

## Consequences

- It protects only when the wolf's account has no administrator rights, and the owner has to make sure of that.
- Wolves of one Linux user share the same connections.
- A hub that is taken over can still approve Ask first calls.
- Installing and confirming need root on the computer.
- Google connections are refused and stay with the wolf.
- Linux only.

How to install and use it: [the guide](../../../packages/helper/install.md).
