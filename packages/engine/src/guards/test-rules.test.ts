import { describe, expect, it } from "vitest";
import { checkTestRules } from "./command-guard.js";

const wolfpack = {
  run: "node packages/cli/dist/bin/wolfpack.js run test -- run <files>",
  direct: [
    "pnpm * test",
    "npm * test",
    "vitest",
    "npx vitest",
    "pnpm * vitest",
    "tsx --test",
    "npx tsx --test",
    "pnpm * tsx --test",
    "node --test",
    "turbo run test",
    "npx turbo run test",
    "node scripts/turbo.mjs run test",
  ],
};

const REFUSED = [
  "pnpm test",
  "pnpm -r test",
  "pnpm run test",
  "npm test",
  "npm run test",
  "pnpm --filter @wolfpack/cli test",
  "cd x && pnpm test",
  "npx vitest",
  "vitest run a.ts",
  "pnpm vitest",
  "pnpm exec vitest run",
  "./node_modules/.bin/vitest",
  "CI=1 vitest run",
  "tsx --test a.test.ts",
  "npx tsx --test tests/a.test.ts",
  "node --test a.test.js",
  "turbo run test",
  "npx turbo run test --filter=x",
  "node scripts/turbo.mjs run test",
  "git status; pnpm test | tail",
];
const ALLOWED = [
  "pnpm typecheck",
  "pnpm build",
  "pnpm test:live",
  "node scripts/turbo.mjs run typecheck",
  "turbo run build",
  "node packages/cli/dist/bin/wolfpack.js run test -- run packages/agents/src/a.test.ts",
  "wolfpack run test -- related a.ts",
  "node packages/devtools/dist/bin.js test run a.test.ts",
  "grep -rn 'pnpm test' docs",
  "cat vitest.config.ts",
  "grep -n vitest package.json",
  "ls packages/x/test",
  "echo 'run vitest later'",
];

describe("checkTestRules", () => {
  it.each(REFUSED)("refuses %s with the workspace run line", (cmd) => {
    expect(checkTestRules(cmd, wolfpack)).toBe(`this workspace runs tests with: ${wolfpack.run}`);
  });
  it.each(ALLOWED)("allows %s", (cmd) => {
    expect(checkTestRules(cmd, wolfpack)).toBeNull();
  });
  it("applies whatever the workspace declares, not just node tools", () => {
    const py = { run: "make test FILES=<files>", direct: ["pytest", "python -m pytest"] };
    expect(checkTestRules("python -m pytest tests/", py)).toBe("this workspace runs tests with: make test FILES=<files>");
    expect(checkTestRules("pytest -x", py)).not.toBeNull();
    expect(checkTestRules("pnpm test", py)).toBeNull();
  });
  it("blocks nothing without rules", () => {
    expect(checkTestRules("pnpm test", undefined)).toBeNull();
    expect(checkTestRules("vitest", null)).toBeNull();
    expect(checkTestRules("vitest", { run: "x", direct: [] })).toBeNull();
  });
});
