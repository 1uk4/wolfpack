import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } = await import("./dropdown-menu.tsx");

afterEach(unmountView);

const key = (el: Element, k: string) => {
  const e = new (globalThis as any).window.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(e, { key: k });
  el.dispatchEvent(e);
};

describe("dropdown menu primitive", () => {
  it("opens in a portal outside the pane that holds the trigger, and closes on choice", async () => {
    let picked = 0;
    const m = await mountView(
      <DropdownMenu>
        <DropdownMenuTrigger data-testid="t">Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem
            onSelect={() => {
              picked++;
            }}
          >
            One
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
      { hash: "#/", api: {} },
    );
    await act(async () => {
      key(m.host.querySelector('[data-testid="t"]')!, "Enter");
      await tick();
    });
    const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
    assert.ok(menu, "menu rendered");
    assert.equal(m.host.contains(menu), false);
    const item = menu.querySelector('[role="menuitem"]') as HTMLElement;
    assert.equal(item.textContent, "One");
    await act(async () => {
      item.click();
      await tick();
    });
    assert.equal(picked, 1);
    assert.equal(document.body.querySelector('[role="menu"]'), null);
  });

  it("Esc closes only the menu: a pane or sheet layer behind it does not hear it", async () => {
    const { pushEscLayer } = await import("./dismiss.ts");
    let behind = 0;
    const m = await mountView(
      <DropdownMenu>
        <DropdownMenuTrigger data-testid="t">Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>One</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
      { hash: "#/", api: {} },
    );
    await act(async () => {
      key(m.host.querySelector('[data-testid="t"]')!, "Enter");
      await tick();
    });
    // Radix listens in the capture phase (before any bubble listener); linkedom ignores phases, so register the layer after the menu opened to get the same order.
    const pop = pushEscLayer(() => {
      behind++;
    });
    await act(async () => {
      key(document.body.querySelector('[role="menuitem"]')!, "Escape");
      await tick();
    });
    pop();
    assert.equal(document.body.querySelector('[role="menu"]'), null);
    assert.equal(behind, 0);
  });
});
