import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Stat } from "../install/sys.js";
import { REFUSAL } from "../refusal.js";
import { canonicalJson } from "../statement.js";
import { askOn, confirm, type Deps, isTerminal } from "./commands.js";

const statement = canonicalJson({
  format: 1,
  hostId: "host-1",
  helperId: "helper-1",
  user: "alpha",
  wolves: ["w-1"],
  version: 1,
  changeId: "ch-1",
  deviceId: "dv-1",
  issuedAt: 1_900_000_000_000,
  expiresAt: 1_900_000_600_000,
  change: { kind: "blocks", blocks: [] },
});
const listing = {
  ok: true,
  stateHash: "state-1",
  blocks: [{ service: "mail" }],
  users: [] as string[],
  changes: [{ changeId: "ch-1", statement, sha256: "s", released: [] }],
};
const UNKNOWN = "It is not known whether this took effect. Run list to see.";

let dir: string;
let server: net.Server;
let asked: { op: string }[];
let said: string[];
let act: (c: net.Socket) => void;
let list: (c: net.Socket) => void;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "wfh-confirm-"));
  asked = [];
  said = [];
  act = (c) => c.end('{"ok":true}\n');
  list = (c) => c.end(`${JSON.stringify(listing)}\n`);
  server = net.createServer((c) =>
    c.on("data", (data) => {
      const message = JSON.parse(String(data)) as { op: string };
      asked.push(message);
      (message.op === "list" ? list : act)(c);
    }),
  );
  await new Promise<void>((resolve) => server.listen(join(dir, "s"), resolve));
});
afterEach(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function deps(patch: Partial<Deps> = {}, stats: Record<string, Partial<Stat>> = {}, typed: (code: string) => string | undefined = (code) => code): Deps {
  const socket = join(dir, "s");
  const stat = (path: string): Stat => ({
    kind: path === socket ? "other" : "dir",
    uid: 0,
    gid: 0,
    mode: path === socket ? 0o600 : 0o755,
    ...stats[path === socket ? "socket" : path],
  });
  return {
    sys: { uid: 0, stat, run },
    script: "/usr/local/lib/x/confirm.mjs",
    node: "/usr/local/lib/x/node",
    socket,
    terminal: true,
    columns: 1000,
    say: (line) => void said.push(line),
    ask: async (question) => typed(/type (\S+) and/.exec(question)?.[1] ?? "yes"),
    now: () => 0,
    randomInt: () => 0,
    connect: (path) => net.connect(path),
    connectMs: 1000,
    replyMs: 200,
    ...patch,
  };
}
const root: Stat = { kind: "dir", uid: 0, gid: 0, mode: 0o755 };
const run = () => ({ status: 1, stdout: "" });
const approve = ["approve", "ch-1"];
const sent = () => asked.map((m) => m.op);

describe("confirming", () => {
  it("warns, by asking the system itself, about every served user and not only the change's", async () => {
    list = (c) => c.end(`${JSON.stringify({ ...listing, users: ["alpha", "beta"] })}\n`);
    const databases: Record<string, string> = {
      passwd: "alpha:x:1001:1001::/home/alpha:/bin/sh\nbeta:x:1002:1002::/home/beta:/bin/sh\n",
      group: "sudo:x:27:beta\n",
    };
    const run = (command: string, args: string[]) => {
      if (command === "id") return { status: 0, stdout: "1001\n" };
      if (args[1] && args[1] !== "sudo") return { status: 2, stdout: "" };
      return { status: 0, stdout: databases[args[0]!]! };
    };
    const sys = { ...deps().sys, run };
    expect(await confirm(approve, deps({ sys }))).toBe(0);
    expect(said.filter((line) => line.startsWith("WARNING"))).toEqual(['WARNING: "beta" has or can get administrator rights: it is in the group "sudo".']);
  });

  it("approves with the hash of the text it showed and the listed state", async () => {
    expect(await confirm(approve, deps())).toBe(0);
    const sha256 = createHash("sha256").update(statement).digest("hex");
    expect(asked[1]).toEqual({ op: "approve", changeId: "ch-1", sha256, stateHash: "state-1" });
    expect(said.at(-1)).toBe("Confirmed.");
  });

  it.each<[string, Partial<Deps>, ((code: string) => string | undefined) | undefined, string]>([
    ["piped input", { terminal: false }, undefined, "This needs a real terminal. Nothing was changed."],
    ["a wrong code", {}, () => "BBBBBB", "Cancelled. Nothing was changed."],
    ["an input that ends", {}, () => undefined, "Cancelled. Nothing was changed."],
  ])("sends no approval for %s", async (_name, patch, typed, last) => {
    expect(await confirm(approve, deps(patch, {}, typed))).toBe(1);
    expect(said.at(-1)).toBe(last);
    expect(sent()).not.toContain("approve");
  });

  it("sends no approval once the screen lapsed", async () => {
    let time = 0;
    const late = (code: string) => ((time = 600_000), code);
    expect(await confirm(approve, deps({ now: () => time }, {}, late))).toBe(1);
    expect(said.at(-1)).toBe("This screen lapsed. Nothing was applied. Start again.");
    expect(sent()).toEqual(["list"]);
  });

  it("asks for a code taken from the random source", async () => {
    let next = 0;
    let shown = "";
    const typed = (code: string) => (shown = code);
    expect(await confirm(approve, deps({ randomInt: (max) => (max === 32 ? next++ : 0) }, {}, typed))).toBe(0);
    expect(shown).toBe("ABCDEF");
  });

  it("does not show a change in a terminal under 20 columns", async () => {
    expect(await confirm(approve, deps({ columns: 19 }))).toBe(1);
    expect(said.join(" ")).toContain("too narrow");
    expect(asked).toEqual([]);
  });

  it("waits ten minutes for the code", async () => {
    let waits = 0;
    await confirm(approve, deps({ ask: async (_question, ms) => void (waits = ms) }));
    expect(waits).toBe(600_000);
  });

  it("says the helper could not be reached when its socket is missing", async () => {
    const socket = join(dir, "missing");
    expect(await confirm(approve, deps({ socket, sys: { uid: 0, run, stat: (path) => (path === socket ? undefined : root) } }))).toBe(1);
    expect(said).toEqual(["The helper could not be reached. Nothing was changed."]);
  });

  it("says only that the list could not be read when the helper failed at it", async () => {
    list = (c) => c.end(`${JSON.stringify({ ok: false, error: REFUSAL.internal })}\n`);
    expect(await confirm(["list"], deps())).toBe(1);
    expect(said).toEqual(["The list could not be read."]);
  });

  it.each<[string, string]>([
    [REFUSAL.internal, UNKNOWN],
    [REFUSAL.stateChanged, "Something changed while this was on screen. Nothing was applied. Start again."],
    [REFUSAL.settingsChanged, "The helper's settings changed or cannot be read. Restart the helper. Nothing was applied."],
    [REFUSAL.noSpare, "The helper has no room to save safely; the disk may be full. Nothing was applied."],
    [REFUSAL.expired, "This change has expired. Nothing was applied. Send it again from the console."],
    ["odd\u001b[2J", 'The helper refused: "odd\\u{1b}[2J". Nothing was applied.'],
  ])("words the refusal %j", async (error, last) => {
    act = (c) => c.end(`${JSON.stringify({ ok: false, error })}\n`);
    expect(await confirm(approve, deps())).toBe(1);
    expect(said.at(-1)).toBe(last);
  });

  it.each<[string, (c: net.Socket) => void]>([
    ["the connection drops", (c) => c.destroy()],
    ["the reply is cut off", (c) => c.end('{"ok":tr')],
    ["no reply comes", () => {}],
  ])("does not claim nothing changed when %s after sending", async (_name, broken) => {
    act = broken;
    expect(await confirm(approve, deps())).toBe(1);
    expect(said.at(-1)).toBe(UNKNOWN);
  });

  it("shows its lines no wider than the terminal", async () => {
    await confirm(approve, deps({ columns: 40 }));
    expect(Math.max(...said.map((line) => line.length))).toBeLessThanOrEqual(40);
  });

  it("says a statement it cannot read cannot be confirmed, and how to reject it", async () => {
    const odd = { ...listing, changes: [{ changeId: "ch-1", statement: '{"changeId":"ch-1","later":true}', sha256: "s" }] };
    list = (c) => c.end(`${JSON.stringify(odd)}\n`);
    expect(await confirm(approve, deps())).toBe(1);
    expect(said).toEqual(["This change cannot be read, so it cannot be confirmed. Reject it with: reject ch-1"]);
    expect(sent()).toEqual(["list"]);
  });

  it("reads a list of several MiB that arrives in pieces", async () => {
    const text = `${JSON.stringify({ ...listing, padding: "x".repeat(4 * 1024 * 1024) })}\n`;
    list = (c) => {
      for (let at = 0; at < text.length; at += 100_000) c.write(text.slice(at, at + 100_000));
    };
    expect(await confirm(["list"], deps({ terminal: false, replyMs: 5000 }))).toBe(0);
    expect(said).toEqual(['ch-1  user "alpha"  all users  blocks  expires 2030-03-17T17:56:40.000Z']);
  });
});

describe("rejecting and disconnecting", () => {
  it.each([
    ["reject", "ch-1"],
    ["disconnect", "alpha", "posthog"],
  ])("sends %s only after a plain yes", async (...argv) => {
    expect(
      await confirm(
        argv,
        deps({}, {}, () => "y"),
      ),
    ).toBe(1);
    expect(sent()).not.toContain(argv[0]);
    expect(await confirm(argv, deps())).toBe(0);
    expect(sent()).toContain(argv[0]);
  });

  it("says that rejecting gives no access, and that the change is rejected", async () => {
    expect(await confirm(["reject", "ch-1"], deps())).toBe(0);
    expect(said).toContain("This rejects the waiting change. It gives no access.");
    expect(said.at(-1)).toBe("Rejected.");
  });

  it("does not say a disconnect may not have happened when nothing was connected", async () => {
    act = (c) => c.end(`${JSON.stringify({ ok: false, error: REFUSAL.notConnected })}\n`);
    expect(await confirm(["disconnect", "alpha", "posthog"], deps())).toBe(1);
    expect(said.at(-1)).toBe("That service is not connected. Nothing was changed.");
  });

  it("says a failed disconnect may not have happened", async () => {
    act = (c) => c.destroy();
    expect(await confirm(["disconnect", "alpha", "posthog"], deps())).toBe(1);
    expect(said.slice(-2)).toEqual([UNKNOWN, "It may not have happened. Revoke the key at the service."]);
  });
});

describe("a key the wolf could read", () => {
  const keyStatement = canonicalJson({
    ...(JSON.parse(statement) as object),
    change: {
      kind: "key",
      service: "posthog",
      serviceKind: "posthog",
      sealedSha256: "0".repeat(64),
      address: "https://a.example/mcp",
      header: "Authorization",
    },
  });
  const listKey = (marked: boolean) => {
    const change = { changeId: "ch-1", statement: keyStatement, sha256: "s", marked };
    list = (c) => c.end(`${JSON.stringify({ ...listing, changes: [change] })}\n`);
  };
  const answering = (answer: string) => (code: string) => (code === "yes" ? answer : code);
  const QUESTION = 'Was this key ever in the files of the wolf of user "alpha"?';

  it.each<[string, boolean]>([
    ["yes", true],
    ["unknown", true],
    ["no", false],
  ])("asks before approving a key that is not marked, and sends %s as %s", async (answer, inWolfFiles) => {
    listKey(false);
    let question = "";
    const ask = async (text: string) => (text.startsWith(QUESTION) ? ((question = text), answer) : /type (\S+) and/.exec(text)![1]);
    expect(await confirm(approve, deps({ ask }))).toBe(0);
    expect(question).toContain("Type yes, no or unknown (unknown counts as yes)");
    expect(question).toContain("This screen lapses in 10 minutes.");
    expect(asked[1]).toMatchObject({ op: "approve", inWolfFiles });
  });

  it("approves nothing without a clear answer", async () => {
    listKey(false);
    expect(await confirm(approve, deps({}, {}, answering("")))).toBe(1);
    expect(said.at(-1)).toBe("Cancelled. Nothing was changed.");
    expect(sent()).toEqual(["list"]);
  });

  it("asks nothing about a key that is marked already", async () => {
    listKey(true);
    expect(await confirm(approve, deps({}, {}, answering("")))).toBe(0);
    expect(asked[1]).not.toHaveProperty("inWolfFiles");
  });

  it("says after the confirmation that the connection is marked", async () => {
    listKey(true);
    act = (c) => c.end('{"ok":true,"marked":true}\n');
    expect(await confirm(approve, deps())).toBe(0);
    expect(said.slice(-2).join(" ")).toContain("Confirmed.");
    expect(said.at(-1)).toBe('It reads "Not protected (this key was readable by the wolf)".');
  });

  const alsoUsedBy = [
    { user: "beta", service: "posthog" },
    { user: "beta", service: "mail", changeId: "ch-2", moved: true },
  ];
  const connection = { user: "alpha", service: "posthog", address: "https://\u0430.example/mcp", alsoUsedBy };
  const listMarked = () => (list = (c) => c.end(`${JSON.stringify({ ...listing, changes: [], marked: [connection] })}\n`));
  const replaced = ["replaced", "alpha", "posthog"];
  const shown = ['Address: "https://\\u{430}.example/mcp"', 'Connects to: "https://xn--80a.example/mcp"'];

  it("lists the marked connections, and the waiting changes that will be marked", async () => {
    listMarked();
    expect(await confirm(["list"], deps({ columns: 200 }))).toBe(0);
    expect(said).toEqual([
      "No changes are waiting.",
      'user "alpha"  service "posthog"  Not protected (this key was readable by the wolf)',
      ...shown.map((line) => `  ${line}`),
    ]);
    listKey(true);
    said = [];
    await confirm(["list"], deps({ columns: 200 }));
    expect(said.at(-1)).toBe("  Not protected (this key was readable by the wolf)");
  });

  it("asks nothing when the service to take the mark off is not listed as marked", async () => {
    listMarked();
    expect(await confirm(["replaced", "alpha", "mail"], deps({ columns: 200 }))).toBe(1);
    expect(said).toEqual(["That service is not connected, or its key is not marked. Nothing was changed."]);
    expect(sent()).toEqual(["list"]);
  });

  it("takes the mark off only in a terminal and after a typed yes, naming everything that has the key", async () => {
    listMarked();
    expect(await confirm(replaced, deps({ terminal: false }))).toBe(1);
    expect(
      await confirm(
        replaced,
        deps({}, {}, () => "y"),
      ),
    ).toBe(1);
    expect(sent()).not.toContain("replaced");
    said = [];
    expect(await confirm(replaced, deps({ columns: 200 }))).toBe(0);
    expect(asked.at(-1)).toEqual({ op: "replaced", user: "alpha", service: "posthog", stateHash: "state-1" });
    expect(said).toEqual([
      'This removes the mark "Not protected (this key was readable by the wolf)".',
      'User "alpha", service "posthog"',
      ...shown,
      'Also used by: user "beta", service "posthog"',
      'Also used by: user "beta", service "mail", waiting change ch-2 (moved from the wolf: marked again when approved)',
      "The declaration is about the key: all of these are meant.",
      "WARNING: If this is still the key the wolf had, the wolf may still know it.",
      "Continue only if you made a new key at the service, entered it in the console, confirmed it here and revoked the old one.",
      "This changes no access.",
      "Mark removed.",
    ]);
  });
});

describe("before anything", () => {
  it.each<[string, Partial<Deps>, Record<string, Partial<Stat>>, string]>([
    ["not root", { sys: { uid: 1000, run, stat: () => undefined } }, {}, "Run this as the administrator"],
    ["a socket owned by another", {}, { socket: { uid: 1000 } }, "is not a socket that only root can open"],
    ["a socket others can open", {}, { socket: { mode: 0o660 } }, "is not a socket that only root can open"],
    [
      "a script others can change",
      {},
      { "/usr/local/lib/x/confirm.mjs": { mode: 0o777 } },
      '"/usr/local/lib/x/confirm.mjs" can be changed by someone other than root',
    ],
    ["a Node others can change", {}, { "/usr/local/lib/x/node": { mode: 0o775 } }, "installation is not safe"],
    ["a parent folder others can write", {}, { "/usr/local": { mode: 0o757 } }, '"/usr/local" can be changed by someone other than root'],
  ])("asks the helper nothing when %s", async (_name, patch, stats, message) => {
    expect(await confirm(["list"], deps(patch, stats))).toBe(1);
    expect(said.join()).toContain(message);
    expect(asked).toEqual([]);
  });

  it("names a missing part of the installation, escaped", async () => {
    const missing = "/usr/lo\u001bcal/node";
    const found = deps({ node: missing });
    const sys = { uid: 0, run, stat: (path: string) => (path === missing ? undefined : found.sys.stat(path)) };
    expect(await confirm(["list"], { ...found, sys })).toBe(1);
    expect(said).toEqual([`The helper's installation is not safe: "/usr/lo\\u{1b}cal/node" is missing. Nothing was changed.`]);
  });

  it("prints the usage for anything else", async () => {
    for (const argv of [[], ["approve"], ["approve", "latest", "all"], ["toString"]]) expect(await confirm(argv, deps())).toBe(1);
    expect(said.every((line) => line.startsWith("usage: /usr/local/lib/wolfpack-helper/confirm list | "))).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("the terminal", () => {
  const tty = () => Object.assign(new PassThrough(), { isTTY: true });
  const asking = (ms: number, type: (input: PassThrough) => void) => {
    const input = tty();
    const line = askOn(input, tty().resume(), "?", ms);
    type(input);
    return line;
  };

  it("counts only when input and output both are one", () => {
    expect([isTerminal({ isTTY: true }, { isTTY: true }), isTerminal({}, { isTTY: true }), isTerminal({ isTTY: true }, {})]).toEqual([true, false, false]);
  });

  it.each<[string, (input: PassThrough) => void, string | undefined]>([
    ["the typed line", (input) => input.write("yes\r"), "yes"],
    ["nothing on Ctrl-C", (input) => input.write("\u0003"), undefined],
    ["nothing when the input ends", (input) => input.end(), undefined],
  ])("gives %s", async (_name, type, line) => {
    expect(await asking(60_000, type)).toBe(line);
  });

  it("gives up once the time is over", async () => {
    expect(await asking(5, () => {})).toBeUndefined();
  });
});
