// Which renderer a pending card gets. Single-page ask cards are answered here; paged questionnaires and object cards
// (graph, checklist) arrive in a later version and show a plain row meanwhile.
import { MessageCircleQuestion } from "lucide-react";
import type { ReactNode } from "react";
import type { Card } from "@wolfpack/protocol";
import { AskCardSimple, type CardViewProps } from "./ask-card-simple";

export type CardKind = "simple" | "later";

const SIMPLE_FIELDS = new Set<string>(["free-text", "single", "multi", "confirm"]);

/** `simple` when every field is one the simple form knows and the card is not paged or stepped. */
export function cardKindOf(card: Card): CardKind {
  if (card.paged || card.steps) return "later";
  return card.fields.length > 0 && card.fields.every((f) => SIMPLE_FIELDS.has(f.kind)) ? "simple" : "later";
}

export function CardView(props: CardViewProps): ReactNode {
  if (cardKindOf(props.pending.card) === "simple") return <AskCardSimple {...props} />;
  return (
    <p className="flex items-center gap-2 rounded-lg border border-input bg-muted/40 p-3 text-sm text-muted-foreground">
      <MessageCircleQuestion className="size-4 shrink-0" aria-hidden="true" />
      {props.pending.card.title ? `${props.pending.card.title}: ` : ""}This card opens in a later version.
    </p>
  );
}
