import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildManifest, withBundle, writeManifest } from "./stable-manifest.mjs";

const REPO = "1uk4/wolfpack";
const at = "2026-11-09T12:00:00.000Z";
const t = (tag: string, sha: string, date: string) => ({ tag, sha, date });

describe("buildManifest", () => {
  it("ignores retired versions and still follows later 0.2.x tags", () => {
    const retiredVersions = ["0.9.0"];
    const main = buildManifest(
      [
        t("hubd/v0.9.0-main.7", "a4", "2026-11-20T00:00:00Z"),
        t("hubd/v0.2.0-main.3", "a3", "2026-12-02T00:00:00Z"),
        t("hubd/v0.2.1-main.1", "a5", "2026-12-10T00:00:00Z"),
      ],
      { repo: REPO, components: ["hubd"], now: at, channel: "main", ref: "r", sha: "s", retiredVersions },
    );
    expect(main.components.hubd).toMatchObject({ version: "0.2.1-main.1", sha: "a5" });
    const stable = buildManifest(
      [t("hubd/v0.2.0", "b1", "2026-12-03T00:00:00Z"), t("hubd/v0.2.1", "b2", "2026-12-11T00:00:00Z"), t("hubd/v0.9.0", "b3", "2026-11-01T00:00:00Z")],
      { repo: REPO, components: ["hubd"], now: at, retiredVersions },
    );
    expect(stable.components.hubd).toMatchObject({ version: "0.2.1", sha: "b2" });
  });

  it("refuses a retiredVersions entry that is not X.Y.Z, so a typo cannot silently retire nothing", () => {
    expect(() => buildManifest([], { repo: REPO, components: ["hubd"], retiredVersions: ["v0.9"] })).toThrow(/not X\.Y\.Z/);
  });

  it("takes each component's highest tag by semver, not by string or date order, and ignores tags that are not <component>/vX.Y.Z", () => {
    const m = buildManifest(
      [
        t("hubd/v0.1.9", "aaa", "2026-11-08T00:00:00Z"), // newest date, lowest version
        t("hubd/v0.1.14", "bbb", "2026-11-07T00:00:00Z"),
        t("hubd/v0.1.13", "ccc", "2026-11-06T00:00:00Z"),
        t("console/v0.1.18", "ddd", "2026-11-07T01:00:00Z"),
        t("stable-manifest", "eee", "2026-11-09T00:00:00Z"),
        t("v1.0.0", "fff", "2026-11-09T00:00:00Z"),
        t("legacy/main", "ggg", "2026-11-09T00:00:00Z"),
      ],
      { repo: REPO, components: ["console", "hubd", "wolfd", "workerd"], now: at },
    );
    expect(m).toEqual({
      schema: 1,
      generatedAt: at,
      components: {
        console: {
          version: "0.1.18",
          tag: "console/v0.1.18",
          sha: "ddd",
          publishedAt: "2026-11-07T01:00:00Z",
          notesUrl: "https://github.com/1uk4/wolfpack/releases/tag/console/v0.1.18",
        },
        hubd: {
          version: "0.1.14",
          tag: "hubd/v0.1.14",
          sha: "bbb",
          publishedAt: "2026-11-07T00:00:00Z",
          notesUrl: "https://github.com/1uk4/wolfpack/releases/tag/hubd/v0.1.14",
        },
      },
    });
  });

  it("stable ignores -main.N prereleases; the main manifest has top-level sha/channel/ref and the newest version across both channels", () => {
    const tags = [
      t("hubd/v0.1.4", "a1", "2026-11-01T00:00:00Z"),
      t("hubd/v0.1.5-main.2", "a2", "2026-11-02T00:00:00Z"),
      t("hubd/v0.1.5-main.10", "a3", "2026-11-03T00:00:00Z"),
      t("console/v0.1.9", "c1", "2026-11-01T00:00:00Z"),
      t("console/v0.1.9-main.4", "c0", "2026-10-30T00:00:00Z"),
    ];
    const opts = { repo: REPO, components: ["console", "hubd"], now: at };
    const stable = buildManifest(tags, opts);
    expect(Object.values(stable.components).map((e) => e.version)).toEqual(["0.1.9", "0.1.4"]);
    expect(stable).not.toHaveProperty("sha");
    const main = buildManifest(tags, { ...opts, channel: "main", ref: "wolf/howler", sha: "deadbeef" });
    expect(main).toMatchObject({ schema: 1, channel: "main", ref: "wolf/howler", sha: "deadbeef" });
    expect(main.components.hubd).toMatchObject({ version: "0.1.5-main.10", tag: "hubd/v0.1.5-main.10", sha: "a3" });
    expect(main.components.console?.version).toBe("0.1.9");
  });
});

// The gh runner is the GitHub boundary: `(args) => { status, stdout, stderr }`, as `gh release view <tag> --json isDraft --jq .isDraft`.
type GhResult = { status: number | null; stdout: string; stderr: string };
const published: GhResult = { status: 0, stdout: "false\n", stderr: "" };
const draft: GhResult = { status: 0, stdout: "true\n", stderr: "" };
const notFound: GhResult = { status: 1, stdout: "", stderr: "release not found\n" };
const unavailable: GhResult = {
  status: 1,
  stdout: "",
  stderr: "HTTP 503: Service Unavailable (https://api.github.com/repos/1uk4/wolfpack/releases/tags/workerd/v0.1.7)\n",
};
const workerdTags = [
  t("workerd/v0.1.4", "z", "2026-10-01T00:00:00Z"),
  t("workerd/v0.1.5", "a", "2026-11-01T00:00:00Z"),
  t("workerd/v0.1.6", "b", "2026-11-08T00:00:00Z"),
  t("workerd/v0.1.7", "c", "2026-11-09T00:00:00Z"),
];
/** Answers per tag, one per call in order; the last answer repeats. */
const ghStub = (answers: Record<string, GhResult[]>) => {
  const calls: Record<string, number> = {};
  return (args: string[]): GhResult => {
    const tag = args[2];
    const list = answers[tag] ?? [notFound];
    const i = calls[tag] ?? 0;
    calls[tag] = i + 1;
    return list[Math.min(i, list.length - 1)];
  };
};
const noWait = () => {};

