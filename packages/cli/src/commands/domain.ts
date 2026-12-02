/**
 * wolfpack workspace <verb>: manage the declared knowledge-base domains.
 *
 *   workspace ls                      declared domains + subscribers + entries
 *   workspace new <name> [--label ..] [--description ..]
 *   workspace show <name>
 *   workspace rm <name>               (guarded: must have no subscribers/entries)
 *
 * Subscribe and unsubscribe are gone: roles replace them (07-cli section 8).
 * This arm is the ONLY writer of ~/.wolfpack/domains.yaml. `workspace new` records
 * intent and scaffolds the hub copy; `wolfpack pack apply` / redeploy makes it live.
 */

import fs from "node:fs";
import path from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { loadConfig, getHost, localHostDir, localWolfDir, kbWriteBaseDir } from "../config.js";
import { AgentClient } from "../agent-client.js";
import {
  loadRegistry,
  saveRegistry,
  domainExists,
  listDomainNames,
  assertValidDomainName,
  renderDomainMeta,
  registryPath,
  today,
  type DomainEntry,
} from "../domains.js";
import { assertNotHubMirror } from "@wolfpack/kb/shared";
import { hubFromEnv, redactUrl, getDomainOnHub, scrubHub, registerDomainOnHub, removeDomainOnHub } from "../hub-registry.js";
import { deployDomainsRegistry } from "../librarian-registry.js";
import { c } from "../render.js";
import { CliError } from "../cli/errors.js";
import { prompt, confirm, multiSelect } from "../prompts.js";

interface DomainOpts {
  label?: string;
  description?: string;
  yes?: boolean;
}

/** Minimal wolf.yaml shape we touch here. */
interface WolfYaml {
  id: string;
  name: string;
  domains?: string[];
  extensions?: string[];
  [k: string]: unknown;
}

// ── wolf scanning (local hub) ───────────────────────────────────────────────

interface LocalWolfRef {
  name: string;
  dir: string;
  yamlPath: string;
  wolf: WolfYaml;
}

function scanLocalWolves(): LocalWolfRef[] {
  const root = localHostDir(loadConfig());
  if (!fs.existsSync(root)) return [];
  const out: LocalWolfRef[] = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const yamlPath = path.join(root, d.name, "wolf.yaml");
    if (!fs.existsSync(yamlPath)) continue;
    try {
      const wolf = yamlParse(fs.readFileSync(yamlPath, "utf8")) as WolfYaml;
      out.push({ name: wolf.name ?? d.name, dir: path.join(root, d.name), yamlPath, wolf });
    } catch {
      /* skip unreadable */
    }
  }
  return out;
}

/** Wolves (local hub) subscribed to a domain. */
function subscribersOf(domain: string): string[] {
  return scanLocalWolves()
    .filter((w) => (w.wolf.domains ?? []).includes(domain))
    .map((w) => w.name)
    .sort();
}

/** Count curated entries for a domain in the local KB-base mirror (best effort). */
function entryCount(domain: string): number | null {
  const dir = path.join(kbWriteBaseDir(loadConfig()), "domains", domain, "entries");
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).length;
  } catch {
    return null; // not mirrored on this host
  }
}

// ── verbs ───────────────────────────────────────────────────────────────────

export async function domainCmd(argv: string[], opts: DomainOpts): Promise<void> {
  const verb = argv[0];
  switch (verb) {
    case "list":
    case undefined:
      return domainList();
    case "add":
      return domainAdd(argv[1], opts);
    case "show":
      return domainShow(argv[1]);
    case "rm":
    case "remove":
      return domainRm(argv[1], opts);
    default:
      throw new CliError("usage", "Usage: wolfpack workspace <ls|new|show|rm>");
  }
}

function domainList(): void {
  const reg = loadRegistry();
  const names = listDomainNames(reg);
  if (names.length === 0) {
    console.log(c.dim("No domains declared yet. Create one: wolfpack workspace new <name>"));
    return;
  }
  console.log(c.bold(`Declared domains (${names.length})`));
  for (const name of names) {
    const e = reg.domains[name]!;
    const subs = subscribersOf(name);
    const n = entryCount(name);
    const entriesLabel = n === null ? c.dim("(not mirrored here)") : `${n} entr${n === 1 ? "y" : "ies"}`;
    console.log(`  ${c.bold(name)} — ${e.label}`);
    console.log(
      `    ${c.dim(e.description || "(no description)")}`,
    );
    console.log(
      `    ${entriesLabel} · subscribers: ${subs.length ? subs.join(", ") : c.dim("none")}`,
    );
  }
}

