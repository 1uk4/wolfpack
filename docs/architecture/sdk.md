# SDK (`@wolfpack/client`)

Status: stub. F2 (`work-wolfpack-1Y9tNLQ`) is in build; the as-built description follows when F2 ships (task F2-11).

`@wolfpack/client` (`packages/client`) is the one way anything reaches the hub: one typed method per `/v1` route, the `/v1` headers, typed errors and a mock client that shares the interface. The CLI, the console and the wolf tools use SDK methods only.

The design lives in the restructure docs, which are frozen:

- [06. The API contract](../design/restructure/06-contract.md): conventions (`/v1`, headers, Bearer only, error shape, pagination, `If-Match`, `Idempotency-Key`), the resource map, the event stream, distributed and all-local, the console as a static app.
- [07. The CLI](../design/restructure/07-cli.md): SDK only, wolf tools as thin wrappers, `status` and `logs` (with follow), local-command verdicts.
- [13. Console split by system](../design/restructure/13-console.md): the browser path, the deferred `./browser` entry (F16), the desktop direct path.

The wire contract itself is described in [contract.md](contract.md) (F1b, `packages/protocol/src/v1`).

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`.

## As built

Follows when F2 ships.
