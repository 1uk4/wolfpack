// Shared helpers for the console's local a11y lint rules (see index.mjs).

/** Collect every static class token reachable from a className attribute value (literals, template quasis, cn()/clsx() args, ternaries, && chains). */
export function classTokens(attr) {
  const out = [];
  const visit = (node) => {
    if (!node) return;
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string") out.push(...node.value.split(/\s+/).filter(Boolean));
        break;
      case "JSXExpressionContainer":
        visit(node.expression);
        break;
      case "TemplateLiteral":
        for (const q of node.quasis) out.push(...q.value.cooked.split(/\s+/).filter(Boolean));
        node.expressions.forEach(visit);
        break;
      case "CallExpression":
        node.arguments.forEach(visit);
        break;
      case "ConditionalExpression":
        visit(node.consequent);
        visit(node.alternate);
        break;
      case "LogicalExpression":
        visit(node.left);
        visit(node.right);
        break;
      case "ArrayExpression":
        node.elements.forEach(visit);
        break;
      case "ObjectExpression": // cn({ "size-6": open }): the keys are the classes
        for (const p of node.properties) {
          if (p.type === "Property" && p.key.type === "Literal" && typeof p.key.value === "string") out.push(...p.key.value.split(/\s+/).filter(Boolean));
        }
        break;
    }
  };
  visit(attr?.value);
  return out;
}

export function findAttr(node, name) {
  return node.attributes.find((a) => a.type === "JSXAttribute" && a.name.type === "JSXIdentifier" && a.name.name === name);
}

export function hasSpread(node) {
  return node.attributes.some((a) => a.type === "JSXSpreadAttribute");
}

export function elementName(node) {
  return node.name.type === "JSXIdentifier" ? node.name.name : null;
}

/** Static string value of an attribute, or null. */
export function attrString(attr) {
  const v = attr?.value;
  if (!v) return null;
  if (v.type === "Literal" && typeof v.value === "string") return v.value;
  if (v.type === "JSXExpressionContainer" && v.expression.type === "Literal" && typeof v.expression.value === "string") return v.expression.value;
  return null;
}
