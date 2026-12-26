import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { launchAgentsDir, migrateRuntime, type HelperConfig, type MigrateOptions } from "./migrate.js";

const NODE = "/usr/bin/node";
const stackPlist = (src: string, extraEnv = "") => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>com.wolfpack.stack</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/bin/sh</string>
\t\t<string>-c</string>
\t\t<string>exec "$@"</string>
\t\t<string>sh</string>
\t\t<string>${NODE}</string>
\t\t<string>--env-file-if-exists=/data/.env</string>
\t\t<string>${src}/packages/workerd/dist/bin/workerd.js</string>
\t\t<string>--wolves</string>
\t\t<string>/data/wolves</string>
\t\t<string>--port</string>
\t\t<string>7141</string>
\t</array>
\t<key>WorkingDirectory</key>
\t<string>${src}</string>
\t<key>EnvironmentVariables</key>
\t<dict>
${extraEnv}\t\t<key>WORKERD_KEY_FILE</key>
\t\t<string>/data/keys.env</string>
\t</dict>
</dict>
</plist>
`;

interface Fx {
  o: MigrateOptions;
  agents: string;
  stack: string;
  workerd: string;
  auto: string;
  src: string;
  tmp: string;
  /** What the fake detached job does: "ok" (default) writes an ok result and clears the pending marker; "none" never finishes. */
  job: { mode: "ok" | "none" };
  cfgs: HelperConfig[];
}

/** A real tarball (manifest + bundle + .sha256) behind an in-memory fetch; `parts` picks which files the bundle contains. */
function fixture(o: { parts?: string[]; failDownload?: boolean; twoPlists?: boolean } = {}): Fx {
  const tmp = mkdtempSync(path.join(tmpdir(), "mig-"));
  const top = path.join(tmp, "b/wolfpack");
  for (const f of o.parts ?? ["workerd.mjs", "wolfd/wolfd.mjs", "hubd/hubd.mjs", "console/index.html"]) {
    mkdirSync(path.dirname(path.join(top, f)), { recursive: true });
    writeFileSync(path.join(top, f), "// part\n");
  }
  writeFileSync(path.join(top, "versions.json"), JSON.stringify({ schema: 1, version: "0.2.7" }));
  execFileSync("tar", ["-czf", path.join(tmp, "bundle.tgz"), "-C", path.join(tmp, "b"), "wolfpack"]);
  const tgz = readFileSync(path.join(tmp, "bundle.tgz"));
  const sha = createHash("sha256").update(tgz).digest("hex");
  const url = "https://github.com/x/y/releases/download/t/wolfpack-bundle.tar.gz";
  const f = (async (u: string | URL | Request) => {
    const s = String(u);
    if (s.endsWith(".sha256")) return new Response(`${sha}  wolfpack-bundle.tar.gz\n`);
    if (s === url) {
      if (o.failDownload) throw new Error("network down");
      return new Response(tgz);
    }
    return new Response(JSON.stringify({ schema: 2, bundle: { version: "0.2.7", url, sha256: sha, publishedAt: "2026-12-24T00:00:00Z" } }));
  }) as unknown as typeof fetch;
  const agents = path.join(tmp, "agents");
  mkdirSync(agents);
  const src = path.join(tmp, "checkout");
  const stack = path.join(agents, "com.wolfpack.stack.plist");
  const workerd = path.join(agents, "com.wolfpack.workerd.plist");
  const auto = path.join(agents, "com.wolfpack.auto-update.plist");
  writeFileSync(stack, stackPlist(src));
  if (o.twoPlists) writeFileSync(workerd, stackPlist(src).replace("com.wolfpack.stack", "com.wolfpack.workerd"));
  writeFileSync(auto, "<plist>old</plist>");
  const job: Fx["job"] = { mode: "ok" };
  const cfgs: HelperConfig[] = [];
  const root = path.join(tmp, "root");
  const opts: MigrateOptions = {
    root,
    agentsDir: agents,
    subscriptionFile: path.join(tmp, "release-channel.json"),
    manifestUrl: () => "https://example.test/stable.json",
    ctl: async () => 0,
    uid: 501,
    fetch: f,
    digest: async () => sha,
    smoke: async () => null,
    waitMs: 500,
    launch: async (_file, cfg) => {
      cfgs.push(cfg);
      if (job.mode === "none") return;
      rmSync(cfg.pendingFile, { force: true });
      writeFileSync(cfg.resultFile, JSON.stringify({ ok: true, labels: cfg.labels.map((l) => ({ label: l.label, ok: true })) }));
    },
  };
  return { o: opts, agents, stack, workerd, auto, src, tmp, job, cfgs };
}
const sub = (x: Fx) => JSON.parse(readFileSync(x.o.subscriptionFile, "utf8")) as { runtime?: string };

describe("migrateRuntime", () => {
  it("rewrites the stack plist to exactly the bundle paths, keeping every other argument, env and the label, and backs the original up", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    const r = await migrateRuntime(x.o);
    expect(r.ok).toBe(true);
    const bundle = `${x.o.root}/wolfpack`;
    expect(readFileSync(x.stack, "utf8")).toBe(
      original
        .replace(`${x.src}/packages/workerd/dist/bin/workerd.js`, `${bundle}/workerd.mjs`)
        .replace(`<string>${x.src}</string>`, `<string>${bundle}</string>`),
    );
    expect(readFileSync(`${x.stack}.bak`, "utf8")).toBe(original);
    expect(readlinkSync(path.join(x.o.root, "wolfpack"))).toBe("versions/0.2.7");
    expect(sub(x).runtime).toBe("bundle");
    expect(existsSync(x.auto)).toBe(false);
    expect(readFileSync(`${x.auto}.bak`, "utf8")).toBe("<plist>old</plist>");
    expect(x.cfgs[0]).toMatchObject({
      mode: "migrate",
      retire: [{ label: "com.wolfpack.auto-update", plist: x.auto, restoreFrom: `${x.auto}.bak` }],
      labels: [{ label: "com.wolfpack.stack", plist: x.stack, restoreFrom: `${x.stack}.bak`, verify: true }],
    });
  });

  it("is a no-op the second time and starts no job", async () => {
    const x = fixture();
    await migrateRuntime(x.o);
    x.cfgs.length = 0;
    expect(await migrateRuntime(x.o)).toEqual({ changed: false, ok: true, message: "already migrated: nothing to do" });
    expect(x.cfgs).toEqual([]);
  });

  it("dry run changes nothing and starts nothing; it says already installed when the bundle is there", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    const d = await migrateRuntime({ ...x.o, dryRun: true });
    expect(d.message).toContain("install bundle 0.2.7");
    expect(readFileSync(x.stack, "utf8")).toBe(original);
    expect(existsSync(x.o.root) || existsSync(`${x.stack}.bak`) || existsSync(x.o.subscriptionFile)).toBe(false);
    await migrateRuntime(x.o);
    await migrateRuntime({ ...x.o, revert: true });
    expect((await migrateRuntime({ ...x.o, dryRun: true })).message).toContain("bundle 0.2.7 (stable) is already installed");
    expect(x.cfgs.length).toBe(2);
  });

  it("refuses before installing when no stack plist exists, naming the paths it looked for", async () => {
    const x = fixture();
    rmSync(x.stack);
    for (const dryRun of [false, true]) {
      const r = await migrateRuntime({ ...x.o, dryRun });
      expect(r).toMatchObject({ changed: false, ok: false });
      expect(r.message).toContain(x.stack);
      expect(r.message).toContain("com.wolfpack.workerd.plist");
    }
    expect(existsSync(x.o.root)).toBe(false);
  });

  it("moves entry env vars into the bundle and warns about other values still inside the checkout", async () => {
    const x = fixture();
    const extra = `\t\t<key>WORKERD_WOLFD_ENTRY</key>\n\t\t<string>${x.src}/packages/wolfd/dist/bin/wolfd.js</string>\n\t\t<key>HUBD_STATIC_DIR</key>\n\t\t<string>${x.src}/apps/console/out</string>\n\t\t<key>MY_TOOL</key>\n\t\t<string>${x.src}/tools/x.sh</string>\n`;
    writeFileSync(x.stack, stackPlist(x.src, extra));
    const plan = await migrateRuntime({ ...x.o, dryRun: true });
    expect(plan.message).toContain(`MY_TOOL still points into the source checkout: ${x.src}/tools/x.sh`);
    const r = await migrateRuntime(x.o);
    const after = readFileSync(x.stack, "utf8");
    expect(after).toContain(`<key>WORKERD_WOLFD_ENTRY</key>\n\t\t<string>${x.o.root}/wolfpack/wolfd/wolfd.mjs</string>`);
    expect(after).toContain(`<key>HUBD_STATIC_DIR</key>\n\t\t<string>${x.o.root}/wolfpack/console</string>`);
    expect(after).toContain(`${x.src}/tools/x.sh`);
    expect(r.message).toContain("MY_TOOL still points into the source checkout");
  });
});

describe("migrate leaves the machine untouched when it cannot start", () => {
  const untouched = (x: Fx, original: string) => {
    expect(readFileSync(x.stack, "utf8")).toBe(original);
    expect(existsSync(`${x.stack}.bak`)).toBe(false);
    expect(existsSync(x.auto)).toBe(true);
    expect(existsSync(x.o.subscriptionFile)).toBe(false);
    expect(x.cfgs).toEqual([]);
  };
  it("a failed download", async () => {
    const x = fixture({ failDownload: true });
    const original = readFileSync(x.stack, "utf8");
    await expect(migrateRuntime(x.o)).rejects.toThrow(/could not fetch the bundle/);
    untouched(x, original);
  });
  it("a manifest without a bundle, saying there is nothing to install", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    x.o.fetch = (async () => new Response(JSON.stringify({ schema: 1, components: { cli: {} } }))) as unknown as typeof fetch;
    await expect(migrateRuntime(x.o)).rejects.toThrow(/has no bundle, so there is nothing to install/);
    untouched(x, original);
  });
  it("a bundle missing a part", async () => {
    const x = fixture({ parts: ["workerd.mjs", "wolfd/wolfd.mjs", "hubd/hubd.mjs"] });
    const original = readFileSync(x.stack, "utf8");
    await expect(migrateRuntime(x.o)).rejects.toThrow(/missing console\/index\.html/);
    untouched(x, original);
  });
  it("a workerd that does not boot under the plist's node", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    let used = "";
    await expect(migrateRuntime({ ...x.o, smoke: async (node) => ((used = node), "boom") })).rejects.toThrow(/boom/);
    expect(used).toBe(NODE);
    untouched(x, original);
  });
});

describe("partial migrations", () => {
  it("a rerun after a migrate whose reload never finished reloads every label that points at the bundle", async () => {
    const x = fixture({ twoPlists: true });
    x.job.mode = "none";
    await migrateRuntime(x.o);
    x.job.mode = "ok";
    x.cfgs.length = 0;
    const r = await migrateRuntime(x.o);
    expect(r.ok).toBe(true);
    expect(x.cfgs[0]!.labels.map((l) => l.label)).toEqual(["com.wolfpack.stack", "com.wolfpack.workerd"]);
    expect(existsSync(x.cfgs[0]!.pendingFile)).toBe(false);
  });

  it("migrate, revert, migrate writes a fresh .bak from the restored plist", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    await migrateRuntime(x.o);
    const rv = await migrateRuntime({ ...x.o, revert: true });
    expect(rv.ok).toBe(true);
    expect(readFileSync(x.stack, "utf8")).toBe(original);
    expect(existsSync(`${x.stack}.bak`)).toBe(false);
    expect(readFileSync(x.auto, "utf8")).toBe("<plist>old</plist>");
    expect(sub(x).runtime).toBe("source");
    writeFileSync(x.stack, original.replace("7141", "7150")); // edited while on source
    await migrateRuntime(x.o);
    expect(readFileSync(`${x.stack}.bak`, "utf8")).toContain("7150");
    expect(sub(x).runtime).toBe("bundle");
  });

  it("revert without any .bak says so and fails", async () => {
    const x = fixture();
    const r = await migrateRuntime({ ...x.o, revert: true });
    expect(r).toMatchObject({ changed: false, ok: false });
    expect(r.message).toContain("nothing to revert");
  });

  it("revert with a partial .bak set restores what it can, names the rest, keeps runtime: bundle and fails", async () => {
    const x = fixture({ twoPlists: true });
    await migrateRuntime(x.o);
    rmSync(`${x.workerd}.bak`);
    const r = await migrateRuntime({ ...x.o, revert: true });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("no .bak for com.wolfpack.workerd");
    expect(readFileSync(x.stack, "utf8")).toContain("packages/workerd/dist/bin/workerd.js");
    expect(sub(x).runtime).toBe("bundle");
  });
});

/** A stand-in control tool: logs its calls; bootstrapping a plist that runs the bundle fails when FAIL_BUNDLE exists. */
function withFakeCtlFor(x: Fx, failBundle: boolean | "flaky"): { calls: () => string[] } {
  const bin = path.join(x.tmp, "ctl.sh");
  const log = path.join(x.tmp, "ctl.log");
  writeFileSync(
    bin,
    `#!/bin/sh\necho "$@" >> '${log}'\ncase "$1" in bootstrap) ${failBundle === "flaky" ? `if grep -q 'workerd.mjs' "$3"; then n=$(cat '${log}.n' 2>/dev/null || echo 0); echo $((n+1)) > '${log}.n'; [ "$n" -lt 2 ] && exit 5; fi` : failBundle ? `grep -q 'workerd.mjs' "$3" && exit 5` : ":"} ;; print) echo "state = running" ;; esac\nexit 0\n`,
  );
  chmodSync(bin, 0o755);
  x.o.ctlPath = bin;
  x.o.verifyMs = 1000;
  x.o.retryMs = 10;
  x.o.waitMs = 20_000;
  x.o.launch = async (file, _cfg, script) => void execFileSync(process.execPath, [script, file], { timeout: 30_000 });
  return { calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}