async function domainAdd(name: string | undefined, opts: DomainOpts): Promise<void> {
  if (!name) {
    throw new CliError("failed", "Usage: wolfpack workspace new <name> [--label ..] [--description ..]");
  }
  // New domains are stricter than the legacy rule (the hub enforces the same): work ids cannot hold a hyphen in the domain.
  if (!/^[a-z0-9]{1,32}$/.test(name)) {
    throw new Error(`Invalid domain name "${name}". New domains use lowercase letters and digits only (1–32 chars, no hyphens).`);
  }
  assertValidDomainName(name);

  const reg = loadRegistry();
  const hub = hubFromEnv();
  // With a hub, a re-run is allowed: the hub's 409 ("already registered") decides, and the local registry is brought in line.
  if (!hub && domainExists(reg, name)) {
    throw new CliError("failed", `Domain "${name}" already exists.`);
  }

  const interactive = !opts.yes && process.stdin.isTTY;
  const label =
    opts.label ??
    (interactive ? await prompt(`Label for "${name}"`, name) : name);
  const description =
    opts.description ??
    (interactive ? await prompt(`Description`, "") : "");

  // Confirm \u2014 this writes the registry and scaffolds KB folders.
  console.log(c.bold(`\nDeclare domain "${name}"`));
  console.log(c.dim(`  label:       ${label}`));
  console.log(c.dim(`  description: ${description || "(none)"}`));
  console.log(c.dim(`  registry:    ${registryPath()}`));
  if (hub) console.log(c.dim(`  hub:         ${redactUrl(hub.baseUrl)} (the hub creates the domain folder)`));
  else console.log(c.dim(`  scaffolds:   ${path.join(kbWriteBaseDir(loadConfig()), "domains", name)}/`));
  if (!opts.yes && !(await confirm("Proceed?", true))) {
    console.log(c.dim("Aborted \u2014 no changes made."));
    return;
  }

  const entry: DomainEntry = { label, description, created: today() };
  let hubResult: "created" | "exists" | undefined;
  if (hub) {
    // The hub owns the KB tree: register there; never scaffold into this machine's (read-only mirror) KB path.
    try {
      hubResult = await registerDomainOnHub(hub, { name, label, description, created: entry.created });
    } catch (err) {
      throw new CliError("failed", `✗ ${scrubHub(hub, redactUrl(err instanceof Error ? err.message : String(err)))}`);
    }
  }
  reg.domains[name] = entry;
  saveRegistry(reg);

  if (hub) {
    if (hubResult === "exists") {
      const theirs = await getDomainOnHub(hub, name);
      if (theirs && ((theirs.label ?? name) !== label || (theirs.description ?? "") !== description)) {
        console.log(c.yellow(`  note: the hub has label "${theirs.label ?? name}" / description "${theirs.description ?? ""}"; yours differ and were not applied.`));
      }
    }
    console.log(hubResult === "exists" ? c.yellow(`· Domain "${name}" is already registered on the hub`) : c.green(`✓ Declared domain "${name}" on the hub`));
    console.log(c.dim("  Local scaffold skipped: the hub creates the domain folder."));
    return;
  }

  // Scaffold the hub-side KB base folder so the domain is immediately visible
  // to `domain list`. Authoritative provisioning (the librarian host) happens on
  // deploy/sync; the hub link distributes the KB.
  scaffoldDomainFolder(name, entry);

  console.log(c.green(`✓ Declared domain "${name}"`));
  console.log(c.dim(`  Registry: ${registryPath()}`));

  // Eagerly teach the librarian the new registry so its declared-domain gate
  // recognizes this domain (best-effort; sync <librarian> also redeploys it).
  await pushRegistry();
}

/** Best-effort push of domains.yaml to the librarian. */
async function pushRegistry(): Promise<void> {
  const res = await deployDomainsRegistry();
  if (res.ok) console.log(c.dim(`  \u2713 Registry pushed to librarian (${res.note})`));
  else console.log(c.dim(`  \u00b7 Registry not pushed to librarian: ${res.note}`));
}

