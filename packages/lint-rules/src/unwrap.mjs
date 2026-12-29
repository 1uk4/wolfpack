const WRAPPERS = ["ChainExpression", "ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"];

/** The expression inside `x as T`, `x satisfies T`, `<T>x`, `x!`, parentheses and an optional chain. */
export const unwrap = (node) => (WRAPPERS.includes(node?.type) ? unwrap(node.expression) : node);
