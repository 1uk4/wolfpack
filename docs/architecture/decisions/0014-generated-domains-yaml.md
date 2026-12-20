# 0014. domains.yaml is a generated artifact of pack.yaml

Status: accepted (owner decision, work-wolfpack-t7rDE3p, feature F5). Amends [03. Pack, wolves, machines](../../design/restructure/03-pack.md), which has the pack as the one source for workspaces.

**Superseded in part (F18-10, work-wolfpack-fY50Xx8).** Points 1, 2, 3 and 6 no longer hold. hubd generates no `domains.yaml`. Its KB readers (KB commits, KB manage, kb-retire, kb-migrate-retired, the curator's sweep gate, the KB graph) read `pack.yaml` `workspaces` directly. On a wolf, KbSync writes `<mirror>/workspaces.json` (`{generatedAt, workspaces: [{name, label?, description?, color?}]}`) from `GET /v1/workspaces` after each successful domain sync. The write is atomic, and a failed fetch keeps the last good file. The wolf's label readers and sweep gate read that file. The `~/.wolfpack/domains.yaml` fallback, `WOLFPACK_DOMAINS_FILE`, `WOLFPACK_REGISTRY_DIR`, `assertNotGeneratedDomainsYaml` and `GENERATED_DOMAINS_HEADER` are removed. The gate fails closed: a wolf-side sweep tick without a usable `workspaces.json` is skipped and logged. `--seed-domains` still reads a `domains.yaml`-format file, but only as a one-time seed for the pack. Points 4, 5 and 7 stand.

## Context

`pack.yaml` is now the single source for workspaces (F5-2, F5-3). Three readers still take their domain list from a `domains.yaml` file: the KB label readers (`readDomainRegistry`), the librarian sweep gate (`readDeclaredDomains`) and the KB mirror, which carries `kb/base/domains.yaml` to every wolf host. The mirror and the librarian are not F5's to change, and F8 is changing the KB in parallel.

## Decision

1. `domains.yaml` stays, as a generated artifact. hubd renders `<kbBase>/domains.yaml` from `pack.workspaces` at every start and after every pack write, in the `domains:` format the readers already parse (label, description, created, color), behind the header `# generated from pack.yaml — do not edit`. Nothing else writes it.
2. The `~/.wolfpack/domains.yaml` fallback in `resolveDomainsFile` stays, read-only, for label and subscription readers until F12. A hub KB mirror (the Mac's workerd mirror) carries no top-level `domains.yaml`, so machines without a hub `kbBase` still resolve their domain list through it. Order: `WOLFPACK_DOMAINS_FILE`, `<kbBase>/domains.yaml`, then `~/.wolfpack/domains.yaml`. The sweep gate (`resolveGateDomainsFile`) never used the fallback and still does not. F12 removes the fallback when machine readers fetch `GET /v1/pack`.
3. The file is removed when machine readers fetch `GET /v1/pack` (F12) and the cutover step F18 deletes `domains.yaml` together with `registry.json`.
4. `registry.json` is imported once into `pack.yaml` (`importRegistryToPack`) and never written again. It stays on disk until F18.
5. A wolf's `workspace` path is machine-local and is not in the pack. Until `local.yaml` has readers (F5-4) hubd keeps it in `pack/wolf-cwd.json`.

6. F3 (CLI core) removed the CLI writers that could reach `<kbBase>/domains.yaml` (the `domain` command and the remote-librarian scp in `librarian-registry.ts`). `assertNotGeneratedDomainsYaml` stayed in `@wolfpack/kb` (since split into the kb-* packages; not found in the current source) as a guard for any future writer and refuses a file that starts with `GENERATED_DOMAINS_HEADER` (`@wolfpack/protocol`, used by hubd's renderer too). The CLI's own `~/.wolfpack/domains.yaml` is now only read, through the fallback in point 2, until F12.
7. `PackWolfSchema.tiers` allows the same extra keys as the registry tier schema, so a live `registry.json` still imports; the secret-key check still applies to them.

## Consequences

- An invalid `pack.yaml` at start is logged; hubd keeps serving the registry state it can read, leaves the generated file alone, and refuses registry writes until the pack is fixed.
- `hubd export` carries `pack/pack.yaml` and `pack/wolf-cwd.json` (and `registry/registry.json` while it exists).
- `pack.yaml` holds only the signing PUBLIC key. Doc 03 says "no secrets" and doc 06 says the key is "held in pack.yaml"; the two are reconciled in F5-6, which records that part of the decision.
