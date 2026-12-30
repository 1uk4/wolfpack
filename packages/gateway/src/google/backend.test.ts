import { describe, expect, it } from "vitest";
import { fakeGoogle, TOKEN } from "../__fixtures__/fake-google.js";
import type { ApprovalRequest } from "../approval.js";
import { GatewayError, type FailureKind } from "../errors.js";
import type { ServiceRules } from "../stores.js";
import { createGoogleBackend } from "./backend.js";

async function setup() {
  const fake = fakeGoogle();
  const filed: ApprovalRequest[] = [];
  const hooks = { token: (): void | Promise<void> => {}, answered: (_method: string) => {} };
  const current: { rules: ServiceRules } = { rules: { tools: {}, blocked: [] } };
  const backend = createGoogleBackend({
    connectionId: "c1",
    http: async (request) => {
      const response = await fake.http(request);
      hooks.answered(request.method);
      return response;
    },
    accessToken: async () => (await hooks.token(), TOKEN),
    approvals: { file: async (request) => ({ id: `ask-${filed.push(request)}` }) },
    rules: { read: async () => current.rules },
  });
  const listed = (await backend.listTools()).tools;
  current.rules = { tools: Object.fromEntries(listed.map((t) => [t.name, { allow: true, definitionHash: t.hash }])), blocked: [] };
  async function ask(name: string, args: Record<string, unknown>) {
    const rule = current.rules.tools[name]!;
    await backend.callTool(name, args, { rule, blocked: [], currentHash: rule.definitionHash });
    return filed.at(-1)!;
  }
  return { fake, backend, current, ask, hooks };
}

const live = new AbortController().signal;
const times = { start: "2027-01-05T10:00:00Z", end: "2027-01-05T11:00:00Z" };
const host = { email: "host@example.com", responseStatus: "accepted" };
const writes = (fake: ReturnType<typeof fakeGoogle>) => fake.writes().map((w) => `${w.method} ${w.url.search}`);

