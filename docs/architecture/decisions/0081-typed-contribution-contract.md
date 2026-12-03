# 0081: One typed contribution schema, in protocol, on the live contribution shape; the old update form stays for one release

Status: accepted (work-wolfpack-5aNdMeV, F9b-3)

## Context

`POST /v1/contributions` took `z.record(z.string(), z.unknown())`; hubd validated the object against the kb `ContributionSchema` (not strict) and quarantined a bad one. The v1 route table carried a placeholder `{workspace, kind, text}` that no hub served, and the outbox `contribution` item had `body: z.unknown()`. 08-memory.md §7 wants a typed shape with a named `diff`. An update's diff travelled in `body`.

## Decision

- **Canonical shape: the live contribution, plus `diff`.** `ContributionBodySchema` in `@wolfpack/protocol` (`contribution.ts`) has the fields hubd, the librarian intake and the wolf emitter already use (`from`, `denTopicId`, `change`, `contentHash`, `prevHash`, `domainHint`, `summary`, `submitted`, `body`, `baseHash`, `targets`, `diff`, provenance, `anchor`, `target`, ...). The placeholder `{workspace, kind, text}` is replaced, not extended: nothing served it, and every wolf and the intake read the live names. The field set the file feeders send (`parseContribution` output, as sent by workerd's `feed.ts` and wolfd's `hub-kb.ts`, and the emit shape) was checked key by key against the schema. The one key missing was `submitter`; it is now accepted and ignored: the hub derives the submitter from the acting identity, so a body cannot claim to be an operator's. The §7 YAML names map onto it (`topicId` is `denTopicId`; `from` there is observation ids and is not on the wire yet). The schema is strict: an unknown field is refused, naming it. `anchor` and `target` stay hints.
- **Update rules.** An update needs `targets`, `baseHash` and `diff`; create and merge need `body` and refuse `diff`, `baseHash` and `targets`. A refusal is `invalid_request` naming the field (`diff: an update needs diff`).
- **Transition window: the old form is accepted for one release.** An update with its diff in `body` and no `diff` is mapped to `diff`. The parsed value carries both, `body` equal to `diff`, so storage, the file format and the intake are unchanged. The window ends when F9b-5 (the crawl client on `KbPort.submit`) and F14 (wolf tools on the SDK) both send `diff`; the next release after that drops the mapping. Until then, no deploy order is needed between hub and wolves.
- **Reuse.** hubd (`storeContribution`, so the HTTP route and the link path), the v1 route table and the SDK type (`ContributionBody`) use it. The secret refusal and the `work:` refusal are unchanged and run after the shape check.

## Deviation: the outbox body stays `unknown` at runtime

The `contribution` outbox item keeps `body: z.unknown()`. The outbox callers (`enqueueContribution`, `HubLink.contribute`) are typed with `ContributionQueuedBody` (the strict field set, completeness left out). A runtime-strict queue was tried and refused by the existing tests: the feed queues file-derived bodies, and a deliberately incomplete write must reach the hub, be rejected there with a typed code and be dead-lettered and shown, not vanish at enqueue. The hub stays the one authority on completeness. Making the queue strict is possible once F9b-5 owns every producer.

## Not here

Per-workspace receipts (F9b-4); the crawl client on `KbPort.submit` (F9b-5); the `SubmitInput` of `KbPort` is still the emit shape and moves onto this type in F9b-5.
