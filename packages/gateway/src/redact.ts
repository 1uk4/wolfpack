export function redactor(key: string) {
  const text = (value: string) => value.split(key).join("[hidden]");
  const deep = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(deep);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [text(k), deep(v)]));
  };
  return { text, deep };
}
