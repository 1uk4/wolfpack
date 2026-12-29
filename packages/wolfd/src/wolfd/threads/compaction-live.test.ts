import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage } from "../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
});

const settings = async () => (await fetch(`${tw!.url}/v1/wolves/testwolf/settings`)).json() as Promise<{ etag: string; restartNeeded: boolean }>;
async function setStartAt(value: number | null) {
  const res = await fetch(`${tw!.url}/v1/wolves/testwolf/settings`, {
    method: "PUT",
    headers: { "if-match": (await settings()).etag },
    body: JSON.stringify({ set: { "compaction.startAt": value } }),
  });
  expect(res.status).toBe(200);
}
const context = () => tw!.client.v1.threads.context({ path: { id: tw!.home } });
const long = "lamp ".repeat(1200);

describe("live compaction.startAt", () => {
  it("compacts at the new size without a restart, and needs one only for other unapplied edits", async () => {
    tw = await startTestWolf({ script: Array.from({ length: 30 }, () => fauxAssistantMessage("ok")), yaml: "compaction:\n  keepRecentTokens: 200\n" });
    const unset = (await context()).startAt!;
    expect(await context()).toMatchObject({ minStartAt: 200, maxStartAt: unset });
    await tw.submit(long);
    await tw.submit(long);
    expect((await context()).compactions.count).toBe(0);

    await setStartAt(1000);
    expect((await context()).startAt).toBe(1000);
    expect((await settings()).restartNeeded).toBe(false);
    await tw.submit(long);
    let count = 0;
    for (let i = 0; i < 200 && count === 0; i++) {
      count = (await context()).compactions.count;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(count).toBeGreaterThan(0);

    await setStartAt(null);
    expect((await context()).startAt).toBe(unset);

    const before = await context();
    appendFileSync(join(tw.root, "wolf.yaml"), "  reserveTokens: 1000\n");
    await setStartAt(2000);
    expect((await settings()).restartNeeded).toBe(true);
    expect(await context()).toMatchObject({ startAt: 2000, waitAt: before.waitAt, maxStartAt: before.maxStartAt, minStartAt: 200 });
  });
});
