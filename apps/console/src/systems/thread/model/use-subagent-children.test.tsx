import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { useSubagentChildren } = await import("./use-subagent-children.ts");
const { useFeatureRecords } = await import("../hooks.ts");

afterEach(() => unmountView());

async function mountPair(state: "done" | "running") {
  let reads = 0;
  const read = async () => {
    reads++;
    await new Promise((r) => setTimeout(r, 5));
    return [{ id: "c1", state }] as never;
  };
  let setBusy: (b: boolean) => void = () => {};
  function Consumer({ busy }: { busy: boolean }) {
    useSubagentChildren(read, "t1", busy, busy);
    return null;
  }
  function Pair() {
    const [busy, set] = useState(false);
    setBusy = set;
    return (
      <>
        <Consumer busy={busy} />
        <Consumer busy={busy} />
      </>
    );
  }
  await mountView(<Pair />, { hash: "#/", api: {} });
  const flip = async (busy: boolean) => {
    const before = reads;
    await act(async () => setBusy(busy));
    await act(() => tick());
    return reads - before;
  };
  return { flip };
}

describe("sub-agent list reads on the parent's turn state", () => {
  it("with only settled children, reads nothing when the turn starts and once when it ends", async () => {
    const { flip } = await mountPair("done");
    assert.equal(await flip(true), 0);
    assert.equal(await flip(false), 1);
  });

  it("with a running child, reads once on each change, shared by both consumers", async () => {
    const { flip } = await mountPair("running");
    assert.equal(await flip(true), 1);
    assert.equal(await flip(false), 1);
  });
});

describe("a change during the sub-agent list's first read", () => {
  it("reads again, so the older answer is not kept", async () => {
    const answers: ((state: string) => void)[] = [];
    const read = () => new Promise<never>((resolve) => answers.push((state) => resolve([{ id: "c1", state }] as never)));
    let setBusy: (b: boolean) => void = () => {};
    let shown: string | undefined;
    function View() {
      const [busy, set] = useState(false);
      setBusy = set;
      shown = useSubagentChildren(read, "t1", busy, busy).children[0]?.state;
      return null;
    }
    await mountView(<View />, { hash: "#/", api: {} });
    await act(async () => setBusy(true));
    await act(() => tick(15, { settle: false }));
    assert.equal(answers.length, 2);
    await act(async () => {
      answers[1]!("running");
      answers[0]!("done");
    });
    await act(() => tick());
    assert.equal(shown, "running");
  });
});

describe("bound work record reads on the turn state", () => {
  it("reads again when the turn ends, not when it starts", async () => {
    let reads = 0;
    const api = { work: { getRecord: async () => (reads++, { id: "w1", kind: "feature", title: "f" }) } };
    let setBusy: (b: boolean) => void = () => {};
    function View() {
      const [busy, set] = useState(false);
      setBusy = set;
      useFeatureRecords("w1", busy);
      return null;
    }
    await mountView(<View />, { hash: "#/", api });
    const flip = async (busy: boolean) => {
      const before = reads;
      await act(async () => setBusy(busy));
      await act(() => tick());
      return reads - before;
    };
    assert.equal(await flip(true), 0);
    assert.equal(await flip(false), 1);
  });
});
