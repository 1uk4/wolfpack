import { describe, expect, it } from "vitest";
import { checkGrantedScopes, googleProvider, googleScopes, googleScopesGranted, type CalendarChoice, type GmailChoice } from "./presets.js";

const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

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

  it("passes only the exact set asked for, in any order or repeated", () => {
    expect(googleScopesGranted(asked, asked)).toBe(true);
    expect(googleScopesGranted(asked, [asked[1]!, asked[0]!])).toBe(true);
    expect(googleScopesGranted(asked, [asked[1]!, asked[0]!, asked[1]!])).toBe(true);
    expect(googleScopesGranted([...asked, asked[0]!], asked)).toBe(true);
  });

  it("fails a list that is missing, shorter, longer, different or empty", () => {
    expect(googleScopesGranted(asked, undefined)).toBe(false);
    expect(googleScopesGranted(asked, [asked[0]!])).toBe(false);
    expect(googleScopesGranted(asked, [asked[0]!, asked[0]!])).toBe(false);
    expect(googleScopesGranted(asked, [...asked, scope("gmail.send")])).toBe(false);
    expect(googleScopesGranted(asked, [asked[0]!, scope("gmail.send")])).toBe(false);
    expect(googleScopesGranted(asked, [])).toBe(false);
    expect(googleScopesGranted([], [])).toBe(false);
    expect(googleScopesGranted([], asked)).toBe(false);
  });
});
