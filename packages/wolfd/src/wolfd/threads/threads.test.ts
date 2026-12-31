/** Feature threads over /v1: a registry of threads in one wolfd, concurrent turns, per-thread busy, persistence. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, type FauxResponseStep } from "../testing/scripted-model.js";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";
import { answerPaged } from "../testing/test-ask-call.js";
import { readFocus } from "@wolfpack/memory";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

/** A model reply that waits for `gate` (the turn stays running until it opens). */
function gated(text: string): { step: FauxResponseStep; open: () => void } {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return { step: async () => (await gate, fauxAssistantMessage(text)), open };
}
const drain = async (w: TestWolf, id: string) => {
  for await (const _ of w.client.watchTurn(id));
};

describe("feature threads on a real wolf", () => {
  it("home and a feature thread run turns at the same time; busy is per thread", async () => {
    const home = gated("HOME_REPLY");
    tw = await startTestWolf({ script: [home.step, fauxAssistantMessage("FEATURE_REPLY")] });
    const feature = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    expect(feature).toMatchObject({ kind: "feature", boundWorkItem: "work-wolfpack-feat0001" });

    await tw.client.submit(tw.home, "slow one", { whenBusy: "reject" });
    await vi.waitFor(() => expect(tw!.scripted.faux.state.callCount).toBe(1)); // home's model call is in flight
    expect((await tw.client.getThread(tw.home)).busy).toBe(true);
    expect((await tw.client.getThread(feature.id)).busy).toBe(false);

    // the feature thread takes a turn while home is mid-turn
    await tw.client.submit(feature.id, "quick one", { whenBusy: "reject" });
    await drain(tw, feature.id);
    expect((await tw.client.getThread(feature.id)).messages.map((m) => m.text)).toEqual(["quick one", "FEATURE_REPLY"]);
    expect((await tw.client.getThread(tw.home)).busy).toBe(true);

    // busy stays per thread: home refuses a second turn, and the status of the wolf follows its threads
    await expect(tw.client.submit(tw.home, "again", { whenBusy: "reject" })).rejects.toMatchObject({ code: "busy" });
    expect((await tw.client.v1.wolves.list().then((r) => r.items))[0].status).toBe("busy");

    home.open();
    await drain(tw, tw.home);
    const homeMessages = (await tw.client.getThread(tw.home)).messages.map((m) => m.text);
    expect(homeMessages).toEqual(["slow one", "HOME_REPLY"]);
    expect((await tw.client.v1.wolves.list().then((r) => r.items))[0].status).toBe("online");
  });

  it("lists home and the feature threads; the same feature is one thread", async () => {
    tw = await startTestWolf({ script: [] });
    const a = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    const again = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    const b = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0002" });
    expect(again.id).toBe(a.id);
    const threads = await tw.client.listThreads("testwolf");
    expect(threads.map((t) => [t.kind, t.id])).toEqual([
      ["home", tw.home],
      ["feature", a.id],
      ["feature", b.id],
    ]);
  });

  it("the thread list and show carry one id per thread and never the engine conversation id", async () => {
    tw = await startTestWolf({ script: [] });
    const feat = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    const bodies = [
      await (await fetch(`${tw.url}/v1/threads?wolf=testwolf`)).json(),
      await (await fetch(`${tw.url}/v1/threads/${encodeURIComponent(tw.home)}`)).json(),
      await (await fetch(`${tw.url}/v1/threads/${encodeURIComponent(feat.id)}`)).json(),
    ];
    const leaks: string[] = [];
    const walk = (v: unknown, path: string): void => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (v && typeof v === "object")
        for (const [k, x] of Object.entries(v)) {
          if (/conversation/i.test(k)) leaks.push(`${path}.${k}`);
          walk(x, `${path}.${k}`);
        }
      else if (typeof v === "string" && /^(conv-)?\d+$/.test(v)) leaks.push(`${path}=${v}`);
    };
    bodies.forEach((b, i) => walk(b, `body${i}`));
    expect(leaks).toEqual([]);
    expect(bodies[0].items.map((t: { id: string }) => t.id)).toEqual([tw.home, feat.id]);
    expect(feat.id).toBe("testwolf/feature-work-wolfpack-feat0001");
  });

  it("a feature thread's cards are listed with their own thread id; answering one leaves home alone", async () => {
    const { fauxToolCall } = await import("../testing/scripted-model.js");
    const { askCall } = await import("../testing/test-ask-call.js");
    tw = await startTestWolf({
      script: [fauxAssistantMessage([askCall({ question: "Which branch?" })], { stopReason: "toolUse" }), fauxAssistantMessage("done")],
    });
    const feature = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    await tw.client.submit(feature.id, "go", { whenBusy: "reject" });
    await drain(tw, feature.id);
    const cards = await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards);
    expect(cards).toHaveLength(1);
    expect(cards[0].threadId).toBe(feature.id);
    expect((await tw.client.getThread(feature.id)).pendingCards).toHaveLength(1);
    expect((await tw.client.listThreads("testwolf")).map((t) => t.status)).toEqual(["idle", "needs-you"]);
    await answerPaged(tw.client, feature.id, cards[0].callId, { answer: { value: "main" } });
    await drain(tw, feature.id);
    expect(await tw.client.v1.wolves.listCards({ path: { name: "testwolf" } }).then((r) => r.cards)).toEqual([]);
  });
});

