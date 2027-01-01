import { describe, expect, it } from "vitest";
import { AckConnectionChangeBodySchema, ConnectionSchema, SignInChangeSchema, ConnectionChangeSchema } from "./connections.js";
import { googleConnectionUrl, googleStartingRules, parseGoogleUrl, type GoogleChoice } from "./google.js";

const url = (query: string) => `https://www.googleapis.com/?${query}`;

describe("the Google connection address", () => {
  it("carries every valid choice there and back", () => {
    const table: [GoogleChoice, string][] = [
      [{ gmail: "off", calendar: "read" }, url("gmail=off&calendar=read")],
      [{ gmail: "off", calendar: "move" }, url("gmail=off&calendar=move")],
      [{ gmail: "read", calendar: "off" }, url("gmail=read&calendar=off")],
      [{ gmail: "read", calendar: "read" }, url("gmail=read&calendar=read")],
      [{ gmail: "read", calendar: "move" }, url("gmail=read&calendar=move")],
      [{ gmail: "draft", calendar: "off" }, url("gmail=draft&calendar=off")],
      [{ gmail: "draft", calendar: "read" }, url("gmail=draft&calendar=read")],
      [{ gmail: "draft", calendar: "move" }, url("gmail=draft&calendar=move")],
    ];
    for (const [choice, address] of table) {
      expect(googleConnectionUrl(choice)).toBe(address);
      expect(parseGoogleUrl(address)).toEqual(choice);
    }
  });

  it("refuses every other form", () => {
    for (const address of [
      url("gmail=off&calendar=off"),
      url("calendar=read&gmail=read"),
      url("gmail=read"),
      url("gmail=read&calendar=read&x=1"),
      url("gmail=read&gmail=read&calendar=read"),
      url("gmail=send&calendar=read"),
      url("gmail=read&calendar=draft"),
      url("gmail=r%65ad&calendar=read"),
      url("gmail=read&calendar=read#a"),
      url("gmail=read&calendar=read "),
      "https://www.googleapis.com:443/?gmail=read&calendar=read",
      "https://a@www.googleapis.com/?gmail=read&calendar=read",
      "https://www.googleapis.com/drive?gmail=read&calendar=read",
      "https://www.googleapis.com?gmail=read&calendar=read",
      "http://www.googleapis.com/?gmail=read&calendar=read",
      "https://www.example.com/?gmail=read&calendar=read",
    ])
      expect(parseGoogleUrl(address), address).toBeUndefined();
  });
});

describe("Google starting rules", () => {
  it("starts each choice's tools at allow, inviting at ask and everything else off", () => {
    const mail = ["search_messages", "read_message", "read_thread", "list_drafts"];
    const drafts = ["create_draft", "update_draft"];
    const events = ["list_events", "get_event"];
    const moves = ["add_event", "update_event"];
    const table: [GoogleChoice, string[], "ask" | "off"][] = [
      [{ gmail: "off", calendar: "off" }, [], "off"],
      [{ gmail: "off", calendar: "read" }, events, "off"],
      [{ gmail: "off", calendar: "move" }, [...events, ...moves], "ask"],
      [{ gmail: "read", calendar: "off" }, mail, "off"],
      [{ gmail: "read", calendar: "read" }, [...mail, ...events], "off"],
      [{ gmail: "read", calendar: "move" }, [...mail, ...events, ...moves], "ask"],
      [{ gmail: "draft", calendar: "off" }, [...mail, ...drafts], "off"],
      [{ gmail: "draft", calendar: "read" }, [...mail, ...drafts, ...events], "off"],
      [{ gmail: "draft", calendar: "move" }, [...mail, ...drafts, ...events, ...moves], "ask"],
    ];
    for (const [choice, allowed, invite] of table) {
      const expected = Object.fromEntries([...mail, ...drafts, ...events, ...moves, "delete_event"].map((t) => [t, allowed.includes(t) ? "allow" : "off"]));
      expect(googleStartingRules(choice), `${choice.gmail}/${choice.calendar}`).toEqual({ ...expected, invite_people: invite });
    }
  });
});

describe("Google fields on the connection wire", () => {
  const failed = (permissions: unknown) => AckConnectionChangeBodySchema.safeParse({ ok: false, reason: "wrong_permissions", permissions }).success;
  const connection = {
    id: "cn-1",
    wolf: "w",
    service: "other",
    name: "Google",
    url: "https://example.com/",
    auth: "oauth",
    state: "connected",
    keyPending: false,
  };
  const at = "2026-01-01T00:00:00.000Z";

  it("takes bounded permission names on a failure, with or without a granted list", () => {
    const names = (n: number, length = 200) => Array.from({ length: n }, () => "a".repeat(length));
    expect(failed({ requested: names(50), granted: names(50) })).toBe(true);
    expect(failed({ requested: ["a"] })).toBe(true);
    for (const bad of [{ granted: [] }, { requested: names(51) }, { requested: names(1, 201) }, { requested: [], granted: names(51) }, { requested: ["a\nb"] }])
      expect(failed(bad), JSON.stringify(bad).slice(0, 80)).toBe(false);
    const failure = { reason: "wrong_permissions", at, permissions: { requested: ["a"], granted: [] } };
    expect(ConnectionSchema.parse({ ...connection, updatedAt: at, failure }).failure).toEqual(failure);
  });

  it("takes the new fields and still reads messages without them", () => {
    const target = { connectionId: "cn-1", changeId: "ch-1", service: "other", url: "https://example.com/" };
    const finish = { kind: "sign_in_finish", ...target, attemptId: "ch-2", sealed: "v1.x" };
    const messages = [
      [SignInChangeSchema, { kind: "sign_in_start", ...target }, { client: "v1.x" }],
      [SignInChangeSchema, finish, { othersUseGoogle: true }],
      [SignInChangeSchema, { kind: "sign_out", connectionId: "cn-1", changeId: "ch-1" }, { revoke: false }],
      [ConnectionChangeSchema, { kind: "disconnect", connectionId: "cn-1", changeId: "ch-1" }, { revoke: true }],
      [ConnectionSchema, { ...connection, updatedAt: at }, { googleShared: true }],
    ] as const;
    for (const [schema, old, added] of messages) {
      expect(schema.parse(old)).toEqual(old);
      expect(schema.parse({ ...old, ...added })).toEqual({ ...old, ...added });
    }
    expect(SignInChangeSchema.safeParse({ kind: "sign_in_start", ...target, client: "plain" }).success).toBe(false);
  });
});
