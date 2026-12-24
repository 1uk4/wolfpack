import { describe, expect, it } from "vitest";
import type { ModelTable } from "@wolfpack/engine";
import { buildLoopDrafter, draftLoop } from "./loop-draft.js";

const good = {
  title: "Digest",
  prompt: "Summarise the inbox.",
  repeat: "0 8 * * 1-5",
  whenBusy: "wait",
  ifOffline: "retry",
  durationMinutes: 30,
  dropAfterMinutes: 60,
};
const req = { domain: "personal", description: "a weekday digest" };
const scripted = (replies: unknown[]) => {
  const prompts: string[] = [];
  return {
    prompts,
    call: async (o: { system: string; prompt: string; signal: AbortSignal }) => {
      prompts.push(o.prompt);
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
  };
};

describe("draftLoop", () => {
  it("passes a valid draft through, and strips code fences from a raw text reply", async () => {
    expect(await draftLoop(scripted([good]).call, req)).toEqual(good);
    expect(await draftLoop(scripted(["```json\n" + JSON.stringify(good) + "\n```"]).call, req)).toEqual(good);
  });

  it("fills whenBusy=wait and ifOffline=skip when missing, and clamps the cap to 1..1440 minutes", async () => {
    const { whenBusy: _w, ifOffline: _i, ...rest } = good;
    expect(await draftLoop(scripted([{ ...rest, durationMinutes: 99999 }]).call, req)).toMatchObject({
      whenBusy: "wait",
      ifOffline: "skip",
      durationMinutes: 1440,
    });
  });

  it("retries once with the error text on a 6-field cron, then throws 'draft failed'", async () => {
    const s = scripted([{ ...good, repeat: "0 0 8 * * *" }, { ...good, repeat: "0 0 8 * * *" }, good]);
    await expect(draftLoop(s.call, req)).rejects.toThrow(/draft failed/);
    expect(s.prompts).toHaveLength(2);
    expect(s.prompts[1]).toContain("5-field");
  });

  it("retries when the cron has 5 fields but cannot run (99 99 * * *), and tells the model the time zone", async () => {
    const s = scripted([{ ...good, repeat: "99 99 * * *" }, good]);
    expect(await draftLoop(s.call, { ...req, timezone: "America/Los_Angeles" })).toEqual(good);
    expect(s.prompts).toHaveLength(2);
    expect(s.prompts[1]).toContain("not a valid cron");
    expect(s.prompts[0]).toContain("America/Los_Angeles");
  });

  it("caps dropAfterMinutes at a week", async () => {
    expect(await draftLoop(scripted([{ ...good, dropAfterMinutes: 99999 }]).call, req)).toMatchObject({ dropAfterMinutes: 10080 });
  });

  it("recovers when the retry is valid, and retries unparseable text once", async () => {
    const s = scripted(["not json", good]);
    expect(await draftLoop(s.call, req)).toEqual(good);
    expect(s.prompts).toHaveLength(2);
  });
});

describe("buildLoopDrafter", () => {
  it("does not throw for an unknown main-tier provider; the draft call rejects with 'draft failed'", async () => {
    const table = { tiers: { main: { provider: "example-provider", model: "m" } }, steps: {} } as unknown as ModelTable;
    const drafter = buildLoopDrafter(table);
    await expect(drafter(req)).rejects.toThrow(/draft failed: .*example-provider/);
  });
});
