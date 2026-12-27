"use client";
// The one skill editor. It keeps its own copy of the text: a live update or a failed re-read never replaces what the owner typed.
import { SKILL_MAX_BYTES, SkillIdSchema, validateSkillText } from "@wolfpack/protocol";
import { cloneElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { refusalText } from "../../../shared/app/refusal";
import { Switch } from "../../../shared/ui/controls";
import { Button, ConfirmButton, StateBlock } from "../../../shared/ui/page";
import {
  addSkillSend,
  dropSkillDraft,
  dropSkillSend,
  getSkillDraft,
  getSkillSend,
  setSkillDraft,
  skillDraftKey,
  type SkillDraft,
  type SkillSend,
} from "../model/skill-drafts";
import { newSkillText, readSkillFields, writeSkillFields } from "../model/skill-text";
import { mayHaveWritten, useDeleteSkill, usePutSkill, useReadSkill, useSkill, type SkillDoc, type SkillVersion } from "../hooks";

type Failure = { status?: number; code?: string; message?: string } | null;

export function skillLoadError(e: Failure, scope: string): string {
  if (e?.code === "machine_offline" || e?.code === "machine_timeout") return `${scope || "The machine"} is offline, so its skills can't be read now.`;
  if (e?.status === 404) return scope ? "This hub or wolf is too old for skills. Update it from Pack." : "This hub is too old for skills. Update it from Pack.";
  return refusalText(e);
}

const stale = (e: Failure): boolean => e?.code === "conflict" || e?.code === "precondition_failed";

/** The first words about a write that may or may not have gone through. */
function unsure(e: NonNullable<Failure>, scope: string, offline: string, unknown: string): string {
  const who = scope || "The hub";
  if (e.code === "machine_offline") return `${who} is offline, so ${offline}.`;
  // server_error is the client's own text for an answer that gave no reason.
  const said = (e.status ?? 0) >= 500 && !["machine_timeout", "timeout", "bad_response", "server_error"].includes(e.code ?? "") && e.message?.trim();
  if (said) return `${who} answered with an error: ${said.replace(/\.$/, "")}. ${unknown[0]!.toUpperCase()}${unknown.slice(1)}.`;
  return `${who} did not answer, so ${unknown}.`;
}

export function SkillEditor({
  scope,
  id,
  canWrite,
  onClose,
}: {
  scope: string;
  id: string | null;
  canWrite: boolean;
  onClose: (message?: string) => void;
}): ReactNode {
  const q = useSkill(scope, id);
  const gone = q.error?.status === 404;
  // A deleted skill with unsaved text still opens, so the text can be copied.
  if (id !== null && q.data === undefined && !(gone && getSkillDraft(skillDraftKey(scope, id)))) {
    const e = q.error;
    return (
      <>
        <Button onClick={() => onClose()}>Back to skills</Button>
        {e ? (
          <StateBlock
            kind="error"
            text={
              e.status === 403 && /symlink/.test(e.message)
                ? "This skill is read-only: it is a link on the wolf's machine, so its text can't be opened here."
                : e.status === 404
                  ? "This skill was not found. It may have been deleted."
                  : skillLoadError(e, scope)
            }
            onRetry={() => void q.refresh()}
          />
        ) : (
          <StateBlock kind="loading" text="Loading skill…" />
        )}
      </>
    );
  }
  return <Form scope={scope} id={id} latest={q.data ?? null} gone={gone} canWrite={canWrite} onClose={onClose} />;
}

function draftOf(doc: SkillDoc | null): SkillDraft {
  if (!doc) return { description: "", body: "", typedOnly: false, raw: null };
  const fields = readSkillFields(doc.text);
  return fields ? { ...fields, raw: null } : { description: "", body: "", typedOnly: false, raw: doc.text.replace(/\r\n/g, "\n") };
}

function textOf(base: SkillDoc | null, id: string, draft: SkillDraft): string {
  if (!base) return newSkillText(id, draft);
  if (draft.raw === null) return writeSkillFields(base.text, draft);
  const was = base.text.replace(/\r\n/g, "\n");
  if (draft.raw === was) return base.text;
  return was === base.text ? draft.raw : draft.raw.replace(/\n/g, "\r\n");
}

const same = (a: SkillDraft, b: SkillDraft): boolean => a.description === b.description && a.body === b.body && a.typedOnly === b.typedOnly && a.raw === b.raw;

const BOX = "w-full rounded-md border border-input bg-transparent px-2 text-sm text-foreground read-only:text-muted-foreground";

function Field({ label, error, hint, children }: { label: string; error?: string | null; hint?: string; children: ReactElement }): ReactNode {
  const note = useId();
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {cloneElement(children as ReactElement<Record<string, unknown>>, error ? { "aria-invalid": true, "aria-describedby": note } : {})}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      {error ? (
        <span id={note} role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
    </label>
  );
}

interface Errors {
  name?: string;
  description?: string;
  text?: string;
}

function Form({
  scope,
  id,
  latest,
  gone,
  canWrite,
  onClose,
}: {
  scope: string;
  id: string | null;
  latest: SkillDoc | null;
  gone: boolean;
  canWrite: boolean;
  onClose: (message?: string) => void;
}): ReactNode {
  const creating = id === null;
  const put = usePutSkill();
  const remove = useDeleteSkill();
  const read = useReadSkill();
  const key = skillDraftKey(scope, id);
  const [stored] = useState(() => getSkillDraft(key));
  /** A request an earlier editor of this skill started: still on its way, or failed and not yet shown. */
  const [unseen] = useState(() => getSkillSend(key));
  const [restored, setRestored] = useState(stored !== undefined);
  const [base, setBase] = useState<SkillDoc | null>(stored ? stored.base : latest);
  const [draft, setDraft] = useState<SkillDraft>(() => stored?.draft ?? draftOf(latest));
  const [name, setName] = useState(stored?.name ?? "");
  const [errors, setErrors] = useState<Errors>({});
  const [failed, setFailed] = useState<string | null>(null);
  /** The text of a save that got no clear answer; a read that shows it settles that it landed. */
  const [unsureOf, setUnsureOf] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [saved, setSaved] = useState(false);
  /** The request in flight. The ref answers at once, so a second click or a keystroke can't slip in before the render. */
  const [pending, setPending] = useState<"save" | "delete" | "load" | null>(unseen?.what ?? null);
  const sending = useRef(unseen !== undefined);
  const begin = (what: "save" | "delete" | "load"): void => {
    sending.current = true;
    setPending(what);
  };
  const end = (): void => {
    sending.current = false;
    setPending(null);
  };
  const mounted = useRef(true);
  const box = useRef<HTMLDivElement | null>(null);
  const dirty = creating ? name !== "" || draft.description !== "" || draft.body !== "" || draft.typedOnly : !same(draft, draftOf(base));
  /** The versions our own saves replaced: a read that still answers one of them is behind, not newer. */
  const [replaced, setReplaced] = useState<readonly SkillVersion[]>(stored?.replaced ?? []);
  const newer = !creating && latest !== null && base !== null && latest.version !== base.version && !replaced.includes(latest.version);
  useEffect(() => {
    mounted.current = true;
    // A new skill starts in its name box; an existing one takes focus as a whole, so a phone opens no keyboard.
    const first = creating ? box.current?.querySelector<HTMLElement>('[aria-label="Name"]') : box.current;
    first?.focus?.();
    return () => {
      mounted.current = false;
    };
  }, [creating]);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus?.();
  }, [errors]);
  useEffect(() => {
    if (dirty) setSkillDraft(key, { draft, base, name, replaced });
    else dropSkillDraft(key);
  }, [key, dirty, draft, base, name, replaced]);
  // A read that has caught up ends the wait for older copies (an etag can come back when someone reverts the text).
  useEffect(() => {
    if (replaced.length > 0 && latest !== null && base !== null && latest.version === base.version) setReplaced([]);
  }, [latest, base, replaced]);
  // A newer version replaces an untouched copy; an edited one stays and is called out.
  useEffect(() => {
    if (!newer || pending) return;
    if (!dirty || latest.text === textOf(base, id!, draft)) {
      setBase(latest);
      setDraft(draftOf(latest));
      setRefused(false);
      setRestored(false);
    }
  }, [newer, pending, latest, dirty, base, id, draft]);
  useEffect(() => {
    if (unsureOf === null || latest?.text !== unsureOf) return;
    setUnsureOf(null);
    setFailed(null);
    setSaved(true);
  }, [unsureOf, latest]);
  const changedElsewhere = !creating && (refused || (newer && dirty && (!pending || pending === "load")));
  // The notice can appear below the fold, or under the floating chat bar on a phone. Scrolling moves neither focus nor the caret.
  const notice = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (gone || changedElsewhere) notice.current?.scrollIntoView?.({ block: "center" });
  }, [gone, changedElsewhere]);
  const readOnly = !canWrite || latest?.readOnly === true;
  const locked = readOnly || pending !== null;
  const edit = (patch: Partial<SkillDraft>): void => {
    if (sending.current) return;
    setDraft((d) => ({ ...d, ...patch }));
    setErrors({});
    setSaved(false);
  };

  const discard = (): void => {
    dropSkillDraft(key);
    if (gone) return onClose();
    setBase(latest);
    setDraft(draftOf(latest));
    setName("");
    setReplaced([]);
    setRefused(false);
    setRestored(false);
    setErrors({});
    setFailed(null);
  };
  const leave = (): void => {
    dropSkillDraft(key);
    onClose();
  };

  const check = (skillId: string): { text: string } | null => {
    if (creating && !SkillIdSchema.safeParse(skillId).success) {
      setErrors({ name: "Use a to z, 0 to 9 and -, starting with a letter or digit, at most 48 characters." });
      return null;
    }
    if (draft.raw === null && !draft.description.trim()) {
      setErrors({ description: "Add a description: it tells the wolf when to use the skill." });
      return null;
    }
    const text = textOf(base, skillId, draft);
    const res = validateSkillText(skillId, text);
    if (res.ok) return { text };
    const message = res.reason === "too_large" ? `Too long to save: the limit is ${SKILL_MAX_BYTES / 1024} KB.` : res.message;
    setErrors(draft.raw === null && res.reason !== "too_large" ? { description: message } : { text: message });
    return null;
  };

  /** Applies the outcome of a save or delete, in the editor that started it or in one opened while it ran. */
  const follow = async (send: SkillSend, here: () => boolean): Promise<void> => {
    const r = await send.result;
    if (!here()) return;
    dropSkillSend(key);
    end();
    if (r.ok) {
      if (send.what === "delete") return onClose(`Skill ${send.skill} deleted.`);
      if (send.create) return onClose(`Skill ${send.skill} created.`);
      const next = { id: send.skill, text: send.text, version: r.data };
      if (base) setReplaced((old) => [...old, base.version]);
      setBase(next);
      setDraft(draftOf(next));
      setRefused(false);
      setRestored(false);
      setSaved(true);
      return;
    }
    if (stale(r.error)) {
      // A wolf says which name is taken (it may differ only by case); the hub's own text for this is about revisions.
      if (creating) return setErrors({ name: scope ? (r.error.message ?? "") : "A skill with this name already exists." });
      return setRefused(true);
    }
    if (send.what === "delete") {
      if (r.error.status === 404) {
        dropSkillDraft(key);
        return onClose(`Skill ${send.skill} was already deleted.`);
      }
      if (mayHaveWritten(r.error))
        return setFailed(`${unsure(r.error, scope, "it may not have been deleted", "it may have been deleted")} Check before you try again.`);
      return setFailed(`Not deleted. ${refusalText(r.error)}`);
    }
    if (mayHaveWritten(r.error)) {
      setUnsureOf(send.text);
      return setFailed(
        `${unsure(r.error, scope, "your change may not have been saved", "it may have been saved")} Check before you save again. Your text is kept here.`,
      );
    }
    if (r.error.status === 404 && creating) return setFailed("Not saved: this hub or wolf is too old for skills. Update it from Pack.");
    setFailed(`Not saved. ${refusalText(r.error)}`);
  };
  useEffect(() => {
    if (!unseen) return;
    let live = true;
    void follow(unseen, () => live);
    return () => {
      live = false;
    };
    // Only the request found when this editor opened; its own are followed where they start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unseen]);

  const start = (send: SkillSend): Promise<void> => {
    begin(send.what);
    setFailed(null);
    setUnsureOf(null);
    setSaved(false);
    addSkillSend(key, send);
    return follow(send, () => mounted.current);
  };

  /** `again`: the skill is gone, so create it anew from the text kept here. */
  const save = async (again = false): Promise<void> => {
    if (sending.current) return;
    const skillId = id ?? name.trim();
    const ok = check(skillId);
    if (!ok) return;
    const result = put.run({ scope, id: skillId, text: ok.text, base: again ? null : (base?.version ?? null) });
    await start({ what: "save", create: creating || again, skill: skillId, text: ok.text, draft, result });
  };

  const del = async (): Promise<void> => {
    if (sending.current || !base) return;
    const result = remove.run({ scope, id: id!, base: base.version }).then((r) => (r.ok ? { ok: true as const, data: base.version } : r));
    await start({ what: "delete", create: false, skill: id!, text: "", draft, result });
  };

  const loadNewer = async (): Promise<void> => {
    if (sending.current) return;
    begin("load");
    setFailed(null);
    try {
      const doc = await read(scope, id!);
      if (!mounted.current) return;
      setBase(doc);
      setDraft(draftOf(doc));
      setReplaced([]);
      setRefused(false);
      setRestored(false);
    } catch (e) {
      if (mounted.current) {
        // A 404 is on the query too: it shows as deleted until a later read succeeds.
        if ((e as Failure)?.status !== 404) setFailed(`The newer version was not loaded, and your text is kept. ${skillLoadError(e as Failure, scope)}`);
      }
    }
    if (mounted.current) end();
  };

  return (
    <div ref={box} tabIndex={-1} className="flex flex-col gap-3 outline-none">
      <div className="flex flex-wrap items-center gap-2">
        {dirty && !pending ? (
          <ConfirmButton label="Back to skills" danger={false} confirmLabel="Confirm: discard my text" onConfirm={leave} />
        ) : (
          <Button onClick={() => onClose()}>Back to skills</Button>
        )}
        <span className="text-xs text-muted-foreground">{scope ? `Skill of ${scope}` : "Pack-wide skill: every wolf gets it"}</span>
      </div>
      {restored && dirty ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Your unsaved text was restored.</span>
          <ConfirmButton label="Discard restored text" confirmLabel="Confirm: discard" disabled={pending !== null} onConfirm={discard} />
        </div>
      ) : null}
      {latest?.readOnly ? <p className="text-sm text-muted-foreground">Read-only: this skill can only be changed on the wolf's machine.</p> : null}
      <Field label="Name" error={errors.name} hint={creating ? "Lowercase letters, digits and -. It can't be changed later." : undefined}>
        <input
          aria-label="Name"
          value={id ?? name}
          readOnly={!creating || locked}
          autoCapitalize="none"
          spellCheck={false}
          onInput={(e) => {
            if (sending.current) return;
            setName(e.currentTarget.value);
            setErrors({});
          }}
          className={`${BOX} min-h-11`}
        />
      </Field>
      {draft.raw === null ? (
        <>
          <Field label="Description" error={errors.description}>
            <input
              aria-label="Description"
              value={draft.description}
              readOnly={locked}
              onInput={(e) => edit({ description: e.currentTarget.value })}
              className={`${BOX} min-h-11`}
            />
          </Field>
          <div className="flex flex-col text-sm">
            <Switch
              row
              label="Only when I type it"
              checked={draft.typedOnly}
              disabled={locked}
              onCheckedChange={(typedOnly) => edit({ typedOnly })}
              className="font-medium"
            />
            <span className="text-xs text-muted-foreground">The wolf won't see this skill until you type its command.</span>
          </div>
          <Field label="Instructions" error={errors.text}>
            <textarea
              aria-label="Instructions"
              value={draft.body}
              readOnly={locked}
              spellCheck={false}
              onInput={(e) => edit({ body: e.currentTarget.value })}
              className={`${BOX} min-h-64 py-2 font-mono`}
            />
          </Field>
        </>
      ) : (
        <Field
          label="SKILL.md"
          error={errors.text}
          hint="This skill's header can't be split into fields, so the whole file is shown. It needs a description, and the name and description must each be on one line."
        >
          <textarea
            aria-label="SKILL.md"
            value={draft.raw}
            readOnly={locked}
            spellCheck={false}
            onInput={(e) => edit({ raw: e.currentTarget.value })}
            className={`${BOX} min-h-64 py-2 font-mono`}
          />
        </Field>
      )}
      {gone ? (
        <div ref={notice} role="alert" className="flex flex-col items-start gap-2 text-sm text-destructive">
          <p>This skill was deleted meanwhile.{dirty ? " Your text is kept here." : null}</p>
          {dirty && !readOnly ? (
            <Button busy={pending === "save"} disabled={pending !== null} onClick={() => void save(true)}>
              Create it again
            </Button>
          ) : null}
        </div>
      ) : changedElsewhere ? (
        <div ref={notice} role="alert" className="flex flex-col items-start gap-2 rounded-md border border-border p-3 text-sm">
          <p>This skill changed since you opened it. Your text is kept and nothing was overwritten.</p>
          <ConfirmButton label="Load the newer version" confirmLabel="Confirm: replace my text" busy={pending === "load"} onConfirm={() => void loadNewer()} />
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {failed}
        </p>
      ) : null}
      {saved && !dirty ? (
        <p role="status" className="text-sm">
          Saved. It applies from the wolf's next message.
        </p>
      ) : null}
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button busy={pending === "save"} disabled={!dirty || changedElsewhere || gone || pending !== null} onClick={() => void save()}>
            {pending === "save" ? "Saving…" : creating ? "Create skill" : "Save"}
          </Button>
          {creating ? null : (
            <ConfirmButton
              label="Delete skill"
              confirmLabel="Confirm: delete skill"
              confirmTitle={`Delete the skill ${id}`}
              busy={pending === "delete"}
              disabled={pending !== null || changedElsewhere || gone}
              onConfirm={() => void del()}
            />
          )}
        </div>
      )}
    </div>
  );
}
