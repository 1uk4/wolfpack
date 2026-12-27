/** Files a flake fix may not change (test, CI and tool configuration, and the loop itself), so a flake in one cannot be fixed by it. */
const PROTECTED = [
  /(^|\/)(vitest[.\w-]*|vite\.config[.\w-]*)\.([cm]?[jt]s|json)$/,
  /^\.github\//,
  /(^|\/)turbo\.json$/,
  /(^|\/)__snapshots__\//,
  /^packages\/devtools\/src\/(ci\/|test-runner|test-queue)/,
];

export const isProtected = (path: string): boolean => PROTECTED.some((r) => r.test(path));
