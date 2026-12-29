/** The glob subset the rules use: "**" (any depth), "*" (within one segment) and "{a,b}". Paths are repo relative with "/". */
export function glob(pattern) {
  const body = pattern.replace(/\*\*\/|\*\*|\*|\{([^}]*)\}|[.+?^$()|[\]\\]/g, (m, list) => {
    if (m === "**/") return "(?:[^/]*/)*";
    if (m === "**") return ".*";
    if (m === "*") return "[^/]*";
    if (list !== undefined) return `(?:${list.split(",").join("|").replaceAll(".", "\\.")})`;
    return `\\${m}`;
  });
  const re = new RegExp(`^${body}$`);
  return (path) => re.test(path);
}