const withFakeCtl = withFakeCtlFor;

describe("the detached reload job (real script, fake service manager)", () => {
  it("boots out, bootstraps and verifies each label, writes the result and clears the pending marker", async () => {
    const x = fixture();
    const ctl = withFakeCtl(x, false);
    const r = await migrateRuntime(x.o);
    expect(r.ok).toBe(true);
    expect(ctl.calls()).toContain(`bootstrap gui/501 ${x.stack}`);
    expect(ctl.calls()[0]).toBe("bootout gui/501/com.wolfpack.auto-update");
    expect(existsSync(path.join(x.o.root, "update/migrate-pending"))).toBe(false);
  });

  it("a plist that fails to bootstrap is reported, every .bak is put back and loaded, runtime goes back to source, and the result is not ok", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    const ctl = withFakeCtl(x, true);
    const r = await migrateRuntime(x.o);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("bootstrap exited 5");
    expect(r.message).toContain("the .bak plists were put back and verified");
    expect(readFileSync(x.stack, "utf8")).toBe(original);
    expect(readFileSync(x.auto, "utf8")).toBe("<plist>old</plist>");
    expect(ctl.calls()).toContain(`bootstrap gui/501 ${x.auto}`);
    expect(ctl.calls().filter((c) => c === `bootstrap gui/501 ${x.stack}`).length).toBe(4); // 3 attempts on the bundle plist, then the restore
    expect(sub(x).runtime).toBe("source");
    expect(existsSync(path.join(x.o.root, "update/migrate-pending"))).toBe(true);
  });
});

