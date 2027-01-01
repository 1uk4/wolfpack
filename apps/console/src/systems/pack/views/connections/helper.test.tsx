import { button, mountView, text, tick, unmountView } from "../../../../testing/mount-view.tsx";

import { generateMachineKeyPair, helperFingerprint, keyFingerprint, unseal, V1ClientError } from "@wolfpack/client/browser";
import { helperKeySealContext } from "@wolfpack/protocol/helper";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { act } from "react";

const { WolfPage } = await import("../wolves.tsx");

const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
});
beforeEach(() => stored.clear());
afterEach(unmountView);

const helperKeys = generateMachineKeyPair();
const AT = "2026-01-01T00:00:00.000Z";
const KEY = "phx_example_key_123";
const connection = (over: Record<string, unknown> = {}) => ({
  id: "cn-1",
  wolf: "alpha",
  service: "other",
  name: "tools.example.com",
  url: "https://tools.example.com/mcp",
  auth: "key",
  keyHeader: "Authorization",
  state: "connected",
  keyPending: false,
  runsOn: "helper",
  protection: { state: "protected", reasons: [] },
  updatedAt: AT,
  ...over,
});

// Each scenario names its own wolf where a remembered fact must not carry over: the console also keeps them in memory.
async function setup(
  route: string,
  rows: Record<string, unknown>[],
  opts: {
    user?: string;
    wolf?: string;
    noHelper?: boolean;
    tools?: Record<string, unknown>[];
    capturedAt?: string | null;
    pendingBlocks?: Record<string, unknown>;
    fail?: Error;
    detail?: Record<string, unknown>;
    replaced?: Record<string, unknown>;
    keys?: ReturnType<typeof generateMachineKeyPair>;
    enrolled?: Record<string, unknown>;
    saved?: boolean;
  } = {},
) {
  const pair = await (opts.keys ?? helperKeys);
  const wolf = opts.wolf ?? "alpha";
  const sent = {
    create: [] as { body: Record<string, string> }[],
    replace: [] as { body: Record<string, string> }[],
    disconnect: 0,
    lists: 0,
    rules: [] as unknown[],
  };
  const helper = {
    hostId: "host-1",
    user: opts.user ?? "wolves",
    publicKey: pair.publicKey,
    fingerprint: await keyFingerprint(pair.publicKey),
    wolves: [wolf],
    enrolledAt: AT,
    ...opts.enrolled,
  };
  const hub = {
    helper: opts.noHelper ? undefined : (helper as typeof helper | undefined),
    wolfKey: { publicKey: pair.publicKey, fingerprint: helper.fingerprint, registeredAt: AT },
  };
  const api = {
    connections: {
      list: async () => ({
        ...(sent.lists++, opts.pendingBlocks ? { pendingBlocks: opts.pendingBlocks } : {}),
        connections: [...rows],
        wolfKey: hub.wolfKey,
        ...(hub.helper ? { helper: hub.helper } : {}),
      }),
      get: async (a: { path: { id: string } }) => ({
        connection: opts.detail ?? rows.find((c) => c.id === a.path.id),
        tools: opts.tools ?? [],
        total: 0,
        next: null,
        capturedAt: opts.capturedAt === undefined ? AT : opts.capturedAt,
      }),
      setRules: async (a: { body: unknown }) => (sent.rules.push(a.body), { ok: true }),
      replaceKey: async (a: { body: Record<string, string> }) => {
        sent.replace.push(a);
        if (opts.replaced) return { connection: opts.replaced };
        throw opts.fail;
      },
      disconnect: async (a: { path: { id: string } }) => {
        sent.disconnect++;
        return { connection: rows.find((c) => c.id === a.path.id) };
      },
      create: async (a: { body: Record<string, string> }) => {
        sent.create.push(a);
        const { id, movedFrom } = a.body;
        if (opts.saved) rows.splice(0, 1, { ...rows[0], state: "disconnecting" }, connection({ id, movedFrom, state: "waiting", keyPending: true }));
        if (opts.fail) throw opts.fail;
        return { connection: connection({ id: a.body.id }) };
      },
    },
  };
  const m = await mountView(<WolfPage name={wolf} embedded />, { hash: `#/settings?page=wolves&wolf=${wolf}&${route}`, api });
  await act(tick);
  return { ...m, sent, pair, hub, fingerprint: helper.fingerprint };
}

const field = (host: Element) => host.querySelector("#service-key") as HTMLInputElement | null;
const click = async (el: Element | null | undefined) => {
  await act(async () => {
    (el as HTMLElement).click();
    await tick();
  });
};
const matches = (host: Element) => [...host.querySelectorAll("label")].find((l) => l.textContent === "It matches the computer")?.querySelector("input");
const confirmHelper = (host: Element) => click(matches(host));
const KEY_SCREEN = "connections=key&service=posthog";
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick();
  });
};
const connect = async (host: Element) => {
  await act(async () => {
    (button(host, /^(Connect|Move)$/) as HTMLElement).click();
    for (let i = 0; i < 5; i++) await tick();
  });
};

