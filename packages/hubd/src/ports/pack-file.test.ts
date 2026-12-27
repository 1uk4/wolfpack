/** Reading a pack.yaml written before roles replaced `reads` (decision 0027). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { packFile } from "./layout.js";
import { parsePack, readPack } from "./pack-file.js";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OLD = `version: 1
revision: 4
pack: { id: demo, name: demo, owner: owner }
machines: { acme: { roles: [worker], channel: stable } }
wolves:
  alpha: { machine: acme, reads: [acme, demo], roles: { demo: librarian } }
  ranger: { machine: acme, reads: [] }
`;

describe("a pack.yaml that still has `reads`", () => {
  it("loads with each listed workspace as a contributor (what reads granted before), an explicit role winning, and no reads left", async () => {
    dir = mkdtempSync(join(tmpdir(), "hubd-packfile-"));
    mkdirSync(dirname(packFile(dir)), { recursive: true });
    writeFileSync(packFile(dir), OLD);
    const pack = await readPack(dir);
    expect(pack?.wolves.alpha?.roles).toEqual({ acme: "contributor", demo: "librarian" });
    expect(pack?.wolves.ranger?.roles).toBeUndefined();
    expect(JSON.stringify(pack)).not.toContain("reads");
  });

  it("is refused when it arrives through the API path (parsePack does not migrate)", () => {
    expect(() => parsePack({ version: 1, revision: 1, pack: { id: "demo", name: "demo", owner: "o" }, wolves: { alpha: { reads: ["acme"] } } })).toThrow(
      /reads/,
    );
  });
});
