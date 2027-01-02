import { createHash, createPublicKey } from "node:crypto";
import type { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { adminWarnings } from "../admin-warning.js";
import { confirm } from "../confirm/commands.js";
import { boundTo } from "../state.js";
import { Crash, FakeMachine, hubKey, script, SOURCE } from "./__fixtures__/fake-sys.js";
import { enrol, install, status, uninstall, update } from "./commands.js";
import { loadRecord, saveRecord } from "./record.js";
import { TOO_LONG } from "./sys.js";

const key = hubKey();
const CONFIG = "/etc/wolfpack-helper/config.json";

function machine(layout: "server" | "user" = "server") {
  const sys = new FakeMachine();
  const user = layout === "server" ? "wolf-ada" : "ada";
  sys.addWolf(user, 1001);
  sys.put("/root/hub.pem", { data: Buffer.from(key.pem) });
  return { sys, user, sum: sys.release("one") };
}

const answers = (sum: string, over: Record<string, string> = {}) => ({
  checksum: sum,
  "server or user": "server",
  "name for this computer": "box",
  "users your agents": "wolf-ada",
  "agent names": "ada",
  "public key file": "/root/hub.pem",
  fingerprint: key.fingerprint,
  "test the connection": "example.test:443",
  "Type yes": "yes",
  ...over,
});

const installed = async (layout: "server" | "user" = "server") => {
  const m = machine(layout);
  const talk = script(answers(m.sum, { "server or user": layout, "users your agents": m.user }));
  await install(m.sys, talk, SOURCE);
  return { ...m, talk };
};

const config = (sys: FakeMachine) => JSON.parse(sys.read(CONFIG).toString());
const runningCode = (sys: FakeMachine) => sys.running.get("wolfpack-helper.service");

async function interruptedEverywhere(
  setUp: () => Promise<FakeMachine>,
  act: (sys: FakeMachine) => Promise<void>,
  then: (sys: FakeMachine, at: number) => Promise<void>,
) {
  for (let at = 1; ; at++) {
    const sys = await setUp();
    sys.steps = 0;
    sys.crashAt = at;
    try {
      await act(sys);
      return at - 1;
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
    }
    sys.crashAt = Number.POSITIVE_INFINITY;
    await then(sys, at);
  }
}

describe("enrol", () => {
  const next = hubKey();
  const answer = { helperId: "new-helper", hubKey: next.pem, helperKeyFingerprint: "f".repeat(64), held: [{ user: "wolf-ada", service: "posthog" }] };
  const typed = { "hub's address": "https://hub.example.test", fingerprint: next.fingerprint, "one-time code": "made-up-code" };

  it("gives the helper the three values on standard input, with the helper stopped, and takes the hub's key and the new id", async () => {
    const { sys } = await installed();
    sys.enrolAnswer = answer;
    const talk = script(typed);
    await enrol(sys, talk);
    expect(sys.enrolments).toMatchObject([{ running: false }]);
    expect(JSON.parse(sys.enrolments[0]!.input)).toEqual({ url: "https://hub.example.test", fingerprint: next.fingerprint, code: "made-up-code" });
    expect(sys.enrolments[0]!.args.join(" ")).not.toContain("made-up-code");
    expect(config(sys)).toMatchObject({ helperId: "new-helper", hubKey: next.pem });
    expect(runningCode(sys)).toBeDefined();
    expect(talk.said.join("\n")).toContain("posthog");
    expect(talk.said.join("\n")).toContain("f".repeat(64));
  });

  it("changes nothing and says why when the helper could not enrol", async () => {
    const { sys } = await installed();
    const before = config(sys);
    sys.enrolAnswer = { error: "the hub did not take the code; make a new one on the hub" };
    await expect(enrol(sys, script(typed))).rejects.toThrow("did not take the code");
    expect(config(sys)).toEqual(before);
    expect(runningCode(sys)).toBeDefined();
  });

  const agreed = { ...typed, "Type yes": "yes" };
  const both = (sys: FakeMachine) => [...sys.running.keys()].filter((unit) => unit.startsWith("wolfpack-helper")).sort();
  const UNITS = ["wolfpack-helper-confirm.socket", "wolfpack-helper.service"];

  it("shows the helper's long key fingerprint and whom it serves in status, or says it cannot be read", async () => {
    const { sys } = await installed();
    sys.stuck.add("wolfpack-helper.service");
    const shown = async () => {
      const talk = script({});
      await status(sys, talk);
      return talk.said.filter((line) => line.includes("fingerprint"));
    };
    sys.fingerprint = "6668-7aad-f862-bd77-6c8f-c18b-8e9f-8e20";
    expect(await shown()).toEqual(["The helper's key fingerprint: 6668-7aad-f862-bd77-6c8f-c18b-8e9f-8e20. Linux users it serves: wolf-ada."]);
    sys.fingerprint = undefined;
    expect(await shown()).toEqual(["The helper's key fingerprint could not be read. Linux users it serves: wolf-ada."]);
  });

  it("says in status that keys are still held when the hub refuses the helper or is behind it", async () => {
    const { sys } = await installed();
    const state = { users: [{ user: "wolf-ada", services: [{ service: "posthog" }] }] };
    sys.put("/var/lib/wolfpack-helper/state.json", { kind: "file", data: Buffer.from(JSON.stringify(state)) });
    const shown = async () => {
      const talk = script({});
      await status(sys, talk);
      return talk.said.join("\n");
    };
    expect(await shown()).not.toContain("Keys are still held");
    for (const [file, why] of [
      ["hub-refused", "refuses this helper"],
      ["hub-behind", "older copy"],
    ] as const) {
      sys.put(`/var/lib/wolfpack-helper/${file}`, { kind: "file" });
      const said = await shown();
      expect(said).toContain(why);
      expect(said).toContain("Keys are still held here: posthog for wolf-ada");
      expect(said).toContain("confirm disconnect <linux user> <service>");
      sys.remove(`/var/lib/wolfpack-helper/${file}`);
    }
  });

  it("leaves the helper running when it cannot be stopped", async () => {
    const { sys } = await installed();
    sys.stuck.add("wolfpack-helper.service");
    await expect(enrol(sys, script(agreed))).rejects.toThrow("Nothing was changed");
    expect(both(sys)).toEqual(UNITS);
  });

  it("gets going again with the command it names, wherever an enrolment stopped", async () => {
    const steps = await interruptedEverywhere(
      async () => {
        const { sys } = await installed();
        sys.enrolAnswer = answer;
        return sys;
      },
      (sys) => enrol(sys, script(agreed)),
      async (sys, at) => {
        const { done, initialized } = loadRecord(sys)!;
        await update(sys, script({}), { rollback: { to: done!.version } });
        expect([at, both(sys), config(sys).helperId]).toEqual([at, UNITS, initialized]);
      },
    );
    expect(steps).toBeGreaterThan(5);
  });

  it("names a command that finishes it when the helper does not work after enrolling", async () => {
    const { sys, sum } = await installed();
    sys.enrolAnswer = answer;
    sys.broken.add("one");
    await expect(enrol(sys, script(agreed))).rejects.toThrow(`rollback --to ${sum.slice(0, 16)}`);
  });

  it("says that an enrolment whose settings were written is finished, not undone", async () => {
    const { sys, sum } = await installed();
    sys.enrolAnswer = answer;
    sys.broken.add("one");
    await expect(enrol(sys, script(agreed))).rejects.toThrow("rollback --to");
    sys.broken.delete("one");
    const talk = script({});
    await update(sys, talk, { rollback: { to: sum.slice(0, 16) } });
    expect(talk.said.join("\n")).toContain("the new hub is in force");
    expect(talk.said.join("\n")).toContain("The unfinished change was finished, and nothing else was changed");
    expect(talk.said.join("\n")).not.toMatch(/going back|undone/i);
  });

  it("names what a different hub will see and lets the administrator stop, and asks nothing for the same hub", async () => {
    const { sys } = await installed();
    const state = { helperId: "x", users: [{ user: "wolf-ada", services: [{ service: "posthog" }] }] };
    sys.put("/var/lib/wolfpack-helper/state.json", { data: Buffer.from(JSON.stringify(state)) });
    sys.enrolAnswer = { ...answer, hubKey: key.pem };
    const other = script({ ...typed, "Type yes": "no" });
    await expect(enrol(sys, other)).rejects.toThrow("Nothing was changed");
    expect(other.said.join("\n")).toContain("posthog for wolf-ada");
    expect(sys.enrolments).toEqual([]);
    const same = script({ ...typed, fingerprint: key.fingerprint });
    await enrol(sys, same);
    expect(same.said.join("\n")).not.toContain("posthog for wolf-ada will");
    expect(sys.enrolments).toHaveLength(1);
  });
});

describe("install", () => {
  it.each([
    ["not Linux", (sys: FakeMachine) => (sys.platform = "darwin"), {}, "only works on Linux"],
    ["an old systemd", (sys: FakeMachine) => (sys.systemd = 246), {}, "systemd 247 or newer"],
    ["an unsupported processor", (sys: FakeMachine) => (sys.arch = "riscv64"), {}, "processor"],
    ["an unknown layout", () => {}, { "server or user": "laptop" }, "server or user"],
    ["a missing user", () => {}, { "users your agents": "wolf-bo" }, "wolf-bo does not exist"],
    ["65 agent names on one user", () => {}, { "Agent names": Array.from({ length: 65 }, (_, i) => `a${i}`).join(",") }, "at most 64"],
    [
      "a user whose group name would be too long",
      (sys: FakeMachine) => sys.addWolf(`wolf-${"a".repeat(24)}`, 1003),
      { "users your agents": `wolf-${"a".repeat(24)}` },
      "at most 28 characters",
    ],
  ])("refuses %s and changes nothing", async (_what, spoil, over, message) => {
    const { sys, sum } = machine();
    spoil(sys);
    const before = sys.snapshot();
    await expect(install(sys, script(answers(sum, over)), SOURCE)).rejects.toThrow(message);
    expect(sys.snapshot()).toEqual(before);
  });

  it("sends a wrong fingerprint back to whoever made the key pair, not to the hub", async () => {
    const { sys, sum } = machine();
    await expect(install(sys, script(answers(sum, { fingerprint: "0".repeat(64) })), SOURCE)).rejects.toThrow("Get it from whoever made the key pair");
  });

  it.each(["/usr/local", "/var/lib"])("refuses when others can write %s, above where it installs, and names the fix", async (folder) => {
    const { sys, sum } = machine();
    sys.files.get(folder)!.mode = 0o2775;
    const before = sys.snapshot();
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow(`chown root:root ${folder} && chmod 755 ${folder}`);
    expect(sys.snapshot()).toEqual(before);
  });

  it("says a linked folder above is a link, not that others can write it", async () => {
    const { sys, sum } = machine();
    sys.put("/usr/local", { kind: "link", target: "/var/local", mode: 0o777 });
    const error = await install(sys, script(answers(sum)), SOURCE).catch((e: Error) => e.message);
    expect(error).toContain("/usr/local is a link");
    expect(error).not.toContain("chmod");
  });

  it("never makes the state folder root's at an update", async () => {
    const { sys } = await installed();
    const mkdir = sys.mkdir.bind(sys);
    const owners: number[] = [];
    sys.mkdir = (...args) => {
      mkdir(...args);
      if (args[0] === "/var/lib/wolfpack-helper") owners.push(sys.files.get(args[0])!.uid);
    };
    await update(sys, script(answers(sys.release("two", "/root/next"))), { from: "/root/next" });
    expect(owners).toEqual([sys.users.get("wolfpack-helper")!.uid]);
  });

  const always = [
    "No wider access to connections in the helper without confirmation on the computer.",
    "This only protects when the wolf's account has no administrator rights.",
    "Not covered: an owner login, an owner sign-in or a browser on the wolf's account.",
    "Also not covered: a hub or console on this computer that does not run as the hubd service. Do not run one here.",
  ];
  const coverage = (said: string[]) => said.filter((line) => always.includes(line));

  it("says what is not covered, once, at an install", async () => {
    const { sys, sum } = machine();
    const talk = script(answers(sum));
    await install(sys, talk, SOURCE);
    expect(coverage(talk.said)).toEqual(always);
  });

  it("says in status what is not covered, once, while a change is unfinished", async () => {
    const { sys } = await installed();
    const sum = upgrade(sys, "two");
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      if (command === "systemd-run") throw new Crash("stopped");
      return run(command, args);
    };
    await expect(runUpdate(sys, sum)).rejects.toThrow("stopped");
    sys.run = run;
    const talk = script({});
    await status(sys, talk);
    expect(coverage(talk.said)).toEqual(always);
  });

  it("warns first and changes nothing when the admin does not agree", async () => {
    const { sys, sum } = machine();
    const before = sys.snapshot();
    const talk = script(answers(sum, { "Type yes": "no" }));
    await expect(install(sys, talk, SOURCE)).rejects.toThrow("Nothing was changed");
    expect(talk.said.join("\n")).toContain("wolfd@ada.service");
    expect(sys.snapshot()).toEqual(before);
  });

  it("sets up the user, groups, drop-in and state, and restarts the agents", async () => {
    const { sys, talk } = await installed();
    expect([...sys.groups.get("wfh-wolf-ada")!.members]).toEqual(["wolf-ada"]);
    expect(sys.read("/etc/systemd/system/wolfpack-helper.service.d/groups.conf").toString()).toBe("[Service]\nSupplementaryGroups=wfh-wolf-ada\n");
    expect(config(sys)).toMatchObject({ format: 1, hostId: "box", wolves: [{ user: "wolf-ada", wolfIds: ["ada"] }] });
    expect(sys.inits).toEqual([config(sys).helperId]);
    expect(sys.restarts).toEqual(["wolfd@ada.service"]);
    expect([...sys.enabled]).toEqual(["wolfpack-helper.service"]);
    expect(talk.said).toContain("The helper is installed and working.");
  });

  it("adds no account to the helper's own group", async () => {
    const { sys } = await installed();
    expect([...sys.groups.get("wolfpack-helper")!.members]).toEqual([]);
  });

  it("runs every step as another user in its own session with a time limit", async () => {
    const { sys, sum } = machine();
    const direct: string[] = [];
    const run = sys.run.bind(sys);
    const commands: string[][] = [];
    sys.run = (command, args) => {
      commands.push([command, ...args]);
      if (command === "runuser" && !commands.at(-2)?.includes("runuser")) direct.push(args.join(" "));
      return run(command, args);
    };
    await install(sys, script(answers(sum)), SOURCE);
    expect(direct).toEqual([]);
    const asOthers = commands.filter((c) => c[0] === "setsid");
    expect(asOthers.length).toBeGreaterThan(1);
    for (const c of asOthers) expect([...c.slice(0, 4), Number(c[5]) <= 30]).toEqual(["setsid", "-w", "timeout", "-k", true]);
  });

  it("restarts the whole user manager in a user install and reports an agent without the new group", async () => {
    const { sys, user, sum } = machine("user");
    const talk = script(answers(sum, { "server or user": "user", "users your agents": user }));
    await install(sys, talk, SOURCE);
    expect(sys.restarts).toEqual(["user@1001.service"]);
    sys.processes.get("6001")!.groups = [];
    const again = script({});
    await status(sys, again);
    expect(again.said.join("\n")).toContain("ada has not picked up its access yet");
  });

  it("is not done while the helper cannot connect out", async () => {
    const { sys, sum } = machine();
    sys.online = false;
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow("could not connect to example.test:443");
    sys.online = true;
    await install(sys, script(answers(sum)), SOURCE);
    expect(sys.restarts).toEqual(["wolfd@ada.service"]);
  });

  it("reaches the same complete state when run again after stopping at any point", async () => {
    const clean = (await installed()).sys.snapshot();
    let sum = "";
    const points = await interruptedEverywhere(
      async () => {
        const m = machine();
        sum = m.sum;
        return m.sys;
      },
      (sys) => install(sys, script(answers(sum)), SOURCE),
      async (sys, at) => {
        await install(sys, script(answers(sum)), SOURCE);
        expect(sys.snapshot(), `stopped at ${at}`).toEqual(clean);
        expect(config(sys).helperId, `stopped at ${at}`).toBe(sys.inits.at(-1));
      },
    );
    expect(points).toBeGreaterThan(20);
  });

  it("starts the state again under a new id when it stopped right after creating it", async () => {
    const { sys, sum } = machine();
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      const ran = run(command, args);
      if (args.includes("init")) throw new Crash("after init");
      return ran;
    };
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow("after init");
    sys.run = run;
    sys.put("/var/lib/wolfpack-helper/state.spare.json", {});
    await install(sys, script(answers(sum)), SOURCE);
    expect(sys.stat("/var/lib/wolfpack-helper/state.spare.json")).toBeUndefined();
    expect(sys.inits).toHaveLength(2);
    expect(sys.inits[1]).not.toBe(sys.inits[0]);
    expect(config(sys).helperId).toBe(sys.inits[1]);
  });
});

