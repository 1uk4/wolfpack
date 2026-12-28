"use client";
// The New loop wizard: describe the job, the wolf drafts, review and create. Sheet: a side panel on desktop, full height on a phone.
// Create is real (the work item under the domain's Loops initiative); the draft is the wolf's, from POST /v1/loops/draft.
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { Button } from "../../../shared/ui/button";
import { cn } from "../../../shared/ui/cn";
import { refusalText } from "../../../shared/app/refusal";
import { StateBlock } from "../../../shared/ui/page";
import { Sheet } from "../../../shared/ui/sheet";
import { useIsWide } from "../../../shared/ui/use-media";
import { useWolfNames } from "../../../shared/wolf-names";
import { useCreateLoop, useDraftLoop, useLoopsTimezone, type LoopDraft } from "../hooks";
import {
  CREATE_STEP_LABEL,
  DEFAULT_SETTINGS,
  WIZARD_STEPS,
  canAdvance,
  describeLoop,
  needsRedraft,
  type CreateStep,
  type DraftSource,
  type WizardFields,
  type WizardStep,
} from "../model";
import { LoopEditor } from "./loop-editor";
import { useModelName } from "./model-row";

const field = "min-h-11 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground";
const EMPTY: WizardFields = { domain: "", wolf: "", description: "", title: "", prompt: "", settings: DEFAULT_SETTINGS };