describe("running an approved request", () => {
  it("emails guests only for an invitation approved with emailGuests", async () => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1", attendees: [host] });
    const toExisting = await ask("invite_people", { eventId: "e1", guests: ["HOST@example.com", "new@example.com"] });
    expect(await backend.runApproved(toExisting, live)).toMatchObject({ status: "done", isError: false });
    expect(fake.writes()[0]!.body).toEqual({ attendees: [host, { email: "new@example.com" }] });

    const fresh = await ask("invite_people", { guests: ["new@example.com"], title: "t", ...times });
    await backend.runApproved(fresh, live);
    await backend.runApproved({ ...fresh, emailGuests: false }, live);
    expect(writes(fake)).toEqual(["PATCH ?sendUpdates=all", "POST ?sendUpdates=all", "POST ?sendUpdates=none"]);
  });

  it("changes and deletes the approved version of an event, emailing nobody", async () => {
    const { fake, backend, ask } = await setup();
    const stored = fake.putEvent({ id: "e1", attendees: [host] });
    expect(await backend.runApproved(await ask("update_event", { eventId: "e1", title: "new" }), live)).toMatchObject({ status: "done", isError: false });
    fake.putEvent({ id: "e2" });
    expect(await backend.runApproved(await ask("delete_event", { eventId: "e2" }), live)).toMatchObject({ status: "done", isError: false });
    expect(writes(fake)).toEqual(["PATCH ?sendUpdates=none", "DELETE ?sendUpdates=none"]);
    expect(fake.writes()[0]!.headers["If-Match"]).toBe(stored["etag"]);
    expect(fake.events.has("e2")).toBe(false);
  });

  it.each([
    ["update_event", { eventId: "e1", title: "new" }],
    ["delete_event", { eventId: "e1" }],
    ["invite_people", { eventId: "e1", guests: ["new@example.com"] }],
  ])("refuses %s when the event is not the version approved", async (name, args) => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1", attendees: [host] });
    fake.putEvent({ id: "e2", attendees: [host] });
    const { precondition, ...rest } = await ask(name, args);
    for (const wrong of [undefined, { ...precondition!, eventId: "e2" }, { ...precondition!, etag: "" }]) {
      expect(await backend.runApproved({ ...rest, ...(wrong && { precondition: wrong }) }, live)).toMatchObject({ status: "not_sent" });
    }
    fake.putEvent({ id: "e1", attendees: [host] });
    expect(await backend.runApproved({ ...rest, precondition: precondition! }, live)).toMatchObject({
      status: "not_sent",
      error: { message: "the event changed, so nothing was done" },
    });
    expect(fake.writes()).toEqual([]);
  });

  it("applies the rules and blocks of the moment it runs", async () => {
    const { fake, backend, current, ask } = await setup();
    fake.putEvent({ id: "e1" });
    const request = await ask("delete_event", { eventId: "e1" });
    const allowed = current.rules;
    const rule = allowed.tools["delete_event"]!;
    for (const [rules, refusal] of [
      [{ ...allowed, blocked: ["delete_event"] }, "blocked"],
      [{ ...allowed, tools: {} }, "off"],
      [{ ...allowed, tools: { delete_event: { ...rule, definitionHash: "old" } } }, "changed"],
    ] as const) {
      current.rules = rules;
      expect(await backend.runApproved(request, live)).toMatchObject({ status: "not_sent", refusal });
    }
    expect(fake.writes()).toEqual([]);
  });

  it("refuses a request that does not fit its tool", async () => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1", attendees: [host] });
    const update = await ask("update_event", { eventId: "e1", title: "new" });
    const fresh = await ask("invite_people", { guests: ["new@example.com"], title: "t", ...times });
    const draft = { connectionId: "c1", tool: "create_draft", args: { subject: "s", body: "b" }, summary: "", emailGuests: false };
    for (const request of [
      { ...update, emailGuests: true },
      { ...update, connectionId: "c2" },
      { ...update, args: { eventId: "e1", attendees: [host] } },
      { ...update, tool: "send_message" },
      { ...fresh, precondition: update.precondition! },
      { ...draft, emailGuests: true },
      { ...draft, precondition: update.precondition! },
    ]) {
      expect(await backend.runApproved(request, live)).toMatchObject({ status: "not_sent" });
    }
    expect(fake.writes()).toEqual([]);
  });

  it("does not retry a lost write, and refuses a change that lost the race", async () => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1" });
    const request = await ask("delete_event", { eventId: "e1" });
    fake.failNext("DELETE", { lost: true, sent: true });
    expect(await backend.runApproved(request, live)).toMatchObject({ status: "unknown" });
    fake.beforeWrite = () => fake.putEvent({ id: "e1", attendees: [host] });
    expect(await backend.runApproved(request, live)).toMatchObject({ status: "not_sent" });
    expect(fake.writes()).toHaveLength(2);
    expect(fake.events.has("e1")).toBe(true);
  });

  it.each([
    ["before it starts", 0, (_: Awaited<ReturnType<typeof setup>>, stop: () => void) => stop()],
    ["while the token for the re-read is fetched", 0, ({ hooks }: Awaited<ReturnType<typeof setup>>, stop: () => void) => void (hooks.token = stop)],
    ["during the re-read", 0, ({ fake }: Awaited<ReturnType<typeof setup>>, stop: () => void) => fake.failNext("GET", { lost: true, sent: true }, stop)],
    ["between the re-read and the write", 0, ({ hooks }: Awaited<ReturnType<typeof setup>>, stop: () => void) => void (hooks.answered = stop)],
    [
      "while the token for the write is fetched",
      0,
      ({ hooks }: Awaited<ReturnType<typeof setup>>, stop: () => void) => {
        let fetched = 0;
        hooks.token = () => void (++fetched === 2 && stop());
      },
    ],
  ])("writes nothing when stopped %s", async (_when, expected, arrange) => {
    const made = await setup();
    made.fake.putEvent({ id: "e1" });
    const request = await made.ask("delete_event", { eventId: "e1" });
    const controller = new AbortController();
    arrange(made, () => controller.abort());
    expect(await made.backend.runApproved(request, controller.signal)).toMatchObject({ status: "not_sent", error: { kind: expect.any(String) } });
    expect(made.fake.writes()).toHaveLength(expected);
  });

  it.each([
    [false, "not_sent"],
    [true, "unknown"],
  ])("does not retry a write stopped on its way (sent: %s)", async (sent, status) => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1" });
    const request = await ask("delete_event", { eventId: "e1" });
    const controller = new AbortController();
    fake.requests.length = 0;
    fake.failNext("DELETE", { lost: true, sent }, () => controller.abort());
    expect(await backend.runApproved(request, controller.signal)).toMatchObject({ status });
    expect(fake.writes()).toHaveLength(1);
    expect(fake.requests.map((r) => r.signal)).toEqual([controller.signal, controller.signal]);
  });

  it.each([
    ["a new event, stopped while the token is fetched", "add_event", { title: "t", ...times }, "token"],
    ["a tool that only reads, stopped during the read", "search_messages", { query: "q" }, "read"],
  ])("reports not_sent for %s", async (_what, tool, args, during) => {
    const { fake, backend, hooks } = await setup();
    const controller = new AbortController();
    if (during === "token") hooks.token = () => controller.abort();
    else fake.failNext("GET", { lost: true, sent: true }, () => controller.abort());
    const request = { connectionId: "c1", tool, args, summary: "", emailGuests: false };
    expect(await backend.runApproved(request, controller.signal)).toMatchObject({ status: "not_sent" });
    expect(fake.writes()).toEqual([]);
  });
});

