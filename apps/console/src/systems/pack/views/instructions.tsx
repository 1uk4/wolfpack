"use client";
// A workspace's Instructions (decision 0119): the instructions document and its standards, edited as plain markdown. Reads are open to every paired
// device; writes are owner only, so a 403 turns the panel read-only. A save sends the revision it read; a 409 shows what the hub holds now.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { useDeleteDoc, useDocRevisions, useInstructions, usePutDoc, useReadDoc, useSetInstructionsSource } from "../hooks";
import { byteCounter, standardNameError } from "../model/instructions";
import { Notice } from "./notice";

type Meta = { name: string; revision: number; updatedAt: string; updatedBy: string; deleted: boolean; bytes: number; text?: string };
const field = "min-h-11 rounded-md border border-border bg-transparent px-2";

export function InstructionsPanel({ workspace }: { workspace: string }): ReactNode {
  const q = useInstructions(workspace);
  return (
    <section aria-label={`Instructions of ${workspace}`} className="border-t border-border bg-muted pb-3">
      <QueryView load={loadOf(q)} loadingText="Loading instructions…" onRetry={q.refresh}>
        {(d) => <PanelBody workspace={workspace} instructions={d.manifest.instructions} standards={d.manifest.standards} source={d.source} />}
      </QueryView>
    </section>
  );
}

function PanelBody({
  workspace,
  instructions,
  standards,
  source,
}: {
  workspace: string;
  instructions: Meta | null;
  standards: Meta[];
  source: "hub" | "repo" | null;
}): ReactNode {
  const writes = useWritesEnabled();
  const [forbidden, setForbidden] = useState(false);
  const [open, setOpen] = useState<string>("instructions");
  const setSource = useNoticed(useSetInstructionsSource());
  const del = useNoticed(useDeleteDoc());
  const live = standards.filter((s) => !s.deleted && s.name !== "rules");
  const rules = standards.find((s) => s.name === "rules") ?? null;
  const canWrite = writes && !forbidden;
  const metaOf = (name: string): Meta | null => (name === "instructions" ? instructions : (standards.find((s) => s.name === name) ?? null));
  const current = metaOf(open);
  // A standard another device deleted: fall back to the main document.
  useEffect(() => {
    if (open !== "instructions" && (!current || current.deleted)) setOpen("instructions");
  }, [open, current]);
  return (
    <>
      {forbidden ? <p className="px-4 pt-2 text-xs text-muted-foreground">Only the owner can change instructions. You can read them here.</p> : null}
      <DocEditor key={`${workspace}/rules`} workspace={workspace} name="rules" doc={rules} canWrite={canWrite} onForbidden={() => setForbidden(true)} />
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4 pb-2 text-sm">
        <span className="text-muted-foreground">Instructions come from</span>
        {(["hub", "repo"] as const).map((s) => (
          <Button
            key={s}
            disabled={!canWrite || setSource.busy || source === s}
            label={`Use ${s}`}
            onClick={() => void setSource.run({ workspace, source: s }, `Instructions now come from the ${s}.`)}
          >
            {s === "hub" ? "Hub" : "Repo"}
            {source === s ? " ✓" : ""}
          </Button>
        ))}
      </div>
      <Notice notice={setSource.notice ?? del.notice} />
      <List label="Documents">
        <DocRow doc={instructions} name="instructions" title="Instructions" open={open} onOpen={setOpen} />
        {live.map((s) => (
          <DocRow key={s.name} doc={s} name={s.name} title={s.name} open={open} onOpen={setOpen}>
            <ConfirmButton
              label={`Delete ${s.name}`}
              disabled={!canWrite || del.busy}
              onConfirm={() => void del.run({ workspace, name: s.name, basedOnRevision: s.revision }, `Standard ${s.name} deleted.`)}
            />
          </DocRow>
        ))}
      </List>
      <AddStandard workspace={workspace} live={live.map((s) => s.name)} canWrite={canWrite} onAdded={setOpen} onForbidden={() => setForbidden(true)} />
      {(current && !current.deleted) || open === "instructions" ? (
        <DocEditor key={`${workspace}/${open}`} workspace={workspace} name={open} doc={current} canWrite={canWrite} onForbidden={() => setForbidden(true)} />
      ) : null}
    </>
  );
}

