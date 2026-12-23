import { mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WorkIdChip, WorkChipProvider } = await import("./work-id-chip.tsx");

afterEach(unmountView);

const ID = "work-alpha-Feat001";
const href = `#/work?id=${ID}`;

describe("work-id chip", () => {
  it("shows the short id, and a tap opens a card with the item's facts and an Open link to the caller's href", async () => {
    let asked = 0;
    const load = async () => {
      asked++;
      return { title: "Ship the console", kind: "feature", stage: "in_build", assignee: "wolf1" };
    };
    const m = await mountView(<WorkIdChip id={ID} href={href} load={load} />, { hash: "#/", api: {} });
    assert.equal(text(m.host), "Feat001");
    assert.equal(asked, 0);
    await act(async () => {
      (m.host.querySelector("a") as HTMLElement).click();
      await tick();
    });
    assert.match(text(document.body), /Ship the console/);
    assert.match(text(document.body), /in build/);
    const open = [...document.body.querySelectorAll("a")].find((a) => a.textContent === "Open");
    assert.equal(open?.getAttribute("href"), href);
    assert.equal(asked, 1);
  });

  it("the open card is portalled under document.body on the popover layer, not inside the chip's parent, and Esc closes it", async () => {
    const m = await mountView(
      <p>
        <WorkIdChip id={ID} href={href} load={async () => ({ title: "Ship the console", kind: "feature", stage: "in_build" })} />
      </p>,
      { hash: "#/", api: {} },
    );
    await act(async () => {
      (m.host.querySelector("a") as HTMLElement).click();
      await tick();
    });
    const card = document.body.querySelector('[role="dialog"]') as HTMLElement;
    assert.match(card.textContent ?? "", /Ship the console/);
    assert.equal(m.host.contains(card), false);
    assert.match(card.className, /\bz-55\b/);
    await act(async () => {
      const esc = new (globalThis.window as unknown as { Event: typeof Event }).Event("keydown", { bubbles: true });
      Object.defineProperty(esc, "key", { value: "Escape" });
      document.dispatchEvent(esc);
      await tick();
    });
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
  });

  it("a tap outside the chip closes the open card (touch has no mouse-leave)", async () => {
    const m = await mountView(<WorkIdChip id={ID} href={href} load={async () => ({ title: "Ship the console", kind: "feature", stage: "in_build" })} />, {
      hash: "#/",
      api: {},
    });
    await act(async () => {
      (m.host.querySelector("a") as HTMLElement).click();
      await tick();
    });
    assert.match(text(document.body), /Ship the console/);
    await act(async () => {
      document.body.dispatchEvent(new (globalThis.window as unknown as { Event: typeof Event }).Event("pointerdown", { bubbles: true }));
      await tick();
    });
    assert.doesNotMatch(text(document.body), /Ship the console/);
  });

  it("inert is only the short id: no link and no card, even on a tap", async () => {
    let asked = 0;
    const m = await mountView(
      <WorkIdChip
        id={ID}
        inert
        href={href}
        load={async () => {
          asked++;
          return null;
        }}
      />,
      { hash: "#/", api: {} },
    );
    assert.equal(text(m.host), "Feat001");
    assert.equal(m.host.querySelector("a"), null);
    await act(async () => {
      (m.host.querySelector("[data-work-id]") as HTMLElement).click();
      await tick();
    });
    assert.equal(m.host.querySelector('[role="dialog"]'), null);
    assert.equal(asked, 0);
  });

  it("a chip with no props takes its link and lookup from the provider, and is a plain chip without one", async () => {
    const provided = await mountView(
      <WorkChipProvider href={(id: string) => `#/work?id=${id}`} load={async () => ({ title: "From the provider", kind: "feature", stage: "in_build" })}>
        <WorkIdChip id={ID} />
      </WorkChipProvider>,
      { hash: "#/", api: {} },
    );
    assert.equal(provided.host.querySelector("a")?.getAttribute("href"), href);
    await act(async () => {
      (provided.host.querySelector("a") as HTMLElement).click();
      await tick();
    });
    assert.match(text(document.body), /From the provider/);
    unmountView();
    const bare = await mountView(<WorkIdChip id={ID} />, { hash: "#/", api: {} });
    assert.equal(text(bare.host), "Feat001");
    assert.equal(bare.host.querySelector("a"), null);
  });

  it("className lands on the chip itself", async () => {
    const m = await mountView(<WorkIdChip id={ID} href={href} load={async () => null} className="my-mark" />, { hash: "#/", api: {} });
    assert.match(m.host.querySelector("a")!.className, /\bmy-mark\b/);
    unmountView();
    const inert = await mountView(<WorkIdChip id={ID} inert className="my-mark" />, { hash: "#/", api: {} });
    assert.match(inert.host.querySelector("[data-work-id]")!.className, /\bmy-mark\b/);
  });

  it("a non-id is plain text without asking the provider for a link, and the open card is not inside the paragraph (it is portalled)", async () => {
    let asked = 0;
    const href = (id: string) => {
      asked++;
      return `#/work?id=${id}`;
    };
    const load = async () => ({ title: "Ship the console", kind: "feature", stage: "in_build", assignee: "wolf1" });
    const m = await mountView(
      <WorkChipProvider href={href} load={load}>
        <p>
          <WorkIdChip id="work-section" />
          <WorkIdChip id={ID} />
        </p>
      </WorkChipProvider>,
      { hash: "#/", api: {} },
    );
    assert.equal(asked, 1);
    await act(async () => {
      (m.host.querySelector("a") as HTMLElement).click();
      await tick();
    });
    assert.match(text(document.body), /Ship the console/);
    assert.equal(m.host.querySelector('[role="dialog"]'), null);
  });

  it("says so when the lookup fails, and renders a non-id as plain text", async () => {
    const m = await mountView(
      <WorkIdChip
        id={ID}
        href={href}
        load={async () => {
          throw new Error("hub down");
        }}
      />,
      { hash: "#/", api: {} },
    );
    await act(async () => {
      (m.host.querySelector("a") as HTMLElement).click();
      await tick();
    });
    assert.match(text(document.body), /Could not look this up: hub down/);
    unmountView();
    const plain = await mountView(<WorkIdChip id="work-section" href={href} load={async () => null} />, { hash: "#/", api: {} });
    assert.equal(plain.host.querySelector("a"), null);
  });
});
