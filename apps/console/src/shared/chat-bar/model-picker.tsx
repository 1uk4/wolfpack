"use client";

/**
 * The one model picker, used by the chat bar's badge and by every settings page that picks a model. Presentational: it lists the hub catalog's rows
 * (provider tabs when there is more than one provider, name, one-line description, in/out price per 1M tokens, a check on the current pick), a
 * "Default" badge on the default model when the pick may follow one, and an optional footer. A popover on desktop, a bottom sheet (rows of 44px or more) on the phone. The provider list comes
 * from the catalog rows only, so a new provider needs no change here. Rules live in model-picker-rules.ts.
 */
import { CheckIcon, ChevronDownIcon, KeyRoundIcon } from "lucide-react";
import { forwardRef, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode } from "react";
import type { ModelRow } from "@wolfpack/protocol";
import { ProviderLogo } from "../provider-logo";
import { Badge } from "../ui/badge";
import { cn } from "../ui/cn";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { Sheet } from "../ui/sheet";
import { pickerProviders, type PickerModel } from "./model-picker-rules";

export interface ModelRef {
  provider: string;
  id: string;
}

export interface ModelPickerProps {
  /** Catalog rows (`useModelCatalog().data`). Rows that are not coding-chat are not listed. */
  models: readonly ModelRow[];
  /** The current pick; null when none (the default, if offered, is ticked). Compared on provider and id. */
  value: ModelRef | null;
  /** Called with the picked row, or null for the default. Return false (or reject) to keep the picker open. */
  onChange: (model: ModelRef | null) => void | boolean | Promise<void | boolean>;
  /**
   * The pick may follow the wolf's default: `model` is badged, and picking it sends null. When it is unknown or not listed, a plain "Wolf default"
   * row is shown instead. Omit for pickers that always hold a model.
   */
  wolfDefault?: { model: ModelRef | null };
  /** Text under the rows, e.g. "Sticks to this thread." */
  footer?: ReactNode;
  /** Extra content above the footer, e.g. a warning or an error. */
  notice?: ReactNode;
  /** The button that opens the picker. */
  trigger: (state: { open: boolean; toggle: () => void }) => ReactNode;
  phone: boolean;
  disabled?: boolean;
  /** Disables the rows while a save runs. */
  busy?: boolean;
  /** List rows that are not coding-chat too (settings pickers). */
  includeAll?: boolean;
  /** Only these providers get a tab (e.g. the memory model is Anthropic only). */
  providers?: readonly string[];
  /** Called when the picker opens (reset a stale error here). */
  onOpen?: () => void;
}