describe("stored services at an install", () => {
  const kept = "Stored services are kept only for users given with exactly the same agents as before. All others are deleted.";

  it.each([
    [
      "an uninstall kept the state",
      async (sys: FakeMachine, sum: string) => {
        await install(sys, script(answers(sum)), SOURCE);
        await uninstall(sys, script(answers("")), { keepState: true });
      },
    ],
    [
      "a first install was not finished",
      async (sys: FakeMachine, sum: string) => {
        sys.online = false;
        await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow("could not connect");
        sys.online = true;
      },
    ],
  ])("says before the question which are kept when %s", async (_what, earlier) => {
    const { sys, sum } = machine();
    await earlier(sys, sum);
    const talk = script(answers(sum));
    await install(sys, talk, SOURCE);
    const asked = talk.said.findIndex((line) => line.startsWith("Type yes"));
    expect(asked).toBeGreaterThanOrEqual(0);
    expect(talk.said.slice(0, asked)).toContain(kept);
  });

  it("says nothing of them at a clean first install", async () => {
    const { talk } = await installed();
    expect(talk.said).not.toContain(kept);
  });
});

describe("connections kept on the computer, at a later install", () => {
  const STATE = "/var/lib/wolfpack-helper/state.json";

  it.each([
    [
      JSON.stringify({ users: [{ user: "wolf-ada", services: [{ service: "posthog" }] }] }),
      "Connections kept on this computer: posthog for wolf-ada. The hub given here will see them.",
    ],
    ["{", "This computer has kept connections that cannot be listed. The hub given here will see them."],
  ])("are named, before the question, as what the hub given here will see", async (state, line) => {
    const { sys, sum } = await installed();
    await uninstall(sys, script(answers("")), { keepState: true });
    sys.put(STATE, { data: Buffer.from(state) });
    const talk = script(answers(sum));
    await install(sys, talk, SOURCE);
    const asked = talk.said.findIndex((said) => said.startsWith("Type yes"));
    expect(talk.said.slice(0, asked)).toContain(line);
  });

  it("does not name a connection of a user who is not given again with the same agents", async () => {
    const { sys, sum } = await installed();
    await uninstall(sys, script(answers("")), { keepState: true });
    const users = [
      { user: "wolf-ada", wolves: ["ada"], services: [{ service: "posthog" }] },
      { user: "wolf-bo", wolves: ["bo"], services: [{ service: "linear" }] },
    ];
    sys.put(STATE, { data: Buffer.from(JSON.stringify({ users })) });
    const talk = script(answers(sum));
    await install(sys, talk, SOURCE);
    expect(talk.said).toContain("Connections kept on this computer: posthog for wolf-ada. The hub given here will see them.");
  });

  it("does not name a connection of a user who is given again with other agents", async () => {
    const { sys, sum } = await installed();
    await uninstall(sys, script(answers("")), { keepState: true });
    const users = [{ user: "wolf-ada", wolves: ["ada", "cy"], services: [{ service: "posthog" }] }];
    sys.put(STATE, { data: Buffer.from(JSON.stringify({ users })) });
    const talk = script(answers(sum));
    await install(sys, talk, SOURCE);
    expect(talk.said.join("\n")).not.toContain("The hub given here will see them");
  });
});

