// wolfpack-test: no-cache
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INSTALL_SCRIPT, installScript } from "./install-script.js";

/** A stand-in bundle: the real layout, with a bin/wolfpack that prints its arguments instead of joining. Returns the file and its sha256. */
function fakeBundle(dir: string, version = "9.9.9\n"): { file: string; sha: string } {
  const top = path.join(dir, "src", "wolfpack");
  fs.mkdirSync(path.join(top, "bin"), { recursive: true });
  fs.writeFileSync(path.join(top, "wolfpack.mjs"), "");
  fs.writeFileSync(path.join(top, "VERSION"), version);
  fs.writeFileSync(path.join(top, "bin", "wolfpack"), '#!/bin/sh\necho "ran wolfpack $@"\n', { mode: 0o755 });
  const file = path.join(dir, "bundle.tar.gz");
  execFileSync("tar", ["-czf", file, "-C", path.join(dir, "src"), "wolfpack"]);
  return { file, sha: createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
}

/** A PATH made of symlinks to the tools the installer uses; `node` only when asked, so the Node download branch can be exercised offline. */
function toolPath(dir: string, withNode: boolean, linux = false, darwin = false, offline = false): string {
  const bin = path.join(dir, "tools");
  fs.mkdirSync(bin);
  const tools = [
    "sh",
    "curl",
    "tar",
    "cut",
    "head",
    "mktemp",
    "uname",
    "rm",
    "mv",
    "ln",
    "readlink",
    "cp",
    "mkdir",
    "cat",
    "chmod",
    "sed",
    "grep",
    "printf",
    "sha256sum",
    "shasum",
    "gzip",
    "tr",
  ];
  for (const t of tools) {
    const p = spawnSync("sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim();
    if (p.startsWith("/")) fs.symlinkSync(p, path.join(bin, t));
  }
  if (withNode) fs.symlinkSync(process.execPath, path.join(bin, "node"));
  if (linux) {
    // The channel file is Linux-only: pretend to be Linux whatever the test host is.
    fs.rmSync(path.join(bin, "uname"), { force: true });
    fs.writeFileSync(path.join(bin, "uname"), '#!/bin/sh\ncase "$1" in -m) echo x86_64 ;; *) echo Linux ;; esac\n', { mode: 0o755 });
  }
  if (darwin) {
    fs.rmSync(path.join(bin, "uname"), { force: true });
    fs.writeFileSync(path.join(bin, "uname"), '#!/bin/sh\ncase "$1" in -m) echo arm64 ;; *) echo Darwin ;; esac\n', { mode: 0o755 });
  }
  if (offline) {
    fs.rmSync(path.join(bin, "curl"), { force: true });
    fs.writeFileSync(path.join(bin, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
  }
  return bin;
}

function run(
  args: string[],
  opts: { script?: string; node?: boolean; linux?: boolean; darwin?: boolean; offline?: boolean; env?: Record<string, string>; home?: string } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-"));
  const home = opts.home ?? path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const script = path.join(dir, "install.sh");
  fs.writeFileSync(script, opts.script ?? INSTALL_SCRIPT);
  const r = spawnSync("sh", [script, ...args], {
    encoding: "utf8",
    env: { PATH: toolPath(dir, opts.node ?? true, opts.linux, opts.darwin, opts.offline), HOME: home, WOLFPACK_HOME: path.join(home, "share"), ...opts.env },
  });
  return { dir, home, out: r.stdout, err: r.stderr, status: r.status, installed: fs.existsSync(path.join(home, "share", "wolfpack")) };
}

describe("GET /v1/install script", () => {
  it("asks for --hub and --code", () => {
    const r = run(["--hub", "https://h"]);
    expect(r.status).toBe(2);
    expect(r.err).toContain("usage: curl -fsSL");
  });

  it("installs a verified local bundle without root and hands the hub and code to `wolfpack join`", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const r = run(["--hub", "https://hub.ts.net", "--code", "machine:abc", "--bundle-file", b.file, "--bundle-sha256", b.sha]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("ran wolfpack join https://hub.ts.net --code machine:abc");
    expect(fs.readFileSync(path.join(r.home, "share", "wolfpack", "VERSION"), "utf8")).toBe("9.9.9\n");
    // the update contract from the first install: versions/<v> + verified marker, and wolfpack is a symlink to it
    expect(fs.readlinkSync(path.join(r.home, "share", "wolfpack"))).toBe("versions/9.9.9");
    expect(fs.existsSync(path.join(r.home, "share", "versions", "9.9.9", ".verified"))).toBe(true);
    expect(fs.statSync(path.join(r.home, ".local", "bin", "wolfpack")).mode & 0o111).not.toBe(0);
  });

  it("on Linux --channel writes the install-root channel file, keeping an existing mode on a rerun", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const first = run(["--no-join", "--channel", "main", "--bundle-file", b.file], { linux: true });
    const file = path.join(first.home, "share", "release-channel.json");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ schema: 1, channel: "main", mode: "button" });
    fs.writeFileSync(file, '{"schema":1,"channel":"main","mode":"auto"}\n');
    run(["--no-join", "--channel", "stable", "--bundle-file", b.file], { linux: true, home: first.home });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ schema: 1, channel: "stable", mode: "auto" });
  });

  it("downloads the channel chosen by --channel, else the saved one, else a main hub's, else stable then main", () => {
    const saved = (channel: string, ...dir: string[]) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "install-h-"));
      fs.mkdirSync(path.join(home, ...dir), { recursive: true });
      fs.writeFileSync(path.join(home, ...dir, "release-channel.json"), `{"schema":1,"channel":"${channel}"}`);
      return home;
    };
    const tried = (hub: "stable" | "main" | undefined, opts: { home?: string; darwin?: boolean; args?: string[] } = {}) =>
      [
        ...run(["--no-join", ...(opts.args ?? [])], {
          ...opts,
          script: installScript(hub),
          offline: true,
          linux: !opts.darwin,
          env: { WOLFPACK_HOME: "" },
        }).out.matchAll(/install-bundle-(stable|main)\//g),
      ].map((m) => m[1]);
    for (const darwin of [false, true]) {
      const dir = darwin ? [".wolfpack"] : [".local", "share", "wolfpack"];
      expect(tried("main", { darwin, args: ["--channel", "stable"], home: saved("main", ...dir) })).toEqual(["stable"]);
      expect(tried("main", { darwin, home: saved("stable", ...dir) })).toEqual(["stable"]);
      expect(tried("stable", { darwin, home: saved("main", ...dir) })).toEqual(["main"]);
      expect(tried("main", { darwin })).toEqual(["main"]);
      expect(tried("stable", { darwin })).toEqual(["stable", "main"]);
      expect(tried(undefined, { darwin })).toEqual(["stable", "main"]);
    }
    expect(tried(undefined, { home: saved("main", ".wolfpack") })).toEqual(["main"]);
  });

  it("records a main hub's channel for a new Linux machine and leaves a saved choice alone", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const args = ["--no-join", "--bundle-file", b.file];
    const channelOf = (home: string) => JSON.parse(fs.readFileSync(path.join(home, "share", "release-channel.json"), "utf8")).channel;
    const first = run(args, { script: installScript("main"), linux: true });
    expect(channelOf(first.home)).toBe("main");
    run(args, { script: installScript("stable"), linux: true, home: first.home });
    expect(channelOf(first.home)).toBe("main");
  });

  it("records the channel on a Mac where its updater reads it, keeping the other saved settings", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const mac = (hub: "main" | undefined, args: string[] = [], home?: string) => {
      const r = run(["--no-join", "--bundle-file", b.file, ...args], { script: installScript(hub), darwin: true, env: { WOLFPACK_HOME: "" }, home });
      return { home: r.home, file: path.join(r.home, ".wolfpack", "release-channel.json") };
    };
    const first = mac("main");
    expect(JSON.parse(fs.readFileSync(first.file, "utf8"))).toEqual({ schema: 1, channel: "main", mode: "button" });

    const kept = '{"schema":1,"channel":"stable","mode":"off","runtime":"source","components":{"hubd":"auto"}}\n';
    fs.writeFileSync(first.file, kept);
    mac("main", [], first.home);
    expect(fs.readFileSync(first.file, "utf8")).toBe(kept);

    mac("main", ["--channel", "main"], first.home);
    expect(JSON.parse(fs.readFileSync(first.file, "utf8"))).toEqual({
      schema: 1,
      channel: "main",
      mode: "off",
      runtime: "source",
      components: { hubd: "auto" },
    });
  });

  it("prints the PATH line on its own, ready to copy", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const r = run(["--no-join", "--bundle-file", b.file]);
    expect(r.out.split("\n")).toContain(`export PATH="${r.home}/.local/bin:$PATH"`);
  });

  it("says a local bundle file without a sha256 is not verified", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const r = run(["--no-join", "--bundle-file", b.file]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("NOT checksum-verified");
  });

  it("refuses a bundle whose sha256 does not match, and installs nothing", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const r = run(["--no-join", "--bundle-file", b.file, "--bundle-sha256", "0".repeat(64)]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("bundle file checksum mismatch");
    expect(r.installed).toBe(false);
  });

  it("downloads a bundle with its .sha256: installs on a match, dies on a mismatch or a missing .sha256", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "install-url-"));
    const b = fakeBundle(d);
    const url = `file://${b.file}`;
    fs.writeFileSync(`${b.file}.sha256`, `${b.sha}  bundle.tar.gz\n`);
    expect(run(["--no-join", "--bundle-url", url]).installed).toBe(true);
    fs.writeFileSync(`${b.file}.sha256`, `${"0".repeat(64)}  bundle.tar.gz\n`);
    const bad = run(["--no-join", "--bundle-url", url]);
    expect(bad.status).toBe(1);
    expect(bad.err).toContain("bundle checksum mismatch");
    expect(bad.installed).toBe(false);
    fs.rmSync(`${b.file}.sha256`);
    const missing = run(["--no-join", "--bundle-url", url]);
    expect(missing.status).toBe(1);
    expect(missing.err).toContain("refusing an unverified bundle");
    expect(missing.installed).toBe(false);
    const query = run(["--no-join", "--bundle-url", `${url}?sig=1`]);
    expect(query.err).toContain("query string needs --bundle-sha256");
    expect(query.installed).toBe(false);
  });

  it("dies on a node download that does not match the pinned sha256", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "install-node-"));
    const os_ = process.platform === "darwin" ? "darwin" : "linux";
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const dist = path.join(d, "dist", "v22.21.1");
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, `node-v22.21.1-${os_}-${arch}.tar.gz`), "not the real node");
    const b = fakeBundle(d);
    const r = run(["--no-join", "--bundle-file", b.file, "--bundle-sha256", b.sha], {
      node: false,
      env: { WOLFPACK_NODE_DIST: `file://${path.join(d, "dist")}` },
    });
    expect(r.status).toBe(1);
    expect(r.err).toContain("node download checksum mismatch");
    expect(r.installed).toBe(false);
  });

  it("fails clearly, with the fetch error, when the bundle cannot be downloaded", () => {
    const r = run(["--hub", "https://h", "--code", "c", "--bundle-url", "file:///nonexistent/none.tar.gz"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("could not download the wolfpack bundle");
    expect(r.err).toMatch(/curl/);
  });

  it("a truncated script installs nothing", () => {
    const b = fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")));
    const lines = INSTALL_SCRIPT.split("\n");
    const args = ["--no-join", "--bundle-file", b.file, "--bundle-sha256", b.sha];
    for (const keep of [10, 40, 90, lines.length - 3]) {
      const r = run(args, { script: lines.slice(0, keep).join("\n") });
      expect(r.installed, `cut at line ${keep}`).toBe(false);
    }
  });

  const share = (home: string, ...p: string[]) => path.join(home, "share", ...p);
  const sha = (b: { sha: string }) => ["--bundle-sha256", b.sha];
  const mk = (v: string) => fakeBundle(fs.mkdtempSync(path.join(os.tmpdir(), "install-b-")), v);

  it("a rerun with the same version keeps the live version dir and the link", () => {
    const b = mk("9.9.9\n");
    const first = run(["--no-join", "--bundle-file", b.file, ...sha(b)]);
    fs.writeFileSync(share(first.home, "versions", "9.9.9", "live-marker"), "x");
    const again = run(["--no-join", "--bundle-file", b.file, ...sha(b)], { home: first.home });
    expect(again.status).toBe(0);
    expect(fs.readlinkSync(share(first.home, "wolfpack"))).toBe("versions/9.9.9");
    expect(fs.existsSync(share(first.home, "versions", "9.9.9", "live-marker"))).toBe(true);
    expect(fs.readdirSync(share(first.home, "versions"))).toEqual(["9.9.9"]);
  });

  it("converts an old plain install: it moves into versions/ only once the new version is ready", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "install-h-"));
    fs.mkdirSync(share(home, "wolfpack"), { recursive: true });
    fs.writeFileSync(share(home, "wolfpack", "VERSION"), "1.0.0\n");
    const b = mk("9.9.9\n");
    const r = run(["--no-join", "--bundle-file", b.file, ...sha(b)], { home });
    expect(r.status).toBe(0);
    expect(fs.readlinkSync(share(home, "wolfpack"))).toBe("versions/9.9.9");
    expect(fs.readFileSync(share(home, "versions", "1.0.0", "VERSION"), "utf8")).toBe("1.0.0\n");
    expect(fs.existsSync(share(home, "versions", "1.0.0", ".verified"))).toBe(true);
  });

  it("refuses a hostile VERSION and installs nothing", () => {
    for (const v of ["../evil\n", "-x\n", "a/b\n", "\n"]) {
      const b = mk(v);
      const r = run(["--no-join", "--bundle-file", b.file, ...sha(b)]);
      expect(r.status, JSON.stringify(v)).toBe(1);
      expect(r.err).toContain("no usable VERSION");
      expect(r.installed).toBe(false);
      expect(fs.existsSync(share(r.home, "evil"))).toBe(false);
    }
  });

  it("a failed unpack leaves the old install working", () => {
    const good = mk("9.9.9\n");
    const first = run(["--no-join", "--bundle-file", good.file, ...sha(good)]);
    const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "install-bad-")), "bad.tar.gz");
    fs.writeFileSync(bad, "not a tarball");
    const badSha = createHash("sha256").update(fs.readFileSync(bad)).digest("hex");
    const r = run(["--no-join", "--bundle-file", bad, "--bundle-sha256", badSha], { home: first.home });
    expect(r.status).toBe(1);
    expect(fs.readlinkSync(share(first.home, "wolfpack"))).toBe("versions/9.9.9");
    expect(fs.readFileSync(share(first.home, "wolfpack", "VERSION"), "utf8")).toBe("9.9.9\n");
  });
});
