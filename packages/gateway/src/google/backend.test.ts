import { describe, expect, it } from "vitest";
import { fakeGoogle, TOKEN } from "../__fixtures__/fake-google.js";
import type { ApprovalRequest } from "../approval.js";
import type { ServiceRules } from "../stores.js";
import { createGoogleBackend } from "./backend.js";

async function setup() {
  const fake = fakeGoogle();
  const filed: ApprovalRequest[] = [];
  const current: { rules: ServiceRules } = { rules: { tools: {}, blocked: [] } };
  const backend = createGoogleBackend({
    connectionId: "c1",
    http: fake.http,
    accessToken: async () => TOKEN,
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
  return { fake, backend, current, ask };
}

const times = { start: "2027-01-05T10:00:00Z", end: "2027-01-05T11:00:00Z" };
const host = { email: "host@example.com", responseStatus: "accepted" };
const writes = (fake: ReturnType<typeof fakeGoogle>) => fake.writes().map((w) => `${w.method} ${w.url.search}`);

describe("running an approved request", () => {
  it("emails guests only for an invitation approved with emailGuests", async () => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1", attendees: [host] });
    const toExisting = await ask("invite_people", { eventId: "e1", guests: ["HOST@example.com", "new@example.com"] });
    expect(await backend.runApproved(toExisting)).toMatchObject({ status: "done", isError: false });
    expect(fake.writes()[0]!.body).toEqual({ attendees: [host, { email: "new@example.com" }] });

    const fresh = await ask("invite_people", { guests: ["new@example.com"], title: "t", ...times });
    await backend.runApproved(fresh);
    await backend.runApproved({ ...fresh, emailGuests: false });
    expect(writes(fake)).toEqual(["PATCH ?sendUpdates=all", "POST ?sendUpdates=all", "POST ?sendUpdates=none"]);
  });

  it("changes and deletes the approved version of an event, emailing nobody", async () => {
    const { fake, backend, ask } = await setup();
    const stored = fake.putEvent({ id: "e1", attendees: [host] });
    expect(await backend.runApproved(await ask("update_event", { eventId: "e1", title: "new" }))).toMatchObject({ status: "done", isError: false });
    fake.putEvent({ id: "e2" });
    expect(await backend.runApproved(await ask("delete_event", { eventId: "e2" }))).toMatchObject({ status: "done", isError: false });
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
      expect(await backend.runApproved({ ...rest, ...(wrong && { precondition: wrong }) })).toMatchObject({ status: "not_sent" });
    }
    fake.putEvent({ id: "e1", attendees: [host] });
    expect(await backend.runApproved({ ...rest, precondition: precondition! })).toMatchObject({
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
      expect(await backend.runApproved(request)).toMatchObject({ status: "not_sent", refusal });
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
      expect(await backend.runApproved(request)).toMatchObject({ status: "not_sent" });
    }
    expect(fake.writes()).toEqual([]);
  });

  it("does not retry a lost write, and refuses a change that lost the race", async () => {
    const { fake, backend, ask } = await setup();
    fake.putEvent({ id: "e1" });
    const request = await ask("delete_event", { eventId: "e1" });
    fake.failNext("DELETE", { lost: true, sent: true });
    expect(await backend.runApproved(request)).toMatchObject({ status: "unknown" });
    fake.beforeWrite = () => fake.putEvent({ id: "e1", attendees: [host] });
    expect(await backend.runApproved(request)).toMatchObject({ status: "not_sent" });
    expect(fake.writes()).toHaveLength(2);
    expect(fake.events.has("e1")).toBe(true);
  });
});
