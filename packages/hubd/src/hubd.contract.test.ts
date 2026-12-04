/** The /v1 contract (transport checks) and the hub suite against a real hubd on port 0 with a temp, fixture-seeded data dir. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { V1_ROUTES } from "@wolfpack/protocol";
import { runConformanceSuite, runContractSuite, runHubSuite } from "@wolfpack/protocol/contract";
import { createHubServer, type HubServer } from "./server.js";
import { standardCast } from "./testing/tokens.js";
import { seedFixture, FIXTURE_DOMAIN } from "./testing/fixture.js";

const dataDir = mkdtempSync(join(tmpdir(), "hubd-contract-"));
let hub: HubServer;
let url = "";
const operator: Record<string, string> = {};
const wolf: Record<string, string> = {};
const wolf2: Record<string, string> = {};
// Real ids for the `:param` routes, so a 404 means a missing route rather than a missing item. Wolf w1 and host h1 come from standardCast; the fixture domain is seeded.
const thread = "w1%2Fhome";
const fixtures: Record<string, string> = {};
fixtures["GET /v1/machines/:id"] = "h1";
fixtures["GET /v1/machines/:id/keys"] = "h1";
for (const r of ["GET /v1/wolves/:name", "GET /v1/wolves/:name/prompts", "PUT /v1/wolves/:name/prompts/:id", "GET /v1/wolves/:name/memory/observations", "GET /v1/wolves/:name/memory/settings", "PATCH /v1/wolves/:name/memory/settings", "GET /v1/wolves/:name/memory/plan", "POST /v1/wolves/:name/memory/promote", "GET /v1/wolves/:name/memory/topics/:id", "PUT /v1/wolves/:name/memory/topics/:id/keep-local"]) fixtures[r] = "w1";
for (const r of ["GET /v1/workspaces/:id", "PUT /v1/workspaces/:id/shape"]) fixtures[r] = FIXTURE_DOMAIN;
for (const r of ["GET /v1/threads/:id", "PATCH /v1/threads/:id", "GET /v1/threads/:id/focus", "PUT /v1/threads/:id/focus", "POST /v1/threads/:id/compact", "POST /v1/threads/:id/abort", "POST /v1/threads/:id/submit", "POST /v1/threads/:id/cards/:callId/answer", "POST /v1/threads/:id/cards/:callId/skip", "GET /v1/threads/:id/children", "GET /v1/threads/:id/context", "GET /v1/threads/:id/cards/:callId", "PUT /v1/threads/:id/cards/:callId/pages/:page/draft", "PUT /v1/threads/:id/cards/:callId/note", "POST /v1/threads/:id/cards/:callId/submit", "POST /v1/threads/:id/cards/:callId/questions/:qid/text"]) fixtures[r] = thread;
let feature = { id: "", title: "", kind: "" };
beforeAll(async () => {
  const seeded = seedFixture(dataDir);
  feature = seeded.feature;
  for (const r of ["GET /v1/work/:id", "GET /v1/work/:id/observations", "GET /v1/work/:id/graduation", "GET /v1/work/:id/graduation/observations"]) fixtures[r] = seeded.feature.id;
  mkdirSync(join(dataDir, "kb", "base"), { recursive: true });
  writeFileSync(join(dataDir, "kb", "base", "domains.yaml"), `domains:\n  ${FIXTURE_DOMAIN}:\n    label: Fixture\n`);
  hub = await createHubServer({ dataDir, port: 0 });
  url = hub.url;
  const cast = await standardCast(hub, FIXTURE_DOMAIN);
  Object.assign(operator, cast.operator);
  Object.assign(wolf, cast.wolf);
  Object.assign(wolf2, cast.wolf2);
  // A pending approval request, for the reject route's fixture id.
  const filed = await fetch(`${url}/v1/work/${seeded.tasks[1]}/requests`, { method: "POST", headers: { "Content-Type": "application/json", ...operator }, body: JSON.stringify({ wolf: "w2", kind: "reassign", target: "w2" }) });
  fixtures["POST /v1/work/requests/:rid/reject"] = ((await filed.json()) as { request: { id: string } }).request.id;
});
afterAll(async () => {
  await hub.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// hubd is not a wolf host: the wolf-runtime groups are skipped, the transport checks (unknown routes, protocol version) run.
runContractSuite(() => url, { wolfRuntime: false, headers: operator });
// Conformance, strict (decision 0106): the envelope, the placeholder-id fixtures and the {items} shapes are done. The routes below still fail strict; each has
// the reason it is left out. work-wolfpack-SjKS2J2 (A2) removes this list.
//   no-route: not served by hubd. offline-host: the hub relays the body to a host that is offline in this test hub (unknown field is not 400; machine_offline is not declared).
//   loose-body: the route accepts an unknown field. precondition-order: 428 comes before body validation. undeclared-code: the route answers a code its entry does not declare.
//   no-fixture: the test hub cannot supply a real id for the route.
const NOT_YET_STRICT: Record<string, string> = {
  "POST /v1/threads": "no-route",
  "POST /v1/attachments": "no-route",
  "GET /v1/kb/domains": "no-route",
  "POST /v1/kb/admin/rebuild": "no-route",
  "PATCH /v1/threads/:id": "offline-host",
  "GET /v1/threads/:id/focus": "offline-host",
  "PUT /v1/threads/:id/focus": "offline-host",
  "POST /v1/threads/:id/compact": "offline-host",
  "POST /v1/threads/:id/abort": "offline-host",
  "POST /v1/threads/:id/submit": "offline-host",
  "POST /v1/threads/:id/cards/:callId/answer": "offline-host",
  "POST /v1/threads/:id/cards/:callId/skip": "offline-host",
  "PUT /v1/wolves/:name/prompts/:id": "offline-host",
  "PATCH /v1/wolves/:name/memory/settings": "offline-host",
  "POST /v1/wolves/:name/memory/promote": "offline-host",
  "PUT /v1/wolves/:name/memory/topics/:id/keep-local": "offline-host",
  "POST /v1/work/requests/:rid/reject": "loose-body",
  "PATCH /v1/wolves/:name": "precondition-order",
  "POST /v1/wolves/:name/retire": "precondition-order",
  "GET /v1/kb/entries/:id/history": "undeclared-code",
  "GET /v1/machines/:id/keys": "no-fixture",
  "GET /v1/attachments/:id": "no-fixture",
  "GET /v1/kb/entries/:id": "no-fixture",
  "GET /v1/kb/domains/:d": "no-fixture",
  "GET /v1/wolves/:name/memory/status": "no-fixture",
  "GET /v1/wolves/:name/memory/topics": "no-fixture",
};
runConformanceSuite(() => url, { headers: operator, mode: "strict", fixtures, routes: V1_ROUTES.filter((r) => !(`${r.method} ${r.path}` in NOT_YET_STRICT)) });
runHubSuite(() => url, { operator, wolf, wolf2, domain: FIXTURE_DOMAIN, record: () => feature });
