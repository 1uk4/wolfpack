# Pack, machines, wolves, presence, identity

Status: stub, opened by F5 (`work-wolfpack-xCLLW91`). F5's tasks fill it in as they land; F6 and F12 update it.

This page will describe, as built, how the pack is written down and served: `pack.yaml`, `local.yaml` and the generated `wolf.yaml`; the pack, machine, wolf and presence routes; link frames; and identity (pairing, signed tokens and their scopes). The design lives in the restructure docs, which are frozen:

- [03. Pack, wolves, machines](../design/restructure/03-pack.md): config files (section 1), where the pack lives and how it syncs (2), roles and presence (3), routes (4), CLI (5), decisions (7).
- [06. The API contract](../design/restructure/06-contract.md): token scopes and conventions (section 1), the resource map (3), event groups and the envelope (4), distributed and all-local machines (5).
- [04. Thread](../design/restructure/04-thread.md): thread focus, which presence carries.

Related as-built pages: [contract.md](contract.md) (routes, errors, events), [reliability.md](reliability.md) (revisions, ETags, idempotency), [sdk.md](sdk.md).

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`.
