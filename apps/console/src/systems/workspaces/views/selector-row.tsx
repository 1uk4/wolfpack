"use client";
import { Check, ChevronDown, FolderTree, GitBranch, LocateFixedIcon, Monitor, Server } from "lucide-react";
import { BAR_ICON } from "../../../shared/chat-bar/bar-icon-button";
import { Hint } from "../../../shared/ui/hint";
import { OrchestratorMark, wolfHex } from "../../../shared/shell/sidebar-parts";
import { useFramePresence } from "../../../shared/shell/frame-data";
import type { ReactNode } from "react";
import type { MachineGroup, WorkspaceInstance } from "../../../shared/workspaces/registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../../shared/ui/dropdown-menu";
import { showWorkspacePicker } from "../selection";
import { Counts } from "./changes-pane";

/** The sidebar's wolf icon: the orchestrator mark in the wolf's own colour (same component and colour source as the SESSIONS list). */
function WolfMark({ wolf }: { wolf: string }): ReactNode {
  const presence = useFramePresence().load;
  return (
    <span className="inline-flex shrink-0 text-[13px]">
      <OrchestratorMark hex={wolfHex(presence.status === "ready" ? presence.data.find((w) => w.name === wolf)?.color : undefined)} />
    </span>
  );
}

export interface ThreadOption {
  id: string;
  title: string;
  home?: boolean;
  parentThreadId?: string;
  added: number;
  removed: number;
}

const TRIGGER =
  "inline-flex min-h-11 w-full min-w-0 max-w-full @md:w-auto items-center gap-2 rounded-md border bg-card px-3 text-left text-sm hover:bg-accent md:min-h-8";

/** Wolf dropdown: one entry per wolf, grouped under its machine. `current` is any instance id of the chosen wolf. */
export function WolfSelect({
  groups,
  current,
  wolf,
  onPick,
}: {
  groups: MachineGroup[];
  current: string;
  wolf?: string;
  onPick: (id: string) => void;
}): ReactNode {
  // The groups hold one instance per wolf, so match the current wolf by name: `current` may be another workspace of that wolf.
  const all = groups.flatMap((g) => g.instances);
  const cur = all.find((i) => i.id === current) ?? (wolf ? all.find((i) => i.wolf === wolf) : undefined);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Wolf" className={TRIGGER}>
        {cur ? <WolfMark wolf={cur.wolf} /> : null}
        <span className="truncate font-mono text-[12.5px]">{cur?.wolf ?? "Wolf"}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Wolf">
        {groups.map((g) => (
          <DropdownMenuGroup key={g.host} aria-label={g.host}>
            <DropdownMenuLabel className="flex items-center gap-1.5">
              {g.host.startsWith("mac") ? <Monitor aria-hidden="true" className="size-4" /> : <Server aria-hidden="true" className="size-4" />}
              {g.host}
              {g.offline ? " · offline" : ""}
            </DropdownMenuLabel>
            {g.instances.map((i) => (
              <DropdownMenuItem key={i.id} aria-current={i.id === current ? "true" : undefined} onSelect={() => onPick(i.id)}>
                <span className="size-4 shrink-0">{i.id === current ? <Check aria-hidden="true" className="size-4" /> : null}</span>
                <WolfMark wolf={i.wolf} />
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{i.wolf}</span>
                {i.presence === "offline" ? <span className="text-xs text-muted-foreground">offline</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Thread dropdown: the wolf's main thread, open threads with sub-agents nested under their parent, after base. */
export function ThreadSelect({
  wolf,
  threads,
  value,
  onPick,
}: {
  wolf: string;
  threads: ThreadOption[];
  value: string;
  onPick: (v: string) => void;
}): ReactNode {
  const isMain = (t: ThreadOption) => t.home === true || t.id === wolf || t.id.endsWith("/home");
  const label = (t: ThreadOption) => (isMain(t) ? wolf : t.title);
  const top = threads.filter((t) => !t.parentThreadId).sort((a, b) => Number(isMain(b)) - Number(isMain(a)));
  const ordered = top.flatMap((t) => [{ t, depth: 0 }, ...threads.filter((s) => s.parentThreadId === t.id).map((s) => ({ t: s, depth: 1 }))]);
  const orphans = threads.filter((s) => s.parentThreadId && !top.some((t) => t.id === s.parentThreadId)).map((t) => ({ t, depth: 1 }));
  const cur = threads.find((t) => t.id === value);
  const item = (id: string, depth: number, text: ReactNode, sub?: ReactNode, icon?: ReactNode) => (
    <DropdownMenuItem key={id} aria-current={id === value ? "true" : undefined} onSelect={() => onPick(id)} style={{ paddingLeft: 12 + depth * 16 }}>
      <span className="size-4 shrink-0">{id === value ? <Check aria-hidden="true" className="size-4" /> : null}</span>
      {icon}
      <span className="min-w-0 flex-1 truncate" title={typeof text === "string" ? text : undefined}>
        {text}
      </span>
      {sub ? <span className="ml-auto shrink-0">{sub}</span> : null}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Thread" className={TRIGGER}>
        {value === "base" ? (
          <FolderTree aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        ) : cur ? (
          isMain(cur) ? (
            <WolfMark wolf={wolf} />
          ) : (
            <GitBranch aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          )
        ) : null}
        <span className="truncate">{value === "base" ? "base · read-only files" : cur ? label(cur) : "Thread"}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Thread" className="w-max max-w-[min(480px,calc(100vw-1rem))]">
        {item("base", 0, "base · read-only files", undefined, <FolderTree aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />)}
        {[...ordered, ...orphans].map(({ t, depth }) =>
          item(
            t.id,
            depth,
            label(t),
            <Counts a={t.added} r={t.removed} />,
            isMain(t) ? <WolfMark wolf={wolf} /> : <GitBranch aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />,
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Workspace dropdown: the chosen wolf's workspaces. Not shown for an old wolfd's single instance. */
export function InstanceSelect({ instances, current, onPick }: { instances: WorkspaceInstance[]; current: string; onPick: (id: string) => void }): ReactNode {
  if (!showWorkspacePicker(instances)) return null;
  const cur = instances.find((i) => i.id === current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Workspace" className={TRIGGER}>
        <FolderTree aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate font-mono text-[12.5px]">{cur?.workspace ?? "Workspace"}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Workspace">
        {instances.map((i) => (
          <DropdownMenuItem key={i.id} aria-current={i.id === current ? "true" : undefined} onSelect={() => onPick(i.id)}>
            <span className="size-4 shrink-0">{i.id === current ? <Check aria-hidden="true" className="size-4" /> : null}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{i.workspace}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Target icon: jump to the thread shown in the pane beside this one (its wolf, workspace and changes). Same glyph as the chat's focus target. */
export function TargetThreadButton({ onPress }: { onPress: () => void }): ReactNode {
  return (
    <Hint label="Show this thread's changes">
      <button
        type="button"
        aria-label="Show this thread's changes"
        data-testid="ws-target"
        onClick={onPress}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border text-muted-foreground hover:bg-accent md:min-h-8 md:min-w-8"
      >
        <LocateFixedIcon aria-hidden="true" className={BAR_ICON} />
      </button>
    </Hint>
  );
}