describe("writeManifest with --check-releases", () => {
  it("walks down past tags gh reports as not found or as a draft to the newest published release", () => {
    const m = writeManifest({
      repo: REPO,
      tags: workerdTags,
      components: ["workerd"],
      now: at,
      checkReleases: true,
      sleep: noWait,
      gh: ghStub({ "workerd/v0.1.7": [notFound], "workerd/v0.1.6": [draft], "workerd/v0.1.5": [published], "workerd/v0.1.4": [published] }),
    });
    expect(m.components.workerd?.tag).toBe("workerd/v0.1.5");
  });

  it("retries a transient gh failure and still picks the newest published tag", () => {
    const m = writeManifest({
      repo: REPO,
      tags: workerdTags,
      components: ["workerd"],
      now: at,
      checkReleases: true,
      sleep: noWait,
      gh: ghStub({ "workerd/v0.1.7": [unavailable, published], "workerd/v0.1.6": [published] }),
    });
    expect(m.components.workerd?.tag).toBe("workerd/v0.1.7");
  });

  it("fails naming a tag at HEAD that has no published release, writing no file", () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stable-manifest-")), "stable.json");
    const run = () =>
      writeManifest({
        repo: REPO,
        tags: workerdTags,
        components: ["workerd"],
        now: at,
        checkReleases: true,
        out,
        sleep: noWait,
        headTags: ["workerd/v0.1.7"],
        gh: ghStub({ "workerd/v0.1.7": [notFound], "workerd/v0.1.6": [published] }),
      });
    expect(run).toThrow(/workerd\/v0\.1\.7.*no published release/);
    expect(fs.existsSync(out)).toBe(false);
  });

  it("fails with the tag and gh's error, writing no file, when gh keeps failing", () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stable-manifest-")), "stable.json");
    const run = () =>
      writeManifest({
        repo: REPO,
        tags: workerdTags,
        components: ["workerd"],
        now: at,
        checkReleases: true,
        out,
        sleep: noWait,
        gh: ghStub({ "workerd/v0.1.7": [unavailable], "workerd/v0.1.6": [published] }),
      });
    expect(run).toThrow(/workerd\/v0\.1\.7[\s\S]*HTTP 503: Service Unavailable/);
    expect(fs.existsSync(out)).toBe(false);
  });
});

describe("stable-manifest CLI", () => {
  it("reads orphan tags from the checkout's HEAD; --ref is only the manifest label, never a git revision", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manifest-cli-"));
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.mkdirSync(path.join(dir, "scripts/install"));
    for (const f of ["stable-manifest.mjs", "release-components.json", "install/bundle-file-name.mjs"])
      fs.copyFileSync(path.join(__dirname, f), path.join(dir, "scripts", f));
    const git = (...a: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("tag", "console/v0.1.25-main.1");
    const out = path.join(dir, "main.json");
    const r = spawnSync(
      "node",
      [path.join(dir, "scripts/stable-manifest.mjs"), "--repo", "o/r", "--channel", "main", "--ref", "wolf/not-a-ref", "--out", out],
      { encoding: "utf8" },
    );
    expect(r.stderr).not.toMatch(/malformed object name/);
    expect(r.status).toBe(0);
    const m = JSON.parse(fs.readFileSync(out, "utf8"));
    expect(m.ref).toBe("wolf/not-a-ref");
    expect(m.components.console.version).toBe("0.1.25-main.1");
  });
});

describe("withBundle", () => {
  const versions = {
    schema: 1,
    channel: "main",
    version: "0.2.1500-main.1",
    ref: "wolf/1uk4",
    sha: "abc",
    builtAt: at,
    components: { cli: "0.1.0", hubd: "0.2.0-main.5" },
  };
  const base = buildManifest([t("hubd/v0.2.0-main.5", "a1", "2026-12-02T00:00:00Z")], {
    repo: REPO,
    components: ["hubd"],
    now: at,
    channel: "main",
    ref: "r",
    sha: "s",
  });
  const sha256 = "ab".repeat(32);

  it("keeps the schema-1 components untouched and adds the bundle beside them", () => {
    const m = withBundle(base, { repo: REPO, versions, sha256, publishedAt: at });
    expect(m.schema).toBe(2);
    expect(m.components).toEqual(base.components);
    expect(m.components.hubd.tag).toBe("hubd/v0.2.0-main.5");
    expect(m.bundle).toEqual({
      version: "0.2.1500-main.1",
      url: `https://github.com/${REPO}/releases/download/install-bundle-main/wolfpack-bundle-0.2.1500-main.1.tar.gz`,
      sha256,
      publishedAt: at,
    });
  });

  it("refuses a malformed sha256 or repo", () => {
    expect(() => withBundle(base, { repo: REPO, versions, sha256: "ff", publishedAt: at })).toThrow(/sha256/);
    expect(() => withBundle(base, { repo: "nope", versions, sha256, publishedAt: at })).toThrow(/owner\/name/);
  });
});
