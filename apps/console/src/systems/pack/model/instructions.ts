// Pure rules of the workspace Instructions editor (decision 0119): the 64 KB cap, standard names and the revision to send.
export const INSTRUCTIONS_MAX_BYTES = 64 * 1024;
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** UTF-8 size of the text, the unit the hub caps. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Counter state: `over` blocks Save. */
export function byteCounter(text: string): { bytes: number; over: boolean; label: string } {
  const bytes = byteLength(text);
  const kb = (n: number): string => (n / 1024).toFixed(1);
  return { bytes, over: bytes > INSTRUCTIONS_MAX_BYTES, label: `${kb(bytes)} / ${kb(INSTRUCTIONS_MAX_BYTES)} KB` };
}

/** Null when the name is a usable standard name, else the reason in plain words. `instructions` is the main document and not a standard. */
export function standardNameError(name: string, existing: readonly string[] = []): string | null {
  if (name === "") return "Enter a name.";
  if (name === "instructions") return "That name is the main instructions document.";
  if (name === "rules") return "That name is taken by the workspace rules.";
  if (name.length > 64) return "Use 64 characters or fewer.";
  if (!NAME.test(name)) return "Use lower-case letters, digits, - and _, starting with a letter or digit.";
  if (existing.includes(name)) return "A standard with that name already exists.";
  return null;
}