function DocRow({
  doc,
  name,
  title,
  open,
  onOpen,
  children,
}: {
  doc: Meta | null;
  name: string;
  title: string;
  open: string;
  onOpen: (n: string) => void;
  children?: ReactNode;
}): ReactNode {
  return (
    <Row
      title={title}
      detail={doc ? `r${doc.revision} · ${doc.updatedBy} · ${doc.updatedAt}` : "Not written yet"}
      highlight={open === name}
      status={<Chip>{doc ? `r${doc.revision}` : "empty"}</Chip>}
    >
      <Button label={`Open ${title}`} onClick={() => onOpen(name)}>
        {open === name ? "Open" : "Edit"}
      </Button>
      {children}
    </Row>
  );
}

function AddStandard({
  workspace,
  live,
  canWrite,
  onAdded,
  onForbidden,
}: {
  workspace: string;
  live: string[];
  canWrite: boolean;
  onAdded: (n: string) => void;
  onForbidden: () => void;
}): ReactNode {
  const [name, setName] = useState("");
  const [done, setDone] = useState(0); // remounts the (uncontrolled) field to clear it
  const put = usePutDoc();
  const [failed, setFailed] = useState<string | null>(null);
  const error = name === "" ? null : standardNameError(name, live);
  return (
    <form
      className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (standardNameError(name, live)) return;
        setFailed(null);
        // Base 0: the hub treats a deleted standard of that name as absent.
        void put.run({ workspace, name, text: "", basedOnRevision: 0 }).then((r) => {
          if (r.ok) {
            setName("");
            setDone((n) => n + 1);
            onAdded(name);
            return;
          }
          // Only a refusal makes the panel read-only; any other failure stays here and the panel stays editable.
          if (r.error.code === "forbidden") onForbidden();
          setFailed(r.error.code === "forbidden" ? "Only the owner can change instructions." : r.error.message);
        });
      }}
    >
      <input
        aria-label="Standard name"
        placeholder="New standard name"
        className={field}
        key={done}
        defaultValue=""
        onInput={(e) => setName(e.currentTarget.value)}
      />
      <Button type="submit" disabled={!canWrite || put.busy || name === "" || error !== null}>
        Add standard
      </Button>
      {error ? (
        <span role="alert" className="w-full text-xs text-destructive">
          {error}
        </span>
      ) : null}
      {failed && !error ? (
        <span role="alert" className="w-full text-xs text-destructive">
          {failed}
        </span>
      ) : null}
    </form>
  );
}

type Conflict = { revision: number; text: string; updatedBy: string };

