import type * as Durable from "@earendil-works/pi-durable";
import { ENGINE_CONTEXT } from "@wolfpack/engine/turn";
import type { ThreadMessage } from "@wolfpack/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { oldReply, oldUser, writeHistory } from "../testing/old-history.js";
import { fauxAssistantMessage, fauxToolCall } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

type Listener = (events: unknown[], context: unknown) => unknown;
const engineStreams = vi.hoisted(() => ({
  watches: [] as { args: Parameters<typeof Durable.watchEvents>; listener?: Listener }[],
  real: undefined as unknown as typeof Durable.watchEvents,
}));

vi.mock("@earendil-works/pi-durable", async (original) => {
  const durable = await original<typeof Durable>();
  engineStreams.real = durable.watchEvents;
  const watchEvents: typeof durable.watchEvents = async (...args) => {
    const stream = await durable.watchEvents(...args);
    const seen: (typeof engineStreams.watches)[number] = { args };
    engineStreams.watches.push(seen);
    return { ...stream, start: (listener) => stream.start((seen.listener = listener as unknown as Listener) as unknown as typeof listener) };
  };
  return { ...durable, watchEvents };
});

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

let tw: TestWolf | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await tw?.stop();
  tw = undefined;
});

describe("a resync while a turn is running", () => {
  it("does not hold the turn up, and shows a message sent during the read exactly once", async () => {
    const model = gate();
    const read = gate();
    const reading = gate();
    let replied = false;
    tw = await startTestWolf({
      script: [
        async () => {
          await model.opened;
          return fauxAssistantMessage([fauxToolCall("bash", { command: "true" })], { stopReason: "toolUse" });
        },
        () => {
          replied = true;
          return fauxAssistantMessage("final reply");
        },
      ],
    });
    await writeHistory(tw, async (append) => {
      for (let t = 0; t < 1100; t++) {
        await append(oldUser(`u${t};`));
        await append(oldReply([{ type: "text", text: `a${t};` }]));
      }
    });
    const page = async (before?: string) => tw!.client.v1.threads.get({ path: { id: tw!.home }, query: { limit: 200, ...(before ? { before } : {}) } });
    await vi.waitFor(async () => expect((await page()).messages.at(-1)!.text).toBe("a1099;"));
    await tw.client.submit(tw.home, "go", { whenBusy: "reject" });
    await vi.waitFor(async () => expect((await page()).messages.at(-1)!.text).toBe("go"));

    const real = engineStreams.real;
    const live = [...engineStreams.watches].reverse().find((w) => w.listener && String(w.args[1]) === String(tw!.wolf.conversation.id))!;
    const conversation = (await tw.wolf.engine.harness.conversation(Number(tw.wolf.conversation.id) as never, ENGINE_CONTEXT))!;
    const prototype = Object.getPrototypeOf(conversation) as Durable.Conversation;
    const entries = prototype.entries;
    let held = 0;
    vi.spyOn(prototype, "entries").mockImplementation(async function (this: Durable.Conversation, ...args) {
      if (args[0]?.maxEntryId !== undefined && args[0].order === "descending" && args[1] === 200) {
        held++;
        reading.open();
        await read.opened;
      }
      return entries.apply(this, args);
    });

    const now = await real(...live.args);
    await live.listener!([now.snapshot], ENGINE_CONTEXT);
    await now.stop();
    await reading.opened;
    await tw.client.submit(tw.home, "sent during the read", { whenBusy: "steer" });
    model.open();
    await vi.waitFor(() => expect(replied).toBe(true));
    await vi.waitFor(async () => {
      const after = await real(...live.args);
      await after.stop();
      expect(after.snapshot.run).toBeUndefined();
    });
    expect(held).toBe(1);

    read.open();
    await vi.waitFor(async () => expect((await page()).messages.at(-1)!.text).toBe("final reply"));
    let got = await page();
    const all: ThreadMessage[] = [...got.messages];
    while (got.hasMore) {
      got = await page(got.cursor!);
      all.unshift(...got.messages);
    }
    const users = all.filter((m) => m.role === "user").map((m) => m.text);
    expect(users).toEqual([...Array.from({ length: 1100 }, (_, t) => `u${t};`), "go", "sent during the read"]);
    expect(all.filter((m) => m.text === "final reply")).toHaveLength(1);
  }, 60_000);
});