describe("a connection test address that stopped answering", () => {
  const warning =
    "Warning: the helper could not connect to example.test:443, the address for the connection test. The other checks of the helper passed. To change that address, run uninstall --keep-state and then install again.";
  const pending = (sys: FakeMachine) => loadRecord(sys)!.pending;

  it("fails an update to a new version, and the way back finishes with a warning", async () => {
    const { sys } = await installed();
    const sum = upgrade(sys, "two");
    sys.online = false;
    const talk = script(answers(sum));
    await expect(update(sys, talk, { from: "/root/next" })).rejects.toThrow(
      "The change did not work: the helper could not connect to example.test:443. The code and settings were put back, and the previous version is running again.",
    );
    expect(talk.said).toContain(warning);
    expect(runningCode(sys)).toContain("one");
    expect(pending(sys)).toBeUndefined();
  });

  it("is named in status with the way to change it, and is not called a helper that does not work", async () => {
    const { sys } = await installed();
    sys.online = false;
    const talk = script({});
    await status(sys, talk);
    expect(talk.said).toContain(warning);
    expect(talk.said.join("\n")).not.toContain("Not working");
    sys.broken.add("one");
    sys.run("systemctl", ["restart", "wolfpack-helper.service"]);
    const broken = script({});
    await status(sys, broken);
    expect(broken.said.join("\n")).toContain("Not working: the helper does not answer.");
  });

  it("is a plain problem in status where that way to change the address does not apply", async () => {
    const notWorking = "Not working: the helper could not connect to example.test:443. Look at `journalctl -u wolfpack-helper`.";
    const first = machine();
    first.sys.online = false;
    await expect(install(first.sys, script(answers(first.sum)), SOURCE)).rejects.toThrow("not working");
    const unfinished = script({});
    await status(first.sys, unfinished);
    expect(unfinished.said).toContain(notWorking);
    expect(unfinished.said).not.toContain(warning);
    const { sys } = await installed();
    saveRecord(sys, { ...loadRecord(sys)!, removing: true });
    sys.online = false;
    const cut = script({});
    await status(sys, cut);
    expect(cut.said).toContain(notWorking);
    expect(cut.said).not.toContain(warning);
  });

  it("lets rollback --to finish an unfinished change", async () => {
    const { sys, sum } = await installed();
    sys.enrolAnswer = { helperId: "new-helper", hubKey: key.pem, helperKeyFingerprint: "f".repeat(64), held: [] };
    sys.online = false;
    await expect(enrol(sys, script({ fingerprint: key.fingerprint }))).rejects.toThrow("rollback --to");
    const talk = script({});
    await goTo(sys, versionOf(sum));
    await status(sys, talk);
    expect(pending(sys)).toBeUndefined();
  });

  it("does not excuse a way back on which something else is wrong, and keeps the first problem and the users", async () => {
    const { sys } = await installed();
    sys.addWolf("wolf-bo", 1002);
    sys.online = false;
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      const ran = run(command, args);
      if (command === "systemd-run") sys.broken.add("one");
      return ran;
    };
    const change = script(answers("", { "users your agents": "wolf-bo", "agent names": "bo" }));
    const error = await update(sys, change, { changeWolves: true }).catch((e: Error) => e.message);
    expect(error).toContain("The change did not work: the helper could not connect to example.test:443. ");
    expect(error).toContain("The previous version was put back but does not work either: the helper does not answer.");
    expect(error).toContain("wolf-ada (agents: ada).");
    expect(error).toContain("wolf-bo (agents: bo).");
    expect(change.said).not.toContain(warning);
    expect(pending(sys)).toBeDefined();
  });
});

describe("a helper that does not call the hub", () => {
  const line =
    "Run enrol with a new code from the hub: /usr/local/lib/wolfpack-helper/node /usr/local/lib/wolfpack-helper/install.mjs enrol. Until then the helper does not call the hub.";
  const LINK = "/var/lib/wolfpack-helper/link.json";
  const linked = (sys: FakeMachine) => {
    const { helperId, hostId, wolves } = config(sys);
    const bound = boundTo({ format: 1, helperId, hostId, wolves, hubKey: createPublicKey(key.pem) });
    sys.put(LINK, { data: Buffer.from(JSON.stringify({ format: 1, url: "https://hub.example.test", token: "made-up", bound })) });
  };
  const shown = async (sys: FakeMachine) => {
    const talk = script({});
    await status(sys, talk);
    return talk.said;
  };

  it("says after a first install and in status that enrol is needed", async () => {
    const { sys, talk } = await installed();
    expect(talk.said).toContain(line);
    expect(await shown(sys)).toContain(line);
    linked(sys);
    expect(await shown(sys)).not.toContain(line);
  });

  it("does not say it where enrol refuses: an unfinished first install or a cut-off uninstall", async () => {
    const first = machine();
    first.sys.online = false;
    await expect(install(first.sys, script(answers(first.sum)), SOURCE)).rejects.toThrow("not working");
    expect(await shown(first.sys)).not.toContain(line);
    const { sys } = await installed();
    sys.stuck.add("wolfpack-helper.service");
    await expect(uninstall(sys, script(answers("")), {})).rejects.toThrow("could not be stopped");
    expect(await shown(sys)).not.toContain(line);
  });

  it("says it after an update that finds nothing to change", async () => {
    const { sys } = await installed();
    const talk = script(answers(""));
    await update(sys, talk, { changeWolves: true });
    expect(talk.said.slice(talk.said.indexOf("That is what is running already. Nothing was changed."))).toContain(line);
  });

  it("says it after a change that was put back", async () => {
    const { sys } = await installed();
    const sum = upgrade(sys, "two");
    sys.broken.add("two");
    const talk = script(answers(sum));
    await expect(update(sys, talk, { from: "/root/next" })).rejects.toThrow("were put back");
    expect(talk.said).toContain(line);
  });

  it("says it again once the agents are changed, and not at an update that keeps the link", async () => {
    const { sys } = await installed();
    linked(sys);
    const newer = script(answers(upgrade(sys, "two")));
    await update(sys, newer, { from: "/root/next" });
    expect(newer.said).not.toContain(line);
    sys.addWolf("wolf-bo", 1002);
    const change = script(answers("", { "users your agents": "wolf-bo", "agent names": "bo" }));
    await update(sys, change, { changeWolves: true });
    expect(change.said).toContain(line);
    expect(await shown(sys)).toContain(line);
  });
});

describe("an uninstall that was cut off", () => {
  it("names --keep-state for as long as it is unfinished, when it was started with it", async () => {
    const { sys, sum } = await installed();
    sys.stuck.add("wolfpack-helper.service");
    await expect(uninstall(sys, script(answers("")), { keepState: true })).rejects.toThrow("then run uninstall --keep-state again.");
    const again = "An uninstall was not finished. Run uninstall --keep-state again first.";
    const talk = script({});
    await status(sys, talk);
    expect(talk.said).toContain(again);
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow(again);
    await expect(update(sys, script({}), { rollback: {} })).rejects.toThrow(again);
  });
});

it("closes an install that tidied up an unfinished change by naming the version", async () => {
  const { sys, sum } = await installed();
  const next = upgrade(sys, "two");
  const run = sys.run.bind(sys);
  sys.run = (command, args) => {
    if (command === "systemd-run") throw new Crash("stopped");
    return run(command, args);
  };
  await expect(runUpdate(sys, next)).rejects.toThrow("stopped");
  sys.run = run;
  const talk = script(answers(""));
  await install(sys, talk, SOURCE);
  expect(talk.said.slice(-2)).toEqual([
    `The unfinished change is tidied up. The helper is on version ${versionOf(sum)}. To change it, use update.`,
    "Run enrol with a new code from the hub: /usr/local/lib/wolfpack-helper/node /usr/local/lib/wolfpack-helper/install.mjs enrol. Until then the helper does not call the hub.",
  ]);
});

