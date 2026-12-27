import { describe, expect, it } from "vitest";
import { uncleanReason } from "./worktree-clean.js";

describe("uncleanReason", () => {
  it("treats only disposable build dirs as clean among ignored files", () => {
    expect(uncleanReason("!! node_modules/\n!! packages/a/dist/\n!! .turbo/\n!! apps/c/.next/\n!! coverage/\n!! tsconfig.tsbuildinfo")).toBeUndefined();
    expect(uncleanReason("")).toBeUndefined();
  });

  it("keeps a worktree with tracked or untracked changes, or an ignored file that is not disposable", () => {
    expect(uncleanReason(" M a.ts")).toBe("uncommitted changes");
    expect(uncleanReason("?? new.txt\n!! node_modules/")).toBe("uncommitted changes");
    expect(uncleanReason("!! node_modules/\n!! .env")).toBe("ignored file .env");
    expect(uncleanReason("!! secrets/")).toBe("ignored file secrets");
  });
});
