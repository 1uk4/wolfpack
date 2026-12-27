import { mountView, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { useSlashSkills } = await import("./slash-skills.ts");

afterEach(unmountView);

const row = (source: "wolf" | "pack", id: string, name = id, more: object = {}) => ({ source, id, name, description: `about ${id}`, ...more });

/** What the menu would get for wolf alpha, against a hub that answers the skill list with `list`. */
async function ask(list: () => Promise<unknown>) {
  let got: ReturnType<typeof useSlashSkills> | undefined;
  const asked: string[] = [];
  function Probe() {
    got = useSlashSkills("alpha", true);
    return null;
  }
  const api = {
    wolves: {
      listSkills: async (a: { path: { name: string } }) => {
        asked.push(a.path.name);
        return list();
      },
    },
    pack: { skillsList: async () => ({ skills: [] }) },
  };
  await mountView(<Probe />, { hash: "#/", api });
  return { got: got!, asked };
}

describe("the chat field's skill list", () => {
  it("lists the wolf's own and pack skills that wolfd would load, the winner once", async () => {
    const { got, asked } = await ask(async () => ({
      skills: [
        row("wolf", "ship"),
        row("pack", "ship", "ship", { overridden: true }),
        row("pack", "tidy", "tidy", { typedOnly: true }),
        // Listed, but wolfd never loads it: no row, and it does not take the word "tidy" from the pack skill.
        row("wolf", "linked", "tidy", { notLoaded: true }),
      ],
    }));
    assert.deepEqual(asked, ["alpha"]);
    assert.deepEqual(got, {
      status: "ready",
      items: [
        { id: "wolf/ship", label: "ship", description: "about ship" },
        { id: "pack/tidy", label: "tidy", description: "about tidy" },
      ],
    });
  });

  it("inserts a word wolfd resolves to that very skill, and leaves out one no word reaches", async () => {
    const { got } = await ask(async () => ({
      skills: [
        row("wolf", "tidy", "Tidy Up"),
        row("wolf", "x1", "Report"),
        row("wolf", "ship", "Deploy"),
        row("pack", "y2", "ship"),
        row("wolf", "My Notes", "My Notes"),
      ],
    }));
    assert.deepEqual(got.status === "ready" && got.items.map((i) => [i.id, i.insert ?? i.label]), [
      // A name with a space cannot be typed: the folder id can.
      ["wolf/tidy", "tidy"],
      ["wolf/x1", "Report"],
      ["wolf/ship", "Deploy"],
      // "/ship" would load the folder "ship" (ids match first), so this one goes by its own id.
      ["pack/y2", "y2"],
    ]);
    // A row whose pick writes another word than its name shows that word.
    assert.deepEqual(got.status === "ready" && got.items.map((i) => i.description), ["/tidy · about tidy", "about x1", "about ship", "/y2 · about y2"]);
  });
});
