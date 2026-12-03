# 0008 Contribute role is the registry grant until F6

Status: accepted (work-wolfpack-IpSnn6G)

## Context

Design 09 section 5 wants contributors checked against a workspace role from F1b/F6. That table does not exist yet. Owner decision: check at the route and again at intake; a lost role parks the item; receipts carry the decision.

## Decision

`contributeRefusal` treats the registry grant (wolf active and subscribed to the domain) as the role. The 403 and `no_role` ack names the reason. When F6 lands, only `contribute-role.ts` changes.

The link ack gets a new code `no_role` (additive): the hub acks `rejected` with it, and the worker holds the item in its outbox without counting a try, retries every 10 min and logs once per outage. It is not terminal: the owner may grant the role later. `knowledge_off` (knowledge.enabled off) is acked and handled the same way. Receipts get `decision`, `target_id` and `reason` lines (additive; readers match lines by name).

## Consequences

A wolf with an empty or missing domain list is refused: no domains is no access, the same rule the read routes use. The operator (owner) is never refused, at submit or at intake: the stored file carries `submitter: operator`, and the intake gate skips those items. An old file with no line is treated as a wolf's. The role check runs before the older domain_hint-in-subscriptions check, so a foreign hint from a wolf is now a 403, not a 400. The parked item is visible but is not yet listed on its own owner page; the activity page shows the count.
