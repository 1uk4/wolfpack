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
- `HttpConsoleClient` and `MockConsoleClient` are the legacy console client, still used by the console.

As built (request core, errors, the transition shim, the unavailable-until list): [docs/architecture/sdk.md](../../docs/architecture/sdk.md).
