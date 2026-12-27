// Provider key rules (pure). The console never stores or shows a key value.
const SLOT = /^[A-Za-z0-9._-]{1,64}$/;

/** An error text for a bad slot id, or null. */
export function checkKeySlot(slot: string): string | null {
  return SLOT.test(slot) ? null : "a slot is 1-64 letters, digits, dots, underscores or dashes";
}

/** An error text for a bad key value (trim it first), or null. Printable ASCII, no spaces, none of " ' \ $ #. */
export function checkKeyValue(value: string): string | null {
  const v = value.trim();
  if (v === "") return "enter a key, or use Remove";
  if (!/^[\x21-\x7e]+$/.test(v)) return "a key is printable ASCII with no spaces";
  if (/["'\\$#]/.test(v)) return "a key cannot contain \" ' \\ $ or #";
  return null;
}
