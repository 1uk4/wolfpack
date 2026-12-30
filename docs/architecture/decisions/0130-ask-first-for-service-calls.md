# 0130: Ask first for service calls

Date: 2026-12-30. Status: Accepted (work-wolfpack-dCaccnd).

## Context

With [0128](0128-outside-services-with-a-key.md) a tool is off or allowed. Owners want to see some calls before they are made. Approval can take hours, and wolves and hubs restart meanwhile.

## Decision

1. A tool can be Off, Allow or Ask first. An Ask first call is filed with the hub and the wolf carries on; no turn waits for the owner.
2. The owner approves one exact action, bound by a digest to the wolf, service, tool definition, key and arguments.
3. An approved ask is claimed once and sent at most once. wolfd records it in a ledger in the den that is neither synced nor snapshotted.
4. When wolfd cannot tell whether a call went out, the outcome is unknown. It is not retried.
5. The rules are read again right before sending. Anything that no longer matches means the call is not sent.
6. Only owner devices decide. Worker tokens cannot.

Rejected: retrying an unclear outcome, because the call may write something twice; and one approval for several calls.

## Consequences

- A wolf that stops between claim and send can use up an approval. The owner has to be asked again.
- Ask first is a guardrail, not isolation: a wolf that can read the key or the sign-in can call the service without asking.
- A hostile hub can approve a filed call, as it can widen rules.
- The hub stores the arguments of asked calls.

How it works: [connections.md](../connections.md#ask-first).
