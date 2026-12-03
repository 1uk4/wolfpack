# 0081: One typed contribution schema, in protocol, on the live contribution shape; the old update form stays for one release

Status: accepted (work-wolfpack-5aNdMeV, F9b-3)

## Context

`POST /v1/contributions` took `z.record(z.string(), z.unknown())`; hubd validated the object against the kb `ContributionSchema` (not strict) and quarantined a bad one. The v1 route table carried a placeholder `{workspace, kind, text}` that no hub served, and the outbox `contribution` item had `body: z.unknown()`. 08-memory.md §7 wants a typed shape with a named `diff`. An update's diff travelled in `body`.

## Decision

- **Canonical shape: the live contribution, plus `diff`.** `ContributionBodySchema` in `@wolfpack/protocol` (`contribution.ts`) has the fields hubd, the librarian intake and the wolf emitter already use (`from`, `denTopicId`, `change`, `contentHash`, `prevHash`, `domainHint`, `summary`, `submitted`, `body`, `baseHash`, `targets`, `diff`, provenance, `anchor`, `target`, ...). The placeholder `{workspace, kind, text}` is replaced, not extended: nothing served it, and every wolf and the intake read the live names. The field set the file feeders send (`parseContribution` output, as sent by workerd's `feed.ts` and wolfd's `hub-kb.ts`, and the emit shape) was checked key by key against the schema. The one key missing was `submitter`; it is now accepted and ignored: the hub derives the submitter from the acting identity, so a body cannot claim to be an operator's. The §7 YAML names map onto it (`topicId` is `denTopicId`; `from` there is observation ids and is not on the wire yet). The schema is strict: an unknown field is refused, naming it. `anchor` and `target` stay hints.
- **Update rules.** An update needs `targets`, `baseHash` and `diff`; create and merge need `body` and refuse `diff`, `baseHash` and `targets`. A refusal is `invalid_request` naming the field (`diff: an update needs diff`).
- **Transition window: the old form is accepted for one release.** An update with its diff in `body` and no `diff` is mapped to `diff`. The parsed value carries both, `body` equal to `diff`, so storage, the file format and the intake are unchanged. The window ends when F9b-5 (the crawl client on `KbPort.submit`) and F14 (wolf tools on the SDK) both send `diff`; the next release after that drops the mapping. Until then, no deploy order is needed between hub and wolves.
- **Reuse.** hubd (`storeContribution`, so the HTTP route and the link path), the v1 route table and the SDK type (`ContributionBody`) use it. The secret refusal and the `work:` refusal are unchanged and run after the shape check.

## The outbox body is typed (F9b-5)

The `contribution` outbox item's `body` is `ContributionQueuedBodySchema`: the strict field set with every field optional (`ContributionInputSchema.partial()`). An unknown field or a wrong type is refused at enqueue, naming the field. Completeness is still the hub's call: an incomplete write is queued, rejected there with a typed `invalid_request`, dead-lettered and shown, not lost at enqueue. This is why the queue schema is the partial one and not the full body. Every producer now files a typed body: the feed (from the inbox lane), `HubLink.contribute`, the legacy migration, and the crawl, which reaches the queue through the inbox lane like everything else (decision 0084). The tests that queued arbitrary bodies (`{ n: 1 }`, `{ topic: "t" }`) were changed to a typed body; hub-level coverage of an incomplete write is unchanged.

## Not here

Per-workspace receipts are decision 0082. The crawl client on `KbPort.submit`, and `SubmitInput` on this type (it is `EmitDeltaInput` plus the protocol `ContributionInput` fields), are decision 0084.
