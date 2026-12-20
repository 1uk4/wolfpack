/** Thread stream cursor `<boot>:<seq>` on a real wolfd: gap-free resume in one boot, snapshot (resync) after a restart. */
import { afterEach, describe, expect, it } from "vitest";
import { parseThreadEvent } from "@wolfpack/protocol";
import { fauxAssistantMessage } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

interface Frame {
  id?: string;
  event?: { type: string; id: number; upToId?: number };
}

async function frames(url: string, home: string, lastEventId?: string): Promise<Frame[]> {
  const res = await fetch(`${url}/v1/threads/${encodeURIComponent(home)}/stream`, {
    headers: { Accept: "text/event-stream", ...(lastEventId ? { "Last-Event-ID": lastEventId } : {}) },
  });
  const text = await res.text();
  return text
    .split("\n\n")
    .map((block) => {
      const id = /^id: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return { ...(id ? { id } : {}), ...(data && data !== "[DONE]" ? { event: JSON.parse(data) } : {}) } as Frame;
    })
    .filter((f) => f.event);
}

describe("thread stream cursor", () => {
  it("ids are <boot>:<seq>; resuming from one replays exactly the later events", async () => {
    tw = await startTestWolf({ script: [fauxAssistantMessage("hello")] });
    await tw.submit("hi");
    const all = await frames(tw.url, tw.home);
    expect(all.length).toBeGreaterThan(2);
    for (const f of all) expect(f.id).toMatch(/^[0-9a-f]+:\d+$/);
    for (const f of all) expect(parseThreadEvent(f.event).kind, JSON.stringify(f.event)).toBe("event"); // every emitted thread event has a protocol schema
    const mid = all[1]!;
    const rest = await frames(tw.url, tw.home, mid.id);
    expect(rest.map((f) => f.id)).toEqual(all.slice(2).map((f) => f.id));
  });

  it("a cursor from the previous boot gets a snapshot, then the client resumes from it with no repeat", async () => {
    tw = await startTestWolf({ script: [fauxAssistantMessage("hello")] });
    await tw.submit("hi");
    const old = (await frames(tw.url, tw.home)).at(-2)!;
    const root = tw.root;
    await tw.wolf.close();
    tw = await startTestWolf({ script: [], root });
    const after = await frames(tw.url, tw.home, old.id);
    expect(after[0]!.event!.type).toBe("snapshot");
    expect(after[0]!.id).toMatch(/^[0-9a-f]+:\d+$/);
    expect(after[0]!.id!.split(":")[0]).not.toBe(old.id!.split(":")[0]);
    // Resuming from the snapshot's own id is gap-free: nothing to replay on an idle thread.
    const again = await frames(tw.url, tw.home, after[0]!.id);
    expect(again).toEqual([]);
  });

  it("an idle thread opened without a cursor gets a snapshot before [DONE]", async () => {
    tw = await startTestWolf({ script: [] });
    const all = await frames(tw.url, tw.home);
    expect(all.map((f) => f.event!.type)).toEqual(["snapshot"]);
    expect(all[0]!.id).toMatch(/^[0-9a-f]+:\d+$/);
  });
});
