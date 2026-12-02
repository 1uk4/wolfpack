# Reliability

Status: stub (F1c, `work-wolfpack-23D3NgE`). **Nothing here is implemented yet.** Only the wire shapes exist (as Zod schemas in `@wolfpack/protocol`); no hub, workerd, wolfd or client code uses them. F4 (reliability implementation) owns the as-built content of this page and replaces this stub.

The design is frozen:

- [02. Work item](../design/restructure/02-work-item.md): the per-item `revision`.
- [06. Contract](../design/restructure/06-contract.md): `Idempotency-Key`, ETag and `If-Match`, errors, signed tokens.
- [13. Console](../design/restructure/13-console.md): hub-optional mode, the outbox, conflicts, offline auth.

## The five shapes

All live in `packages/protocol/src/v1/` and are re-exported from `v1/index.ts`.

| Shape | File |
|---|---|
| Idempotency record (key, scope, body hash, first answer, stored time) | `idempotency.ts` |
| Revision and ETag (`revision`, ETag and `If-Match` helpers, 412 details) | `revision.ts` |
| Outbox item (work, record, activity, contribution) | `outbox.ts` |
| Conflict card (hub-raised needs-you card on a replay 412) | `outbox.ts` |
| Signed-token claims (72 hour device tokens) | `token-claims.ts` |

## Open

Everything: behaviour, storage, replay, card raising and signing are F4 (hub) and F12 (workerd) work.
