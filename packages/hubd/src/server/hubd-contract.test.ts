/** The /v1 contract (transport checks) and the hub suite against a real hubd on port 0 with a temp, fixture-seeded data dir. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { generateMachineKeyPair, helperTokenSealContext, unseal } from "@wolfpack/client/runtime";
import { V1_ROUTES } from "@wolfpack/protocol";
import { runConformanceSuite, runContractSuite, runHubSuite } from "@wolfpack/protocol/testing";
import { createHubServer, type HubServer } from "../server.js";
import { loadOrCreateHelperKey } from "../adapters/helper-key.js";
import { createHelperStore } from "../services/helpers/helper-store.js";
import { bearer, seedTokens, standardCast, workerTokenFor } from "../testing/tokens.js";
import { seedFixture, FIXTURE_DOMAIN, writeTestPack } from "../testing/fixture.js";

const dataDir = mkdtempSync(join(tmpdir(), "hubd-contract-"));
let hub: HubServer;
let url = "";
const operator: Record<string, string> = {};
const wolf: Record<string, string> = {};
const wolf2: Record<string, string> = {};
const sender: Record<string, string> = {};
const helper: Record<string, string> = {};
// Real ids for the `:param` routes, so a 404 means a missing route rather than a missing item. Wolf w1 and host h1 come from standardCast; the fixture domain is seeded.
const thread = "w1%2Fhome";
const fixtures: Record<string, string> = {};
fixtures["GET /v1/machines/:id"] = "h1";
fixtures["GET /v1/machines/:id/keys"] = "h1";
for (const r of [
  "GET /v1/wolves/:name/connections",
  "POST /v1/wolves/:name/connections",
  "GET /v1/wolves/:name/connections/:id",
  "PUT /v1/wolves/:name/connections/:id/key",
  "POST /v1/wolves/:name/connections/:id/sign-in",
  "POST /v1/wolves/:name/connections/:id/sign-in/finish",
  "POST /v1/wolves/:name/connections/:id/sign-out",
  "DELETE /v1/wolves/:name/connections/:id",
  "PUT /v1/wolves/:name/connections/:id/rules",
  "GET /v1/wolves/:name/memory/status",
  "GET /v1/wolves/:name/memory/topics",
  "PATCH /v1/wolves/:name",
  "POST /v1/wolves/:name/messages",
  "POST /v1/wolves/:name/retire",
  "GET /v1/wolves/:name",
  "GET /v1/wolves/:name/prompts",
  "PUT /v1/wolves/:name/prompts/:id",
  "GET /v1/pack/skills",
  "GET /v1/pack/skills/:id",
  "PUT /v1/pack/skills/:id",
  "DELETE /v1/pack/skills/:id",
  "GET /v1/pack/skills/:id/revisions",
  "GET /v1/wolves/:name/skills",
  "GET /v1/wolves/:name/skills/:id",
  "PUT /v1/wolves/:name/skills/:id",
  "DELETE /v1/wolves/:name/skills/:id",
  "GET /v1/wolves/:name/memory/observations",
  "GET /v1/wolves/:name/memory/settings",
  "PATCH /v1/wolves/:name/memory/settings",
  "GET /v1/wolves/:name/memory/plan",
  "POST /v1/wolves/:name/memory/promote",
  "GET /v1/wolves/:name/memory/topics/:id",
  "PUT /v1/wolves/:name/memory/topics/:id/keep-local",
  "GET /v1/wolves/:name/memory/tree",
  "GET /v1/wolves/:name/memory/tree/:workId",
])
  fixtures[r] = "w1";
const KB_ENTRY = `kb-${FIXTURE_DOMAIN}-aaaaaaa`;
fixtures["GET /v1/kb/entries/:id"] = KB_ENTRY;
fixtures["GET /v1/kb/entries/:id/history"] = KB_ENTRY;
for (const r of [
  "GET /v1/workspaces/:id",
  "PUT /v1/workspaces/:id/shape",
  "GET /v1/workspaces/:id/branches",
  "GET /v1/workspaces/:id/instructions",
  "GET /v1/workspaces/:id/instructions/:name",
  "PUT /v1/workspaces/:id/instructions/:name",
  "DELETE /v1/workspaces/:id/instructions/:name",
  "GET /v1/workspaces/:id/instructions/:name/revisions",
])
  fixtures[r] = FIXTURE_DOMAIN;
for (const r of [
  "GET /v1/threads/:id",
  "PATCH /v1/threads/:id",
  "GET /v1/threads/:id/model",
  "PUT /v1/threads/:id/model",
  "GET /v1/threads/:id/changes",
  "GET /v1/threads/:id/changes/:setId",
  "GET /v1/threads/:id/focus",
  "PUT /v1/threads/:id/focus",
  "POST /v1/threads/:id/compact",
  "POST /v1/threads/:id/fresh-start",
  "POST /v1/threads/:id/fresh-start/page",
  "POST /v1/threads/:id/abort",
  "POST /v1/threads/:id/submit",
  "DELETE /v1/threads/:id/submissions/:messageId",
  "POST /v1/threads/:id/cards/:callId/answer",
  "POST /v1/threads/:id/cards/:callId/skip",
  "GET /v1/threads/:id/children",
  "GET /v1/threads/:id/ledger",
  "GET /v1/threads/:id/context",
  "GET /v1/threads/:id/git",
  "GET /v1/threads/:id/cost",
  "GET /v1/threads/:id/cost-split",
  "GET /v1/threads/:id/cards/:callId",
  "PUT /v1/threads/:id/cards/:callId/pages/:page/draft",
  "PUT /v1/threads/:id/cards/:callId/note",
  "POST /v1/threads/:id/cards/:callId/submit",
  "POST /v1/threads/:id/cards/:callId/questions/:qid/text",
])
  fixtures[r] = thread;
// The loose routes (v1/routes.ts `loose`): each needs a real id so a 404 means a missing route.
for (const r of [
  "GET /v1/wolves/:name/settings",
  "GET /v1/wolves/:name/drain",
  "GET /v1/wolves/:name/system-maps",
  "GET /v1/wolves/:name/prompts/:id",
  "GET /v1/wolves/:name/session-sizes",
  "GET /v1/wolves/:name/usage",
  "GET /v1/wolves/:name/limits",
  "GET /v1/wolves/:name/cards",
  "GET /v1/wolves/:name/memory",
  "GET /v1/wolves/:name/frame-file",
  "GET /v1/wolves/:name/memory/session-topics",
  "GET /v1/wolves/:name/work",
  "GET /v1/wolves/:name/work/:id/record",
  "GET /v1/wolves/:name/work/:id/graduate/status",
  "GET /v1/wolves/:name/work/:id/graduate/observations",
  "GET /v1/wolves/:name/kb/graph",
  "GET /v1/wolves/:name/kb/entries/:id",
])
  fixtures[r] = "w1";
for (const r of [
  "POST /v1/wolves/:name/workspace/cleanup/plan",
  "POST /v1/wolves/:name/workspace/cleanup/apply",
  "POST /v1/wolves/:name/workspace/rebuild/plan",
  "POST /v1/wolves/:name/workspace/rebuild",
  "GET /v1/wolves/:name/workspace/rebuild/:jobId",
  "DELETE /v1/wolves/:name/workspace/rebuild/:jobId",
])
  fixtures[r] = "w1";
for (const r of [
  "GET /v1/wolves/:name/workspace/tree",
  "GET /v1/wolves/:name/workspace/listing",
  "GET /v1/wolves/:name/workspace/diff",
  "GET /v1/wolves/:name/workspace/file",
  "GET /v1/wolves/:name/workspace/base-diff",
])
  fixtures[r] = "w1";
for (const r of [
  "GET /v1/threads/:id/workspace/status",
  "GET /v1/threads/:id/attachments/:attachmentId",
  "GET /v1/threads/:id/diagrams/:diagramId",
  "GET /v1/threads/:id/settings",
])
  fixtures[r] = thread;
for (const r of ["GET /v1/kb/domains/:domain", "GET /v1/kb/domains/:domain/changes", "GET /v1/kb/domains/:domain/manifest", "GET /v1/kb/usage/:domain"])
  fixtures[r] = FIXTURE_DOMAIN;
let feature = { id: "", title: "", kind: "" };
beforeAll(async () => {
  const seeded = seedFixture(dataDir);
  feature = seeded.feature;
  for (const r of [
    "GET /v1/work/:id",
    "GET /v1/work/:id/observations",
    "GET /v1/work/:id/graduation",
    "GET /v1/work/:id/graduation/observations",
    "POST /v1/work/:id/graduate-direct",
  ])
    fixtures[r] = seeded.feature.id;
  mkdirSync(join(dataDir, "kb", "base", "domains", FIXTURE_DOMAIN, "entries"), { recursive: true });
  writeFileSync(
    join(dataDir, "kb", "base", "domains", FIXTURE_DOMAIN, "entries", `${KB_ENTRY}.md`),
    `---\nid: ${KB_ENTRY}\ntitle: "Fixture entry"\ndomain: ${FIXTURE_DOMAIN}\n---\n\n# Fixture entry\n\nBody.\n`,
  );
  // Machine h1 has sent a hello with a public key, for GET /v1/machines/:id/keys.
  writeFileSync(join(dataDir, "machine-keys.json"), JSON.stringify({ h1: { pubkey: "A".repeat(43), fingerprint: "fp-h1", changed: false } }));
  writeTestPack(dataDir, { [FIXTURE_DOMAIN]: { label: "Fixture" } });
  // The doc routes fill `:name` with the fixture too, so a standard of that name exists for the GET routes.
  const docs = join(dataDir, "workspaces", FIXTURE_DOMAIN, "docs");
  mkdirSync(docs, { recursive: true });
  const rev = {
    name: FIXTURE_DOMAIN,
    revision: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    updatedBy: "fixture",
    deleted: false,
    bytes: 16,
    text: "fixture standard",
  };
  writeFileSync(join(docs, `standard.${FIXTURE_DOMAIN}.json`), JSON.stringify({ name: FIXTURE_DOMAIN, current: rev, history: [rev] }));
  // The pack skill routes fill `:id` the same way.
  const packSkills = join(dataDir, "pack-skills");
  mkdirSync(packSkills, { recursive: true });
  writeFileSync(join(packSkills, `${FIXTURE_DOMAIN}.json`), JSON.stringify({ name: FIXTURE_DOMAIN, current: rev, history: [rev] }));
  for (const r of ["GET /v1/pack/skills/:id", "GET /v1/pack/skills/:id/revisions", "PUT /v1/pack/skills/:id", "DELETE /v1/pack/skills/:id"])
    fixtures[r] = FIXTURE_DOMAIN;
  seedTokens(dataDir, ["h1"]);
  hub = await createHubServer({ dataDir, port: 0 });
  url = hub.url;
  const cast = await standardCast(hub, FIXTURE_DOMAIN);
  Object.assign(operator, cast.operator);
  Object.assign(wolf, cast.wolf);
  Object.assign(wolf2, cast.wolf2);
  const made = await fetch(`${url}/v1/send-keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...operator },
    body: JSON.stringify({ wolf: "w1", label: "fixture" }),
  });
  Object.assign(sender, bearer(((await made.json()) as { key: string }).key));
  loadOrCreateHelperKey(dataDir);
  const helperKeys = await generateMachineKeyPair();
  const enrolled = await fetch(`${url}/v1/helper/enrol`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: createHelperStore(dataDir).mintCode("h1").code,
      hostId: "h1",
      helperId: "helper-contract",
      publicKey: helperKeys.publicKey,
      wolves: [{ user: "alpha", wolfIds: ["w1"] }],
    }),
  });
  const { sealedToken } = (await enrolled.json()) as { sealedToken: string };
  const context = helperTokenSealContext({ hostId: "h1", helperId: "helper-contract" });
  Object.assign(helper, bearer((await unseal(helperKeys.privateKeyPkcs8, sealedToken, context)).key));
  // A pending approval request, for the reject route's fixture id.
  const filed = await fetch(`${url}/v1/work/${seeded.tasks[1]}/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...operator },
    body: JSON.stringify({ wolf: "w2", kind: "reassign", target: "w2" }),
  });
  fixtures["POST /v1/work/requests/:rid/reject"] = ((await filed.json()) as { request: { id: string } }).request.id;
  fixtures["GET /v1/work/requests/:rid"] = fixtures["POST /v1/work/requests/:rid/reject"]!;
});
afterAll(async () => {
  await hub.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// hubd is not a wolf host: the wolf-runtime groups are skipped, the transport checks (unknown routes, protocol version) run.
runContractSuite(() => url, { wolfRuntime: false, headers: operator });
// Conformance, strict (decision 0106) over every route in V1_ROUTES: no exemptions. A route that cannot be probed needs a fixture above, not an entry here.
// The exceptions are by kind. The local key routes are served only by a hubless wolfd (`wolfpack up`), never by a hub, so a hub cannot answer them.
// The wolf message delivery routes are wolfd's too: the hub refuses them for every token (hubd-wolf-messages.integration.test.ts checks the 403).
const WOLFD_ONLY = new Set([
  "GET /v1/keys",
  "PUT /v1/keys/:slot",
  "DELETE /v1/keys/:slot",
  "POST /v1/wolves/:name/messages/inbound",
  "POST /v1/wolves/:name/messages/decided",
  "POST /v1/wolves/:name/send",
]);
const OWN_WOLF_ONLY = new Set([
  "PUT /v1/wolves/:name/connection-key",
  "GET /v1/wolves/:name/connection-changes",
  "POST /v1/wolves/:name/connection-changes/:changeId/ack",
  "PUT /v1/wolves/:name/connections/:id/status",
  "PUT /v1/wolves/:name/connections/:id/catalogue",
  "GET /v1/wolves/:name/connection-rules",
  "POST /v1/wolves/:name/tool-asks",
  "GET /v1/wolves/:name/tool-asks",
  "POST /v1/wolves/:name/tool-asks/:id/claim",
  "POST /v1/wolves/:name/tool-asks/:id/result",
]);
for (const r of OWN_WOLF_ONLY) fixtures[r] = "w1";
const probed = V1_ROUTES.filter((r) => !WOLFD_ONLY.has(`${r.method} ${r.path}`));
const MACHINE_ONLY = new Set(["POST /v1/limits"]);
const SEND_KEY_ONLY = new Set(["POST /v1/send"]);
const HELPER_ONLY = new Set(["GET /v1/helper/changes", "POST /v1/helper/ack", "PUT /v1/helper/status", "PUT /v1/helper/catalogue", "PUT /v1/helper/ask"]);
runConformanceSuite(() => url, {
  headers: operator,
  mode: "strict",
  fixtures,
  routes: probed.filter(
    (r) =>
      !OWN_WOLF_ONLY.has(`${r.method} ${r.path}`) &&
      !MACHINE_ONLY.has(`${r.method} ${r.path}`) &&
      !SEND_KEY_ONLY.has(`${r.method} ${r.path}`) &&
      !HELPER_ONLY.has(`${r.method} ${r.path}`),
  ),
});
runConformanceSuite(() => url, {
  headers: sender,
  mode: "strict",
  fixtures,
  undeclaredProbes: [],
  routes: probed.filter((r) => SEND_KEY_ONLY.has(`${r.method} ${r.path}`)),
});
runConformanceSuite(() => url, {
  headers: bearer(workerTokenFor("h1")),
  mode: "strict",
  fixtures,
  routes: probed.filter((r) => MACHINE_ONLY.has(`${r.method} ${r.path}`)),
});
runConformanceSuite(() => url, { headers: wolf, mode: "strict", fixtures, routes: probed.filter((r) => OWN_WOLF_ONLY.has(`${r.method} ${r.path}`)) });
runConformanceSuite(() => url, {
  headers: helper,
  mode: "strict",
  fixtures,
  undeclaredProbes: [],
  routes: probed.filter((r) => HELPER_ONLY.has(`${r.method} ${r.path}`)),
});
runHubSuite(() => url, { operator, wolf, wolf2, domain: FIXTURE_DOMAIN, record: () => feature });
