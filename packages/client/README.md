# @wolfpack/client

The SDK: one typed method per `/v1` route, the `/v1` headers, typed errors, and a mock with the same interface.

```ts
import { createV1Client, isV1Error } from "@wolfpack/client";

const client = createV1Client({ baseUrl: "https://hub.example", token, client: "my-tool/1.0.0" });
const { items, next } = await client.wolves.list({ query: { limit: 20 } });
for await (const ev of client.events.stream({ query: { types: "work.*" } })) { /* resumes with Last-Event-ID */ }
try {
  await client.work.update({ path: { id }, body: { title: "x" } }, { ifMatch: etag });
} catch (e) {
  if (isV1Error(e, "precondition_failed")) { /* reload and redo */ }
}
```

- `createMachineOps` gives `status` and `logs` (with follow) for machines and wolves.
- `@wolfpack/client/mock` gives `createMockV1Client()` for tests.

As built (request core, errors, the transition shim, the unavailable-until list): [docs/architecture/sdk.md](../../docs/architecture/sdk.md).

## Place in the layers

Layer 3 of `PACKAGE_LAYERS` (with `kb-core`, `workspaces`): it may import `protocol`, `work`, `usage` and `agents` only. Imported by `kb-store`, `kb-curate`, `memory`, `workerd`, `hubd`, `harness`, `engine`, `cli` and the console.

## Entry points

| Subpath | What |
| --- | --- |
| `.` | `createV1Client`, `isV1Error`, `createMachineOps`, prefs |
| `./browser` | browser-safe subset (no Node imports) |
| `./node` | Node runtime helpers (`runtime/node.ts`) |
| `./runtime` | runtime home, health, updates, providers, signed tokens, wolf identity |
| `./glue` | hub event, activity, observation and work-hub helpers |
| `./mock` | `createMockV1Client()` for tests |

## Topic folders

- `src/transport/`: request core, headers, typed errors.
- `src/routes/`: the typed client, wire mapping and route ops.
- `src/runtime/`: local runtime state (health, update state, signing, identity).
- `src/glue/`: composition helpers over hub events and work.
- `src/mock/`: the in-memory mock client.

## Tests

`wolfpack run test -- run packages/client/src/<file>.test.ts`. `browser-safety.test.ts` checks the browser entry stays free of Node imports.