export function ModelPicker({
  models,
  value,
  onChange,
  wolfDefault,
  footer,
  notice,
  trigger,
  phone,
  disabled,
  busy,
  onOpen,
  includeAll,
  providers: only,
}: ModelPickerProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const providers = pickerProviders(models, { ...(includeAll ? { includeAll } : {}), ...(only ? { providers: only } : {}), current: value });
  const frozen = busy || saving;
  const same = (a: ModelRef | null | undefined, b: ModelRef) => a?.provider === b.provider && a.id === b.id;
  const dflt = wolfDefault?.model;
  const badged = !!dflt && providers.some((p) => p.models.some((m) => same(dflt, m)));
  const active = providers.find((p) => p.provider === (tab ?? value?.provider ?? dflt?.provider)) ?? providers[0];
  const toggle = () => {
    if (disabled) return;
    if (!open) {
      opener.current = document.activeElement as HTMLElement | null;
      setTab(null);
      onOpen?.();
    }
    setOpen(!open);
  };
  const pick = async (m: PickerModel | null) => {
    setSaving(true);
    try {
      const r = await onChange(m ? { provider: m.provider, id: m.id } : null);
      if (r !== false) setOpen(false);
    } catch {
      // stays open: the caller shows the failure in `notice`
    } finally {
      setSaving(false);
    }
  };
  const focusTrigger = () => opener.current?.focus();
  const close = () => {
    setOpen(false);
    focusTrigger();
  };
  /** Arrow keys, Home and End move between the enabled rows. */
  const onKeys = (e: KeyboardEvent) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]:not([disabled])') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === "ArrowDown"
        ? rows[Math.min(at + 1, rows.length - 1)]
        : e.key === "ArrowUp"
          ? rows[Math.max(at - 1, 0)]
          : e.key === "Home"
            ? rows[0]
            : e.key === "End"
              ? rows.at(-1)
              : undefined;
    if (to) {
      e.preventDefault();
      to.focus();
    }
  };
  const rowCls = cn("flex min-h-11 w-full items-center gap-2.5 px-3.5 py-2 text-left font-ui text-sm hover:bg-accent", phone && "min-h-14");

  const body = (
    <div
      data-testid="model-picker"
      data-layout={phone ? "sheet" : "popover"}
      role={phone ? undefined : "dialog"}
      aria-label={phone ? undefined : "Choose a model"}
    >
      {providers.length > 1 && (
        <div className="flex gap-1.5 px-2.5 pb-1.5 pt-2.5">
          {providers.map((p) => (
            <button
              key={p.provider}
              type="button"
              data-testid={`model-tab-${p.provider}`}
              data-dim={p.dim ? "true" : undefined}
              aria-pressed={p.provider === active?.provider}
              onClick={() => setTab(p.provider)}
              className={cn(
                "flex min-h-9 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-2 font-ui text-xs",
                phone && "min-h-11",
                p.provider === active?.provider && "border-primary bg-accent",
                p.dim && "border-dashed opacity-50",
              )}
            >
              <ProviderLogo provider={p.provider} size={14} />
              {p.label}
              {p.dim && <KeyRoundIcon aria-hidden className="size-3" />}
            </button>
          ))}
        </div>
      )}
      <div ref={list} role="listbox" tabIndex={0} aria-label="Models" aria-busy={frozen || undefined} onKeyDown={onKeys} className="flex flex-col">
        {wolfDefault && !badged && (
          <button
            type="button"
            role="option"
            aria-selected={!value}
            data-testid="model-default"
            disabled={frozen}
            onClick={() => void pick(null)}
            className={cn(rowCls, "disabled:opacity-50", !value && "bg-accent/50")}
          >
            <span className="min-w-0 flex-1">
              <b className="font-semibold">Wolf default</b> <span className="text-xs text-muted-foreground">· follows the wolf's setting</span>
            </span>
            <span className="w-4">{!value && <CheckIcon aria-hidden className="size-4 text-primary" />}</span>
          </button>
        )}
        {active?.models.map((m) => {
          const isDefault = !!wolfDefault && same(dflt, m);
          const cur = value ? same(value, m) : isDefault;
          return (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={cur}
              data-testid={`model-row-${m.id}`}
              disabled={(m.disabled && !isDefault) || frozen}
              aria-current={cur ? "true" : undefined}
              onClick={() => void pick(isDefault ? null : m)}
              className={cn(rowCls, "disabled:opacity-50 disabled:hover:bg-transparent", cur && "bg-accent/50")}
            >
              <span className="min-w-0 flex-1">
                <b className="font-semibold">{m.label}</b>
                {isDefault && <Badge className="ml-1.5 py-0">Default</Badge>}
                {m.hint && <span className="text-xs text-muted-foreground"> · {m.hint}</span>}
                {(m.why ?? m.price) && <span className="block text-xs text-muted-foreground">{m.why ?? `${m.price} per 1M tokens (in / out)`}</span>}
              </span>
              <span className="w-4">{cur && <CheckIcon aria-hidden className="size-4 text-primary" />}</span>
            </button>
          );
        })}
      </div>
      {notice}
      {footer && <p className="border-t px-3.5 pb-2 pt-2 font-ui text-xs text-muted-foreground">{footer}</p>}
    </div>
  );

  const button = trigger({ open, toggle });
  if (phone) {
    return (
      <>
        {button}
        <Sheet open={open} onClose={close} title="Choose a model" layout="bottom">
          {body}
        </Sheet>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={(o) => (o ? toggle() : close())}>
      <PopoverAnchor asChild>{button}</PopoverAnchor>
      <PopoverContent
        side="top"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focusTrigger();
        }}
        align="start"
        className="w-[min(21rem,calc(100vw-1rem))] p-0"
      >
        {body}
      </PopoverContent>
    </Popover>
  );
}

/** The default trigger for a picker that sits in a settings row: the current model's name and a chevron. Forwards its ref and extra props: the popover anchors on it. */
export const ModelSelectTrigger = forwardRef<
  HTMLButtonElement,
  { label: string; name: string; open: boolean; toggle: () => void } & Omit<ComponentPropsWithoutRef<"button">, "children" | "name">
>(function ModelSelectTrigger({ label, name, open, toggle, disabled, ...rest }, ref) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      onClick={toggle}
      className="flex min-h-11 w-48 items-center justify-between gap-2 rounded-md border border-border bg-transparent px-2 text-sm disabled:opacity-50 md:min-h-9"
    >
      <span className="truncate">{name}</span>
      <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
    </button>
  );
});
