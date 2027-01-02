// Code rules that are not Oxlint rules, so that rules.md lists every one. The scripts stay where they are.
// Every scripts/check-*.mjs needs an entry here (`pnpm check:rules` fails otherwise).
const CHECKS = "CI: checks job (blocking)";
const script = (name, enforces, why, runs = `pnpm check:${name}; ${CHECKS}`) => ({
  id: `check-${name}`,
  script: `scripts/check-${name}.mjs`,
  enforces,
  why,
  runs,
});

export default [
  script("deps", "Every import is declared in the importing package's package.json.", "npm-style hoisting hides gaps that pnpm's strict layout breaks on."),
  script("imports", "Packages import only packages in a lower layer.", "Upward imports end in cycles; the daemons stay peers."),
  script("layout", "Fixed top-level directories and apps, small scripts, one decisions folder with unique numbers.", "A reader finds things where expected."),
  script("names", "File and folder names are kebab-case.", "One naming style, and no case clashes between file systems."),
  script("packages", "Every package manifest has the required fields and a README.", "Packages stay uniform and documented."),
  script(
    "private-terms",
    "No file of the public export holds a private term.",
    "Private names must not be published.",
    `node scripts/check-private-terms.mjs --denylist <file>; ${CHECKS}`,
  ),
  script("shims", "No source file only re-exports, except index barrels and package entry files.", "Leftover move shims hide where code lives."),
  script("sizes", "Files stay under 1000 lines and folders are not overfull.", "No god files."),
  script("tests", "Tests sit next to their source; no tests/ or fixtures/ folders.", "A module's tests are found beside it."),
  script(
    "writing",
    "Markdown in docs/ and packages/agents/ keeps to the sentence length, filler phrase and em dash rules of writing.md.",
    "Readers who were not there follow short, plain text.",
    "pnpm check:writing [files]; CI: checks job (changed files, warn only)",
  ),
  {
    id: "check-ui",
    script: "apps/console/scripts/check-ui.mjs",
    enforces: "Console UI uses the shared colours, surfaces and controls.",
    why: "The UI stays consistent. Warn only, never fails CI (ADR 0116).",
    runs: "pnpm --filter @wolfpack/console check:ui; CI: checks job (warn only)",
  },
  {
    id: "counted-limits",
    enforces:
      "A change adds no comment lines, lint disable comments or bare test matchers to a package's total without a raise with a reason (packages/lint-rules/ratchet/).",
    why: "Today's amounts may only shrink.",
    runs: "pnpm check:rules",
  },
  {
    id: "knip",
    enforces: "No unused files, exports or dependencies (knip.jsonc).",
    why: "Dead code is deleted, not kept.",
    runs: `pnpm check:knip; ${CHECKS}`,
  },
];
