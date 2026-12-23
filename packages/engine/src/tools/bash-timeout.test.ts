import { describe, expect, it, vi } from "vitest";
import { withDefaultBashTimeout } from "./tools.js";

describe("withDefaultBashTimeout (work-wolfpack-mtoN31X)", () => {
  it("gives a call without a timeout 600 s, and keeps an explicit one", async () => {
    const execute = vi.fn(async (_args: { command: string; timeout?: number }) => "ok");
    const tool = withDefaultBashTimeout({ execute });
    await tool.execute({ command: "sleep 1" });
    await tool.execute({ command: "sleep 1", timeout: 30 });
    expect(execute.mock.calls.map((c) => c[0].timeout)).toEqual([600, 30]);
  });

  it("tells the model the default in the tool description", () => {
    const tool = withDefaultBashTimeout({ description: "Run bash.", execute: async () => "" });
    expect(tool.description).toContain(
      "Default timeout 600 s; pass `timeout` (seconds) for longer commands such as builds, installs, deploys or full test runs",
    );
  });

  it("words a timeout so the model scopes the next search", async () => {
    const tool = withDefaultBashTimeout({
      execute: async (_a: { command: string }): Promise<string> => {
        throw new Error("Command timed out after 600 seconds");
      },
    });
    await expect(tool.execute({ command: "find / -name x" })).rejects.toThrow(
      "Command timed out after 600s; scope the search (no find / or home-wide grep), or pass timeout",
    );
  });
});
