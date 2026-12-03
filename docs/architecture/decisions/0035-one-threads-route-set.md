# 0035. One `/v1/threads` route set; thread ids URL-encoded in the path

Status: accepted (work-wolfpack-zE6FTxK, feature F13 task 3). Follows `docs/architecture/design/restructure/04-thread.md` section 7.

## Decision

1. The wolfd routes `GET` and `POST /v1/wolves/:name/threads` are gone; they answer 404. List and open are `GET /v1/threads?wolf=<name>[&all=1]` and `POST /v1/threads?wolf=<name>`. A request without `wolf` on a wolfd means that wolf; a wrong name is 404 `not_found`. The hub and workerd read the target wolf from `?wolf=` (`wolfForRoute(params, query)`) or from the id prefix.
2. All other thread routes already lived under `/v1/threads/:id/...` (show, delete, submit, compact, abort, cards, children, ledger, attachments, workspace status, diagrams, bind) and stay.
3. **Id encoding.** A thread id (`<wolf>/home`, `<wolf>/feature-<itemId>`, `<wolf>/sub-<uuid8>`) holds a `/`, so it is one URL-encoded path segment (`alpha%2Fhome`), on `/v1` and on the console's own `/api/threads/<id>`. `matchRoute` decodes it. There is no slug scheme: the console's `/api/wolves/:name/threads/:slug` proxies (24 files) moved to `/api/threads` and `/api/threads/[id]/...`, and the browser-facing URL carries the full id.

## Deviation from 04-thread.md section 7

> Superseded by ADR 0036 for `/bind`, `/settings` writes, `/close` and `/reopen`: focus routes and a native PATCH replace them.

`PATCH /v1/threads/:id` (settings, close, reopen in one call) and the focus routes are served through the client transition shim (ADR 0001) onto the existing `/settings`, `/close`, `/reopen` and `/bind` wolfd routes. Those wolfd routes stay until the focus task (task 4) and the archive task (task 7) replace them; merging them into one native PATCH is left to those tasks. `/context` also stays a separate route for now.