describe("an agent that spoils its own access test", () => {
  const warning = "wolf-ada could not reach the helper from its own account";

  it.each([
    ["stops its test process", (sys: FakeMachine) => sys.deaf.add("wolf-ada")],
    ["fills its socket", (sys: FakeMachine) => sys.flooded.add("wolf-ada")],
  ])("is warned about, and blocks no install, update or removal, when it %s", async (_what, spoil) => {
    const { sys, sum } = machine();
    spoil(sys);
    const first = script(answers(sum));
    await install(sys, first, SOURCE);
    expect(first.said.join("\n")).toContain(warning);
    await update(sys, script(answers(sys.release("two", "/root/next"))), { from: "/root/next" });
    expect(runningCode(sys)).toContain("two");
    sys.addWolf("wolf-bo", 1002);
    await update(sys, script(answers("", { "users your agents": "wolf-bo", "agent names": "bo" })), { changeWolves: true });
    expect(config(sys).wolves).toEqual([{ user: "wolf-bo", wolfIds: ["bo"] }]);
  });

  it("does not stall status, however many agents do it", async () => {
    const { sys, sum } = machine();
    const users = Array.from({ length: 20 }, (_, i) => `wolf-a${i}`);
    users.forEach((user, i) => sys.addWolf(user, 2000 + i));
    await install(sys, script(answers(sum, { "users your agents": users.join(","), "agent names": "" })), SOURCE);
    users.forEach((user) => sys.deaf.add(user));
    const start = sys.clock;
    const talk = script({});
    await status(sys, talk);
    expect(sys.clock - start).toBeLessThanOrEqual(30_000);
    expect(talk.said.join("\n")).toContain("wolf-a19 could not reach the helper");
  });
});

describe("the agents' sockets after an update", () => {
  const two = async () => {
    const { sys } = machine();
    sys.addWolf("wolf-bo", 1002);
    await install(sys, script(answers(sys.release("one"), { "users your agents": "wolf-ada,wolf-bo", "agent names": "" })), SOURCE);
    return { sys, next: sys.release("two", "/root/next") };
  };

  it.each([
    ["none is there", ["wolf-ada", "wolf-bo"].map((user) => ({ user, node: "none" as const }))],
    ["one has the wrong owner", [{ user: "wolf-bo", node: { uid: 0 } }]],
    ["one has the wrong group", [{ user: "wolf-bo", node: { gid: 0 } }]],
    ["one has the wrong mode", [{ user: "wolf-bo", node: { mode: 0o666 } }]],
  ])("goes back when %s", async (_what, faults) => {
    const { sys, next } = await two();
    sys.socketFaults.set("two", faults);
    await expect(runUpdate(sys, next)).rejects.toThrow("socket");
    expect(runningCode(sys)).toContain("one");
  });

  it("only warns about the user whose socket alone is missing", async () => {
    const { sys, next } = await two();
    sys.socketFaults.set("two", [{ user: "wolf-bo", node: "none" }]);
    const talk = script(answers(next));
    await update(sys, talk, { from: "/root/next" });
    expect(runningCode(sys)).toContain("two");
    expect(talk.said.join("\n")).toContain("Warning: wolf-bo has no socket");
  });
});

describe("a status answer past the limit", () => {
  it("is named as too long, not as no answer", async () => {
    const { sys } = await installed();
    sys.socket = async () => TOO_LONG;
    const talk = script({});
    await status(sys, talk);
    expect(talk.said.join("\n")).toContain("Not working: the helper's answer is over 4 MiB");
  });
});

const upgrade = (sys: FakeMachine, code: string) => sys.release(code, "/root/next");
const runUpdate = (sys: FakeMachine, sum: string) => update(sys, script(answers(sum)), { from: "/root/next" });
const versionOf = (sum: string) => sum.slice(0, 16);
const goTo = (sys: FakeMachine, to: string) => update(sys, script(answers("")), { rollback: { to } });

describe("update and rollback", () => {
  it("switches to the new version and keeps the helper's state", async () => {
    const { sys } = await installed();
    const id = config(sys).helperId;
    await runUpdate(sys, upgrade(sys, "two"));
    expect(runningCode(sys)).toContain("two");
    expect(config(sys).helperId).toBe(id);
    expect(sys.inits).toHaveLength(1);
  });

  it("goes back by itself when the new version does not work", async () => {
    const { sys } = await installed();
    const before = sys.snapshot();
    const sum = upgrade(sys, "two");
    sys.broken.add("two");
    sys.groups.set("sudo", { gid: 27, members: new Set(["wolf-ada"]) });
    const talk = script(answers(sum));
    await expect(update(sys, talk, { from: "/root/next" })).rejects.toThrow("the previous version is running again");
    expect(talk.said).toContain('WARNING: "wolf-ada" has or can get administrator rights: it is in the group "sudo".');
    sys.groups.delete("sudo");
    expect(sys.snapshot()).toEqual(before);
  });

  it("rollback alone names the running and the kept version and the command, and changes nothing", async () => {
    const { sys, sum } = await installed();
    const next = upgrade(sys, "two");
    await runUpdate(sys, next);
    const before = sys.snapshot();
    const talk = script({});
    await update(sys, talk, { rollback: {} });
    const said = talk.said.join("\n");
    expect(said).toContain(`Version ${versionOf(next)} is running, and version ${versionOf(sum)} is kept.`);
    expect(said).toContain(`install.mjs rollback --to ${versionOf(sum)}`);
    expect(sys.snapshot()).toEqual(before);
  });

  it("goes to the named version, and stays there wherever it stopped and however often it is run", async () => {
    let to = "";
    const points = await interruptedEverywhere(
      async () => {
        const { sys, sum } = await installed();
        await runUpdate(sys, upgrade(sys, "two"));
        to = versionOf(sum);
        return sys;
      },
      (sys) => goTo(sys, to),
      async (sys, at) => {
        await goTo(sys, to);
        await goTo(sys, to);
        expect(runningCode(sys), `stopped at ${at}`).toContain("one");
      },
    );
    expect(points).toBeGreaterThan(8);
  });

  it("refuses a version that is not kept and changes nothing", async () => {
    const { sys } = await installed();
    await runUpdate(sys, upgrade(sys, "two"));
    const before = sys.snapshot();
    await expect(goTo(sys, "0".repeat(16))).rejects.toThrow(`Version ${"0".repeat(16)} is not kept`);
    expect(sys.snapshot()).toEqual(before);
  });

  it("changes the list of agents' users without new files", async () => {
    const { sys } = await installed();
    sys.addWolf("wolf-bo", 1002);
    const id = config(sys).helperId;
    const gid = sys.groups.get("wfh-wolf-ada")!.gid;
    const talk = script(answers("", { "users your agents": "wolf-bo", "agent names": "bo" }));
    await update(sys, talk, { changeWolves: true });
    expect(sys.groups.get("wfh-wolf-ada")).toMatchObject({ gid, members: new Set() });
    expect(talk.said.join("\n")).toContain("stay, empty: wfh-wolf-ada");
    expect(config(sys).wolves).toEqual([{ user: "wolf-bo", wolfIds: ["bo"] }]);
    expect(config(sys).helperId).toBe(id);
    expect([...sys.groups.get("wfh-wolf-bo")!.members]).toEqual(["wolf-bo"]);
  });

  it("never records a version it has already deleted, wherever an update stops", async () => {
    let sum = "";
    await interruptedEverywhere(
      async () => {
        const { sys } = await installed();
        await runUpdate(sys, upgrade(sys, "two"));
        sum = upgrade(sys, "three");
        return sys;
      },
      (sys) => runUpdate(sys, sum),
      async (sys, at) => {
        const record = JSON.parse(sys.read("/var/lib/wolfpack-helper-install/install.json").toString());
        for (const version of [record.done.version, record.previous]) {
          expect(sys.stat(`/usr/local/lib/wolfpack-helper/versions/${version}`), `stopped at ${at}`).toBeDefined();
        }
      },
    );
  });

  const toBoth = { "users your agents": "wolf-ada,wolf-bo" };
  const toBo = { "users your agents": "wolf-bo" };
  type Act = (sys: FakeMachine) => Promise<void>;
  const secondUpdate = async (): Promise<[FakeMachine, Act]> => {
    const { sys } = await installed();
    await runUpdate(sys, upgrade(sys, "two"));
    const sum = upgrade(sys, "three");
    return [sys, (s) => runUpdate(s, sum)];
  };
  const rollback = async (): Promise<[FakeMachine, Act]> => {
    const { sys, sum } = await installed();
    await runUpdate(sys, upgrade(sys, "two"));
    return [sys, (s) => goTo(s, versionOf(sum))];
  };
  const changeWolves = (to: Record<string, string>, start: Record<string, string>) => async (): Promise<[FakeMachine, Act]> => {
    const { sys } = await installed();
    sys.addWolf("wolf-bo", 1002);
    if (Object.keys(start).length) await update(sys, script(answers("", start)), { changeWolves: true });
    return [sys, (s) => update(s, script(answers("", to)), { changeWolves: true })];
  };

  it.each([
    ["a second update", secondUpdate],
    ["a rollback", rollback],
    ["adding an agent", changeWolves(toBoth, {})],
    ["replacing an agent", changeWolves(toBo, {})],
    ["removing an agent", changeWolves(toBo, toBoth)],
  ])("leaves the old or the new complete state when %s stops at any point and is run again", async (_what, prepare) => {
    const [first, firstAct] = await prepare();
    const before = first.snapshot();
    await firstAct(first);
    const whole = [before, first.snapshot()].map((s) => JSON.stringify(s));
    let act: Act;
    const points = await interruptedEverywhere(
      async () => {
        const [sys, next] = await prepare();
        act = next;
        return sys;
      },
      (sys) => act(sys),
      async (sys, at) => {
        await act(sys);
        expect(whole, `stopped at ${at}`).toContain(JSON.stringify(sys.snapshot()));
      },
    );
    expect(points).toBeGreaterThan(8);
  });

  it("is at the old or the new complete version after stopping at any point and running again", async () => {
    let sum = "";
    let first = "";
    const points = await interruptedEverywhere(
      async () => {
        const m = await installed();
        first = versionOf(m.sum);
        sum = upgrade(m.sys, "two");
        return m.sys;
      },
      (sys) => runUpdate(sys, sum),
      async (sys, at) => {
        await runUpdate(sys, sum);
        expect(runningCode(sys), `stopped at ${at}`).toContain("two");
        await goTo(sys, first);
        expect(runningCode(sys), `stopped at ${at}`).toContain("one");
      },
    );
    expect(points).toBeGreaterThan(8);
  });
});

