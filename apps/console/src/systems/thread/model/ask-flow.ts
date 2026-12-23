// The paged ask's pure rules (TH-11.10, .12, .13): which questions still block, how far along the owner is, what the button says.
import type { Card } from "@wolfpack/protocol";
import { fieldBlank, fieldsComplete, visibleFields, visibleSteps, type CardDraft } from "./thread-cards";

/** 'Q<n>' by position in the card. On a non-last page only that page's visible unanswered required fields count; on the last page the whole card. */
export function missingNames(card: Card, draft: CardDraft, page: number): string[] {
  const steps = visibleSteps(card, draft);
  const last = page >= steps.length - 1;
  const inPlay = last ? visibleFields(card, draft) : (steps[page]?.fields ?? []);
  return inPlay.filter((f) => !fieldsComplete([f], draft)).map((f) => `Q${card.fields.findIndex((x) => x.id === f.id) + 1}`);
}

/** The share of questions answered, rounded to a percent (none 0, all 100). */
export function progressPercent(card: Card, draft: CardDraft): number {
  const fields = visibleFields(card, draft);
  if (fields.length === 0) return 100;
  const done = fields.filter((f) => !fieldBlank(f, draft[f.id])).length;
  return Math.round((done / fields.length) * 100);
}

/** The pages' question ids, as wolfd keys them (the console core takes no runtime protocol import): sent with a save or submit so a revised card is a 409. */
export function stepsKeyOf(card: Card): string {
  return (card.steps ?? [{ fields: card.fields.map((f) => f.id) }]).map((s) => s.fields.join(",")).join("|");
}

export const actionLabel = (page: number, pages: number): "Next" | "Submit" => (page >= pages - 1 ? "Submit" : "Next");

/** The hint under the button: 'Answer to continue: Q8, Q10', or once armed 'Q8 and Q10 aren't answered'. */
export function missingHint(names: readonly string[], armed = false): string {
  if (!armed) return `Answer to continue: ${names.join(", ")}`;
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
  return `${list} ${names.length > 1 ? "aren't" : "isn't"} answered`;
}
