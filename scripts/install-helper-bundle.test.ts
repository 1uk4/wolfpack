// wolfpack-test: no-cache
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
// @ts-expect-error plain .mjs script
import { buildHelper, nodeSumLines, sumLines } from "./install/helper-bundle.mjs";

const script = `NODE_VERSION="22.1.0"\nSHA_NODE_LINUX_X64="${"a".repeat(64)}"\nSHA_NODE_LINUX_ARM64="${"b".repeat(64)}"\n`;

describe("the helper's checksum list", () => {
  it("names each file with its sha256, as sha256sum reads it", () => {
    expect(sumLines([["helper.mjs", Buffer.from("abc")]])).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  helper.mjs\n");
  });

  it("pins the Node downloads the hub's installer pins", () => {
    expect(nodeSumLines(script)).toBe(`${"a".repeat(64)}  node-v22.1.0-linux-x64.tar.gz\n${"b".repeat(64)}  node-v22.1.0-linux-arm64.tar.gz\n`);
  });

  it("is matched by the Node downloads the install guide names", () => {
    const repo = path.join(import.meta.dirname, "..");
    const read = (file: string) => readFileSync(path.join(repo, file), "utf8");
    const download = /node-v[0-9.]+-linux-(?:x64|arm64)/g;
    const bundled = nodeSumLines(read("packages/hubd/src/server/pages/install-script.ts")).match(download) as string[];
    const named = read("packages/helper/install.md").match(download) ?? [];
    expect(named).not.toEqual([]);
    expect(named.filter((name) => !bundled.includes(name))).toEqual([]);
  });

  it("lists the files as they are in the finished bundle", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wfh-bundle-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const put = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    };
    put("packages/hubd/src/server/pages/install-script.ts", script);
    const units = ["wolfpack-helper.service", "wolfpack-helper-confirm.socket"];
    for (const unit of units) put(`packages/helper/systemd/${unit}`, `[Unit] ${unit}\n`);
    const esbuild = { build: async ({ outfile }: { outfile: string }) => writeFileSync(outfile, `built ${path.basename(outfile)}`) };
    const top = path.join(dir, "out");
    const published = await buildHelper({ esbuild, common: {}, root: dir, top });
    const list = readFileSync(path.join(top, "helper/SHA256SUMS"), "utf8");
    const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
    expect(published).toBe(sha(list));
    const listed = list.split("\n").filter((line) => line && !line.includes("  node-v"));
    expect(listed.map((line) => line.split("  ")[1]).sort()).toEqual(["confirm.mjs", "helper.mjs", "install.mjs", ...units].sort());
    for (const line of listed) {
      const [sum, name] = line.split("  ");
      expect(sha(readFileSync(path.join(top, "helper", name!)))).toBe(sum);
    }
  });

  it("is matched by the files the install guide unpacks", async () => {
    const repo = path.join(import.meta.dirname, "..");
    const top = mkdtempSync(path.join(tmpdir(), "wfh-bundle-"));
    onTestFinished(() => rmSync(top, { recursive: true, force: true }));
    const esbuild = { build: async ({ outfile }: { outfile: string }) => writeFileSync(outfile, "built") };
    await buildHelper({ esbuild, common: {}, root: repo, top });
    const guide = readFileSync(path.join(repo, "packages/helper/install.md"), "utf8");
    const listed = readFileSync(path.join(top, "helper/SHA256SUMS"), "utf8")
      .split("\n")
      .filter((line) => line && !line.includes("  node-v"));
    expect(listed.map((line) => line.split("  ")[1]!).filter((name) => !guide.includes(`wolfpack/helper/${name}`))).toEqual([]);
  });

  it("fails the build when a pin is missing", () => {
    expect(() => nodeSumLines('NODE_VERSION="22.1.0"\n')).toThrow("SHA_NODE_LINUX_X64");
  });
});
