# @wolfpack/kb-core

The base of the KB packages: pure types, schemas and helpers with no hub or database I/O: knowledge entry shapes and lint, topic quality, secret scanning and redaction, safe paths, hashing, the domain registry, section editing and work-item helpers. `kb-store`, `kb-read` and `kb-curate` build on it.

## Place in the layers

Layer 3 of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`, with `client` and `workspaces`): it may import `protocol`, `work`, `usage` and `agents`. Stack: `kb-core` <- `kb-store` <- `kb-read` <- `kb-curate`; `memory` and the daemons sit above. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.` (the barrel) and `./*` (any built file, for example `@wolfpack/kb-core/redact`).

## Topic folders

- `src/schemas/`: contribution, digest, event, oracle and registry schemas.
- top-level files by topic: `knowledge*` (entry model and lint), `redact`/`secrets`/`secret-scan` (secret handling), `safe-path`/`paths`, `section-edit`, `retired`, `domain-registry`, `embedder`, `contracts`, `work`.

## Tests

`wolfpack run test -- run packages/kb-core/src/<file>.test.ts`. Design: [docs/architecture/knowledge.md](../../docs/architecture/knowledge.md).