describe("confirmation on the computer", () => {
  const LIB = "/usr/local/lib/wolfpack-helper";
  const SOCKET = "wolfpack-helper-confirm.socket";
  const SOCK = "/run/wolfpack-helper-confirm.sock";
  const left = (sys: FakeMachine) => [`/etc/systemd/system/${SOCKET}`, `${LIB}/confirm`, `${LIB}/confirm.mjs`, SOCK].filter((path) => sys.files.has(path));
  const before = async () => {
    const m = await installed();
    m.sys.withoutConfirmation(versionOf(m.sum));
    return m;
  };
  const runConfirm = async (sys: FakeMachine) => {
    const said: string[] = [];
    const socket = new PassThrough() as unknown as Socket;
    queueMicrotask(() => socket.emit("error", new Error("no helper here")));
    await confirm(["list"], {
      sys,
      script: sys.realpath(`${LIB}/confirm.mjs`),
      node: sys.realpath(`${LIB}/node`),
      socket: SOCK,
      terminal: true,
      columns: 200,
      say: (line) => void said.push(line),
      ask: async () => undefined,
      now: () => 0,
      randomInt: () => 0,
      connect: () => socket,
      connectMs: 1000,
      replyMs: 1000,
    });
    return said.join("\n");
  };

  it("installs the program, a root-only socket and a launcher that only root can change", async () => {
    const { sys } = await installed();
    expect(left(sys)).toHaveLength(4);
    expect(sys.stat(SOCK)).toMatchObject({ uid: 0, mode: 0o600 });
    expect(sys.stat(`${LIB}/confirm`)).toMatchObject({ uid: 0, mode: 0o755 });
    expect(sys.running.has(SOCKET)).toBe(true);
    expect(sys.misordered).toEqual([]);
  });

  it("installs a layout of links that the confirm program accepts", async () => {
    const { sys } = await installed();
    expect(await runConfirm(sys)).toBe("The helper could not be reached. Nothing was changed.");
  });

  it("refuses when others could change a version's files, and names the fix", async () => {
    const { sys } = await installed();
    const next = upgrade(sys, "two");
    const folder = `${LIB}/versions/${versionOf(next)}`;
    const rename = sys.rename.bind(sys);
    sys.rename = (from, to) => {
      rename(from, to);
      if (to === folder) sys.files.get(folder)!.mode = 0o775;
    };
    await expect(runUpdate(sys, next)).rejects.toThrow(`chown root:root ${folder} && chmod 755 ${folder}`);
    expect(runningCode(sys)).toContain("one");
  });

  it("refuses before anything changes when others could replace the socket's folder", async () => {
    const { sys, sum } = machine();
    sys.files.get("/run")!.mode = 0o777;
    const start = sys.snapshot();
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow("chown root:root /run && chmod 755 /run");
    expect(sys.snapshot()).toEqual(start);
  });

  it("stops the socket before the service at an update and at an uninstall, and leaves nothing of it", async () => {
    const { sys } = await installed();
    await runUpdate(sys, upgrade(sys, "two"));
    expect(sys.misordered).toEqual([]);
    await uninstall(sys, script(answers("")), {});
    expect(sys.misordered).toEqual([]);
    expect(left(sys)).toEqual([]);
    expect(sys.running.has(SOCKET)).toBe(false);
    expect(sys.stat(LIB)).toBeUndefined();
  });

  it("deletes nothing when the socket cannot be stopped", async () => {
    const { sys } = await installed();
    sys.stuck.add(SOCKET);
    await expect(uninstall(sys, script(answers("")), {})).rejects.toThrow(`${SOCKET} could not be stopped`);
    expect(left(sys)).toHaveLength(4);
  });

  it("starts the socket in order when run again after stopping at any point of an install, update or uninstall", async () => {
    for (const act of [
      async (sys: FakeMachine) => void (await runUpdate(sys, upgrade(sys, "two"))),
      (sys: FakeMachine) => uninstall(sys, script(answers("")), {}),
    ]) {
      await interruptedEverywhere(
        async () => (await installed()).sys,
        act,
        async (sys, at) => {
          await act(sys);
          expect(sys.misordered, `stopped at ${at}`).toEqual([]);
          expect(left(sys).length, `stopped at ${at}`).toBe(sys.running.has(SOCKET) ? 4 : 0);
        },
      );
    }
  });

  it("puts a version without confirmation back with nothing of the socket when the update to one with it fails", async () => {
    const { sys } = await before();
    const start = sys.snapshot();
    const next = upgrade(sys, "two");
    sys.broken.add("two");
    await expect(runUpdate(sys, next)).rejects.toThrow("the previous version is running again");
    expect(left(sys)).toEqual([]);
    expect(sys.misordered).toEqual([]);
    expect(sys.snapshot()).toEqual(start);
  });

  it("has nothing of the socket left wherever going back to a version without confirmation stops", async () => {
    let first = "";
    const points = await interruptedEverywhere(
      async () => {
        const { sys, sum } = await before();
        first = sum;
        sys.broken.add("two");
        upgrade(sys, "two");
        return sys;
      },
      (sys) =>
        runUpdate(sys, upgrade(sys, "two")).catch((e: unknown) => {
          if (e instanceof Crash) throw e;
        }),
      async (sys, at) => {
        if (sys.realpath(`${LIB}/current`) === `${LIB}/versions/${versionOf(first)}`) expect(left(sys), `stopped at ${at}`).toEqual([]);
      },
    );
    expect(points).toBeGreaterThan(20);
  });

  it("refuses to roll back to a version without confirmation, and says so when asked what is kept", async () => {
    const { sys, sum } = await before();
    await runUpdate(sys, upgrade(sys, "two"));
    const start = sys.snapshot();
    const refusal = `Version ${versionOf(sum)} has no confirmation on the computer, so it is not put back. Nothing was changed.`;
    await expect(goTo(sys, versionOf(sum))).rejects.toThrow(refusal);
    const talk = script({});
    await update(sys, talk, { rollback: {} });
    expect(talk.said).toEqual([refusal]);
    expect(sys.snapshot()).toEqual(start);
  });

  it("refuses to update to a bundle without confirmation, and changes nothing", async () => {
    const { sys } = await installed();
    upgrade(sys, "two");
    const rows = sys.read("/root/next/SHA256SUMS").toString().split("\n");
    const old = Buffer.from(rows.filter((row) => !row.endsWith("confirm.mjs") && !row.endsWith(SOCKET)).join("\n"));
    for (const name of ["confirm.mjs", SOCKET]) sys.files.delete(`/root/next/${name}`);
    sys.put("/root/next/SHA256SUMS", { data: old });
    const start = sys.snapshot();
    const sum = createHash("sha256").update(old).digest("hex");
    await expect(runUpdate(sys, sum)).rejects.toThrow("has no confirmation on the computer, so it is not installed.");
    expect(sys.snapshot()).toEqual(start);
  });

  const cutOff = async (sys: FakeMachine) => {
    sys.addWolf("wolf-bo", 1002);
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      if (command === "systemd-run") throw new Crash("stopped");
      return run(command, args);
    };
    const change = script(answers("", { "users your agents": "wolf-bo", "agent names": "bo" }));
    await expect(update(sys, change, { changeWolves: true })).rejects.toThrow("stopped");
    sys.run = run;
  };

  it("says that an unfinished change was undone, not that nothing was changed, when it then refuses", async () => {
    const { sys } = await installed();
    await cutOff(sys);
    upgrade(sys, "two");
    const refused = await runUpdate(sys, "0".repeat(64)).catch((e: Error) => e.message);
    expect(refused).toContain("does not match the files in the folder. The unfinished change was undone, and nothing else was changed.");
    expect(refused).not.toContain("Nothing was changed");
  });

  it("refuses that rollback before it undoes an unfinished change, so nothing is changed", async () => {
    const { sys, sum } = await before();
    await runUpdate(sys, upgrade(sys, "two"));
    await cutOff(sys);
    const start = sys.snapshot();
    await expect(goTo(sys, versionOf(sum))).rejects.toThrow("Nothing was changed.");
    expect(sys.snapshot()).toEqual(start);
  });

  it("leaves the helper running when the way back would meet the same refusal of its program", async () => {
    const { sys, sum } = await installed();
    const folder = `${LIB}/versions/${versionOf(sum)}`;
    sys.files.get(folder)!.mode = 0o775;
    sys.addWolf("wolf-bo", 1002);
    const change = script(answers("", { "users your agents": "wolf-ada,wolf-bo", "agent names": "" }));
    await expect(update(sys, change, { changeWolves: true })).rejects.toThrow(`chmod 755 ${folder}`);
    expect(runningCode(sys)).toContain("one");
  });

  it.each([
    ["its socket is stopped", (sys: FakeMachine) => sys.running.delete(SOCKET)],
    ["the socket file is gone", (sys: FakeMachine) => sys.files.delete(SOCK)],
    ["others can open it", (sys: FakeMachine) => (sys.files.get(SOCK)!.mode = 0o660)],
    ["it is not root's", (sys: FakeMachine) => (sys.files.get(SOCK)!.uid = 1001)],
  ])("says in status that nothing can be confirmed when %s", async (_what, spoil) => {
    const { sys } = await installed();
    spoil(sys);
    const talk = script({});
    await status(sys, talk);
    expect(talk.said.join("\n")).toContain("Not working: the socket for confirming changes, which only root can open, is missing or not safe");
  });

  it("names the missing socket in status also when the helper does not answer", async () => {
    const { sys } = await installed();
    sys.running.clear();
    const talk = script({});
    await status(sys, talk);
    expect(talk.said.join("\n")).toContain("Nothing can be confirmed: the socket for confirming changes");
  });

  it("does not call an update done while the socket is missing", async () => {
    const { sys } = await installed();
    const next = upgrade(sys, "two");
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      const ran = run(command, args);
      if (args[0] === "restart" && runningCode(sys)?.includes("two")) sys.files.delete(SOCK);
      return ran;
    };
    await expect(runUpdate(sys, next)).rejects.toThrow("the socket for confirming changes");
    expect(runningCode(sys)).toContain("one");
  });
});

