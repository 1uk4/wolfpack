/**
 * Remark step: a single newline in running text becomes a hard line break, except inside list items and table cells
 * (code fences and inline code are not text nodes, so they never see it).
 */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

const KEEP = new Set(["listItem", "tableCell"]);

function walk(node: MdNode, keep: boolean): void {
  if (!node.children) return;
  const out: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && !keep && child.value?.includes("\n")) {
      child.value.split("\n").forEach((part, i) => {
        if (i > 0) out.push({ type: "break" });
        const text = part.replace(/[ \t]+$/, "");
        if (text !== "") out.push({ type: "text", value: text });
      });
      continue;
    }
    walk(child, keep || KEEP.has(child.type));
    out.push(child);
  }
  node.children = out;
}

export function remarkSoftBreaks() {
  return (tree: MdNode) => walk(tree, false);
}