function Steps({ step }: { step: WizardStep }): ReactNode {
  return (
    <ol aria-label="Progress" className="flex gap-1 text-xs">
      {WIZARD_STEPS.map((s) => (
        <li
          key={s.id}
          aria-current={s.id === step ? "step" : undefined}
          className={cn(
            "flex-1 border-b-2 pb-1 text-center",
            s.id === step ? "border-primary font-medium text-foreground" : "border-border text-muted-foreground",
          )}
        >
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function Label({ text, error, children }: { text: string; error?: string | undefined; children: ReactNode }): ReactNode {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-muted-foreground">{text}</span>
      {children}
      {error ? (
        <span role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </span>
      ) : null}
    </label>
  );
}

export function NewLoopWizard({
  open,
  domains,
  onClose,
  onCreated,
}: {
  open: boolean;
  domains: readonly string[];
  onClose: () => void;
  onCreated: (id: string) => void;
}): ReactNode {
  const wide = useIsWide();
  const writes = useWritesEnabled();
  const create = useCreateLoop();
  const draftWithWolf = useDraftLoop();
  const [step, setStep] = useState<WizardStep>("describe");
  const [f, setF] = useState<WizardFields>(EMPTY);
  const [drafting, setDrafting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failMsg, setFailMsg] = useState("");
  const [round, setRound] = useState(0);
  // The item was created but a later step failed: Finish resumes on this id and never creates again.
  const [partial, setPartial] = useState<{ id: string; title: string; step: CreateStep; message: string } | null>(null);
  const token = useRef(0);
  const drafted = useRef<DraftSource | null>(null);
  const domainRef = useRef<HTMLSelectElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const reviewRef = useRef<HTMLHeadingElement>(null);
  const { timezone: tz, error: tzError, notServed } = useLoopsTimezone();
  const set = (p: Partial<WizardFields>) => setF((x) => ({ ...x, ...p }));
  const wolves = useWolfNames().data ?? [];
  const domainOptions = [...domains].sort();
  const modelName = useModelName(f.wolf || undefined, f.settings.model);

  const reset = useCallback(() => {
    token.current++;
    drafted.current = null;
    setStep("describe");
    setF(EMPTY);
    setDrafting(false);
    setFailed(false);
    setFailMsg("");
    setPartial(null);
  }, []);
  // A create that went through only in part keeps the sheet's state across close and reopen, so Finish resumes it and never creates twice.
  const close = () => {
    if (!partial) reset();
    onClose();
  };
  // Closed from outside (or reopened): start clean, unless a half-created loop is waiting for Finish.
  useEffect(() => {
    if (!open && !partial) reset();
  }, [open, partial, reset]);
  // Move focus to the new step's first field (not on first open: the Sheet does that).
  const prevStep = useRef(step);
  useEffect(() => {
    if (prevStep.current === step) return;
    prevStep.current = step;
    if (step === "describe") domainRef.current?.focus();
    if (step === "review") reviewRef.current?.focus();
  }, [step]);
  useEffect(() => {
    if (step === "draft" && !drafting && !failed) titleRef.current?.focus();
  }, [step, drafting, failed]);

  const draft = (from: WizardFields) => {
    const mine = ++token.current;
    drafted.current = { domain: from.domain, wolf: from.wolf, description: from.description };
    setStep("draft");
    setDrafting(true);
    setFailed(false);
    draftWithWolf({ domain: from.domain, wolf: from.wolf, description: from.description }).then(
      (d: LoopDraft) => {
        if (mine !== token.current) return;
        // The draft never picks a model: the owner's pick stays.
        setF((x) => ({ ...x, title: d.title, prompt: d.prompt, settings: { ...d.settings, model: x.settings.model ?? null } }));
        setRound((r) => r + 1);
        setDrafting(false);
      },
      (e: unknown) => {
        if (mine !== token.current) return;
        setFailMsg(refusalText(e));
        setFailed(true);
        setDrafting(false);
      },
    );
  };

  return (
    <Sheet open={open} onClose={close} title="New loop" layout={wide ? "side" : "bottom"} header={<Steps step={step} />}>
      <div className="flex flex-col gap-4 py-3 @container">
        {step === "describe" ? (
          <>
            <Label text="Domain">
              <select ref={domainRef} className={field} value={f.domain} onChange={(e) => set({ domain: e.target.value })}>
                <option value="">Pick a domain</option>
                {domainOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </Label>
            <Label text="Wolf">
              {/* Models differ per machine, so a new wolf starts on its default. */}
              <select className={field} value={f.wolf} onChange={(e) => set({ wolf: e.target.value, settings: { ...f.settings, model: null } })}>
                <option value="">Pick a wolf</option>
                {wolves.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </Label>
            <Label text="Describe the job">
              <textarea
                className={cn(field, "min-h-28 py-2")}
                value={f.description}
                placeholder="Every morning, check the job boards and write a short digest"
                onChange={(e) => set({ description: e.target.value })}
              />
            </Label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button disabled={!canAdvance("describe", f)} onClick={() => (needsRedraft(f, drafted.current) ? draft(f) : setStep("draft"))}>
                <Sparkles className="size-4" aria-hidden /> Next
              </Button>
            </div>
          </>
        ) : null}
        {step === "draft" && drafting ? <StateBlock kind="loading" text={`${f.wolf} is drafting the loop`} /> : null}
        {step === "draft" && failed ? (
          <>
            <StateBlock
              kind="error"
              text={failMsg ? `The wolf could not draft the loop: ${failMsg}` : "The wolf could not draft the loop"}
              onRetry={() => draft(f)}
            />
            <div>
              <Button variant="ghost" onClick={() => setStep("describe")}>
                Back
              </Button>
            </div>
          </>
        ) : null}
        {step === "draft" && !drafting && !failed ? (
          <>
            <p className="text-xs text-muted-foreground">Draft</p>
            <Label text="Title" error={f.title.trim() === "" ? "Give the loop a title" : undefined}>
              <input ref={titleRef} className={field} value={f.title} onChange={(e) => set({ title: e.target.value })} />
            </Label>
            <Label text="Prompt" error={f.prompt.trim() === "" ? "Write the prompt the wolf runs" : undefined}>
              <textarea className={cn(field, "min-h-32 py-2")} value={f.prompt} onChange={(e) => set({ prompt: e.target.value })} />
            </Label>
            <div>
              <Button variant="outline" onClick={() => draft(f)}>
                <Sparkles className="size-4" aria-hidden /> Redraft
              </Button>
            </div>
            {tz ? (
              <LoopEditor
                key={round}
                value={f.settings}
                onChange={(settings) => set({ settings })}
                wolf={f.wolf}
                tz={tz}
                saveLabel="Next"
                cancelLabel="Back"
                saveDisabled={f.title.trim() === "" || f.prompt.trim() === ""}
                onCancel={() => setStep("describe")}
                onSave={() => canAdvance("draft", f) && setStep("review")}
              />
            ) : tzError ? (
              <StateBlock kind="error" text={`Could not load the time zone: ${tzError.message}`} />
            ) : (
              <StateBlock kind="loading" text="Loading the time zone" />
            )}
          </>
        ) : null}
        {step === "review" ? (
          <>
            <h3 ref={reviewRef} tabIndex={-1} className="sr-only outline-none">
              Review the loop
            </h3>
            <p className="text-sm text-muted-foreground">{describeLoop(f.settings, f.wolf)}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Title</dt>
              <dd>{f.title}</dd>
              <dt className="text-muted-foreground">Wolf</dt>
              <dd>{f.wolf}</dd>
              <dt className="text-muted-foreground">Domain</dt>
              <dd>{f.domain}</dd>
              <dt className="text-muted-foreground">Model</dt>
              <dd>{modelName ?? "Wolf default"}</dd>
            </dl>
            <p aria-label="Prompt preview" className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border border-border p-2 text-sm">
              {f.prompt}
            </p>
            {partial ? (
              <StateBlock kind="error" text={`Created ${partial.title}, but ${CREATE_STEP_LABEL[partial.step]} failed: ${partial.message}`} />
            ) : create.error ? (
              <StateBlock kind="error" text={`Could not create the loop: ${refusalText(create.error)}`} />
            ) : null}
            <div className="flex justify-end gap-2">
              {partial ? null : (
                <Button variant="ghost" onClick={() => setStep("draft")}>
                  Back
                </Button>
              )}
              <Button
                disabled={!writes || notServed || create.busy}
                onClick={() => {
                  const mine = token.current;
                  const title = f.title.trim();
                  const base = { title, domain: f.domain, wolf: f.wolf, prompt: f.prompt, settings: f.settings };
                  void create.run(partial ? { ...base, resume: { id: partial.id, from: partial.step } } : base).then((r) => {
                    if (!r.ok || mine !== token.current) return;
                    if (r.data.failed) {
                      setPartial({ id: r.data.id, title, step: r.data.failed.step, message: r.data.failed.message });
                      return;
                    }
                    reset();
                    onCreated(r.data.id);
                  });
                }}
              >
                {partial ? "Finish" : "Create"}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