describe("a unit file that is missing", () => {
  it("is installed by a second update to the same version, and the kept version stays", async () => {
    const { sys, sum } = await installed();
    const next = upgrade(sys, "two");
    await runUpdate(sys, next);
    const unit = "/etc/systemd/system/wolfpack-helper-confirm.socket";
    sys.files.delete(unit);
    await runUpdate(sys, next);
    expect(sys.stat(unit)).toBeDefined();
    const talk = script({});
    await update(sys, talk, { rollback: {} });
    expect(talk.said.join("\n")).toContain(`version ${versionOf(sum)} is kept`);
  });
});

describe("an admin's own changes", () => {
  it("stops the uninstall when the helper cannot be stopped", async () => {
    const { sys } = await installed();
    sys.stuck.add("wolfpack-helper.service");
    await expect(uninstall(sys, script(answers("")), {})).rejects.toThrow("wolfpack-helper.service could not be stopped");
    expect(sys.stat("/var/lib/wolfpack-helper/state.json")).toBeDefined();
  });

  it("leaves files the installer did not put there, and names them", async () => {
    const { sys } = await installed();
    sys.put("/etc/wolfpack-helper/notes.txt", {});
    sys.put("/usr/local/lib/wolfpack-helper/mine.sh", {});
    const talk = script(answers(""));
    await uninstall(sys, talk, {});
    expect(talk.said.join("\n")).toContain("/usr/local/lib/wolfpack-helper/mine.sh, /etc/wolfpack-helper/notes.txt");
    expect(sys.stat("/etc/wolfpack-helper/notes.txt")).toBeDefined();
    expect(sys.stat("/etc/wolfpack-helper/config.json")).toBeUndefined();
    expect(sys.stat("/usr/local/lib/wolfpack-helper/versions")).toBeUndefined();
  });

  it("creates a new key when the kept state folder is gone", async () => {
    const { sys, sum } = await installed();
    const id = config(sys).helperId;
    await uninstall(sys, script(answers("")), { keepState: true });
    sys.remove("/var/lib/wolfpack-helper");
    await install(sys, script(answers(sum)), SOURCE);
    expect(sys.inits).toHaveLength(2);
    expect(config(sys).helperId).not.toBe(id);
  });

  it("still updates after an agent's user was deleted, and says so", async () => {
    const { sys } = await installed();
    sys.users.delete("wolf-ada");
    sys.processes.clear();
    const talk = script(answers(upgrade(sys, "two")));
    await update(sys, talk, { from: "/root/next" });
    expect(runningCode(sys)).toContain("two");
    expect(talk.said.join("\n")).toContain("The user wolf-ada no longer exists");
  });

  it("judges access by the agent service's own process, whatever another process calls itself", async () => {
    const { sys } = await installed();
    sys.processes.set("42", { uid: 1001, groups: [...sys.processes.get("6001")!.groups] });
    sys.processes.get("6001")!.groups = [];
    const talk = script({});
    await status(sys, talk);
    expect(talk.said.join("\n")).toContain("wolf-ada has not picked up its access yet");
  });
});

describe("a change that removes an agent", () => {
  const toBo = { "users your agents": "wolf-bo", "agent names": "bo" };
  const warning =
    "The change deletes any services stored for these Linux users. They are not brought back if the change fails or is undone, and must be set up again: ";
  const lost = `${warning}wolf-ada (agents: ada)`;
  const gone = "may have been deleted: check them and set them up again if they are missing. Users:";

  const changed = async (start: Record<string, string>, to: Record<string, string>) => {
    const { sys, sum } = machine();
    sys.addWolf("wolf-bo", 1002);
    await install(sys, script(answers(sum, start)), SOURCE);
    const talk = script(answers("", to));
    await update(sys, talk, { changeWolves: true });
    return talk.said;
  };
  const both = { "users your agents": "wolf-ada,wolf-bo" };
  const two = { "Agent names on wolf-ada": "ada,cy" };

  it.each([
    ["an agent moves to another user", { ...both, ...two }, { ...both, "Agent names on wolf-bo": "bo,cy" }, "wolf-ada (agents: ada, cy); wolf-bo (agents: bo)"],
    ["a user gets a second agent", {}, two, "wolf-ada (agents: ada)"],
    ["a user loses one of its agents", two, {}, "wolf-ada (agents: ada, cy)"],
    ["a user is no longer listed", both, {}, "wolf-bo (agents: bo)"],
  ])("names the users whose stored services go, before the question, when %s", async (_what, start, to, named) => {
    const said = await changed(start, to);
    const asked = said.findIndex((line) => line.startsWith("Type yes"));
    expect(asked).toBeGreaterThanOrEqual(0);
    expect(said.slice(0, asked)).toContain(`${warning}${named}.`);
  });

  it("warns of no loss when users are only listed in another order", async () => {
    const said = await changed({ ...both, ...two }, { "users your agents": "wolf-bo,wolf-ada", "Agent names on wolf-ada": "cy,ada" });
    expect(said).toContain("The helper is installed and working.");
    expect(said.join("\n")).not.toContain("deletes any services");
  });

  it("says before the admin agrees that stored services may be lost, and changes nothing on no", async () => {
    const { sys } = await installed();
    sys.addWolf("wolf-bo", 1002);
    const before = sys.snapshot();
    const talk = script(answers("", { ...toBo, "Type yes": "no" }));
    await expect(update(sys, talk, { changeWolves: true })).rejects.toThrow("Stopped");
    const asked = talk.said.findIndex((line) => line.startsWith("Type yes"));
    expect(talk.said.slice(0, asked).join("\n")).toContain(lost);
    expect(sys.snapshot()).toEqual(before);
  });

  it("does not claim everything was undone when it fails", async () => {
    const { sys } = await installed();
    sys.addWolf("wolf-bo", 1002);
    const run = sys.run.bind(sys);
    let first = true;
    sys.run = (command, args) => {
      if (command !== "systemd-run" || !first) return run(command, args);
      first = false;
      return { status: 1, stdout: "" };
    };
    const error = await update(sys, script(answers("", toBo)), { changeWolves: true }).catch((e: Error) => e.message);
    expect(error).toContain("the previous version is running again");
    expect(error).toContain(`Services stored for these Linux users ${gone} wolf-ada (agents: ada).`);
    expect(error).toContain(`Services stored for these Linux users since that change ${gone} wolf-bo (agents: bo).`);
    expect(error).not.toContain("was undone");
  });

  const goBackFromCutOff = async () => {
    const { sys, sum } = await installed();
    sys.addWolf("wolf-bo", 1002);
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      if (command === "systemd-run") throw new Crash("stopped");
      return run(command, args);
    };
    await expect(update(sys, script(answers("", toBo)), { changeWolves: true })).rejects.toThrow("stopped");
    sys.run = run;
    const talk = script(answers(""));
    await update(sys, talk, { rollback: { to: versionOf(sum) } });
    return talk.said;
  };

  it("warns that going back deletes what was stored since the unfinished change", async () => {
    expect(await goBackFromCutOff()).toContain(
      "Going back deletes any services stored since the unfinished change for these Linux users: wolf-bo (agents: bo).",
    );
  });

  it("says after an unfinished change only that stored services may be gone", async () => {
    expect(await goBackFromCutOff()).toContain(`Services stored for these Linux users ${gone} wolf-ada (agents: ada).`);
  });
});

