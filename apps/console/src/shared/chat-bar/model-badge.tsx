"use client";

/**
 * The chat bar's model badge (provider mark plus model name) and its picker: provider tabs on top, that provider's models with hint, the current one
 * ticked, and a footer. A popover above the bar on desktop, a bottom sheet (rows of 44px or more) on the phone. Rules live in model-picker-rules.ts.
 * Badge name: the model the last turns ran on (`effective` of GET /v1/threads/:id/model), else the stored pick, else the wolf's default.
 * A fallback (the stored pick could not run) turns the badge to the attention colour and the picker says so.
 */
import { useModelCatalog } from "../query/frame-hooks";
import { useSetThreadModel, useThreadModel } from "../../systems/thread/hooks";
import { cn } from "../ui/cn";
import { bindingForAction, formatBinding } from "../ui/keyboard";
import { Mark, ModelPicker } from "./model-picker";
import { useFrameThreads } from "../shell/frame-data";
import { badgeOf, badgeVisible, compactLabel, defaultDetail } from "./model-picker-rules";

export const MODEL_FOOTER = "Sticks to this thread. Workers keep their own models.";

export function ModelBadge({ wolf, threadId, phone }: { wolf: string; threadId: string; phone: boolean }) {
  const focusHint = formatBinding(bindingForAction("focus-chat-bar"));
  const thread = useThreadModel(threadId).data;
  const rows = useModelCatalog(wolf).data;
  const set = useSetThreadModel(threadId);
  const { load } = useFrameThreads();
  const row = load.status === "ready" ? load.data.find((t) => t.id === threadId) : undefined;
  const badge = badgeOf(thread, rows, (row?.settings as { tier?: string } | undefined)?.tier);
  const dflt = defaultDetail(thread, rows);

  if (!badgeVisible(row as { kind?: string; closed?: boolean; parentThreadId?: string } | undefined)) return null;
  const notice = (
    <>
      {badge.warn && (
        <p data-testid="model-fallback" className="px-3.5 pt-2 font-ui text-xs text-status-attention">
          The picked model can't run on this wolf, so the tier's model is running instead.
        </p>
      )}
      {set.error && (
        <p role="alert" data-testid="model-error" className="px-3.5 pt-2 font-ui text-xs text-destructive">
          {set.error.message}
        </p>
      )}
    </>
  );
  return (
    <ModelPicker
      models={rows ?? []}
      value={thread?.model ?? null}
      onChange={async (m) => (await set.run({ model: m })).ok}
      defaultRow={{ label: "Wolf default", detail: dflt }}
      footer={MODEL_FOOTER}
      notice={notice}
      busy={set.busy}
      phone={phone}
      onOpen={set.reset}
      trigger={({ open, toggle }) => (
        <button
          type="button"
          data-testid="model-badge"
          data-warn={badge.warn ? "true" : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={`Model: ${badge.label} (${focusHint} focuses the message box)`}
          onClick={toggle}
          className={cn(
            "flex min-w-0 items-center gap-1.5 rounded-full border bg-accent/60 px-2 py-0.5 font-ui text-xs hover:bg-accent",
            phone ? "min-h-11 shrink" : "shrink-0",
            badge.warn && "border-status-attention text-status-attention",
            open && !badge.warn && "border-primary",
          )}
        >
          <Mark />
          <span className="min-w-0 max-w-28 truncate">{phone ? compactLabel(badge.label, badge.provider) : badge.label}</span>
        </button>
      )}
    />
  );
}