describe("reload edge cases", () => {
  it("retries a failing bootstrap and succeeds on the third attempt", async () => {
    const x = fixture();
    const ctl = withFakeCtlFor(x, "flaky");
    const r = await migrateRuntime(x.o);
    expect(r.ok).toBe(true);
    expect(ctl.calls().filter((c) => c === `bootstrap gui/501 ${x.stack}`).length).toBe(3);
  });

  it("reports an unknown outcome and fails when no result file arrives in time", async () => {
    const x = fixture();
    x.job.mode = "none";
    const r = await migrateRuntime(x.o);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("outcome unknown, read");
    expect(r.message).toContain("again or the next login repairs it");
  });

  it("keeps the first .bak when the plist is already partly rewritten", async () => {
    const x = fixture();
    const original = readFileSync(x.stack, "utf8");
    x.job.mode = "none";
    await migrateRuntime(x.o);
    writeFileSync(x.stack, original.replace("7141", "7777")); // a partly redone plist: source paths again, other edits
    await migrateRuntime(x.o);
    expect(readFileSync(`${x.stack}.bak`, "utf8")).toBe(original);
  });
});

describe("launchAgentsDir", () => {
  it("STACK_PLIST_DIR decides the agents folder, as in the stack command", () => {
    expect(launchAgentsDir({ STACK_PLIST_DIR: "/t/agents" }, "/h")).toBe("/t/agents");
    expect(launchAgentsDir({}, "/h")).toBe("/h/Library/LaunchAgents");
  });
});