describe("connections held by the locked helper", () => {
  it("seals a new key for the helper with the service kind the hub signs, and keeps its own key code", async () => {
    const f = await setup(KEY_SCREEN, []);
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    const body = f.sent.create[0]!.body;
    assert.equal(body.runsOn, "helper");
    assert.equal(body.service, "posthog");
    assert.equal(body.fingerprint, await keyFingerprint(f.pair.publicKey));
    const context = helperKeySealContext({
      hostId: "host-1",
      user: "wolves",
      changeId: body.changeId!,
      service: body.id!,
      serviceKind: "posthog",
      address: "https://mcp.posthog.com/mcp?mode=tools",
      header: "Authorization",
    });
    assert.equal((await unseal(f.pair.privateKeyPkcs8, body.sealed!, context)).key, KEY);
    const code = createHash("sha256").update(body.sealed!).digest("hex").slice(0, 16).match(/.{4}/g)!.join("-");
    assert.ok([...stored.values()].includes(code));
    assert.equal(
      [...stored.values()].some((v) => v.includes(KEY)),
      false,
    );
  });

  it("seals a new key of a marked connection as moved from the wolf, and of no other", async () => {
    for (const [wolf, over, flag] of [
      ["mk1", { readableByWolf: true }, true],
      ["mk2", {}, undefined],
    ] as const) {
      const f = await setup("connections=cn-1&replace=1", [connection(over)], { wolf, replaced: connection(over) });
      await confirmHelper(f.host);
      await type(field(f.host)!, KEY);
      await connect(f.host);
      const body = f.sent.replace[0]!.body as Record<string, unknown>;
      assert.equal(body.movedFromWolf, flag);
      const context = helperKeySealContext({
        hostId: "host-1",
        user: "wolves",
        changeId: body.changeId as string,
        service: "cn-1",
        serviceKind: "other",
        address: "https://tools.example.com/mcp",
        header: "Authorization",
        movedFromWolf: flag,
      });
      assert.equal((await unseal(f.pair.privateKeyPkcs8, body.sealed as string, context)).key, KEY);
      await unmountView();
    }
  });

  const wolfs = (over: Record<string, unknown> = {}) => connection({ runsOn: undefined, protection: undefined, ...over });
  const MOVE = /^Move to the locked helper$/;
  const moveLink = (host: Element) => [...host.querySelectorAll("a")].find((a) => MOVE.test(a.textContent!));

  it("moves a wolf's key to the helper under a new id, and marks the old one held only once the hub took it", async () => {
    const screen = await setup("connections=cn-1", [wolfs()], { wolf: "mv1" });
    assert.match(moveLink(screen.host)!.getAttribute("href")!, /connections=cn-1&move=1/);
    await unmountView();
    const f = await setup("connections=cn-1&move=1", [wolfs()], { wolf: "mv1" });
    assert.match(
      text(f.host),
      /Make a new key at the service and paste that one here\. mv1 could read the old one\. The service stops working until you confirm the change on the computer\. All tools start Off\. Afterwards, revoke the old key at the service\./,
    );
    await confirmHelper(f.host);
    assert.ok(f.host.querySelector("input[type=radio]") === null);
    assert.ok(f.host.querySelector("#service-key-header") === null);
    await type(field(f.host)!, KEY);
    assert.equal(stored.get("wolfpack:held-by-helper:mv1:cn-1"), undefined);
    await connect(f.host);
    const body = f.sent.create[0]!.body as Record<string, string>;
    assert.notEqual(body.id, "cn-1");
    assert.equal(body.movedFrom, "cn-1");
    assert.equal(body.runsOn, "helper");
    assert.equal(body.url, "https://tools.example.com/mcp");
    assert.equal(body.keyHeader, "Authorization");
    assert.equal("movedFromWolf" in body, false);
    const context = helperKeySealContext({
      hostId: "host-1",
      user: "wolves",
      changeId: body.changeId!,
      service: body.id!,
      serviceKind: "other",
      address: "https://tools.example.com/mcp",
      header: "Authorization",
      movedFromWolf: true,
    });
    assert.equal((await unseal(f.pair.privateKeyPkcs8, body.sealed!, context)).key, KEY);
    assert.equal(stored.get("wolfpack:held-by-helper:mv1:cn-1"), "wolves");
    assert.equal(f.sent.replace.length + f.sent.disconnect, 0);
  });

  it("leaves the old connection unmarked when the hub refuses the move, and gives its reason", async () => {
    const fail = new V1ClientError("conflict", "this connection can't be moved");
    const f = await setup("connections=cn-1&move=1", [wolfs()], { wolf: "mv2", fail });
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    assert.match(text(f.host), /Not saved: this connection can't be moved\./);
    assert.equal(stored.get("wolfpack:held-by-helper:mv2:cn-1"), undefined);
  });

  it("reloads instead of claiming a failure when the answer to a move is unclear", async () => {
    for (const [wolf, fail] of [
      ["mv3", new Error("connection lost")],
      ["mv4", new V1ClientError("conflict", "that change id has been used")],
    ] as const) {
      const f = await setup("connections=cn-1&move=1", [wolfs()], { wolf, fail });
      await confirmHelper(f.host);
      await type(field(f.host)!, KEY);
      const asked = f.sent.lists;
      await connect(f.host);
      assert.ok(f.sent.lists > asked, `${wolf}: the list was not reloaded`);
      assert.match(text(f.host), /No clear answer came back, so it may have been saved\. The list was reloaded: check it before you try again\./);
      assert.doesNotMatch(text(f.host), /Not saved|has been used/);
      await unmountView();
    }
  });

  it("offers no move for Google, a sign-in, a connection held or leaving, or without a helper in force", async () => {
    await setup("connections=list", [connection()], { wolf: "mv5-held" });
    await unmountView();
    for (const [wolf, over, opts] of [
      ["mv5-google", { service: "google", url: "https://gmailmcp.googleapis.com/mcp/v1" }, {}],
      ["mv5-sign", { auth: "oauth", keyHeader: undefined }, {}],
      ["mv5-helper", { runsOn: "helper" }, {}],
      ["mv5-held", {}, {}],
      ["mv5-leaving", { state: "disconnecting" }, {}],
      ["mv5-none", {}, { noHelper: true }],
      ["mv5-pending", {}, { enrolled: { pendingEnrolment: { enrolledAt: AT } } }],
    ] as const) {
      const f = await setup("connections=cn-1", [wolfs(over)], { wolf, ...opts });
      assert.equal(moveLink(f.host), undefined, wolf);
      await unmountView();
    }
  });

  it("says what a running move waits for on both entries, and that removing the new one keeps the old one gone", async () => {
    const rows = [
      wolfs({ id: "cn-old", state: "disconnecting" }),
      connection({ movedFrom: "cn-old", state: "waiting", keyPending: true, readableByWolf: true }),
    ];
    const list = await setup("connections=list", rows, { wolf: "mv6" });
    assert.match(text(list.host), /Being moved to the locked helper/);
    assert.match(text(list.host), /Waiting for the wolf/);
    await unmountView();
    stored.set("wolfpack:held-by-helper:mv6:cn-old", "wolves");
    const old = await setup("connections=cn-old", rows, { wolf: "mv6" });
    assert.match(
      text(old.host),
      /Being moved to the locked helper\. It is off now\. mv6 deletes its key file when it confirms, so mv6 must be running for that\./,
    );
    assert.doesNotMatch(text(old.host), /says the wolf holds this key|Off now\. The key file/);
    await unmountView();
    const f = await setup("connections=cn-1", rows, { wolf: "mv6" });
    assert.match(
      text(f.host),
      /Waiting for mv6 to delete its old keyThe computer gets the new key after that\. If this takes long, check that mv6 is running\./,
    );
    assert.doesNotMatch(text(f.host), /Waiting for the helper to fetch|Waiting for confirmation on the computer/);
    assert.doesNotMatch(text(f.host), /The key is kept by the locked helper|To clear it/);
    await click(button(f.host, /^Disconnect$/));
    assert.match(text(f.host), /The move is cancelled, and the old connection stays disconnected\./);
    assert.doesNotMatch(text(f.host), /helper removes the key|does not come back/);
  });

  const moving = (over: Record<string, unknown>) => [
    wolfs({ id: "cn-old", state: "disconnecting" }),
    connection({ movedFrom: "cn-old", state: "waiting", keyPending: true, readableByWolf: true, ...over }),
  ];

  it("promises no delivery once the key of a running move has expired", async () => {
    const f = await setup("connections=cn-1", moving({ state: "key_failed", keyPending: false, helperRefusal: "expired" }), { wolf: "ex1" });
    assert.match(text(f.host), /not confirmed in time\. Type the key again\./);
    assert.doesNotMatch(text(f.host), /gets the new key|new key goes to|kept by the locked helper/);
    assert.match(text(f.host), /Not applied/);
    assert.doesNotMatch(text(f.host), /Waiting for the wolf/);
  });

  it("says the helper keeps the key only once one is confirmed there", async () => {
    const never = await setup("connections=cn-1", [connection({ state: "waiting", keyPending: true, waiting: true })], { wolf: "kp1" });
    assert.doesNotMatch(text(never.host), /The key is kept by the locked helper/);
    await unmountView();
    const held = await setup("connections=cn-1", [connection()], { wolf: "kp2" });
    assert.match(text(held.host), /The key is kept by the locked helper/);
  });

  it("says on the new entry when the wolf could not delete its old key", async () => {
    const rows = moving({});
    rows[0] = wolfs({ id: "cn-old", state: "disconnecting", failure: { reason: "revoke_failed", message: "from the hub", at: AT } });
    const f = await setup("connections=cn-1", rows, { wolf: "ex2" });
    assert.match(text(f.host), /ex2 could not delete its old keyRevoke it at the service\./);
    assert.doesNotMatch(text(f.host), /Waiting for ex2 to delete/);
  });

  it("keeps the label but hides the steps to clear it while moving, leaving or orphaned", async () => {
    const LABEL = "this key was readable by the wolf";
    const marked = { readableByWolf: true };
    for (const [i, rows] of [
      moving({}),
      [connection({ ...marked, state: "disconnecting" })],
      [connection({ ...marked, ...gone })],
      [connection({ ...marked, protection: { state: "not-protected", reasons: ["helper-record-unreadable"] } })],
      [connection({ ...marked, waiting: true, keyPending: true })],
    ].entries()) {
      const f = await setup("connections=cn-1", rows, { wolf: `hd${i}` });
      assert.ok(text(f.host).includes(LABEL), `${i}: label`);
      assert.doesNotMatch(text(f.host), /To clear it|confirm replaced/, `${i}: steps`);
      await unmountView();
    }
  });

  it("calls a cancelled move cancelled in the list", async () => {
    const f = await setup("connections=list", moving({ state: "disconnecting" }), { wolf: "cx" });
    assert.match(text(f.host), /Move cancelled/);
    assert.doesNotMatch(text(f.host), /Being moved|Key in the locked helper/);
  });

  it("drops a typed key when the screen jumps to a move to the same address", async () => {
    const posthog = { service: "posthog", url: "https://mcp.posthog.com/mcp?mode=tools" };
    const rows = [wolfs({ ...posthog, id: "cn-1" }), wolfs({ ...posthog, id: "cn-2" })];
    const f = await setup(KEY_SCREEN, rows, { wolf: "jp" });
    await confirmHelper(f.host);
    for (const id of ["cn-1", "cn-2"]) {
      await type(field(f.host)!, KEY);
      await act(async () => {
        window.location.hash = `#/settings?page=wolves&wolf=jp&connections=${id}&move=1`;
        window.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("hashchange"));
        for (let i = 0; i < 5; i++) await tick();
      });
      assert.equal(field(f.host)!.value, "", `${id}: the key stayed in the field`);
      assert.ok(button(f.host, /^Move$/));
    }
  });

  it("treats the old connection as held when a lost reply to a move had been saved", async () => {
    const f = await setup("connections=cn-1&move=1", [wolfs()], { wolf: "mv7", saved: true, fail: new Error("connection lost") });
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    assert.match(text(f.host), /Being moved to the locked helper\. It is off now\./);
    assert.equal(stored.get("wolfpack:held-by-helper:mv7:cn-1"), "wolves");
  });

  it("offers no move once the helper has changed", async () => {
    await setup(KEY_SCREEN, [], { wolf: "mv8" }).then((f) => confirmHelper(f.host));
    await unmountView();
    const f = await setup("connections=cn-1", [wolfs()], { wolf: "mv8", user: "other" });
    assert.equal(moveLink(f.host), undefined);
    assert.ok(button(f.host, /^Disconnect$/));
  });

  it("asks for a newly made key when a marked connection's key is replaced", async () => {
    const f = await setup("connections=cn-1&replace=1", [connection({ readableByWolf: true })], { wolf: "mk3" });
    assert.match(text(f.host), /Type a newly made key: mk3 could read the old one\./);
  });

  it("labels every marked connection as readable by the wolf, and says how to clear it", async () => {
    const LABEL = "Not protected (this key was readable by the wolf)";
    const rows = [connection({ readableByWolf: true })];
    const list = await setup("connections=list", rows, { wolf: "lb1" });
    assert.ok(text(list.host).includes(LABEL));
    await unmountView();
    const f = await setup("connections=cn-1", rows, { wolf: "lb1" });
    const shown = text(f.host);
    assert.ok(shown.includes(LABEL));
    assert.match(
      shown,
      /To clear it, the key in use must be newly made and the old one revoked at the service\. If it isn't, make a new key, type it here and confirm it on the computer first\. Then, on the computer, log in as an administrator, become root, and run:\s*\/usr\/local\/lib\/wolfpack-helper\/confirm replaced wolves cn-1/,
    );
    assert.doesNotMatch(shown.replaceAll("Not protected", ""), /\bProtected\b/);
    await unmountView();
    const done = await setup("connections=cn-1&new=1", rows, { wolf: "lb1" });
    assert.match(text(done.host), /is connected/);
    assert.ok(text(done.host).includes(LABEL));
  });

  it("sends nothing for a key a header cannot carry", async () => {
    const f = await setup(KEY_SCREEN, [], { wolf: "short" });
    await confirmHelper(f.host);
    await type(field(f.host)!, "short");
    await connect(f.host);
    assert.equal(f.sent.create.length, 0);
    assert.equal(field(f.host)!.value, "");
    assert.match(text(f.host), /Check the key/);
  });

  it("stops when the helper's Linux user is not the one this browser remembers", async () => {
    const first = await setup(KEY_SCREEN, [], { wolf: "moved" });
    assert.ok(field(first.host) === null, "the field opened before the comparison");
    await confirmHelper(first.host);
    assert.ok(field(first.host));
    await unmountView();
    const f = await setup(KEY_SCREEN, [], { wolf: "moved", user: "other" });
    assert.ok(f.host.querySelector("#service-key") === null);
    assert.match(text(f.host), /The locked helper has changed/);
  });

  it("never says Protected or Shared, whatever the hub claims, and says both promises and what the helper does not cover", async () => {
    const f = await setup("connections=cn-1", [connection()]);
    const shown = text(f.host);
    assert.doesNotMatch(shown.replaceAll("Not protected", ""), /\b(Protected|Shared)\b/);
    assert.match(
      shown,
      /Not protected: the key is kept outside the wolf's account\. Wolfpack hasn't checked whether this computer really keeps the wolf away from it\./,
    );
    assert.match(shown, /No wider access to connections in the helper without confirmation on the computer\./);
    assert.match(shown, /This only protects when the wolf's account has no administrator rights\./);
    assert.match(shown, /shell can use this connection directly/);
    assert.match(shown, /still uses the key to read the tool list while all tools are Off/);
    assert.match(shown, /Ask first relies on your owner login: you approve each call here, not on the computer\./);
    assert.match(shown, /Google connections stay with the wolf\./);
  });

  it("says the key is kept outside the wolf's account only for a working connection", async () => {
    const unreadable = connection({ protection: { state: "not-protected", reasons: ["helper-record-unreadable"] } });
    const gone = connection({ protection: { state: "not-protected", reasons: ["helper-not-set-up"] } });
    const rows = [unreadable, gone, connection({ movedFrom: "cn-0" }), connection({ state: "waiting", keyPending: true })];
    for (const row of rows) {
      const f = await setup("connections=cn-1", [row], { wolf: "d9" });
      assert.match(text(f.host), /Not protected/);
      assert.doesNotMatch(text(f.host), /kept outside the wolf's account/);
      await unmountView();
    }
  });

  it("shows only its own key code, and says when a key cannot be checked here", async () => {
    stored.set("wolfpack:key-code:alpha:cn-1", "aaaa-bbbb-cccc-dddd");
    const mine = await setup("connections=cn-1", [connection({ state: "waiting", waiting: true, keyPending: true, keyCode: "aaaa-bbbb-cccc-dddd" })]);
    assert.match(text(mine.host), /aaaa-bbbb-cccc-dddd/);
    await unmountView();
    const other = await setup("connections=cn-1", [connection({ state: "waiting", waiting: true, keyPending: true, keyCode: "1111-2222-3333-4444" })]);
    assert.match(text(other.host), /can't be checked here/);
    assert.match(text(other.host), /typed the key in this browser just now.*reject the change on the computer and don't confirm it/);
    assert.doesNotMatch(text(other.host), /1111-2222|aaaa-bbbb/);
  });

  it("asks to type an expired key again", async () => {
    const f = await setup("connections=cn-1", [connection({ state: "key_failed", helperRefusal: "expired" })]);
    assert.match(text(f.host), /Type the key again/);
  });

  it("says the computer may still hold a key, with the command to remove it", async () => {
    const f = await setup("connections=cn-1", [connection({ state: "disconnecting", failure: { reason: "revoke_failed", message: "from the hub", at: AT } })]);
    assert.match(text(f.host), /Disconnecting/);
    assert.match(text(f.host), /may still hold the key/);
    assert.match(text(f.host), /\/usr\/local\/lib\/wolfpack-helper\/confirm disconnect wolves cn-1/);
  });

  it("never opens the key field for a wolf once this browser saw the helper hold that key", async () => {
    await setup("connections=list", [connection()], { wolf: "s1a" });
    await unmountView();
    const form = await setup("connections=cn-1&replace=1", [connection({ runsOn: undefined, protection: undefined })], { wolf: "s1a" });
    assert.equal(field(form.host), null);
    assert.match(text(form.host), /no key is sent to s1a/);
    await unmountView();
    const screen = await setup("connections=cn-1", [connection({ runsOn: undefined, protection: undefined })], { wolf: "s1a" });
    assert.doesNotMatch(text(screen.host), /Replace key|Type the key again/);
    assert.ok(button(screen.host, /^Disconnect$/));
  });

  const unmarked = () => connection({ runsOn: undefined, protection: undefined });

  it("remembers the helper from the detail answer when the list leaves it out", async () => {
    await setup("connections=cn-1", [unmarked()], { wolf: "x1", noHelper: true, detail: connection() });
    await unmountView();
    const f = await setup("connections=cn-1&replace=1", [unmarked()], { wolf: "x1", noHelper: true });
    assert.ok(field(f.host) === null, "x1: the wolf's form was built for a key the detail said the helper holds");
    assert.match(text(f.host), /no key is sent to x1/);
  });

  it("remembers the helper from the answer to a sent key", async () => {
    const first = await setup("connections=cn-1&replace=1", [unmarked()], { wolf: "x1b", noHelper: true, replaced: connection() });
    await type(field(first.host)!, KEY);
    await connect(first.host);
    await unmountView();
    const f = await setup("connections=cn-1&replace=1", [unmarked()], { wolf: "x1b", noHelper: true });
    assert.ok(field(f.host) === null, "x1b: the wolf's form was built after the answer named the helper");
  });

  it("never turns into the wolf's form without a word once the helper was offered, ticked or not", async () => {
    for (const [wolf, rows, noHelper] of [
      ["x3a", [], false],
      ["x3b", [connection()], true],
    ] as const) {
      await setup("connections=list", [...rows], { wolf, noHelper });
      await unmountView();
      const f = await setup(KEY_SCREEN, [], { wolf, noHelper: true });
      assert.ok(field(f.host) === null, `${wolf}: the key field opened without a choice`);
      assert.match(text(f.host), /The hub no longer names the locked helper this browser knows\./);
      assert.ok(f.host.querySelector("input[type=radio]:checked") === null);
      await unmountView();
    }
  });

  it("warns and waits for a choice before replacing a wolf's key when a known helper is gone", async () => {
    await setup("connections=list", [], { wolf: "x4" });
    await unmountView();
    const f = await setup("connections=cn-1&replace=1", [unmarked()], { wolf: "x4", noHelper: true });
    assert.ok(field(f.host) === null, "x4: a key field was open without a warning or a choice");
    assert.match(text(f.host), /The hub no longer names the locked helper this browser knows\./);
    await click([...f.host.querySelectorAll("label")].find((l) => l.textContent!.startsWith("With x4"))?.querySelector("input"));
    assert.ok(field(f.host));
  });

  it("offers no sign-in to the wolf for a connection the helper holds, or held", async () => {
    const signIn = { auth: "oauth", keyHeader: undefined, state: "needs_sign_in" };
    for (const [wolf, over] of [
      ["x2a", signIn],
      ["x2b", { ...signIn, runsOn: undefined, protection: undefined }],
    ] as const) {
      if (wolf === "x2b") {
        await setup("connections=list", [connection()], { wolf });
        await unmountView();
      }
      const f = await setup("connections=cn-1", [connection(over)], { wolf });
      assert.ok(button(f.host, /^Sign in/) === undefined, `${wolf}: a sign-in to the wolf was offered`);
      assert.match(text(f.host), /no sign-in is offered/);
      await unmountView();
    }
  });

  it("replaces no key of another address, header, private origin or service under a filled field", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const changes = [
        { url: "https://elsewhere.example.com/mcp" },
        { keyHeader: "X-API-Key" },
        { privateOrigin: "https://tools.example.com" },
        { service: "posthog" },
      ];
      for (const [i, over] of changes.entries()) {
        const rows = [connection({ waiting: true })];
        const f = await setup("connections=cn-1&replace=1", rows, { wolf: `x5-${i}` });
        await confirmHelper(f.host);
        await type(field(f.host)!, KEY);
        rows[0] = connection({ waiting: true, ...over });
        await later();
        assert.equal(field(f.host)!.value, "", `${Object.keys(over)}: the key stayed in the field`);
        assert.match(text(f.host), /Where the key would go has changed, so the field was emptied\. Check, then type the key again\./);
        await unmountView();
      }
    } finally {
      mock.timers.reset();
    }
  });

  it("does not accept a changed helper whose Linux user changed again after the first click", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const first = await setup(KEY_SCREEN, [], { wolf: "x6" });
      await confirmHelper(first.host);
      await unmountView();
      const f = await setup(KEY_SCREEN, [connection({ state: "waiting", keyPending: true })], { wolf: "x6", user: "second" });
      await click(button(f.host, /^Trust the new helper$/));
      f.hub.helper = { ...f.hub.helper!, user: "third" };
      await later();
      const confirm = button(f.host, /^Confirm: trust the new helper$/);
      if (confirm) await click(confirm);
      assert.ok(field(f.host) === null, "x6: a helper that was not on screen at the first click was accepted");
      assert.match(text(f.host), /The locked helper has changed/);
    } finally {
      mock.timers.reset();
    }
  });

  it("keeps the code of the older waiting key when a replacement is refused", async () => {
    stored.set("wolfpack:key-code:x8:cn-1", "aaaa-bbbb-cccc-dddd");
    const waiting = connection({ waiting: true, keyPending: true, keyCode: "aaaa-bbbb-cccc-dddd" });
    const fail = new V1ClientError("conflict", "too many changes wait for the helper");
    const f = await setup("connections=cn-1&replace=1", [waiting], { wolf: "x8", fail });
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    assert.match(text(f.host), /Not saved/);
    assert.equal(stored.get("wolfpack:key-code:x8:cn-1"), "aaaa-bbbb-cccc-dddd");
  });

  it("stops when the helper's public key is not the one this browser remembers", async () => {
    const first = await setup(KEY_SCREEN, [], { wolf: "x9" });
    await confirmHelper(first.host);
    await unmountView();
    const f = await setup(KEY_SCREEN, [], { wolf: "x9", keys: generateMachineKeyPair() });
    assert.ok(field(f.host) === null);
    assert.match(text(f.host), /The locked helper has changed/);
  });

  it("empties a filled key field when the helper's or the wolf's key changes", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const other = await generateMachineKeyPair();
      for (const who of ["helper", "wolf", "host"] as const) {
        const own = who === "wolf" ? { runsOn: undefined, protection: undefined } : {};
        const rows = [connection({ state: "waiting", keyPending: true, ...own })];
        const route = who === "host" ? "connections=cn-1&replace=1" : KEY_SCREEN;
        const f = await setup(route, rows, { wolf: `x9-${who}`, noHelper: who === "wolf" });
        if (who !== "wolf") await confirmHelper(f.host);
        await type(field(f.host)!, KEY);
        if (who === "helper") f.hub.helper = { ...f.hub.helper!, publicKey: other.publicKey };
        else if (who === "host") f.hub.helper = { ...f.hub.helper!, hostId: "host-2" };
        else f.hub.wolfKey = { ...f.hub.wolfKey, publicKey: other.publicKey };
        await later();
        if (who === "host") assert.equal(field(f.host)!.value, "", "host: the key stayed in the field");
        else assert.ok(field(f.host) === null, `${who}: the field stayed open`);
        assert.match(text(f.host), /Where the key would go has changed/);
        await unmountView();
      }
    } finally {
      mock.timers.reset();
    }
  });

  it("takes no later Linux user for a connection first seen without one", async () => {
    for (const rows of [[connection(gone)], [connection()]]) {
      await setup("connections=list", rows, { wolf: "z6" });
      await unmountView();
    }
    const f = await setup("connections=cn-1", [connection(gone)], { wolf: "z6" });
    assert.match(text(f.host), /confirm disconnect <linux user> cn-1/);
  });

  it("sends nothing to the wolf when another tab has learned of a helper since the form was built", async () => {
    const f = await setup(KEY_SCREEN, [], { wolf: "z4", noHelper: true });
    await type(field(f.host)!, KEY);
    stored.set("wolfpack:helper-seen:z4", "1");
    await connect(f.host);
    assert.equal(f.sent.create.length, 0);
    assert.match(text(f.host), /A locked helper is known for this wolf now, so nothing was sent\. Choose where the key is kept\./);
    assert.ok(field(f.host) === null);
  });

  it("names the old Linux user after the new helper was accepted", async () => {
    await setup("connections=list", [connection()], { wolf: "y6" });
    await unmountView();
    const list = await setup(KEY_SCREEN, [], { wolf: "y6" });
    await confirmHelper(list.host);
    await unmountView();
    const changed = await setup(KEY_SCREEN, [], { wolf: "y6", user: "other" });
    await click(button(changed.host, /^Trust the new helper$/));
    await click(button(changed.host, /^Confirm: trust the new helper$/));
    assert.ok(field(changed.host));
    await unmountView();
    const f = await setup("connections=cn-1", [connection(gone)], { wolf: "y6", user: "other" });
    assert.match(text(f.host), /confirm disconnect wolves cn-1/);
  });

  it("says why no key can be sent when the helper is chosen but not named", async () => {
    await setup("connections=list", [], { wolf: "w3" });
    await unmountView();
    const f = await setup(KEY_SCREEN, [], { wolf: "w3", noHelper: true });
    await click([...f.host.querySelectorAll("label")].find((l) => l.textContent!.startsWith("In the locked helper"))?.querySelector("input"));
    assert.match(text(f.host), /The hub does not name the helper now, so no key can be sent to it\. Check the hub and the helper, then try again\./);
    assert.doesNotMatch(text(f.host), /No locked helper is set up/);
  });

  it("stops asking about a disconnect the helper cannot finish", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const f = await setup("connections=list", [connection(stuck)]);
      const asked = f.sent.lists;
      await later();
      assert.equal(f.sent.lists, asked);
    } finally {
      mock.timers.reset();
    }
  });

  it("preselects nothing when the hub drops a helper this browser knows", async () => {
    const first = await setup(KEY_SCREEN, [], { wolf: "s1b" });
    await confirmHelper(first.host);
    await unmountView();
    const f = await setup(KEY_SCREEN, [], { wolf: "s1b", noHelper: true });
    assert.match(text(f.host), /The hub no longer names the locked helper this browser knows\./);
    assert.ok(f.host.querySelector("input[type=radio]:checked") === null);
    assert.equal(field(f.host), null);
    assert.match(text(f.host), /The wolf's account can read the key\./);
    await click([...f.host.querySelectorAll("label")].find((l) => l.textContent!.startsWith("With s1b"))?.querySelector("input"));
    assert.ok(field(f.host));
  });

  it("empties a filled key field when the key would go somewhere else", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const f = await setup(KEY_SCREEN, [connection({ state: "waiting", keyPending: true })], { wolf: "s1c" });
      await confirmHelper(f.host);
      await type(field(f.host)!, KEY);
      f.hub.helper = undefined;
      await act(async () => {
        mock.timers.tick(5000);
        for (let i = 0; i < 5; i++) await tick();
      });
      assert.equal(field(f.host), null);
      assert.match(text(f.host), /Where the key would go has changed/);
    } finally {
      mock.timers.reset();
    }
  });

  it("opens the key field only after the helper is compared, and remembers nothing from looking", async () => {
    const list = await setup("connections=list", [connection()], { wolf: "s2" });
    await unmountView();
    assert.equal([...stored.keys()].filter((k) => k.includes("helper-key")).length, 0, "the list pinned a helper");
    const f = await setup(KEY_SCREEN, [], { wolf: "s2" });
    assert.equal(field(f.host), null);
    assert.match(text(f.host), /Linux user wolves/);
    assert.ok(text(f.host).includes(await helperFingerprint(f.pair.publicKey)));
    assert.match(text(f.host), /This browser can't check this by itself\./);
    const proto = (window as unknown as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement.prototype;
    const before = proto.focus;
    const focused: string[] = [];
    proto.focus = function (this: Element) {
      focused.push(this.id);
    };
    try {
      await confirmHelper(f.host);
    } finally {
      proto.focus = before;
    }
    assert.ok(field(f.host));
    assert.equal(matches(f.host), undefined);
    assert.ok(focused.includes("service-key"), "the focus did not move to the key field");
    assert.match(text(f.host), /Same helper as before \(Linux user wolves\)\./);
  });

  const gone = { protection: { state: "not-protected", reasons: ["helper-not-set-up", "helper-may-still-hold-key"] } };
  const stuck = { state: "disconnecting", failure: { reason: "revoke_failed", message: "from the hub", at: AT } };
  const tool = { name: "read_notes", hints: { readOnly: true }, hash: "sha256:0000000000000000", schemaBytes: 1, mode: "off", status: "off" };
  const later = async () => {
    await act(async () => {
      mock.timers.tick(5000);
      for (let i = 0; i < 5; i++) await tick();
    });
  };

  it("takes a connection the computer may still hold off the list once the owner says it was removed there", async () => {
    const f = await setup("connections=cn-1", [connection(stuck)]);
    assert.doesNotMatch(text(f.host), /until the helper confirms/);
    assert.match(text(f.host), /can't check/);
    await click(button(f.host, /I removed it there: take it off this list/));
    assert.equal(f.sent.disconnect, 0);
    await click(button(f.host, /^Confirm: I removed the key there$/));
    assert.equal(f.sent.disconnect, 1);
  });

  it("shows a connection whose helper is gone as not in use, with no new key and no tool switches", async () => {
    const list = await setup("connections=list", [connection(gone)]);
    assert.match(text(list.host), /Helper not set up/);
    assert.doesNotMatch(text(list.host), /Connected/);
    await unmountView();
    const f = await setup("connections=cn-1", [connection(gone)], { tools: [tool] });
    assert.doesNotMatch(text(f.host), /Replace key|Type the key again/);
    assert.equal(button(f.host, /^Allow$/)!.disabled, true);
    assert.equal(button(f.host, /^Off$/)!.disabled, true);
  });

  it("offers no new key while the hub can't read its record of the helper", async () => {
    const f = await setup("connections=cn-1", [connection({ protection: { state: "not-protected", reasons: ["helper-record-unreadable"] } })]);
    assert.doesNotMatch(text(f.host), /Replace key|Type the key again/);
    assert.match(text(f.host), /so the key and the tool settings can't be changed here/);
    assert.doesNotMatch(text(f.host), /Connected/);
  });

  it("names the Linux user that held a key in the removal command, also after the helper changed", async () => {
    await setup("connections=list", [connection()], { wolf: "n4" });
    await unmountView();
    const f = await setup("connections=cn-1", [connection(gone)], { wolf: "n4", user: "other" });
    assert.match(text(f.host), /confirm disconnect wolves cn-1/);
  });

  it("does not call a connection connected while a change waits or was refused", async () => {
    for (const over of [{ waiting: true }, { helperRefusal: "rejected" }]) {
      const f = await setup("connections=cn-1&new=1", [connection(over)]);
      assert.doesNotMatch(text(f.host), /is connected/);
      await unmountView();
    }
  });

  it("says the tool list comes later for a key not in use, and to check the key for one in use", async () => {
    const waiting = await setup("connections=cn-1", [connection({ state: "waiting", keyPending: true })], { capturedAt: null });
    assert.match(text(waiting.host), /The tool list appears once the key is in use\./);
    assert.match(text(waiting.host), /Waiting for the computer/);
    assert.doesNotMatch(text(waiting.host), /Checking new key|Check the key\./);
    await unmountView();
    const used = await setup("connections=cn-1", [connection()], { capturedAt: null });
    assert.match(text(used.host), /No tool list yet\. Still empty after a while\? Check the key\.\s*Limits/);
  });

  it("asks only for what fits after an expired change", async () => {
    const f = await setup("connections=cn-1", [connection({ state: "key_failed", helperRefusal: "expired" })]);
    assert.match(text(f.host), /not confirmed in time\. Type the key again\./);
    assert.doesNotMatch(text(f.host), /choose the setting/);
  });

  it("marks a tool that waits for the computer and asks again until it is taken", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const tools = [{ ...tool, pending: true }];
      const f = await setup("connections=cn-1", [connection()], { tools });
      assert.match(text(f.host), /Waiting for the computer/);
      tools[0] = { ...tool, pending: false };
      await later();
      assert.doesNotMatch(text(f.host), /Waiting for the computer/);
    } finally {
      mock.timers.reset();
    }
  });

  it("asks again while blocks are on their way, and stops once the helper did not apply them", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const pendingBlocks: Record<string, unknown> = { added: [{ service: "posthog" }], removed: [] };
      const f = await setup("connections=list", [connection()], { pendingBlocks });
      assert.match(text(f.host), /Some blocks are not in force yet/);
      assert.match(text(f.host), /Not blocked yet, so a wolf may still be able to use: posthog/);
      pendingBlocks.failed = true;
      await later();
      assert.match(text(f.host), /did not apply the list/);
      const asked = f.sent.lists;
      await later();
      assert.equal(f.sent.lists, asked);
    } finally {
      mock.timers.reset();
    }
  });

  it("asks to compare the long fingerprint with the computer's command, also over a short pin from before", async () => {
    const pair = await helperKeys;
    stored.set("wolfpack:helper-key:x7", `${await keyFingerprint(pair.publicKey)} wolves`);
    const f = await setup(KEY_SCREEN, [], { wolf: "x7" });
    assert.ok(field(f.host) === null, "x7: a short pin opened the key field");
    assert.ok(matches(f.host));
    assert.ok(text(f.host).includes(await helperFingerprint(pair.publicKey)));
    assert.match(text(f.host), /\/usr\/local\/lib\/wolfpack-helper\/node \/usr\/local\/lib\/wolfpack-helper\/install\.mjs status/);
    assert.match(text(f.host), /The helper's key fingerprint:/);
    assert.ok(f.host.querySelector('[aria-label="Copy command"]'));
  });

  it("says so when the helper's key changes during the first comparison, and pins only what is shown since", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const other = await generateMachineKeyPair();
      const f = await setup(KEY_SCREEN, [connection({ state: "waiting", keyPending: true })], { wolf: "z3" });
      assert.doesNotMatch(text(f.host), /changed while you were comparing/);
      f.hub.helper = { ...f.hub.helper!, publicKey: other.publicKey };
      await later();
      assert.match(text(f.host), /The fingerprint changed while you were comparing\. Compare again\./);
      assert.equal(matches(f.host)!.checked, false);
      assert.ok(field(f.host) === null);
      await confirmHelper(f.host);
      assert.ok(stored.get("wolfpack:helper-key:z3")!.startsWith(`${await helperFingerprint(other.publicKey)} `));
    } finally {
      mock.timers.reset();
    }
  });

  it("does not count a click on the comparison shown before the Linux user was swapped", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const f = await setup(KEY_SCREEN, [connection({ state: "waiting", keyPending: true })], { wolf: "a2" });
      const old = matches(f.host);
      f.hub.helper = { ...f.hub.helper!, user: "second" };
      await later();
      await click(old);
      assert.ok(field(f.host) === null, "a2: the old checkbox pinned the new helper");
    } finally {
      mock.timers.reset();
    }
  });

  it("does not say the fingerprint changed during a comparison that was not on screen", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const other = await generateMachineKeyPair();
      const f = await setup(KEY_SCREEN, [connection({ state: "waiting", keyPending: true })], { wolf: "a3" });
      const choose = (start: string) => click([...f.host.querySelectorAll("label")].find((l) => l.textContent!.startsWith(start))?.querySelector("input"));
      await choose("With a3");
      f.hub.helper = { ...f.hub.helper!, publicKey: other.publicKey };
      await later();
      await choose("In the locked helper");
      assert.ok(matches(f.host));
      assert.doesNotMatch(text(f.host), /changed while you were comparing/);
    } finally {
      mock.timers.reset();
    }
  });

  it("offers no choice of where the key is kept on a hub without a helper", async () => {
    const f = await setup(KEY_SCREEN, [], { wolf: "nohelper", noHelper: true });
    assert.doesNotMatch(text(f.host), /Where the key is kept/);
    assert.ok(field(f.host));
  });

  it("saves Ask first for a tool of the helper, and says when it starts", async () => {
    const f = await setup("connections=cn-1", [connection()], { tools: [tool] });
    assert.match(text(f.host), /Giving a tool more access starts once you confirm it on the computer\. Going from Allow to Ask first needs no confirmation\./);
    await click([...f.host.querySelectorAll("button")].find((x) => x.textContent === "Ask first"));
    assert.match(JSON.stringify(f.sent.rules), /"mode":"ask"/);
  });

  const inRow = (host: Element, row: string, label: string) =>
    [...host.querySelectorAll(`[role="group"][aria-label="${row}"] button`)].find((b) => b.textContent === label);
  const posthog = () => connection({ service: "posthog", url: "https://mcp.posthog.com/mcp?mode=tools" });

  it("saves Ask first for every tool of a grouped row of a held connection", async () => {
    const tools = [
      { ...tool, name: "dashboards-get-all" },
      { ...tool, name: "dashboard-templates-list" },
    ];
    const f = await setup("connections=cn-1", [posthog()], { tools });
    await click(inRow(f.host, "Read dashboards", "Ask first"));
    assert.deepEqual(f.sent.rules, [
      {
        rules: [
          { tool: "dashboards-get-all", mode: "ask", hash: tool.hash },
          { tool: "dashboard-templates-list", mode: "ask", hash: tool.hash },
        ],
      },
    ]);
  });

  it("asks first for a changed tool of a held connection only after its review and confirmation", async () => {
    const f = await setup("connections=cn-1", [connection()], { tools: [{ ...tool, mode: "ask", status: "changed" }] });
    await click(button(f.host, /^Review and ask first$/));
    assert.deepEqual(f.sent.rules, []);
    await click(button(f.host, /^Confirm: ask first for read_notes$/));
    assert.deepEqual(f.sent.rules, [{ rules: [{ tool: "read_notes", mode: "ask", hash: tool.hash }] }]);
  });

  it("gives the hub's own reason when it refuses a new key", async () => {
    const fail = new V1ClientError("conflict", "too many changes wait for the helper");
    const f = await setup("connections=cn-1&replace=1", [connection()], { wolf: "n3", fail });
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    assert.match(text(f.host), /Not saved: too many changes wait for the helper\./);
  });

  it("keeps the key code when the reply to a sent key is lost", async () => {
    const f = await setup(KEY_SCREEN, [], { wolf: "s6", fail: new Error("connection lost") });
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    const { id, sealed } = f.sent.create[0]!.body;
    const code = createHash("sha256").update(sealed!).digest("hex").slice(0, 16).match(/.{4}/g)!.join("-");
    assert.equal(stored.get(`wolfpack:key-code:s6:${id}`), code);
  });

  it("shows no key code to compare before the hub has one", async () => {
    stored.set("wolfpack:key-code:alpha:cn-1", "aaaa-bbbb-cccc-dddd");
    const f = await setup("connections=cn-1", [connection({ state: "waiting", waiting: true, keyPending: true })]);
    assert.match(text(f.host), /Sent, waiting/);
    assert.doesNotMatch(text(f.host), /aaaa-bbbb|Compare this key code/);
  });

  it("says on replacing that a key added without the own-network approval can't get it", async () => {
    const f = await setup("connections=cn-1&replace=1", [connection()], { wolf: "n10" });
    await confirmHelper(f.host);
    assert.match(text(f.host), /On your own network\? Disconnect and add it again\. A new key can't change that\./);
  });

  it("replaces a helper's key with the connection's own private origin, not one taken from the page", async () => {
    const own = "https://tools.example.com:8443";
    const f = await setup("connections=cn-1&replace=1", [connection({ privateOrigin: own })], { wolf: "a5" });
    await confirmHelper(f.host);
    await type(field(f.host)!, KEY);
    await connect(f.host);
    assert.equal(f.sent.replace[0]!.body.privateOrigin, own);
  });

  it("claims neither off nor in force after saving the rules of a helper connection", async () => {
    const f = await setup("connections=cn-1", [connection()], { wolf: "a5b", tools: [{ ...tool, mode: "allow", status: "allowed" }] });
    await click(button(f.host, /^Off$/));
    assert.match(text(f.host), /Sent\. It counts once the helper has taken it/);
    assert.doesNotMatch(text(f.host), /Off\. A call|in force|Allowed\./);
  });

  it("says why the helper could not read the tools, and what to do", async () => {
    for (const [catalogueFailed, said] of [
      ["too_large", /too large for the helper.*offer fewer tools/],
      ["not_reachable", /could not read the tool list: check the key, and that the service runs at this address\./],
      ["busy", /too busy to read the tool list.*wait/],
    ] as const) {
      const f = await setup("connections=cn-1", [connection({ catalogueFailed })], { capturedAt: null });
      assert.match(text(f.host), said);
      assert.doesNotMatch(text(f.host), /No tool list yet/);
      await unmountView();
    }
  });

  it("says whether the key or the tool rules were refused, and that refused rules leave the earlier access", async () => {
    const rules = await setup("connections=cn-1", [connection({ helperRefusal: "rejected", helperRefused: "rules" })]);
    assert.match(text(rules.host), /The tool rules were refused/);
    assert.match(text(rules.host), /An Off or Ask first that the computer has not taken is not in force yet\. Check each tool below\./);
    assert.match(text(rules.host), /To give more access, choose the setting again\./);
    assert.doesNotMatch(text(rules.host), /Type the key again\./);
    await unmountView();
    const key = await setup("connections=cn-1", [connection({ helperRefusal: "rejected", helperRefused: "key" })]);
    assert.match(text(key.host), /The key was refused/);
    assert.match(text(key.host), /Type the key again\./);
    assert.doesNotMatch(text(key.host), /not in force|choose the setting/i);
    assert.match(text(key.host), /The earlier key is still in use\./);
  });

  it("does not say the earlier key is in use when the computer may hold the new one", async () => {
    const expired = await setup("connections=cn-1", [connection({ helperRefusal: "expired", helperRefused: "key" })]);
    assert.match(text(expired.host), /The key was not applied/);
    assert.doesNotMatch(text(expired.host), /earlier key/);
    await unmountView();
    const waiting = await setup("connections=cn-1", [connection({ helperRefusal: "rejected", helperRefused: "key", waiting: true })]);
    assert.match(text(waiting.host), /The key was refused/);
    assert.doesNotMatch(text(waiting.host), /earlier key/);
  });

  it("calls a block the helper has not applied not in force, not blocked", async () => {
    const shut = (name: string) => ({ ...tool, name, status: "blocked" });
    const pendingBlocks = { added: [{ service: "https://tools.example.com", tool: "a_tool" }, { service: "posthog" }], removed: [] };
    const count = (host: Element, part: RegExp) => text(host).match(part)?.length ?? 0;
    const held = await setup("connections=cn-1", [connection()], { tools: [shut("a_tool"), shut("b_tool")], pendingBlocks });
    assert.equal(count(held.host, /Block not in force yet/g), 1);
    assert.equal(count(held.host, /Blocked for the pack/g), 1);
    await unmountView();
    const posthog = await setup("connections=cn-1", [connection({ service: "posthog" })], { tools: [shut("insights-list")], pendingBlocks });
    assert.match(text(posthog.host), /Block not in force yet/);
    assert.match(text(posthog.host), /1 block not in force yet/);
    assert.doesNotMatch(text(posthog.host), /[Bb]locked for the pack/);
    await unmountView();
    const own = await setup("connections=cn-1", [connection({ runsOn: undefined, protection: undefined })], {
      tools: [shut("a_tool")],
      pendingBlocks,
    });
    assert.match(text(own.host), /Blocked for the pack/);
    assert.doesNotMatch(text(own.host), /not in force yet.*a_tool|Block not in force yet/);
  });

  const pressed = (host: Element, row: string) =>
    [...host.querySelectorAll(`[role="group"][aria-label="${row}"] button[aria-pressed="true"]`)].map((b) => b.textContent);
  const allowedButBlocked = (name: string) => ({ ...tool, name, mode: "allow", status: "blocked" });

  it("keeps an allowed tool pressed as Allow while its block is not in force", async () => {
    const pendingBlocks = { added: [{ service: "https://tools.example.com", tool: "a_tool" }], removed: [] };
    const f = await setup("connections=cn-1", [connection()], { tools: [allowedButBlocked("a_tool")], pendingBlocks });
    assert.deepEqual(pressed(f.host, "a_tool"), ["Allow"]);
    assert.match(text(f.host), /Block not in force yet/);
  });

  it("counts an allowed member of a grouped row as allowed while its block is not in force", async () => {
    const tools = [allowedButBlocked("dashboards-get-all"), { ...tool, name: "dashboard-templates-list", mode: "allow", status: "allowed" }];
    const pendingBlocks = { added: [{ service: "posthog", tool: "dashboards-get-all" }], removed: [] };
    const f = await setup("connections=cn-1", [connection({ service: "posthog" })], { tools, pendingBlocks });
    assert.deepEqual(pressed(f.host, "Read dashboards"), ["Allow"]);
    assert.match(text(f.host), /2 of 2 available \(1 block not in force yet\)\./);
    assert.match(text(f.host), /dashboards-get-all: Allowed\. Block not in force yet/);
  });

  it("says since when and for which wolves the helper is set up", async () => {
    const f = await setup("connections=list", [], { wolf: "e1", enrolled: { wolves: ["e1", "e2"], enrolledAt: "2026-05-10T12:00:00.000Z" } });
    assert.match(text(f.host), /Set up .*2026.* for: e1, e2\./);
    assert.doesNotMatch(text(f.host), /has a new key|first contact/);
  });

  it("warns of a new helper key, also where the key is typed", async () => {
    for (const route of ["connections=list", KEY_SCREEN]) {
      const f = await setup(route, [], { wolf: "e3", enrolled: { keyChanged: true } });
      assert.match(text(f.host), /This helper has a new key/);
      assert.match(text(f.host), /before you type a key/);
      await unmountView();
    }
  });

  it("warns of a setup that waits for its first contact, and whether its key is new", async () => {
    const pendingEnrolment = { enrolledAt: "2026-05-11T12:00:00.000Z", keyChanged: true };
    for (const route of ["connections=list", KEY_SCREEN]) {
      const f = await setup(route, [], { wolf: "e4", enrolled: { pendingEnrolment } });
      assert.match(text(f.host), /A new helper setup waits for its first contact/);
      assert.match(text(f.host), /It has a different key\./);
      assert.match(text(f.host), /hubd helper list.*waiting for its first call.*hubd helper revoke <id>/);
      assert.doesNotMatch(text(f.host), /This helper has a new key/);
      await unmountView();
    }
    const own = await setup("connections=list", [], { wolf: "e5", enrolled: { pendingEnrolment: { enrolledAt: AT } } });
    assert.match(text(own.host), /This helper has not contacted the hub yet/);
    assert.doesNotMatch(text(own.host), /different key|new helper setup/);
    assert.match(text(own.host), /hubd helper revoke <id>/);
  });

  it("says how to stop a helper with a new key, without asking to compare what this browser already matched", async () => {
    const route = "connections=key&service=posthog";
    const first = await setup(route, [], { wolf: "rv1", enrolled: { keyChanged: true } });
    assert.match(text(first.host), /Compare its fingerprint with the computer before you type a key\./);
    assert.match(text(first.host), /hubd helper list.*\(host=host-1\) that is not marked “not in force”.*hubd helper revoke <id>/);
    assert.doesNotMatch(text(first.host), /first call/);
    await confirmHelper(first.host);
    assert.doesNotMatch(text(first.host), /Compare its fingerprint/);
    assert.match(text(first.host), /If you did not set it up again, type no key\./);
    await unmountView();
    const list = await setup("connections=list", [], { wolf: "rv1", enrolled: { keyChanged: true } });
    assert.doesNotMatch(text(list.host), /Compare its fingerprint/);
    await unmountView();
    for (const [waits, said] of [
      ["2026-05-11T12:00:00.000Z", /marked “not in force” and not marked “waiting for its first call”, then run/],
      [AT, /marked “not in force”, then run/],
    ] as const) {
      const f = await setup("connections=list", [], { wolf: "rv4", enrolled: { keyChanged: true, pendingEnrolment: { enrolledAt: waits } } });
      assert.match(text(f.host), said);
      await unmountView();
    }
  });

  it("says that a setup no longer waiting is in force after a reload", async () => {
    const f = await setup("connections=list", [], { wolf: "rv2", enrolled: { pendingEnrolment: { enrolledAt: AT } } });
    assert.match(text(f.host), /If the list no longer shows it as waiting, reload this page: it is in force now\./);
  });

  it("still says there is no tool list when an old failure is hidden", async () => {
    const over = { catalogueFailed: "not_reachable", waiting: true, keyPending: true };
    const f = await setup("connections=cn-1", [connection(over)], { wolf: "rv5", capturedAt: null });
    assert.match(text(f.host), /No tool list yet\./);
  });

  it("hides the old tool list failure while a new key waits", async () => {
    const over = { catalogueFailed: "not_reachable", waiting: true, keyPending: true };
    const f = await setup("connections=cn-1", [connection(over)], { wolf: "rv3" });
    assert.doesNotMatch(text(f.host), /could not read the tool list/);
  });

  it("shows no direction-changing character from a name or an address", async () => {
    const rows = [connection({ name: "tools\u202eelpmaxe", url: "https://tools.example.com/a\u202eb" })];
    for (const route of ["connections=list", "connections=cn-1", "connections=cn-1&replace=1"]) {
      const f = await setup(route, rows, { wolf: "s5" });
      assert.doesNotMatch(f.host.innerHTML, /\u202e/, route);
      assert.match(text(f.host), /U\+202E/, route);
      await unmountView();
    }
  });

  const flagged = (reason: string, over: Record<string, unknown> = {}) => connection({ protection: { state: "not-protected", reasons: [reason] }, ...over });

  it("warns instead of Connected when the helper is silent or went back, and keeps a bad state", async () => {
    for (const [reason, said] of [
      ["helper-not-reporting", /Helper not reporting/],
      ["helper-version-went-back", /Helper went back/],
    ] as const) {
      for (const route of ["connections=list", "connections=cn-1&new=1"]) {
        const f = await setup(route, [flagged(reason)]);
        assert.match(text(f.host), said, route);
        assert.doesNotMatch(text(f.host), /Connected|is connected/, route);
        await unmountView();
      }
      const bad = await setup("connections=list", [flagged(reason, { state: "key_failed" })]);
      assert.match(text(bad.host), /Key failed/);
      assert.doesNotMatch(text(bad.host), said);
      await unmountView();
    }
  });

  it("does not promise that a gone or unreadable helper removes the key on disconnect", async () => {
    for (const reason of ["helper-not-set-up", "helper-record-unreadable"]) {
      const f = await setup("connections=cn-1", [flagged(reason)]);
      await click(button(f.host, /^Disconnect$/));
      assert.match(
        text(f.host),
        /The computer may keep the key\. If this connection stays listed, open it again for the command that removes it there\. Revoking the key at the service is the sure way\./,
      );
      assert.doesNotMatch(text(f.host), /helper removes the key/);
      await unmountView();
    }
    const f = await setup("connections=cn-1", [connection()]);
    await click(button(f.host, /^Disconnect$/));
    assert.match(text(f.host), /The helper removes the key when it next asks the hub\./);
  });

  it("does not claim a removal when the computer only has no key", async () => {
    const failure = { reason: "store_failed", message: "from the hub", at: AT };
    const f = await setup("connections=cn-1", [connection({ state: "key_failed", failure })]);
    assert.match(text(f.host), /The computer has no key for this connectionType the key again to use this connection\./);
    assert.doesNotMatch(text(f.host), /was removed/);
  });

  it("says a key is in the helper only for a connected one whose helper is there", async () => {
    for (const [row, said] of [
      [connection(), /Key in the locked helper/],
      [connection({ state: "waiting", keyPending: true }), /For the locked helper/],
      [flagged("helper-not-set-up"), /For the locked helper/],
      [flagged("helper-record-unreadable"), /For the locked helper/],
    ] as const) {
      const f = await setup("connections=list", [row]);
      assert.match(text(f.host), said);
      await unmountView();
    }
  });

  it("offers to show all of a description with hidden lines", async () => {
    const tools = [{ ...tool, description: "Reads.\nAlso sends." }];
    const f = await setup("connections=cn-1", [connection()], { tools });
    assert.ok(button(f.host, /^Show all$/));
  });

  it("promises no delivery of a key to a gone or unreadable helper", async () => {
    for (const reason of ["helper-not-set-up", "helper-record-unreadable"]) {
      const f = await setup("connections=cn-1", [flagged(reason, { state: "waiting" })], { capturedAt: null });
      assert.doesNotMatch(text(f.host), /Waiting for the helper to fetch|tool list appears/, reason);
      await unmountView();
    }
  });

  it("lets a disconnect that a gone helper can't confirm be finished, and keeps the warning", async () => {
    const reasons = ["helper-not-set-up", "helper-may-still-hold-key"];
    const f = await setup("connections=cn-1", [connection({ state: "disconnecting", protection: { state: "not-protected", reasons } })]);
    assert.doesNotMatch(text(f.host), /until the helper confirms|add it anew/);
    assert.match(text(f.host), /The computer may still hold the key.*revoke the key at the service/);
    await click(button(f.host, /I removed it there: take it off this list/));
    await click(button(f.host, /^Confirm: I removed the key there$/));
    assert.equal(f.sent.disconnect, 1);
  });

  it("keeps a refusal while disconnecting, without advice that can't be followed", async () => {
    for (const [code, said] of [
      ["unusable-key", /The helper can't use the key, or its header name\. Revoke the key at the service\./],
      ["computer-changed", /so this change was dropped\. Revoke the key at the service\./],
      ["not-ready", /The helper was not ready\. Revoke the key at the service\./],
    ] as const) {
      const f = await setup("connections=cn-1", [connection({ state: "disconnecting", helperRefusal: code, helperRefused: "key" })]);
      assert.match(text(f.host), said);
      assert.doesNotMatch(text(f.host), /Check the key|Make it again|Try again/);
      await unmountView();
    }
  });

  it("keeps a refusal and the earlier access of a gone helper, without advice that can't be followed", async () => {
    const over = { helperRefusal: "bad-signature", helperRefused: "rules" };
    const f = await setup("connections=cn-1", [flagged("helper-not-set-up", over)]);
    assert.match(text(f.host), /The helper does not accept the hub's signature\./);
    assert.match(text(f.host), /An Off or Ask first that the computer has not taken is not in force yet\./);
    assert.doesNotMatch(text(f.host), /Set the helper up again/);
  });

  it("does not claim the computer has no key when the helper is gone or unreadable", async () => {
    const failure = { reason: "store_failed", message: "from the hub", at: AT };
    for (const reason of ["helper-not-set-up", "helper-record-unreadable"]) {
      const f = await setup("connections=cn-1", [flagged(reason, { state: "key_failed", failure })]);
      assert.doesNotMatch(text(f.host), /The computer has no key/, reason);
      assert.match(text(f.host), /The key is not in use/);
      await unmountView();
    }
  });

  it("offers to show all of a description that only its hidden characters make long", async () => {
    const tools = [{ ...tool, description: `Reads.${"\u200b".repeat(30)}` }];
    const f = await setup("connections=cn-1", [connection()], { tools });
    assert.ok(button(f.host, /^Show all$/));
  });

  it("never asks to type a key again where a gone or unreadable helper leaves no button", async () => {
    const failure = { reason: "store_failed", message: "from the hub", at: AT };
    for (const reason of ["helper-not-set-up", "helper-record-unreadable"]) {
      for (const over of [
        { state: "key_failed", failure },
        { state: "key_failed", failure: { ...failure, reason: "unreachable" } },
        { state: "key_failed", helperRefusal: "expired", helperRefused: "key" },
        { state: "key_failed", helperRefusal: "not-connected", helperRefused: "key" },
        { helperRefusal: "rejected", helperRefused: "rules" },
      ]) {
        const f = await setup("connections=cn-1", [flagged(reason, over)]);
        assert.doesNotMatch(text(f.host), /Type the key again|choose the setting again/, `${reason} ${JSON.stringify(over)}`);
        assert.match(text(f.host), /To use it again, disconnect it and add it anew\./);
        await unmountView();
      }
    }
  });

  it("lets a disconnect be finished when the record becomes unreadable on the way", async () => {
    const f = await setup("connections=cn-1", [flagged("helper-record-unreadable", { state: "disconnecting" })]);
    assert.match(text(f.host), /The computer may still hold the key.*revoke the key at the service/);
    assert.ok(button(f.host, /I removed it there: take it off this list/));
    assert.doesNotMatch(text(f.host), /until the helper confirms/);
  });

  it("shortens a description, and offers to show all from more than 40 characters", async () => {
    const long = await setup("connections=cn-1", [connection()], { tools: [{ ...tool, description: "x".repeat(41) }] });
    assert.ok(button(long.host, /^Show all$/));
    const shortened = long.host.querySelector(".line-clamp-2");
    assert.match(shortened?.textContent ?? "", /^x{41}$/);
    assert.ok(!shortened!.classList.contains("block"), "block switches the shortening off");
    await unmountView();
    const short = await setup("connections=cn-1", [connection()], { tools: [{ ...tool, description: "x".repeat(40) }] });
    assert.equal(button(short.host, /^Show all$/), undefined);
  });

  it("says what happened without advice for a lost helper, and keeps the advice for one that is only leaving", async () => {
    for (const [code, happened, advice] of [
      ["no-spare", "The helper has no room to take this change safely.", "Check the computer's disk."],
      ["unsupported", "The helper on that computer can't do this yet.", "Update it."],
      ["issued-in-future", "The clocks of the hub and the computer differ.", "Check them."],
      ["lifetime-too-long", "The clocks of the hub and the computer differ.", "Check them."],
    ] as const) {
      const over = { helperRefusal: code, helperRefused: "key" };
      for (const state of ["connected", "disconnecting"]) {
        const lost = await setup("connections=cn-1", [flagged("helper-not-set-up", { ...over, state })]);
        assert.ok(text(lost.host).includes(happened), `${code} ${state}`);
        assert.ok(!text(lost.host).includes(advice), `${code} ${state}`);
        await unmountView();
      }
      const leaving = await setup("connections=cn-1", [connection({ ...over, state: "disconnecting" })]);
      assert.ok(text(leaving.host).includes(`${happened} ${advice} Revoke the key at the service.`), code);
      await unmountView();
    }
  });

  it("does not say the earlier key is in use where the helper is lost", async () => {
    const over = { helperRefusal: "unusable-key", helperRefused: "key" };
    for (const reason of ["helper-not-set-up", "helper-record-unreadable"]) {
      const f = await setup("connections=cn-1", [flagged(reason, over)]);
      assert.doesNotMatch(text(f.host), /The earlier key is still in use/, reason);
      assert.match(text(f.host), /The helper can't use the key/);
      await unmountView();
    }
  });

  it("does not promise that a move goes on once the helper is lost", async () => {
    const old = connection({ id: "cn-0", runsOn: "wolf", state: "disconnecting", failure: { reason: "revoke_failed", message: "from the hub", at: AT } });
    const f = await setup("connections=cn-1", [flagged("helper-not-set-up", { movedFrom: "cn-0", state: "waiting", keyPending: true }), old]);
    assert.match(text(f.host), /could not delete its old keyRevoke it at the service\./);
    assert.doesNotMatch(text(f.host), /The move waits/);
  });
});
