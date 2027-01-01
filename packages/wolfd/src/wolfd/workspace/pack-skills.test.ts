/** The pack skills wolfd caches from the hub as real SKILL.md files, and how the wolf's own skills override them. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { effectiveSkills } from "../context/context.js";
import { PackSkills } from "./pack-skills.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const md = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`;

function boot() {
  const den = mkdtempSync(join(tmpdir(), "wolfd-pack-skills-"));
  dirs.push(den);
  const hub = { skills: [] as { name: string; deleted: boolean; text: string }[], error: undefined as { code?: string } | undefined };
  const logs: string[] = [];
  const client = {
    pack: {
      skillsList: async () => {
        if (hub.error) throw Object.assign(new Error("hub"), hub.error);
        return { skills: hub.skills };
      },
    },
  };
  const make = () => new PackSkills({ client, den, log: (l) => logs.push(l) });
  const names = () => effectiveSkills(den).map((s) => `${s.source}:${s.id}`);
  return { den, hub, logs, make, names };
}
const skill = (id: string, name = id, description = "d") => ({ name: id, deleted: false, text: md(name, description) });
const own = (den: string, id: string, name: string) => {
  mkdirSync(join(den, "skills", id), { recursive: true });
  writeFileSync(join(den, "skills", id, "SKILL.md"), md(name, "mine"));
};

describe("pack skills cache", () => {
  it("writes real SKILL.md files, follows edits and removes deleted skills", async () => {
    const { den, hub, make, names } = boot();
    const cache = make();
    hub.skills = [skill("deploy", "deploy", "v1"), skill("notes")];
    await cache.refresh();
    const [deploy] = effectiveSkills(den);
    expect(readFileSync(deploy!.path, "utf8")).toBe(md("deploy", "v1"));
    hub.skills = [skill("deploy", "deploy", "v2")];
    await cache.refresh();
    expect(names()).toEqual(["pack:deploy"]);
    expect(effectiveSkills(den)[0]).toMatchObject({ description: "v2", path: deploy!.path });
    expect(existsSync(join(deploy!.path, "..", "..", "notes"))).toBe(false);
  });

  it("writes nothing once closed", async () => {
    const { hub, make, names } = boot();
    const cache = make();
    hub.skills = [skill("deploy")];
    const out = cache.refresh();
    cache.close();
    await out;
    expect(names()).toEqual([]);
  });

  it("keeps refreshing the other skills when one cannot be written, and warns once", async () => {
    const { den, hub, make, names, logs } = boot();
    const cache = make();
    hub.skills = [skill("old")];
    await cache.refresh();
    mkdirSync(join(den, "cache", "pack-skills", "bad", "SKILL.md"), { recursive: true });
    hub.skills = [skill("bad"), skill("notes")];
    await cache.refresh();
    await cache.refresh();
    expect(names()).toEqual(["pack:notes"]);
    expect(existsSync(join(den, "cache", "pack-skills", "old"))).toBe(false);
    expect(logs).toHaveLength(1);
  });

  it("serves the cache while the hub is down, also after a restart", async () => {
    const { hub, make, names, logs } = boot();
    hub.skills = [skill("notes")];
    await make().refresh();
    hub.error = {};
    await make().refresh();
    expect(names()).toEqual(["pack:notes"]);
    expect(logs).toEqual([]);
  });

  it("has no pack skills and warns once when the hub is down and nothing is cached", async () => {
    const { hub, make, names, logs } = boot();
    hub.error = {};
    const cache = make();
    await cache.refresh();
    await cache.refresh();
    expect(names()).toEqual([]);
    expect(logs).toHaveLength(1);
  });

  it("treats a hub without the route as having no pack skills, quietly", async () => {
    const { hub, make, names, logs } = boot();
    hub.skills = [skill("notes")];
    const cache = make();
    await cache.refresh();
    hub.error = { code: "not_found" };
    await cache.refresh();
    expect(names()).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("ignores an id that is not a slug", async () => {
    const { den, hub, make, names } = boot();
    hub.skills = [{ name: "../../escape", deleted: false, text: md("escape", "d") }];
    await make().refresh();
    expect(names()).toEqual([]);
    expect(existsSync(join(den, "escape"))).toBe(false);
  });

  it("lets the wolf's own skill win over a pack skill of the same id or frontmatter name", async () => {
    const { den, hub, make, names } = boot();
    hub.skills = [skill("same-id", "a"), skill("other", "Same Name"), skill("kept")];
    await make().refresh();
    own(den, "same-id", "mine");
    own(den, "mine", "Same Name");
    expect(names()).toEqual(["wolf:mine", "wolf:same-id", "pack:kept"]);
  });

  it("keeps one of two pack skills that share a name: the first id", async () => {
    const { hub, make, names } = boot();
    hub.skills = [skill("b-copy", "Same Name"), skill("a-first", "Same Name")];
    await make().refresh();
    expect(names()).toEqual(["pack:a-first"]);
  });

  it("never deletes or writes through a symlink at the cache folder, a skill folder or a tmp file", async () => {
    const { den, hub, make, names } = boot();
    own(den, "mine", "mine");
    const mine = join(den, "skills", "mine", "SKILL.md");
    const cache = join(den, "cache", "pack-skills");
    mkdirSync(join(den, "cache"));
    hub.skills = [skill("deploy")];

    symlinkSync(join(den, "skills"), cache);
    await make().refresh();
    expect(readFileSync(mine, "utf8")).toBe(md("mine", "mine"));
    expect(lstatSync(cache).isDirectory()).toBe(true);

    rmSync(join(cache, "deploy"), { recursive: true });
    symlinkSync(join(den, "skills", "mine"), join(cache, "deploy"));
    symlinkSync(join(den, "skills", "mine"), join(cache, "stale"));
    await make().refresh();
    expect(readFileSync(mine, "utf8")).toBe(md("mine", "mine"));
    expect(existsSync(join(cache, "stale"))).toBe(false);
    expect(names()).toEqual(["wolf:mine", "pack:deploy"]);

    symlinkSync(mine, join(cache, "deploy", "SKILL.md.tmp"));
    hub.skills = [skill("deploy", "deploy", "v2")];
    await make().refresh();
    expect(readFileSync(mine, "utf8")).toBe(md("mine", "mine"));
    expect(effectiveSkills(den)[1]).toMatchObject({ description: "v2" });
  });

  it("leaves a symlinked cache/ alone and warns once", async () => {
    const { den, hub, make, logs } = boot();
    const elsewhere = join(den, "elsewhere");
    mkdirSync(join(elsewhere, "pack-skills", "keep"), { recursive: true });
    symlinkSync(elsewhere, join(den, "cache"));
    hub.skills = [skill("deploy")];
    const cache = make();
    await cache.refresh();
    await cache.refresh();
    expect(existsSync(join(elsewhere, "pack-skills", "keep"))).toBe(true);
    expect(existsSync(join(elsewhere, "pack-skills", "deploy"))).toBe(false);
    expect(logs).toHaveLength(1);
  });

  it("logs a failed cache write once, although a cache exists, and writes when it can again", async () => {
    const { den, hub, make, names, logs } = boot();
    hub.skills = [skill("notes")];
    const cache = make();
    await cache.refresh();
    const blocked = join(den, "cache", "pack-skills", "deploy", "SKILL.md");
    mkdirSync(blocked, { recursive: true }); // a folder where the file goes
    hub.skills = [skill("notes"), skill("deploy")];
    await cache.refresh();
    await cache.refresh();
    expect(logs).toHaveLength(1);
    rmSync(blocked, { recursive: true });
    await cache.refresh();
    expect(names()).toEqual(["pack:deploy", "pack:notes"]);
  });

  it("keeps refreshing, without rejecting, after handling a failure fails too", async () => {
    const { den, hub, names } = boot();
    const client = {
      pack: {
        skillsList: async () => {
          if (hub.error) throw new Error("hub down");
          return { skills: hub.skills };
        },
      },
    };
    const cache = new PackSkills({
      client,
      den,
      log: () => {
        throw new Error("log closed");
      },
    });
    hub.error = {};
    await expect(cache.refresh()).resolves.toBeUndefined();
    hub.error = undefined;
    hub.skills = [skill("notes")];
    await cache.refresh();
    expect(names()).toEqual(["pack:notes"]);
  });
});

describe("pack skills changed events", () => {
  it("does not reject a caller that joins a fetch which then cannot write the cache", async () => {
    const { den, logs } = boot();
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    let asked = 0;
    const skillsList = async () => (asked++, await gate, { skills: [skill("deploy")] });
    const cache = new PackSkills({ client: { pack: { skillsList } }, den, log: (l) => logs.push(l) });
    // A file where cache/ belongs: the write fails.
    writeFileSync(join(den, "cache"), "");
    const first = cache.refresh();
    await expect.poll(() => asked).toBe(1);
    const joined = cache.refresh();
    answer();
    await expect(Promise.all([first, joined])).resolves.toBeDefined();
    expect(logs).toHaveLength(1);
  });

  it("is not fetched again for a caller that asks while the announced fetch is out", async () => {
    const { den } = boot();
    let fetches = 0;
    const cache = new PackSkills({ den, client: { pack: { skillsList: async () => (fetches++, { skills: [] }) } } });
    cache.onChanged();
    await Promise.resolve();
    await cache.refresh();
    expect(fetches).toBe(1);
  });

  it("fetches at most twice for a burst: the one running and one after it", async () => {
    const { den } = boot();
    const answers: (() => void)[] = [];
    let fetches = 0;
    let text = "v1";
    const cache = new PackSkills({
      den,
      client: {
        pack: {
          skillsList: () => {
            const res = { skills: [skill("deploy", "deploy", text)] };
            fetches++;
            return new Promise((r) => answers.push(() => r(res)));
          },
        },
      },
    });
    cache.onChanged();
    await Promise.resolve();
    text = "v2";
    for (let i = 0; i < 5; i++) cache.onChanged();
    const done = cache.refresh();
    let settled = false;
    void done.then(() => (settled = true));
    while (!settled) {
      answers.shift()?.();
      await new Promise((r) => setImmediate(r));
    }
    expect(effectiveSkills(den)[0]).toMatchObject({ description: "v2" });
    expect(cache.isDirty()).toBe(false);
    expect(fetches).toBe(2);
  });
});
