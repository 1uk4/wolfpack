import { describe, expect, it } from "vitest";
import { readArgs } from "./args.js";

describe("the installer's arguments", () => {
  it.each([[["update", "--form", "/root/next"]], [["uninstall", "--keep-stat"]], [["rollback", "--to"]], [["status", "now"]], [["status", "--to", "x"]]])(
    "answers %j with the usage",
    (argv) => {
      expect(() => readArgs(argv)).toThrow("usage: install.mjs install");
    },
  );

  it("reads a command with its options", () => {
    expect(readArgs(["uninstall", "--keep-state"])).toMatchObject({ command: "uninstall", values: { "keep-state": true } });
  });
});
