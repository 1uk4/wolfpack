// A plain space stays, unless it follows another. U+2800 and combining marks can look like nothing or change their neighbour.
const HIDDEN = /["\\\u2800]|\p{M}|(?<= ) |(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;

/** Outside text made safe to show between quotes: nothing invisible or direction-changing stays raw. */
export const printable = (text: string): string =>
  text.replace(HIDDEN, (char) => (char === '"' || char === "\\" ? `\\${char}` : `\\u{${char.codePointAt(0)!.toString(16)}}`));
