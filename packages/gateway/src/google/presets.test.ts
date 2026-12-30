import { describe, expect, it } from "vitest";
import { checkGrantedScopes, googleProvider, googleScopes, googleStartingRules, WrongPermissions, type CalendarChoice, type GmailChoice } from "./presets.js";

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

function thrown(requested: string[], granted: string[] | undefined): WrongPermissions {
  try {
    checkGrantedScopes(requested, granted);
  } catch (error) {
    if (error instanceof WrongPermissions) return error;
    throw error;
  }
  throw new Error("the grant was accepted");
}

describe("Google presets", () => {
  it("asks for exactly the scopes of each combination of choices", () => {
    const table: [GmailChoice, CalendarChoice, string[]][] = [
      ["off", "read", ["calendar.events.owned.readonly"]],
      ["off", "move", ["calendar.events.owned"]],
      ["read", "off", ["gmail.readonly"]],
      ["read", "read", ["gmail.readonly", "calendar.events.owned.readonly"]],
      ["read", "move", ["gmail.readonly", "calendar.events.owned"]],
      ["draft", "off", ["gmail.readonly", "gmail.drafts"]],
      ["draft", "read", ["gmail.readonly", "gmail.drafts", "calendar.events.owned.readonly"]],
      ["draft", "move", ["gmail.readonly", "gmail.drafts", "calendar.events.owned"]],
    ];
    for (const [gmail, calendar, names] of table) expect(googleScopes({ gmail, calendar }), `${gmail}/${calendar}`).toEqual(names.map(scope));
  });

  it("refuses a choice with both services off", () => {
    expect(() => googleScopes({ gmail: "off", calendar: "off" })).toThrow("at least one");
  });

  it("starts the chosen tools at allow, inviting at ask first and deleting off", () => {
    expect(googleStartingRules({ gmail: "draft", calendar: "move" })).toEqual({
      search_messages: "allow",
      read_message: "allow",
      read_thread: "allow",
      list_drafts: "allow",
      create_draft: "allow",
      update_draft: "allow",
      list_events: "allow",
      get_event: "allow",
      add_event: "allow",
      update_event: "allow",
      invite_people: "ask_first",
      delete_event: "off",
    });
  });

  it("starts the tools of an unchosen level off", () => {
    expect(googleStartingRules({ gmail: "read", calendar: "off" })).toMatchObject({
      search_messages: "allow",
      create_draft: "off",
      update_draft: "off",
      list_events: "off",
      add_event: "off",
      invite_people: "off",
    });
    expect(googleStartingRules({ gmail: "off", calendar: "read" })).toMatchObject({
      search_messages: "off",
      get_event: "allow",
      update_event: "off",
      invite_people: "off",
    });
  });

  it("gives sign-in Google's own addresses with the owner's client and the chosen scopes", () => {
    expect(googleProvider({ id: "1-a.apps.googleusercontent.com", secret: "example-secret" }, { gmail: "read", calendar: "off" })).toEqual({
      issuer: "https://accounts.google.com",
      authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      revocationEndpoint: "https://oauth2.googleapis.com/revoke",
      client: { id: "1-a.apps.googleusercontent.com", secret: "example-secret" },
      tokenAuthMethod: "client_secret_post",
      issRequired: true,
      scopes: [scope("gmail.readonly")],
    });
  });
});

describe("the granted permissions check", () => {
  const asked = [scope("gmail.readonly"), scope("calendar.events.owned")];

  it("accepts the same set whatever the order or repeats", () => {
    expect(() => checkGrantedScopes(asked, [asked[1]!, asked[0]!, asked[1]!])).not.toThrow();
  });

  it("fails a missing list", () => {
    expect(thrown(asked, undefined).message).toContain("did not say which permissions");
    expect(() => checkGrantedScopes([], [])).toThrow(WrongPermissions);
  });

  it("names what is missing when fewer were granted", () => {
    const error = thrown(asked, [asked[0]!]);
    expect(error).toMatchObject({ missing: [asked[1]], extra: [] });
    expect(error.message).toContain("calendar.events.owned");
    expect(error.message).not.toContain("myaccount.google.com");
  });

  it("names what is extra and where to remove it when more were granted", () => {
    const error = thrown(asked, [...asked, scope("gmail.send")]);
    expect(error).toMatchObject({ missing: [], extra: [scope("gmail.send")] });
    expect(error.message).toContain("gmail.send");
    expect(error.message).toContain("https://myaccount.google.com/permissions");
  });
});
