# 0108: The /v1 route surface after A2, strict conformance, the F12-9 deviation and the F7 numbering

Status: accepted (work-wolfpack-K3xX2Sc, F17f lane C; records work-wolfpack-SjKS2J2, A2)

## Context

The F17 audit found four routes not served, three the SDK transition marked unavailable, and a conformance test that skipped 26 routes (decision 0106, `NOT_YET_STRICT`). A2 (`608b10d67`) served or dropped each one. F12-9 and the F7 numbers had no record.

## A2: served

- `POST /v1/threads`, `GET /v1/kb/domains`, machine keys (`GET /v1/machines/:id/keys`), contributions, memory status and topics.
- Work list paging: the `workspace` alias is accepted and `next` is always present (`null` on the last page, or on an unpaged list).
- Work create takes an array: all or nothing, up to 50.
- The submit body's `threadId` is optional; the id comes from the path.
- Relayed bodies are capped at 2 MiB.

## A2: dropped

- `/v1/attachments`: the hub serves attachments under `/v1/threads/:id/attachments`.
- `POST /v1/kb/admin/rebuild`: the canonical route is `/v1/admin/kb/rebuild` (the hubd rebuild CLI uses it; it is a maintenance route, not in `V1_ROUTES`).
- `PATCH /v1/settings`.
- `POST /v1/machines` and `DELETE /v1/machines/:id` (see F12-9).

The SDK transition no longer maps machine keys, kb domains, contributions, memory, work paging or event filters; those go straight to the hub paths.

## Strict conformance

`NOT_YET_STRICT` is deleted. `packages/hubd/src/server/hubd-contract.test.ts` runs the contract suite strict over every `V1_ROUTES` entry. It passes `wolfRuntime: false`, so some groups are skipped, each for a reason:

- **Streams:** an SSE or upgrade answer has no JSON body to check.
- **Bodyless writes:** a write with no body has no request shape to probe.
- **Wolf-runtime groups:** hubd is not a wolf host; the routes a wolf serves are checked where a wolf runs. The transport checks (unknown routes, protocol version) still run.

Known gap: paged-ask 200 answers are covered only by the fake-machine relay test (`packages/hubd/src/services/relay/hubd-threads-relay.test.ts`), not by the strict suite. Nothing else checks their shape against the contract.

## F12-9: machines added and removed through PATCH /v1/pack

F12 task 9 asks that `machine add` and `wolf add` be a pack write plus a machine command (open question 4, default a). Design 06 section 3 lists `/v1/machines[/:id]`; 03-pack.md section 4 names only `GET /v1/machines` and `PATCH /v1/machines/:id`. As built, a machine is created or removed by `PATCH /v1/pack` (`{ patch }` with `If-Match`); `PATCH /v1/machines/:id` edits an existing machine and answers 404 for an unknown one (`packages/hubd/src/server/routes/pack-routes.ts`, `patchEntry`). There is no `POST` or `DELETE` on `/v1/machines`. The SDK has no create or delete machine op. This deviates from the frozen docs and is kept: one writer keeps one revision and one ETag for the pack (decision 0015).

## F7 numbering

0065 to 0069 are all F7 and exist with no gap: 0065 F7-2 (work batch, keyed writes), 0066 F7-3 (conflict card, outbox), 0067 F7-4 (drop bound and log), 0068 F7-5 (hold, record caps), 0069 F7-7 and F7-10 (typed events, phase roll-up). No record was missing; the range was never stated, and there is no index file. F7 is 0065 to 0069.

## 0034 and 0062

Same subject, different sides, so neither supersedes the other. 0034 is workerd verifying the hub-signed token and the direct-path scopes; 0062 is the console and SDK holding and sending it, and the removal of the 24-hour bearer window. Both now link to each other.

## Consequences

Any route added to `V1_ROUTES` is checked strict at once; a route that cannot pass needs a decision, not a skip list.
