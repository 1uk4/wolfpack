import { describe, expect, it } from "vitest";
import { activeThreadsByCwd, parallelFolderNotice } from "./parallel-folder.js";

describe("parallel folder warning", () => {
  it("names only other busy threads in the same cwd", () => {
    const ts = [
      { id: "a", cwd: "/f", busy: true },
      { id: "b", cwd: "/f", busy: true },
      { id: "c", cwd: "/f", busy: false },
      { id: "d", cwd: "/g", busy: true },
    ];
    const others = activeThreadsByCwd(ts, "a", "/f");
    expect(others).toEqual(["b"]);
    expect(parallelFolderNotice(others)).toBe("Another thread (b) is working in this folder.\n");
    expect(parallelFolderNotice([])).toBe("");
  });
});
