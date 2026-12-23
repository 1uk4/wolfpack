import { describe, expect, it } from "vitest";
import { runReleaseCli } from "./release-args.js";
import type { ReleaseCmdOptions } from "./commands/release.js";

/** Plain recorders: the dispatched ref and the printed text are the contract (outbound effects). */
async function run(args: string[], defaultRef?: unknown) {
  const refs: string[] = [];
  const out: string[] = [];
  const released: ReleaseCmdOptions[] = [];
  await runReleaseCli(args, {
    dispatch: (r) => void refs.push(r),
    release: async (o) => void released.push(o),
    print: (t) => void out.push(t),
    defaultRef: defaultRef as string | undefined,
  });
  return { refs, text: out.join(""), released };
}

describe("wolfpack release argument handling", () => {
  it("--help and -h print usage (with the effective default ref) and neither dispatch nor tag", async () => {
    for (const flag of ["--help", "-h"]) {
      const r = await run(["publish", flag], "wolf/acme");
      expect(r.refs).toEqual([]);
      expect(r.text).toContain("release -- publish");
      expect(r.text).toContain("default ref wolf/acme");
    }
    const r = await run(["--help"]);
    expect(r.released).toEqual([]);
    expect(r.text).toContain("release -- publish");
  });

  it("unknown flags are refused before anything is dispatched or tagged", async () => {
    await expect(run(["publish", "--bogus"])).rejects.toThrow(/unknown argument "--bogus"/);
    await expect(run(["--bogus"])).rejects.toThrow(/unknown argument "--bogus"/);
  });

  it("publish ref precedence is --ref, then the configured default, then wolf/1uk4 (bad defaults fall through)", async () => {
    expect((await run(["publish"])).refs).toEqual(["wolf/1uk4"]);
    expect((await run(["publish", "--ref", "feat/x"])).refs).toEqual(["feat/x"]);
    expect((await run(["publish"], "wolf/acme")).refs).toEqual(["wolf/acme"]);
    expect((await run(["publish", "--ref", "feat/x"], "wolf/acme")).refs).toEqual(["feat/x"]);
    for (const bad of [42, "  ", {}, ["x"]]) expect((await run(["publish"], bad)).refs).toEqual(["wolf/1uk4"]);
  });

  it("release passes parsed options through", async () => {
    const r = await run(["wolfd", "--minor", "--version", "1.2.3", "--dry-run", "-y"]);
    expect(r.released).toEqual([{ only: ["wolfd"], bump: "minor", version: "1.2.3", dryRun: true, yes: true }]);
  });
});