it("never shows Protected or Shared as a label, at an install or in status", async () => {
  const { sys, sum } = machine();
  const talk = script(answers(sum, { "agent names": "ada,cy" }));
  await install(sys, talk, SOURCE);
  await status(sys, talk);
  expect(talk.said.join("\n").replaceAll("Not protected", "")).not.toMatch(/\b(Protected|Shared)\b/);
});

describe("the administrator warning", () => {
  const LIMIT =
    "The check for administrator rights looks only at the groups root, sudo, wheel, admin, docker and lxd and at user number 0. It does not see sudo rules for single accounts, polkit rules or other ways to get administrator rights.";
  const inGroup = (name: string) => `WARNING: "wolf-ada" has or can get administrator rights: it is in the group "${name}".`;
  const said = async (sys: FakeMachine) => {
    const talk = script({});
    await status(sys, talk);
    return talk.said;
  };

  it.each(["root", "sudo", "wheel", "admin", "docker"])("warns, and still installs, for a member of the group %s", async (name) => {
    const { sys, sum } = machine();
    sys.groups.set(name, { gid: 27, members: new Set(["wolf-ada"]) });
    const talk = script(answers(sum));
    await install(sys, talk, SOURCE);
    expect(runningCode(sys)).toContain("one");
    expect(talk.said).toContain(inGroup(name));
    expect(talk.said).toContain(LIMIT);
  });

  it("asks the system at that moment, and knows a primary group and user number 0", async () => {
    const { sys, talk } = await installed();
    expect(talk.said.join("\n")).not.toContain("has or can get");
    expect(talk.said).toContain(LIMIT);
    sys.groups.set("wheel", { gid: 10, members: new Set() });
    sys.users.get("wolf-ada")!.gid = 10;
    expect(await said(sys)).toContain(inGroup("wheel"));
    Object.assign(sys.users.get("wolf-ada")!, { uid: 0, gid: 1001 });
    expect(await said(sys)).toContain('WARNING: "wolf-ada" has or can get administrator rights: it has user number 0.');
  });

  it("warns at an update and when a wolf is added", async () => {
    const { sys } = await installed();
    sys.addWolf("wolf-cy", 1002);
    sys.groups.set("sudo", { gid: 27, members: new Set(["wolf-ada"]) });
    const newer = script(answers(upgrade(sys, "two")));
    await update(sys, newer, { from: "/root/next" });
    expect(newer.said).toContain(inGroup("sudo"));
    sys.groups.set("wheel", { gid: 10, members: new Set(["wolf-cy"]) });
    const more = script(answers("", { "users your agents": "wolf-ada,wolf-cy" }));
    await update(sys, more, { changeWolves: true });
    expect(more.said).toContain('WARNING: "wolf-cy" has or can get administrator rights: it is in the group "wheel".');
  });

  const couldNot = 'WARNING: Couldn\'t check whether "wolf-ada" has administrator rights.';

  it("knows a group that the list of groups leaves out, by the account's group numbers", async () => {
    const { sys } = await installed();
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      if (command === "id") return { status: 0, stdout: "1001 5000\n" };
      if (command === "getent" && args.join() === "group,wheel") return { status: 0, stdout: "wheel:x:5000:\n" };
      return run(command, args);
    };
    expect(await said(sys)).toContain(inGroup("wheel"));
  });

  it.each([
    ["answers with another spelling", { status: 0, stdout: "Wheel:x:5000:\n" }],
    ["fails", { status: 1, stdout: "" }],
  ])("says it couldn't check when the lookup of a group by name %s", async (_name, answer) => {
    const { sys } = await installed();
    const run = sys.run.bind(sys);
    sys.run = (command, args) => (command === "getent" && args.join() === "group,wheel" ? answer : run(command, args));
    expect(await said(sys)).toContain(couldNot);
  });

  it("looks up an account that the list of accounts leaves out, and warns of user number 0", async () => {
    const { sys } = await installed();
    sys.unlisted.add("wolf-ada");
    sys.users.get("wolf-ada")!.uid = 0;
    const lines = await said(sys);
    expect(lines).toContain('WARNING: "wolf-ada" has or can get administrator rights: it has user number 0.');
    expect(lines).not.toContain(couldNot);
  });

  it.each([
    ["fails", { status: 1, stdout: "wolf-ada:x:1001:1001::/home/wolf-ada:/bin/sh\n" }],
    ["answers with another name", { status: 0, stdout: "Wolf-ada:x:1001:1001::/home/wolf-ada:/bin/sh\n" }],
  ])("says it couldn't check when the lookup of a single account %s", async (_name, answer) => {
    const { sys } = await installed();
    sys.unlisted.add("wolf-ada");
    const run = sys.run.bind(sys);
    sys.run = (command, args) => (command === "getent" && args.join() === "passwd,wolf-ada" ? answer : run(command, args));
    expect(await said(sys)).toContain(couldNot);
  });

  it("never asks getent or id about a user name that begins with a dash", () => {
    const { sys } = machine();
    sys.users.set("-x", { uid: 1500 });
    const asked: string[] = [];
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      asked.push(...args);
      return run(command, args);
    };
    expect(adminWarnings(sys, ["-x"])).toContain('WARNING: Couldn\'t check whether "-x" has administrator rights.');
    expect(asked).not.toContain("-x");
  });

  it("says it couldn't check when the account's group numbers cannot be read", async () => {
    const { sys } = await installed();
    const run = sys.run.bind(sys);
    sys.run = (command, args) => (command === "id" ? { status: 1, stdout: "" } : run(command, args));
    expect(await said(sys)).toContain(couldNot);
  });

  it("says it couldn't check, and nothing about having none, when the groups cannot be read", async () => {
    const { sys } = await installed();
    const run = sys.run.bind(sys);
    sys.run = (command, args) => (command === "getent" && args.join() === "group" ? { status: 2, stdout: "" } : run(command, args));
    const lines = await said(sys);
    expect(lines).toContain(couldNot);
    const ownSentence = "This only protects when the wolf's account has no administrator rights.";
    expect(lines.filter((line) => line !== ownSentence).join("\n")).not.toMatch(/no administrator/i);
    sys.users.get("wolf-ada")!.uid = 0;
    const asRoot = await said(sys);
    expect(asRoot).toContain('WARNING: "wolf-ada" has or can get administrator rights: it has user number 0.');
    expect(asRoot).toContain(couldNot);
  });
});

describe("going back from an unfinished change", () => {
  it("warns and asks before restarting an agent, and restarts nobody on no", async () => {
    const { sys, sum } = await installed();
    sys.addWolf("wolf-bo", 1002);
    const run = sys.run.bind(sys);
    sys.run = (command, args) => {
      if (command === "systemd-run") throw new Crash("stopped");
      return run(command, args);
    };
    const change = script(answers("", { "users your agents": "wolf-bo", "agent names": "bo" }));
    await expect(update(sys, change, { changeWolves: true })).rejects.toThrow("stopped");
    sys.run = run;
    sys.processes.get("6001")!.groups = [];
    sys.restarts.length = 0;
    const talk = script(answers("", { "Type yes": "no" }));
    const stopped = await update(sys, talk, { rollback: { to: versionOf(sum) } }).catch((e: Error) => e.message);
    expect(stopped).toContain("The change is not finished");
    expect(stopped).toContain("The helper is running, with some or all of the new files and settings");
    expect(stopped).toContain(`/usr/local/lib/wolfpack-helper/node /usr/local/lib/wolfpack-helper/install.mjs rollback --to ${versionOf(sum)}`);
    expect(stopped).not.toContain("Nothing was changed");
    expect(talk.said.join("\n")).toContain("wolfd@ada.service");
    expect(talk.said.join("\n")).not.toContain("Before anything is changed");
    expect(sys.restarts).toEqual([]);
    await goTo(sys, versionOf(sum));
    expect(config(sys).wolves).toEqual([{ user: "wolf-ada", wolfIds: ["ada"] }]);
    expect([...sys.groups.get("wfh-wolf-bo")!.members]).toEqual([]);
  });
});

describe("groups with someone else in them", () => {
  it.each(["wfh-wolf-ada", "wolfpack-helper"])("refuses to update while %s has an unexpected member, naming it", async (name) => {
    const { sys } = await installed();
    const sum = upgrade(sys, "two");
    sys.groups.get(name)!.members.add("eve");
    const before = sys.snapshot();
    await expect(runUpdate(sys, sum)).rejects.toThrow(`${name} has members that do not belong there: eve`);
    expect(sys.snapshot().files).toEqual(before.files);
  });

  it.each(["wfh-wolf-ada", "wolfpack-helper"])("refuses to update while %s is another account's primary group", async (name) => {
    const { sys } = await installed();
    const sum = upgrade(sys, "two");
    sys.users.set("eve", { uid: 1500, gid: sys.groups.get(name)!.gid });
    const before = sys.snapshot();
    await expect(runUpdate(sys, sum)).rejects.toThrow(`${name} has members that do not belong there: eve`);
    expect(sys.snapshot().files).toEqual(before.files);
  });

  it("warns in status about each group with someone else in it", async () => {
    const { sys } = await installed();
    sys.groups.get("wfh-wolf-ada")!.members.add("eve");
    sys.users.set("mallory", { uid: 1501, gid: sys.groups.get("wolfpack-helper")!.gid });
    const talk = script({});
    await status(sys, talk);
    const said = talk.said.join("\n");
    expect(said).toContain("The group wfh-wolf-ada has members that do not belong there: eve");
    expect(said).toContain("The group wolfpack-helper has members that do not belong there: mallory");
  });

  it("refuses to take over a kept group that someone was added to", async () => {
    const { sys, sum } = await installed();
    await uninstall(sys, script(answers("")), {});
    sys.groups.get("wfh-wolf-ada")!.members.add("eve");
    const before = sys.snapshot();
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow("wfh-wolf-ada has members that do not belong there: eve");
    expect(sys.snapshot()).toEqual(before);
  });
});

