import { unwrap } from "../unwrap.mjs";

export const TEST_FILES = ["**/*.test.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "**/*.suite.ts", "**/{testing,__fixtures__}/**", "vitest.setup.ts"];

export function chain(node) {
  const path = [];
  let afterLastCall;
  let n = unwrap(node);
  while (n) {
    if (n.type === "MemberExpression") {
      path.unshift(n.computed ? n.property.value : n.property.name);
      n = unwrap(n.object);
    } else if (n.type === "CallExpression" || n.type === "TaggedTemplateExpression") {
      afterLastCall ??= [...path];
      n = unwrap(n.callee ?? n.tag);
    } else break;
  }
  return { root: n?.type === "Identifier" ? n.name : undefined, path, afterLastCall: afterLastCall ?? path };
}

export function importsOf(program, from) {
  const found = new Map();
  for (const s of program.body) {
    if (s.type !== "ImportDeclaration" || !from.test(s.source.value)) continue;
    for (const i of s.specifiers) found.set(i.local.name, i.imported?.name ?? i.imported?.value ?? "*");
  }
  return found;
}
