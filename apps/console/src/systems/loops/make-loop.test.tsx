import { button, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { MakeLoopAction } = await import("./views/make-loop.tsx");

afterEach(unmountView);

const view = <MakeLoopAction id="work-alpha-Task001" title="T" domain="alpha" disabled={false} />;
const mount = (listLoops: () => Promise<unknown>) => mountView(view, { hash: "#/work", api: { work: { listLoops } } });

describe("Make it a loop when the loops list cannot load", () => {
  it("shows no button when the hub does not serve loops (404)", async () => {
    const m = await mount(async () => {
      throw new V1ClientError("not_found", "no such route", undefined, undefined, 404);
    });
    assert.equal(button(m.host, /Make it a loop/), undefined);
  });

  it("shows the reason in the sheet, not an endless loader, when the list fails otherwise", async () => {
    const m = await mount(async () => {
      throw new V1ClientError("server_error", "disk full", undefined, undefined, 500);
    });
    await act(async () => {
      button(m.host, /Make it a loop/)!.click();
      await tick();
    });
    assert.match(text(document.body), /Could not load the time zone: disk full/);
    assert.doesNotMatch(text(document.body), /Loading the time zone/);
  });
});
