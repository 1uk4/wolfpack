/**
 * Worktree settings and adapter capabilities of one workspace, read client-side (design 01, decision 0029).
 * Root, autosquash and merge style come from `workspace.yaml` `adapter.config`. The `workspaces:` block of
 * wolf.yaml is a fallback for one release: used only when the file is absent, with one warning per load.
 */
import { basename, join } from "node:path";
import { ADAPTER_CAPABILITIES, type AdapterKind, type Capabilities, type Capability } from "@wolfpack/work";
import { folderWorkspacePath } from "./folder.js";
import { findWorkspaceFile, readWorkspaceFile, WorkspaceFileError, type MergeStyle, type WorkspaceFile } from "./workspace-file.js";
import { resolveAutosquash, resolveWorkspacesRoot, type WorkspacesConfig } from "./workspaces.js";

export interface WorkspaceSettings {
  /** Where the settings came from. `default` = no file and no wolf.yaml block. */
  source: "workspace.yaml" | "wolf.yaml" | "default";
  /** Absolute worktrees root. */
  root: string;
  autosquash: boolean;
  merge: MergeStyle;
  adapter: AdapterKind;
  capabilities: Capabilities;
  /** Folder adapter only: the workspace folder threads work in (path only; the caller ensures it exists with ensureFolderWorkspace). */
  cwd?: string;
  /** The parsed file when one was read. */
  file?: WorkspaceFile;
  /** Path of the file when one was found, valid or not. */
  filePath?: string;
  /** Human-readable, one entry per problem; the caller logs each once per load. */
  warnings: string[];
}

export interface LoadSettingsOptions {
  /** Directory the wolf works in; the workspace.yaml is looked up here and in its parents up to the git toplevel. */
  workspaceDir: string;
  wolfHome: string;
  /** Parsed `worktree:` block of wolf.yaml (fallback). */
  wolfConfig?: WorkspacesConfig | null;
}

export const WOLF_YAML_FALLBACK_WARNING =
  "wolf.yaml `worktree:` (root, autosquash) is a fallback for one release: no workspace.yaml was found, so it is used. Move the values to adapter.config (worktrees, autosquash) in workspace.yaml.";

/** The capabilities of an adapter kind. A missing capability turns that feature off cleanly (01). */
export function capabilitiesOf(kind: AdapterKind): Capabilities {
  return ADAPTER_CAPABILITIES[kind];
}

export function can(caps: Capabilities, capability: Capability): boolean {
  return caps[capability] === true;
}

export function loadWorkspaceSettings(opts: LoadSettingsOptions): WorkspaceSettings {
  const warnings: string[] = [];
  const filePath = findWorkspaceFile(opts.workspaceDir);
  // Without a file nothing is gated: today's behaviour is kept (git capabilities; the git helpers themselves find no repo outside git).
  const inferred: AdapterKind = "git";
  if (filePath) {
    try {
      const file = readWorkspaceFile(filePath);
      const c = file.adapter.config;
      const cfg: WorkspacesConfig = { workspaces: { ...(c.worktrees ? { root: c.worktrees } : {}), ...(c.autosquash ? { autosquash: true } : {}) } };
      for (const w of file.testRuleWarnings) warnings.push(`${filePath}: ${w}; the tests block is ignored`);
      return {
        source: "workspace.yaml",
        root: resolveWorkspacesRoot(opts.wolfHome, cfg),
        autosquash: resolveAutosquash(cfg),
        merge: c.merge ?? "rebase-ff",
        adapter: file.adapter.kind,
        capabilities: capabilitiesOf(file.adapter.kind),
        ...(file.adapter.kind === "folder" ? { cwd: folderWorkspacePath(opts.wolfHome, file.name) } : {}),
        file,
        filePath,
        warnings,
      };
    } catch (e) {
      if (!(e instanceof WorkspaceFileError)) throw e;
      // An invalid file is not "absent": the wolf.yaml fallback stays off and the defaults apply.
      warnings.push(`${filePath} is invalid, built-in defaults apply: ${e.issues.join("; ")}`);
      return {
        source: "default",
        root: resolveWorkspacesRoot(opts.wolfHome),
        autosquash: false,
        merge: "rebase-ff",
        adapter: inferred,
        capabilities: capabilitiesOf(inferred),
        filePath,
        warnings,
      };
    }
  }
  const fromWolfYaml = opts.wolfConfig?.workspaces;
  if (fromWolfYaml && (fromWolfYaml.root !== undefined || fromWolfYaml.autosquash !== undefined)) warnings.push(WOLF_YAML_FALLBACK_WARNING);
  return {
    source: fromWolfYaml && warnings.length ? "wolf.yaml" : "default",
    root: resolveWorkspacesRoot(opts.wolfHome, opts.wolfConfig),
    autosquash: resolveAutosquash(opts.wolfConfig),
    merge: "rebase-ff",
    adapter: inferred,
    capabilities: capabilitiesOf(inferred),
    warnings,
  };
}

export function hubWorkspaceId(o: {
  settings: WorkspaceSettings;
  workspaceDir: string;
  wolfHome: string;
  workspaces: readonly string[];
  defaultDomain?: string;
}): {
  id: string;
  from: "workspace.yaml name" | "folder id" | "directory name" | "wolf.yaml workspaces";
} {
  if (o.settings.file?.name) return { id: o.settings.file.name, from: "workspace.yaml name" };
  if (o.settings.cwd) return { id: basename(o.settings.cwd), from: "folder id" };
  const own = o.workspaceDir === join(o.wolfHome, "workspace") && !o.workspaces.includes("workspace");
  const picked = own ? (o.defaultDomain ?? o.workspaces[0]) : undefined;
  if (picked) return { id: picked, from: "wolf.yaml workspaces" };
  return { id: basename(o.workspaceDir), from: "directory name" };
}