describe("one installer run at a time", () => {
  const LOCK = "/run/wolfpack-helper-install.lock";

  it.each<[string, (sys: FakeMachine, sum: string) => Promise<void>]>([
    ["install", (sys, sum) => install(sys, script(answers(sum)), SOURCE)],
    ["update", (sys) => update(sys, script(answers("")), { changeWolves: true })],
    ["rollback", (sys) => update(sys, script(answers("")), { rollback: {} })],
    ["enrol", (sys) => enrol(sys, script(answers("")))],
    ["uninstall", (sys) => uninstall(sys, script(answers("")), {})],
  ])("refuses %s while another run holds the lock, and changes nothing", async (_, run) => {
    const { sys, sum } = await installed();
    sys.locks.add(LOCK);
    const before = sys.snapshot();
    await expect(run(sys, sum)).rejects.toThrow("Another run of this installer is still going.");
    expect(sys.snapshot()).toEqual(before);
  });

  it("shows the status while another run holds the lock", async () => {
    const { sys } = await installed();
    sys.locks.add(LOCK);
    const talk = script({});
    await status(sys, talk);
    expect(talk.said).toContain("Working.");
  });

  it("gives the lock back after a run, a refusal and a crash", async () => {
    const { sys } = await installed();
    expect(sys.locked).toBe(false);
    await expect(update(sys, script({}), {})).rejects.toThrow("Say what to change");
    expect(sys.locked).toBe(false);
    sys.steps = 0;
    sys.crashAt = 1;
    await expect(uninstall(sys, script(answers("")), {})).rejects.toThrow(Crash);
    expect(sys.locked).toBe(false);
  });
});

describe("an installation record this installer cannot read", () => {
  const RECORD = "/var/lib/wolfpack-helper-install/install.json";
  it.each<[string, (record: { done: { wolves: object[] } }) => string]>([
    ["is damaged", () => "{"],
    ["is from an older test install", (record) => JSON.stringify({ ...record, done: { ...record.done, admins: [], declared: [] } })],
    [
      "has a wolf from an older test install",
      (record) => JSON.stringify({ ...record, done: { ...record.done, wolves: record.done.wolves.map((wolf) => ({ ...wolf, folders: [] })) } }),
    ],
    ["has a newer format", (record) => JSON.stringify({ ...record, format: 2 })],
  ])("is refused by install, update and uninstall, which change nothing, when it %s", async (_what, spoil) => {
    const { sys, sum } = await installed();
    sys.put(RECORD, { data: Buffer.from(spoil(JSON.parse(sys.read(RECORD).toString()))) });
    const before = sys.snapshot();
    for (const run of [
      () => install(sys, script(answers(sum)), SOURCE),
      () => update(sys, script(answers("")), { changeWolves: true }),
      () => uninstall(sys, script(answers("")), {}),
    ]) {
      await expect(run()).rejects.toThrow(`${RECORD}) is damaged. Nothing was changed.`);
      expect(sys.snapshot()).toEqual(before);
    }
  });
});

describe("uninstall", () => {
  it("removes everything install created, also when stopped at any point", async () => {
    const untouched = machine().sys.snapshot();
    const left = (sys: FakeMachine) => {
      const now = sys.snapshot();
      const shared = new Set(untouched.files);
      const own = (f: string) => !f.startsWith("/var/lib/wolfpack-helper-install") && !/^(\/usr\/local\/lib|\/var\/lib|\/etc\/systemd\/system) dir /.test(f);
      return { ...now, files: now.files.filter((f) => !shared.has(f) && own(f)) };
    };
    const empty = { files: [], users: untouched.users, groups: [...untouched.groups, "wfh-wolf-ada:"].sort(), enabled: [], running: [] };
    const whole = (await installed()).sys;
    await uninstall(whole, script(answers("")), {});
    expect(left(whole)).toEqual(empty);
    const points = await interruptedEverywhere(
      async () => (await installed()).sys,
      (sys) => uninstall(sys, script(answers("")), {}),
      async (sys, at) => {
        await uninstall(sys, script(answers("")), {});
        expect(sys.snapshot(), `stopped at ${at}`).toEqual(whole.snapshot());
      },
    );
    expect(points).toBeGreaterThan(8);
  });

  it("prints no control characters from the name of a file that stays", async () => {
    const { sys } = await installed();
    sys.put("/etc/wolfpack-helper/a\u001b[2Jb", { data: Buffer.from("") });
    const talk = script(answers(""));
    await uninstall(sys, talk, {});
    expect(talk.said.join("\n")).toContain("/etc/wolfpack-helper/a?[2Jb");
  });

  it("names an account whose primary group is the helper's before deleting anything", async () => {
    const { sys } = await installed();
    sys.users.set("eve", { uid: 1500, gid: sys.groups.get("wolfpack-helper")!.gid });
    const before = sys.snapshot();
    await expect(uninstall(sys, script(answers("")), {})).rejects.toThrow("eve has wolfpack-helper as its primary group");
    expect(sys.snapshot()).toEqual(before);
  });

  it("keeps the installed program until everything else is gone, and names the command for after that", async () => {
    const gone = (sys: FakeMachine, file: string) => {
      try {
        sys.read(`/usr/local/lib/wolfpack-helper/${file}`);
        return false;
      } catch {
        return true;
      }
    };
    const points = await interruptedEverywhere(
      async () => (await installed()).sys,
      (sys) => uninstall(sys, script(answers("")), {}),
      async (sys, at) => {
        if (!gone(sys, "node") && !gone(sys, "install.mjs")) return;
        const left = ["/etc/wolfpack-helper", "/etc/systemd/system/wolfpack-helper.service", "/var/lib/wolfpack-helper"];
        expect([...left.filter((p) => sys.stat(p)), ...[...sys.users.keys()].filter((u) => u === "wolfpack-helper")], `stopped at ${at}`).toEqual([]);
      },
    );
    expect(points).toBeGreaterThan(8);
    const talk = script(answers(""));
    await uninstall((await installed()).sys, talk, { keepState: true });
    expect(talk.said.join("\n")).toContain(
      "from the folder of the installed version (see the install guide): /root/helper-tools/node <that folder>/install.mjs uninstall --keep-state",
    );
  });

  it("warns that keys are deleted, and keeps them with --keep-state for a later install", async () => {
    const { sys, sum } = await installed();
    const id = config(sys).helperId;
    const talk = script(answers(""));
    await uninstall(sys, talk, { keepState: true });
    expect(sys.stat("/var/lib/wolfpack-helper/state.json")).toBeDefined();
    expect(sys.stat("/etc/wolfpack-helper")).toBeUndefined();
    await install(sys, script(answers(sum)), SOURCE);
    expect(config(sys).helperId).toBe(id);
    const last = script(answers(""));
    await uninstall(sys, last, {});
    expect(talk.said).toContain("This removes the helper. Its stored keys stay on this computer, for a later install.");
    expect(last.said).toContain("This removes the helper and deletes its stored keys. Your services stop working for your agents until you set them up again.");
    expect(sys.stat("/var/lib/wolfpack-helper")).toBeUndefined();
  });

  it("keeps the emptied groups, says which, and a later install takes them over", async () => {
    const { sys, sum } = await installed();
    const gid = sys.groups.get("wfh-wolf-ada")!.gid;
    const talk = script(answers(""));
    await uninstall(sys, talk, {});
    expect(talk.said.join("\n")).toContain("stay, empty: wfh-wolf-ada");
    expect(sys.groups.get("wfh-wolf-ada")).toMatchObject({ gid, members: new Set() });
    await install(sys, script(answers(sum)), SOURCE);
    expect(sys.groups.get("wfh-wolf-ada")).toMatchObject({ gid, members: new Set(["wolf-ada"]) });
  });

  it.each([
    ["/usr/local/lib/wolfpack-helper", (sys: FakeMachine) => sys.put("/usr/local/lib/wolfpack-helper", { kind: "dir" })],
    ["/etc/systemd/system/wolfpack-helper.service", (sys: FakeMachine) => sys.put("/etc/systemd/system/wolfpack-helper.service", {})],
    ["wolfpack-helper", (sys: FakeMachine) => sys.users.set("wolfpack-helper", { uid: 700 })],
  ])("refuses a machine that already has %s", async (what, add) => {
    const { sys, sum } = machine();
    add(sys);
    const before = sys.snapshot();
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow(`${what} already exists`);
    expect(sys.snapshot()).toEqual(before);
  });

  it("refuses a machine that already has parts it did not create", async () => {
    const { sys, sum } = machine();
    sys.groups.set("wfh-wolf-ada", { gid: 700, members: new Set() });
    await expect(install(sys, script(answers(sum)), SOURCE)).rejects.toThrow("wfh-wolf-ada already exists");
  });
});