describe("an address Google cannot have", () => {
  it.each(["refused_address", "private_network"])("reports %s as a plain connection failure, with nothing to approve", async (kind) => {
    const { backend, current, hooks } = await setup();
    hooks.answered = () => {
      throw new GatewayError(kind as FailureKind, "the service is on a private network that was not approved");
    };
    const rule = current.rules.tools["list_events"]!;
    const outcome = await backend.callTool("list_events", {}, { rule, blocked: [], currentHash: rule.definitionHash });
    expect(outcome).toMatchObject({ status: "not_sent", error: { kind: "unreachable", sent: false } });
    expect(outcome.status === "not_sent" && outcome.error.message).not.toMatch(/private|approve/);
  });
});

describe("a stop while the access token is being fetched", () => {
  it("returns at once, and sends nothing when the token arrives later", async () => {
    const { fake, backend, current, hooks } = await setup();
    let arrive = () => {};
    hooks.token = () => new Promise<void>((resolve) => (arrive = resolve));
    const rule = current.rules.tools["add_event"]!;
    const controller = new AbortController();
    const call = backend.callTool(
      "add_event",
      { title: "t", ...times },
      { rule, blocked: [], currentHash: rule.definitionHash },
      { signal: controller.signal },
    );
    controller.abort();
    expect(await call).toMatchObject({ status: "not_sent", error: { kind: "aborted" } });
    arrive();
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.requests).toEqual([]);
  });
});

describe("a sign-in Google no longer accepts", () => {
  const notDone = { status: "not_sent", error: { kind: "wrong_key", sent: false, message: expect.stringMatching(/not done.*try again/) } };

  it.each([
    ["GET", "list_events", {}],
    ["POST", "add_event", { title: "t", ...times }],
  ] as const)("says a %s was not done, and sends it once", async (method, tool, args) => {
    const { fake, backend, current } = await setup();
    fake.failNext(method, { status: 401, message: "expired" });
    const rule = current.rules.tools[tool]!;
    expect(await backend.callTool(tool, args, { rule, blocked: [], currentHash: rule.definitionHash })).toMatchObject(notDone);
    expect(fake.requests).toHaveLength(1);
  });

  it("says an approved change was not done", async () => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1" });
    const request = await ask("delete_event", { eventId: "e1" });
    fake.failNext("DELETE", { status: 401 });
    expect(await backend.runApproved(request, live)).toMatchObject(notDone);
    expect(fake.writes()).toHaveLength(1);
  });
});