function DocEditor({
  workspace,
  name,
  doc,
  canWrite,
  onForbidden,
}: {
  workspace: string;
  name: string;
  doc: Meta | null;
  canWrite: boolean;
  onForbidden: () => void;
}): ReactNode {
  const read = useReadDoc();
  const saved = doc?.text ?? "";
  const base = doc?.revision ?? 0;
  // Uncontrolled field (the console's other editors do the same): the box holds the text, `draft` follows it for the counter and the dirty check.
  const area = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState(saved);
  const [origin, setOrigin] = useState({ text: saved, revision: base });
  const put0 = (t: string): void => {
    if (area.current) area.current.value = t;
    setDraft(t);
  };
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [history, setHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const put = usePutDoc();
  const dirty = draft !== origin.text;
  // A new revision from elsewhere (the live event) replaces a clean draft.
  useEffect(() => {
    if (dirty && draft !== saved) return;
    put0(saved);
    setOrigin({ text: saved, revision: base });
  }, [saved, base]); // oxlint-disable-line react-hooks/exhaustive-deps
  const counter = byteCounter(draft);
  const isRules = name === "rules";
  const title = isRules ? "Workspace rules" : name === "instructions" ? "Instructions" : `Standard: ${name}`;
  const send = async (text: string, basedOnRevision: number): Promise<void> => {
    setError(null);
    const r = await put.run({ workspace, name, text, basedOnRevision });
    if (r.ok) {
      setOrigin({ text, revision: r.data.revision });
      setConflict(null);
      return;
    }
    if (r.error.code === "conflict") {
      const now = await read.run({ workspace, name });
      if (now.ok) setConflict({ revision: now.data.revision, text: now.data.text, updatedBy: now.data.updatedBy });
      else setError("Changed elsewhere, and the new text could not be read. Reload and try again.");
      return;
    }
    if (r.error.code === "forbidden") onForbidden();
    setError(r.error.code === "forbidden" ? "Only the owner can change instructions." : r.error.message);
  };
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2 px-4 pt-3 text-sm">
      <label className="font-medium" htmlFor={`doc-${name}`}>
        {title}
      </label>
      {isRules ? (
        <p className="text-xs text-muted-foreground">
          Added to the project&apos;s own rules. Every wolf working here follows them.{saved.trim() ? "" : " No workspace rules yet."}
        </p>
      ) : null}
      <textarea
        id={`doc-${name}`}
        className={`${isRules ? "min-h-32" : "min-h-64"} w-full rounded-md border border-border bg-transparent p-2 font-mono text-sm`}
        ref={area}
        defaultValue={saved}
        readOnly={!canWrite}
        spellCheck={false}
        onInput={(e) => setDraft(e.currentTarget.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <span aria-live="polite" className={counter.over ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {counter.label}
          {counter.over ? " — too long to save" : ""}
        </span>
        <Button disabled={!canWrite || put.busy || !dirty || counter.over || conflict !== null} onClick={() => void send(draft, origin.revision)}>
          Save
        </Button>
        <Button
          disabled={!dirty}
          onClick={() => {
            put0(saved);
            setOrigin({ text: saved, revision: base });
            setConflict(null);
          }}
        >
          Discard changes
        </Button>
        <Button disabled={!doc} onClick={() => setHistory((h) => !h)}>
          {history ? "Hide history" : "History"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {conflict ? (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-border p-3">
          <p className="font-medium">Changed elsewhere</p>
          <p className="text-xs text-muted-foreground">
            {conflict.updatedBy} saved r{conflict.revision} while you were editing. The hub now holds:
          </p>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-xs">{conflict.text}</pre>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                put0(conflict.text);
                setOrigin({ text: conflict.text, revision: conflict.revision });
                setConflict(null);
              }}
            >
              Reload theirs
            </Button>
            <Button danger disabled={!canWrite || put.busy || counter.over} onClick={() => void send(draft, conflict.revision)}>
              Overwrite with mine
            </Button>
          </div>
        </div>
      ) : null}
      {history ? <History workspace={workspace} name={name} /> : null}
    </div>
  );
}

function History({ workspace, name }: { workspace: string; name: string }): ReactNode {
  const q = useDocRevisions(workspace, name);
  const [shown, setShown] = useState<number | null>(null);
  return (
    <QueryView load={loadOf(q)} loadingText="Loading history…" onRetry={q.refresh}>
      {(d) => {
        if (d.items.length === 0) return <StateBlock kind="empty" text="No earlier revisions." />;
        const open = d.items.find((i) => i.revision === shown);
        return (
          <>
            <List label="Revisions">
              {d.items.map((i) => (
                <Row key={i.revision} title={`r${i.revision}`} detail={`${i.updatedBy} · ${i.updatedAt} · ${i.bytes} bytes${i.deleted ? " · deleted" : ""}`}>
                  <Button label={`View r${i.revision}`} onClick={() => setShown(shown === i.revision ? null : i.revision)}>
                    {shown === i.revision ? "Hide" : "View"}
                  </Button>
                </Row>
              ))}
            </List>
            {open ? (
              <pre aria-label={`Text of r${open.revision}`} className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-xs">
                {open.text}
              </pre>
            ) : null}
          </>
        );
      }}
    </QueryView>
  );
}
