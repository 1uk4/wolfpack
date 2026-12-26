"use client";
// The one skill editor. It keeps its own copy of the text: a live update or a failed re-read never replaces what the owner typed.
import { SKILL_MAX_BYTES, SkillIdSchema, validateSkillText } from "@wolfpack/protocol";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { refusalText } from "../../../shared/app/refusal";
import { Button, ConfirmButton, StateBlock } from "../../../shared/ui/page";
import { newSkillText, readSkillFields, writeSkillFields, type SkillFields } from "../model/skill-text";
import { useDeleteSkill, usePutSkill, useSkill, type SkillDoc } from "../skills-hooks";

type Failure = { status?: number; code?: string; message?: string } | null;

export function skillLoadError(e: Failure, scope: string): string {
  if (e?.code === "machine_offline" || e?.code === "machine_timeout") return `${scope || "The machine"} is offline, so its skills can't be read now.`;
  if (e?.status === 404) return scope ? "This hub or wolf is too old for skills. Update it from Pack." : "This hub is too old for skills. Update it from Pack.";
  return refusalText(e);
}

const stale = (e: Failure): boolean => e?.code === "conflict" || e?.code === "precondition_failed";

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
  if (id !== null && q.data === undefined) {
    const e = q.error;
    return (
      <>
        <Button onClick={() => onClose()}>Back to skills</Button>
        {e ? (
          <StateBlock
            kind="error"
            text={
              e.status === 403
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
  return <Form scope={scope} id={id} latest={q.data ?? null} gone={q.error?.status === 404} canWrite={canWrite} reload={q.refresh} onClose={onClose} />;
}

/** What the boxes hold: the two fields, or the whole text when the frontmatter cannot be mapped. */
type Draft = SkillFields & { raw: string | null };

function draftOf(doc: SkillDoc | null): Draft {
  if (!doc) return { description: "", body: "", raw: null };
  const fields = readSkillFields(doc.text);
  return fields ? { ...fields, raw: null } : { description: "", body: "", raw: doc.text.replace(/\r\n/g, "\n") };
}

function textOf(base: SkillDoc | null, id: string, draft: Draft): string {
  if (!base) return newSkillText(id, draft);
  if (draft.raw === null) return writeSkillFields(base.text, draft);
  const was = base.text.replace(/\r\n/g, "\n");
  if (draft.raw === was) return base.text;
  return was === base.text ? draft.raw : draft.raw.replace(/\n/g, "\r\n");
}

const same = (a: Draft, b: Draft): boolean => a.description === b.description && a.body === b.body && a.raw === b.raw;

const BOX = "w-full rounded-md border border-input bg-transparent px-2 text-sm text-foreground read-only:text-muted-foreground";

function Field({ label, error, hint, children }: { label: string; error?: string | null; hint?: string; children: ReactNode }): ReactNode {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      {error ? (
        <span role="alert" className="text-xs text-destructive">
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
  reload,
  onClose,
}: {
  scope: string;
  id: string | null;
  latest: SkillDoc | null;
  gone: boolean;
  canWrite: boolean;
  reload: () => Promise<void>;
  onClose: (message?: string) => void;
}): ReactNode {
  const creating = id === null;
  const put = usePutSkill();
  const remove = useDeleteSkill();
  const [base, setBase] = useState(latest);
  const [draft, setDraft] = useState<Draft>(() => draftOf(latest));
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [saved, setSaved] = useState(false);
  const sending = useRef(false);
  const dirty = creating ? name !== "" || draft.description !== "" || draft.body !== "" : !same(draft, draftOf(base));
  /** The version our own save replaced: a read that still answers it is behind, not newer. */
  const [replaced, setReplaced] = useState<SkillDoc["version"] | null>(null);
  const newer = !creating && latest !== null && base !== null && latest.version !== base.version && latest.version !== replaced;
  // A newer version replaces an untouched copy; an edited one stays and is called out.
  useEffect(() => {
    if (!newer || put.busy) return;
    if (!dirty || latest.text === textOf(base, id!, draft)) {
      setBase(latest);
      setDraft(draftOf(latest));
      setRefused(false);
    }
  }, [newer, put.busy, latest, dirty, base, id, draft]);
  const changedElsewhere = !creating && (refused || (newer && dirty && !put.busy));
  const readOnly = !canWrite || latest?.readOnly === true;
  const edit = (patch: Partial<Draft>): void => {
    setDraft((d) => ({ ...d, ...patch }));
    setErrors({});
    setSaved(false);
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

  const save = async (): Promise<void> => {
    if (sending.current) return;
    const skillId = id ?? name.trim();
    const ok = check(skillId);
    if (!ok) return;
    sending.current = true;
    setFailed(null);
    setSaved(false);
    const r = await put.run({ scope, id: skillId, text: ok.text, base: base?.version ?? null });
    sending.current = false;
    if (r.ok) {
      if (creating) return onClose(`Skill ${skillId} created.`);
      const next = { id: skillId, text: ok.text, version: r.data };
      setReplaced(base!.version);
      setBase(next);
      setDraft(draftOf(next));
      setRefused(false);
      setSaved(true);
      return;
    }
    if (stale(r.error)) {
      if (creating) return setErrors({ name: "A skill with this name already exists." });
      return setRefused(true);
    }
    if (r.error.code === "machine_offline") return setFailed(`${scope} is offline, so it was not saved. Your text is kept here.`);
    if (r.error.status === 404 && creating) return setFailed("Not saved: this hub or wolf is too old for skills. Update it from Pack.");
    setFailed(r.error.code === "forbidden" ? "Only the owner can change skills." : `Not saved. ${refusalText(r.error)}`);
  };

  const del = async (): Promise<void> => {
    if (sending.current || !base) return;
    sending.current = true;
    setFailed(null);
    const r = await remove.run({ scope, id: id!, base: base.version });
    sending.current = false;
    if (r.ok) return onClose(`Skill ${id} deleted.`);
    if (stale(r.error)) return setRefused(true);
    setFailed(`Not deleted. ${refusalText(r.error)}`);
  };

  const loadNewer = async (): Promise<void> => {
    await reload();
    setBase(null);
    setRefused(false);
    setFailed(null);
  };
  // `loadNewer` drops the base; the copy read just before takes its place.
  useEffect(() => {
    if (creating || base !== null || latest === null) return;
    setBase(latest);
    setDraft(draftOf(latest));
  }, [creating, base, latest]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {dirty ? (
          <ConfirmButton label="Back to skills" danger={false} confirmLabel="Confirm: discard my text" onConfirm={() => onClose()} />
        ) : (
          <Button onClick={() => onClose()}>Back to skills</Button>
        )}
        <span className="text-xs text-muted-foreground">{scope ? `Skill of ${scope}` : "Pack-wide skill: every wolf gets it"}</span>
      </div>
      {latest?.readOnly ? <p className="text-sm text-muted-foreground">Read-only: this skill can only be changed on the wolf's machine.</p> : null}
      <Field label="Name" error={errors.name} hint={creating ? "Lowercase letters, digits and -. It can't be changed later." : undefined}>
        <input
          aria-label="Name"
          value={id ?? name}
          readOnly={!creating || readOnly}
          autoCapitalize="none"
          spellCheck={false}
          onInput={(e) => {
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
              readOnly={readOnly}
              onInput={(e) => edit({ description: e.currentTarget.value })}
              className={`${BOX} min-h-11`}
            />
          </Field>
          <Field label="Instructions" error={errors.text}>
            <textarea
              aria-label="Instructions"
              value={draft.body}
              readOnly={readOnly}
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
          hint="This skill's header can't be split into fields, so the whole file is shown. It needs a one-line description."
        >
          <textarea
            aria-label="SKILL.md"
            value={draft.raw}
            readOnly={readOnly}
            spellCheck={false}
            onInput={(e) => edit({ raw: e.currentTarget.value })}
            className={`${BOX} min-h-64 py-2 font-mono`}
          />
        </Field>
      )}
      {gone ? (
        <p role="alert" className="text-sm text-destructive">
          This skill was deleted meanwhile. Your text is kept here: copy it before you leave.
        </p>
      ) : changedElsewhere ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-border p-3 text-sm">
          <p>This skill changed since you opened it. Your text is kept and nothing was overwritten.</p>
          <ConfirmButton label="Load the newer version" confirmLabel="Confirm: replace my text" onConfirm={() => void loadNewer()} />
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
          <Button busy={put.busy} disabled={!dirty || changedElsewhere || gone || remove.busy} onClick={() => void save()}>
            {put.busy ? "Saving…" : creating ? "Create skill" : "Save"}
          </Button>
          {creating ? null : (
            <ConfirmButton
              label="Delete skill"
              confirmLabel="Confirm: delete skill"
              confirmTitle={`Delete the skill ${id}`}
              busy={remove.busy}
              disabled={put.busy || changedElsewhere || gone}
              onConfirm={() => void del()}
            />
          )}
        </div>
      )}
    </div>
  );
}
