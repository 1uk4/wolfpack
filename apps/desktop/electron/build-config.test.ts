/** Seams: electron-builder.yml (schema, targets, files order) and scripts/after-pack.cjs (temp dir). */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const desktop = path.resolve(__dirname, "..");
const req = createRequire(path.join(desktop, "package.json"));
const abReq = createRequire(req.resolve("app-builder-lib/package.json"));
const yaml = abReq("js-yaml");
const config = yaml.load(fs.readFileSync(path.join(desktop, "electron-builder.yml"), "utf8")) as any;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "desktop-build-"));

it("config is accepted by the installed electron-builder schema", async () => {
  const { validateConfiguration } = req("app-builder-lib/out/util/config/config.js");
  await expect(validateConfiguration(config, { info: (): void => {}, warn: (): void => {} })).resolves.toBeUndefined();
});

it("targets and update feed match the release plan", () => {
  const t = (list: any[]) => list.map((x) => `${x.target}:${x.arch}`);
  expect(t(config.mac.target)).toEqual(["dmg:arm64", "zip:arm64"]);
  expect(t(config.win.target)).toEqual(["nsis:x64"]);
  expect(t(config.linux.target)).toEqual(["AppImage:x64", "deb:x64"]);
  expect(config.publish).toEqual([{ provider: "generic", url: "https://github.com/1uk4/wolfpack/releases/download/desktop-latest" }]);
});

it("files: exclude-all comes first and test exclusion follows the electron positive", () => {
  const f: string[] = config.files;
  expect(f[0]).toBe("!**/*");
  const electron = f.indexOf("electron/**/*");
  expect(electron).toBeGreaterThan(0);
  expect(f.indexOf("!electron/**/*.test.*")).toBeGreaterThan(electron);
  expect(f.filter((p) => !p.startsWith("!")).every((p) => f.indexOf(p) > 0)).toBe(true);
});

function fakeContext(platform: string, root: string) {
  return {
    electronPlatformName: platform,
    appOutDir: path.join(root, "out"),
    packager: { appInfo: { productFilename: "App" }, info: { projectDir: path.join(root, "proj") } },
  };
}

it("after-pack on darwin swaps the icns and copies runtime node_modules dereferenced", async () => {
  const root = tmp();
  const res = path.join(root, "out", "App.app", "Contents", "Resources");
  fs.mkdirSync(res, { recursive: true });
  fs.writeFileSync(path.join(res, "icon.icns"), "old");
  fs.mkdirSync(path.join(root, "proj", "build"), { recursive: true });
  fs.writeFileSync(path.join(root, "proj", "build", "icon.icns"), "new");
  const mods = path.join(root, "proj", "runtime", "node_modules");
  fs.mkdirSync(path.join(mods, "x"), { recursive: true });
  fs.writeFileSync(path.join(mods, "x", "file"), "data");
  const outside = path.join(root, "outside-file");
  fs.writeFileSync(outside, "linked");
  fs.symlinkSync(outside, path.join(mods, "link"));
  await req("./scripts/after-pack.cjs")(fakeContext("darwin", root));
  const dest = path.join(res, "runtime", "node_modules");
  expect(fs.readFileSync(path.join(res, "icon.icns"), "utf8")).toBe("new");
  expect(fs.readFileSync(path.join(dest, "x", "file"), "utf8")).toBe("data");
  expect(fs.lstatSync(path.join(dest, "link")).isSymbolicLink()).toBe(false);
  expect(fs.readFileSync(path.join(dest, "link"), "utf8")).toBe("linked");
});

it("after-pack on linux touches nothing", async () => {
  const root = tmp();
  await req("./scripts/after-pack.cjs")(fakeContext("linux", root));
  expect(fs.readdirSync(root)).toEqual([]);
});