describe("a graduated feature's thread is read-only history", () => {
  it("graduation (the unbind marker) closes it: reads work, submit and answer answer thread_closed, home is untouched", async () => {
    tw = await startTestWolf({ script: [fauxAssistantMessage("HOME_OK")] });
    const den = tw.wolf.config.den;
    const feature = await tw.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-grad0001" });
    expect(feature.closed).toBeUndefined();
    const { createFocusStore, readFocus } = await import("@wolfpack/memory");
    expect(readFocus(den, feature.id)?.itemId).toBe("work-wolfpack-grad0001");
    createFocusStore(den).complete({ workIds: ["work-wolfpack-grad0001"], viaFeature: true, title: "Grad", id: "work-wolfpack-grad0001" });
    expect(readFocus(den, feature.id)).toBeNull();

    const err = await tw.client.submit(feature.id, "more", { whenBusy: "reject" }).catch((e) => e);
    expect(err).toMatchObject({
      code: "thread_closed",
      message: "This feature has graduated; its thread is read-only history. Start a new feature or use home.",
    });
    const detail = await tw.client.getThread(feature.id);
    expect(detail).toMatchObject({ closed: true });
    expect((await tw.client.listThreads("testwolf")).find((t) => t.id === feature.id)?.closed).toBe(true);
    await expect(answerPaged(tw.client, feature.id, "call-1", { answer: { value: "x" } })).rejects.toMatchObject({ code: "thread_closed" });
    await tw.client.submit(tw.home, "hi", { whenBusy: "reject" }); // home still takes turns
  });
});

describe("listThreads and settled subagents", () => {
  /** The home thread spawns one child that finishes at once; the child's own turns answer plainly. */
  async function wolfWithDoneChild(): Promise<TestWolf> {
    const { fauxToolCall } = await import("../testing/scripted-model.js");
    const step: FauxResponseStep = async (ctx) => {
      const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
      const last = ctx.messages[ctx.messages.length - 1];
      if (last.role === "toolResult") return fauxAssistantMessage("ok");
      if (system.includes("You are the sub-agent")) return fauxAssistantMessage("child done");
      const text =
        typeof last.content === "string"
          ? last.content
          : (last.content as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
      if (!text.startsWith("spawn it")) return fauxAssistantMessage("noted");
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "do it", name: "kid" }), { stopReason: "toolUse" });
    };
    const slots = mkdtempSync(join(tmpdir(), "threads-slots-"));
    const w = await startTestWolf({
      script: Array.from({ length: 10 }, () => step),
      env: { WOLFPACK_SUBAGENT_SLOT_POLL_MS: "50", WOLFPACK_SUBAGENT_SLOTS: slots },
    });
    mkdirSync(join(w.root, "agent", "agents"), { recursive: true });
    writeFileSync(
      join(w.root, "agent", "agents", "tester.md"),
      "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent.\n",
    );
    await w.client.submit(w.home, "spawn it", { whenBusy: "reject" });
    await drain(w, w.home);
    await vi.waitFor(async () => expect((await w.client.listChildren!(w.home)).map((c) => c.state)).toEqual(["done"]), { timeout: 8000 });
    return w;
  }

  it("omits done subagent threads by default and lists them with all", async () => {
    tw = await wolfWithDoneChild();
    expect((await tw.client.listThreads("testwolf")).map((t) => t.kind)).toEqual(["home"]);
    expect((await tw.client.listThreads("testwolf", { all: true })).map((t) => [t.kind, t.state])).toEqual([
      ["home", undefined],
      ["subagent", "done"],
    ]);
  }, 20000);

  it("looks up the git workspace for the parent thread only, never for a settled subagent", async () => {
    const { GitInfo } = await import("@wolfpack/workspaces");
    tw = await wolfWithDoneChild();
    const spy = vi.spyOn(GitInfo.prototype, "workspaceOf");
    try {
      const all = await tw.client.listThreads("testwolf", { all: true });
      expect(all).toHaveLength(2);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  }, 20000);
});

