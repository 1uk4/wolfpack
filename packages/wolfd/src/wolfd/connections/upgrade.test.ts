import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDenStore, createSignInStore, createToolAskLedger, createToolAsks } from "@wolfpack/connections";
import type { ApprovalRequest } from "@wolfpack/gateway";
import type { ToolAsk } from "@wolfpack/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seal } from "../adapters/connections.js";
import { denFolder } from "./den-folder.js";

// Written out as 0.2.1 leaves a den. Never regenerate these with today's code: an update has to read them.
const KEY_RECORD = '{"id":"cn-a","changeId":"ch-1","url":"https://service.example/mcp","keyHeader":"Authorization","key":"example-key-0001"}';
const SIGN_IN_RECORD = '{"id":"cn-b","auth":"oauth","changeId":"ch-3","attemptId":"ch-2","url":"https://other.example/mcp"}';
const SIGN_IN =
  '{"session":{"issuer":"https://id.example","tokenEndpoint":"https://id.example/token","client":{"id":"c","authMethod":"none"}},' +
  '"tokens":{"accessToken":"example-access","refreshToken":"example-refresh","expiresAtMs":1},"savedAtMs":1}';
const KEYPAIR = '{"publicKey":"example-public-key","privateKey":"AQID"}';
const USED = '[{"id":"ch-1","at":1000,"result":{"ok":true}}]';
const MARKS = '{"cn-a":{"issuedAt":1000},"cn-b":{},"cn-c":{"disconnectedAt":2000},"cn-d":{"signedOut":{"changeId":"ch-4","revoked":true}}}';
const DIGEST = "8e8b0f25e71e73711c15e92d7a37709d4be2746d913d7fa0ada44beaa89d2aa3";
const SENDING_ATTEMPT = "11111111-1111-4111-8111-111111111111";
const WAITING =
  `{"asks":[{"id":"ask-1","digest":"${DIGEST}","connectionId":"cn-test0001","tool":"add_item","phase":"filed","thread":"t-1"},` +
  `{"id":"ask-2","digest":"${DIGEST}","connectionId":"cn-test0001","tool":"add_item","phase":"sending","thread":"t-2","attempt":"${SENDING_ATTEMPT}"},` +
  `{"id":"ask-3","digest":"${DIGEST}","connectionId":"cn-test0001","tool":"add_item","phase":"finished","thread":"t-3",` +
  `"attempt":"22222222-2222-4222-8222-222222222222","outcome":{"state":"done","serviceError":false},"report":false,"told":true}],"intents":[]}`;

const ASK: ToolAsk = {
  id: "ask-1",
  digest: DIGEST,
  action: {
    wolf: "test",
    connectionId: "cn-test0001",
    service: "other",
    origin: "https://service.example",
    tool: "add_item",
    definitionHash: "a".repeat(64),
    credentialGeneration: "gen-1",
    argsJson: '{"a":"x","b":2}',
    summary: "Add an item",
    emailGuests: false,
  },
  thread: "t-1",
  state: "approved",
  filedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-02T00:00:00.000Z",
};

let den = "";
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "upgrade-"));
});
afterEach(() => rmSync(den, { recursive: true, force: true }));

function oldDen(): void {
  writeFileSync(join(den, ".stignore"), "/connections\n");
  mkdirSync(join(den, "connections", "tokens"), { recursive: true, mode: 0o700 });
  const files = {
    "cn-a.json": KEY_RECORD,
    "cn-b.json": SIGN_IN_RECORD,
    "tokens/cn-b.json": SIGN_IN,
    "keypair.json": KEYPAIR,
    "used.json": USED,
    "marks.json": MARKS,
    "tool-asks.json": WAITING,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(den, "connections", name), text, { mode: 0o600 });
}

describe("connections kept by an earlier version", () => {
  it("are still there after an update, with their sign-ins", async () => {
    oldDen();
    const store = createDenStore(denFolder(den));
    store.open(expect.unreachable);
    const records = store.records(expect.unreachable).sort((a, b) => a.id.localeCompare(b.id));
    expect(records).toEqual([JSON.parse(KEY_RECORD), JSON.parse(SIGN_IN_RECORD)]);
    expect([store.marks(), store.used()]).toEqual([JSON.parse(MARKS), JSON.parse(USED)]);
    expect(await store.keyPair(seal)).toEqual({ publicKey: "example-public-key", privateKey: new Uint8Array([1, 2, 3]) });
    expect(await createSignInStore(denFolder(den)).read("cn-b")).toEqual(JSON.parse(SIGN_IN));
  });

  it("run a waiting call once when allowed, and never one that was being sent or had ended", async () => {
    oldDen();
    const sent: ApprovalRequest[] = [];
    let ask = ASK;
    // The hub offers all three again as allowed.
    const others = ["ask-2", "ask-3"].map((id): ToolAsk => ({ ...ASK, id }));
    const reports: [string, unknown][] = [];
    const engine = createToolAsks({
      ledger: createToolAskLedger(denFolder(den)),
      wolf: "test",
      hub: { file: async () => ({ ask }), list: async () => ({ asks: [ask, ...others] }), report: async (id, body) => void reports.push([id, body]) },
      authorize: async (id, { attempt }) => {
        const allowed: ToolAsk = { ...ASK, id, state: "sending", attempt };
        if (id === ask.id) ask = allowed;
        return allowed;
      },
      withConnection: async (_id, _generation, fn) => fn(new AbortController().signal),
      toolHash: async () => "a".repeat(64),
      runFor: () => async (request) => {
        sent.push(request);
        return { status: "done", isError: false, text: "made", truncated: false };
      },
      ready: () => true,
      threads: { said: () => false, tell: async () => {} },
      log: () => {},
    });
    expect(engine.open()).toEqual([
      { id: "ask-1", thread: "t-1" },
      { id: "ask-2", thread: "t-2" },
    ]);
    for (let poll = 0; poll < 2; poll++) {
      await engine.sync();
      await engine.drain();
    }
    expect(sent.map((r) => [r.connectionId, r.tool, r.args])).toEqual([["cn-test0001", "add_item", { a: "x", b: 2 }]]);
    expect(reports.filter(([id]) => id !== "ask-1")).toEqual([["ask-2", expect.objectContaining({ state: "unknown", attempt: SENDING_ATTEMPT })]]);
  });
});
