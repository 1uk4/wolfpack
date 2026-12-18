# 0043: X-Wolf is sent only on the shared token; a per-wolf token names the actor

Status: accepted (owner decision, work-wolfpack-hDpQOYC, F14-4)

## Context

Decision 0004 gives the CLI a token order. A wolf's work writers (`WorkClient`, `workHub`, `HttpWorkRecordStore`) used the host's `WORK_TOKEN` and named the acting wolf with an `X-Wolf` hint, which the hub checks against the token's host. A per-wolf token already says which wolf is acting, so the hint is redundant there. Reading `$CREDENTIALS_DIRECTORY/wolfpack-token` before `WORK_TOKEN` could also send the host's credential to a sandboxed wolf's local Work server, which sets its own `WORK_ENDPOINT` and `WORK_TOKEN`.

## Decision

- `wolfToken(env)` returns `{token, perWolf}`. First hit wins: (1) `WORK_ENDPOINT` and `WORK_TOKEN` both set: that explicit pair, `perWolf` false; (2) the per-wolf credential (`$CREDENTIALS_DIRECTORY/wolfpack-token`, then the file named by `WOLFPACK_TOKEN_FILE`, the CLI's order), `perWolf` true; (3) `WORK_TOKEN` alone, `perWolf` false.
- With `perWolf` true no `X-Wolf` is sent: the actor comes from the token. With the shared `WORK_TOKEN`, `X-Wolf` stays until per-wolf tokens are provisioned at the F18 cutover.
- Applies to `WorkClient`, `workHub` and `HttpWorkRecordStore`. `packages/workerd/src/services/work-copy.ts` is the machine daemon syncing with the machine token, not a wolf's own write path, so it keeps its `X-Wolf`.
- The hub's handling of `X-Wolf` is unchanged.
- Paths that follow the rule: `WorkClient`, `workHub`, `HttpWorkRecordStore`, the consolidation store, the wolfd feature-note write, and the hub-targeted calls of `task_claim`, `task_release` and filing a request (`hubClient` in `unified-tasks.ts`, through `wolfWorkIdentity`). A `WOLFPACK_HUB_URL` / `WOLFPACK_HUB_TOKEN` target is an explicit shared token and keeps `X-Wolf`.
- Where an explicit `WORK_ENDPOINT` and `WORK_TOKEN` pair exists, the per-wolf credential is not used and `X-Wolf` is still sent. "The actor comes from the token" (F14 spec task 4) therefore holds only where the pair is absent and a per-wolf token is provisioned. On hosts with the explicit pair it is not yet met; it completes at the F18 cutover.

## Consequences

The harness does not depend on the CLI package, so the two file reads of the token order are repeated in `work-hub.ts`. A host that has both a credential and an explicit pair uses the pair.