describe("feature threads survive a restart", () => {
  it("a new WolfServer on the same den re-attaches the persisted threads", async () => {
    const den = mkdtempSync(join(tmpdir(), "wolfd-threads-"));
    const engines = new Map<string, ScriptedEngine>();
    let n = 0;
    const conversations = {
      create: async () => {
        const e = new ScriptedEngine({ delayMs: 1, id: `f${++n}` });
        engines.set(e.id, e);
        return e;
      },
      get: async (id: string) => engines.get(id),
    };
    const boot = async () => {
      const s = new WolfServer({ name: "w", den, conversation: new ScriptedEngine({ delayMs: 1 }), conversations });
      await s.attach();
      return { s, url: await s.listen() };
    };
    try {
      const first = await boot();
      const post = (url: string) =>
        fetch(`${url}/v1/threads?wolf=w`, { method: "POST", body: JSON.stringify({ kind: "feature", workItemId: "work-wolfpack-feat0001" }) });
      const created = await post(first.url);
      expect(created.status).toBe(201);
      const summary = await created.json();
      expect(summary.lastActiveAt).toBeUndefined();
      const activity = async (url: string): Promise<string | undefined> =>
        (await (await fetch(`${url}/v1/threads?wolf=w`)).json()).items.find((t: { id: string }) => t.id === summary.id).lastActiveAt;
      const sentAt = Date.now();
      await fetch(`${first.url}/v1/threads/${encodeURIComponent(summary.id)}/submit`, {
        method: "POST",
        body: JSON.stringify({ input: "hi", whenBusy: "reject" }),
      });
      await vi.waitFor(async () => expect(Date.parse((await activity(first.url))!)).toBeGreaterThanOrEqual(sentAt));
      await vi.waitFor(async () => expect((await (await fetch(`${first.url}/v1/threads/${encodeURIComponent(summary.id)}`)).json()).busy).toBe(false));
      const finishedAt = Date.parse((await activity(first.url))!);
      await first.s.close();
      expect(JSON.parse(readFileSync(join(den, "wolfd", "threads.json"), "utf8")).threads).toHaveLength(1);

      const second = await boot();
      const list = await (await fetch(`${second.url}/v1/threads?wolf=w`)).json();
      expect(list.items.map((t: { id: string }) => t.id)).toEqual(["w/home", summary.id]);
      const kept = Date.parse((await activity(second.url))!);
      expect(kept).toBeGreaterThanOrEqual(sentAt);
      expect(kept).toBeLessThanOrEqual(finishedAt);
      expect((await post(second.url)).status).toBe(200); // idempotent across the restart
      await second.s.close();
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });
});

describe("feature thread robustness", () => {
  const withDen = async (fn: (den: string) => Promise<void>) => {
    const den = mkdtempSync(join(tmpdir(), "wolfd-robust-"));
    try {
      await fn(den);
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  };
  const factory = (den: string, opts: { get?: (id: string) => Promise<ScriptedEngine | undefined>; failAttach?: boolean } = {}) => {
    const engines = new Map<string, ScriptedEngine>();
    let n = 0;
    const errors: string[] = [];
    const conversations = {
      create: async () => {
        const e = new ScriptedEngine({ delayMs: 1, id: `${100 + ++n}` });
        if (opts.failAttach)
          e.watch = async () => {
            throw new Error("watch failed");
          };
        engines.set(e.id, e);
        return e;
      },
      get: opts.get ?? (async (id: string) => engines.get(id)),
    };
    const server = () =>
      new WolfServer({ name: "w", den, conversation: new ScriptedEngine({ delayMs: 1 }), conversations, onError: (e) => errors.push(String(e)) });
    return { server, errors, engines };
  };
  const post = (url: string, workItemId: string) =>
    fetch(`${url}/v1/threads?wolf=w`, { method: "POST", body: JSON.stringify({ kind: "feature", workItemId }) });

  it("a corrupt registry is moved aside and reported; earlier threads are not lost to the next save", async () => {
    await withDen(async (den) => {
      const f = factory(den);
      mkdirSync(join(den, "wolfd"), { recursive: true });
      writeFileSync(join(den, "wolfd", "threads.json"), "{ not json");
      const s = f.server();
      await s.attach();
      const url = await s.listen();
      try {
        expect(f.errors.join("\n")).toMatch(/moved to .*threads\.json\.corrupt-/);
        const aside = readdirSync(join(den, "wolfd")).filter((n) => n.includes(".corrupt-"));
        expect(aside).toHaveLength(1);
        expect(readFileSync(join(den, "wolfd", aside[0]), "utf8")).toBe("{ not json");
        expect((await post(url, "work-wolfpack-feat0001")).status).toBe(201);
        expect(JSON.parse(readFileSync(join(den, "wolfd", "threads.json"), "utf8")).threads).toHaveLength(1);
        expect(readFileSync(join(den, "wolfd", aside[0]), "utf8")).toBe("{ not json"); // untouched
      } finally {
        await s.close();
      }
    });
  });

  it("a persisted thread that fails to attach is skipped; wolfd still starts with the others", async () => {
    await withDen(async (den) => {
      const f = factory(den);
      const first = f.server();
      await first.attach();
      const url1 = await first.listen();
      await post(url1, "work-wolfpack-feat0001");
      await post(url1, "work-wolfpack-feat0002");
      await first.close();

      const bad = [...f.engines.values()][0];
      const f2 = factory(den, {
        get: async (id) => {
          if (id === bad.id) throw new Error("reconcile blew up");
          return f.engines.get(id);
        },
      });
      const s = f2.server();
      await s.attach();
      const url = await s.listen();
      try {
        const list = await (await fetch(`${url}/v1/threads?wolf=w`)).json();
        expect(list.items.map((t: { id: string }) => t.id)).toEqual(["w/home", "w/feature-work-wolfpack-feat0002"]);
        expect(f2.errors.join("\n")).toMatch(/feature-work-wolfpack-feat0001 not attached: reconcile blew up/);
      } finally {
        await s.close();
      }
    });
  });

  it("a create that fails after binding rolls the binding and registry entry back, so a retry works", async () => {
    await withDen(async (den) => {
      const f = factory(den, { failAttach: true });
      const s = f.server();
      await s.attach();
      const url = await s.listen();
      try {
        const res = await post(url, "work-wolfpack-feat0001");
        expect(res.status).toBe(502);
        expect(existsSync(join(den, "wolfd", "threads.json")) ? JSON.parse(readFileSync(join(den, "wolfd", "threads.json"), "utf8")).threads : []).toEqual([]);
        expect(readFocus(den, "w/feature-work-wolfpack-feat0001")).toBeNull();
        expect((await (await fetch(`${url}/v1/threads?wolf=w`)).json()).items).toHaveLength(1); // home only
      } finally {
        await s.close();
      }
    });
  });
});

describe("steer persistence", () => {
  it("settings that do not mention steer keep the stored off setting (registry and home file)", async () => {
    const { saveThread, setThreadSettings, loadThreads, saveHomeSettings, loadHomeSettings } = await import("./threads.js");
    const den = mkdtempSync(join(tmpdir(), "steer-"));
    try {
      saveThread(den, { id: "w/feature-x", conversationId: "7", kind: "feature", workItemId: "work-wolfpack-x", title: "t", steer: false });
      setThreadSettings(den, "w/feature-x", { tier: "fast", autonomy: "auto-ship" } as never);
      expect(loadThreads(den)[0]).toMatchObject({ tier: "fast", autonomy: "auto-ship", steer: false });
      saveHomeSettings(den, { tier: "main", autonomy: "ask", steer: false } as never);
      saveHomeSettings(den, { tier: "smart", autonomy: "ask" } as never);
      expect(loadHomeSettings(den)).toMatchObject({ tier: "smart", steer: false });
      expect(readFileSync(join(den, "wolfd", "home-settings.json"), "utf8")).not.toContain("undefined");
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });
});

describe("autonomy level persistence", () => {
  it("reads the old autoShip boolean as a level (false = ask, true = auto-ship, never hands-off) and a stored level wins", async () => {
    const { settingsOfSaved, loadHomeSettings } = await import("./threads.js");
    expect(settingsOfSaved({ autoShip: false }).autonomy).toBe("ask");
    expect(settingsOfSaved({ autoShip: true }).autonomy).toBe("auto-ship");
    expect(settingsOfSaved({}).autonomy).toBe("ask");
    expect(settingsOfSaved({ autoShip: true, autonomy: "hands-off" }).autonomy).toBe("hands-off");
    const den = mkdtempSync(join(tmpdir(), "autonomy-"));
    try {
      mkdirSync(join(den, "wolfd"), { recursive: true });
      writeFileSync(join(den, "wolfd", "home-settings.json"), JSON.stringify({ tier: "main", autoShip: true }));
      expect(loadHomeSettings(den).autonomy).toBe("auto-ship");
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });

  it("home file and registry keep the derived autoShip boolean beside the level, and old files without a level read as ask or auto-ship", async () => {
    const { saveThread, setThreadSettings, loadThreads, saveHomeSettings, loadHomeSettings } = await import("./threads.js");
    const den = mkdtempSync(join(tmpdir(), "autonomy-compat-"));
    try {
      saveThread(den, { id: "w/feature-x", conversationId: "7", kind: "feature", workItemId: "work-wolfpack-x", title: "t" });
      setThreadSettings(den, "w/feature-x", { tier: "main", autonomy: "hands-off" });
      expect(JSON.parse(readFileSync(join(den, "wolfd", "threads.json"), "utf8")).threads[0]).toMatchObject({ autonomy: "hands-off", autoShip: true });
      saveHomeSettings(den, { tier: "main", autonomy: "ask" });
      expect(JSON.parse(readFileSync(join(den, "wolfd", "home-settings.json"), "utf8"))).toMatchObject({ autonomy: "ask", autoShip: false });
      // an old file: boolean only
      writeFileSync(join(den, "wolfd", "home-settings.json"), JSON.stringify({ tier: "main", autoShip: true }));
      expect(loadHomeSettings(den).autonomy).toBe("auto-ship");
      writeFileSync(join(den, "wolfd", "home-settings.json"), JSON.stringify({ tier: "main", autoShip: false }));
      expect(loadHomeSettings(den).autonomy).toBe("ask");
      expect(loadThreads(den)).toHaveLength(1);
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });

  it("the extension's per-thread file maps level to the task_done ship decision and still reads the old boolean file", async () => {
    const { readThreadAutonomy, readThreadAutoShip, writeThreadAutonomy } = await import("@wolfpack/memory");
    const den = mkdtempSync(join(tmpdir(), "autonomy-file-"));
    try {
      expect(readThreadAutoShip(den, 1)).toBe(false); // missing file: ask
      for (const [level, ships] of [
        ["ask", false],
        ["auto-ship", true],
        ["hands-off", true],
      ] as const) {
        writeThreadAutonomy(den, 1, level);
        expect(readThreadAutonomy(den, 1)).toBe(level);
        expect(readThreadAutoShip(den, 1)).toBe(ships);
      }
      mkdirSync(join(den, "factory", "conversations", "2"), { recursive: true });
      writeFileSync(join(den, "factory", "conversations", "2", "thread-settings.json"), JSON.stringify({ autoShip: true }));
      expect(readThreadAutonomy(den, 2)).toBe("auto-ship");
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });
});

describe("what a busy wolf runs", () => {
  it("names a running sub-agent while the home thread is quiet", async () => {
    const { fauxToolCall } = await import("../testing/scripted-model.js");
    const child = gated("child done");
    const step: FauxResponseStep = async (ctx, ...rest) => {
      const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
      if (system.includes("You are the sub-agent")) return (child.step as (...a: unknown[]) => ReturnType<typeof fauxAssistantMessage>)(ctx, ...rest);
      if (ctx.messages[ctx.messages.length - 1].role === "toolResult") return fauxAssistantMessage("ok");
      return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: "do it", name: "build-check" }), { stopReason: "toolUse" });
    };
    const slots = mkdtempSync(join(tmpdir(), "threads-slots-"));
    tw = await startTestWolf({
      script: Array.from({ length: 10 }, () => step),
      env: { WOLFPACK_SUBAGENT_SLOT_POLL_MS: "50", WOLFPACK_SUBAGENT_SLOTS: slots },
    });
    mkdirSync(join(tw.root, "agent", "agents"), { recursive: true });
    writeFileSync(
      join(tw.root, "agent", "agents", "tester.md"),
      "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent.\n",
    );
    await tw.client.submit(tw.home, "spawn it", { whenBusy: "reject" });
    await drain(tw, tw.home);
    const url = tw.url;
    await vi.waitFor(
      async () =>
        expect(((await (await fetch(`${url}/v1/wolves`, { headers: { "x-wolfpack-running": "1" } })).json()) as { running: unknown }).running).toEqual([
          { title: "build-check", subagent: true },
        ]),
      { timeout: 8000 },
    );
    child.open();
  }, 20000);

  it("sends no title for a busy home thread", async () => {
    const home = gated("done");
    tw = await startTestWolf({ script: [home.step] });
    await tw.client.submit(tw.home, "work", { whenBusy: "reject" });
    const url = tw.url;
    await vi.waitFor(async () =>
      expect(((await (await fetch(`${url}/v1/wolves`, { headers: { "x-wolfpack-running": "1" } })).json()) as { running: unknown }).running).toEqual([{}]),
    );
    home.open();
  });
});