function scaffoldDomainFolder(name: string, entry: DomainEntry): void {
  const base = kbWriteBaseDir(loadConfig());
  const domainDir = path.join(base, "domains", name);
  assertNotHubMirror(domainDir);
  fs.mkdirSync(path.join(domainDir, "entries"), { recursive: true });
  const metaPath = path.join(domainDir, "meta.yaml");
  if (!fs.existsSync(metaPath)) fs.writeFileSync(metaPath, renderDomainMeta(name, entry));
  const indexPath = path.join(domainDir, "INDEX.md");
  if (!fs.existsSync(indexPath)) {
    fs.writeFileSync(
      indexPath,
      `# ${entry.label} — knowledge index\n\n` +
        `${entry.description || ""}\n\n` +
        `_No entries yet. The librarian populates this on sweep._\n`,
    );
  }
  // Keep a deployed copy of the full registry at the KB base root (the librarian reads
  // it to validate classification). Not inside any domain folder → never
  // mirrored to wolves.
  const reg = loadRegistry();
  fs.writeFileSync(path.join(base, "domains.yaml"), yamlStringify(reg));
}

function domainShow(name: string | undefined): void {
  if (!name) {
    throw new CliError("failed", "Usage: wolfpack workspace show <name>");
  }
  const reg = loadRegistry();
  if (!domainExists(reg, name)) {
    throw new CliError("failed", `Unknown domain: ${name}`);
  }
  const e = reg.domains[name]!;
  const subs = subscribersOf(name);
  const n = entryCount(name);
  console.log(c.bold(`${name} — ${e.label}`));
  console.log(`  Description: ${e.description || c.dim("(none)")}`);
  console.log(`  Created:     ${e.created}`);
  console.log(`  Entries:     ${n === null ? c.dim("(not mirrored here)") : n}`);
  console.log(`  Subscribers: ${subs.length ? subs.join(", ") : c.dim("none")}`);
}

async function domainRm(name: string | undefined, opts: DomainOpts): Promise<void> {
  if (!name) {
    throw new CliError("failed", "Usage: wolfpack workspace rm <name>");
  }
  const reg = loadRegistry();
  if (!domainExists(reg, name)) {
    throw new CliError("failed", `Unknown domain: ${name}`);
  }
  const subs = subscribersOf(name);
  if (subs.length > 0) {
    console.error(
      c.red(`Refusing to remove "${name}": still subscribed by ${subs.join(", ")}.`),
    );
    throw new CliError("failed", c.dim("  Unsubscribe those wolves first."));
  }
  const n = entryCount(name);
  if (n && n > 0 && !opts.yes) {
    console.error(
      c.red(`Refusing to remove "${name}": ${n} curated entr${n === 1 ? "y" : "ies"} exist.`),
    );
    throw new CliError("failed", c.dim("  Re-run with --yes to drop the declaration anyway (entries are left on disk)."));
  }
  console.log(c.bold(`\nRemove domain declaration "${name}"`));
  console.log(c.dim(`  ${n ? n + " entr(y/ies) remain on disk (left for audit)" : "no entries"}`));
  if (!opts.yes && !(await confirm("Proceed?", false))) {
    console.log(c.dim("Aborted \u2014 no changes made."));
    return;
  }

  const hub = hubFromEnv();
  let hubResult: "removed" | "absent" | undefined;
  if (hub) {
    try {
      hubResult = await removeDomainOnHub(hub, name);
    } catch (err) {
      throw new CliError("failed", `✗ ${scrubHub(hub, redactUrl(err instanceof Error ? err.message : String(err)))}`);
    }
  }
  delete reg.domains[name];
  saveRegistry(reg);
  if (hub) {
    if (hubResult === "absent") console.log(c.yellow(`· The hub does not know "${name}" (already removed); cleared the local declaration.`));
    else console.log(c.green(`✓ Removed domain declaration "${name}" on the hub`));
    console.log(c.dim("  KB base domains.yaml not touched: the hub owns it."));
    return;
  }
  await pushRegistry();
  // Refresh the deployed registry copy; leave the KB folder on disk for audit.
  try {
    const base = kbWriteBaseDir(loadConfig());
    assertNotHubMirror(path.join(base, "domains.yaml"));
    if (fs.existsSync(base)) fs.writeFileSync(path.join(base, "domains.yaml"), yamlStringify(reg));
  } catch {
    /* hub not present */
  }
  console.log(c.green(`✓ Removed domain declaration "${name}"`));
  console.log(c.yellow("  Deploy/sync to apply the change to subscribers."));
}
