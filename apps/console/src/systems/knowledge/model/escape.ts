// Whether a keydown is an Esc that should leave the entry page. Ported from the old console's entry-reader (logic unchanged).

/** Pure; the page's listener calls it. `dictationActive` is false in this console (no dictation yet). */
export function shouldGoBackOnEscape(
  e: Pick<KeyboardEvent, "key" | "defaultPrevented" | "metaKey" | "ctrlKey" | "altKey" | "isComposing" | "target">,
  doc: Pick<Document, "querySelector">,
  dictationActive: boolean,
): boolean {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  // Dictation owns this Esc (it cancels the capture); never also navigate.
  if (dictationActive) return false;
  const t = e.target as Element | null;
  if (t && typeof t.closest === "function" && (t.closest("[contenteditable]") || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
  // A dialog or popover above the page owns this Esc.
  if (doc.querySelector('[role="dialog"],[role="alertdialog"],[aria-modal="true"]')) return false;
  return true;
}
