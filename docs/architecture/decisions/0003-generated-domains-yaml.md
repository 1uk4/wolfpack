# 0003. domains.yaml is a generated artifact of pack.yaml

Status: accepted (owner decision, work-wolfpack-t7rDE3p, feature F5). Amends [03. Pack, wolves, machines](../../design/restructure/03-pack.md), which has the pack as the one source for workspaces.

## Context

`pack.yaml` is now the single source for workspaces (F5-2, F5-3). Three readers still take their domain list from a `domains.yaml` file: the KB label readers (`readDomainRegistry`), the librarian sweep gate (`readDeclaredDomains`) and the KB mirror, which carries `kb/base/domains.yaml` to every wolf host. The mirror and the librarian are not F5's to change, and F8 is changing the KB in parallel.

## Decision

1. `domains.yaml` stays, as a generated artifact. hubd renders `<kbBase>/domains.yaml` from `pack.workspaces` at every start and after every pack write, in the `domains:` format the readers already parse (label, description, created, color), behind the header `# generated from pack.yaml — do not edit`. Nothing else writes it.
2. The `~/.wolfpack/domains.yaml` fallback in `resolveDomainsFile` stays, read-only, for label and subscription readers until F12. A hub KB mirror (the Mac's workerd mirror) carries no top-level `domains.yaml`, so machines without a hub `kbBase` still resolve their domain list through it. Order: `WOLFPACK_DOMAINS_FILE`, `<kbBase>/domains.yaml`, then `~/.wolfpack/domains.yaml`. The sweep gate (`resolveGateDomainsFile`) never used the fallback and still does not. F12 removes the fallback when machine readers fetch `GET /v1/pack`.
3. The file is removed when machine readers fetch `GET /v1/pack` (F12) and the cutover step F18 deletes `domains.yaml` together with `registry.json`.
4. `registry.json` is imported once into `pack.yaml` (`importRegistryToPack`) and never written again. It stays on disk until F18.
5. A wolf's `workspace` path is machine-local and is not in the pack. Until `local.yaml` has readers (F5-4) hubd keeps it in `pack/wolf-cwd.json`.

6. The CLI writers that can reach `<kbBase>/domains.yaml` (`domain add` scaffold, `domain rm`, the LOCAL branch of the librarian deploy) call `assertNotGeneratedDomainsYaml` and refuse to overwrite a file that starts with `GENERATED_DOMAINS_HEADER` (`@wolfpack/protocol`, used by hubd's renderer too). Two legacy no-hub paths stay as they are and go away with the `domain` command (F3/F18): the CLI's own `~/.wolfpack/domains.yaml` (`saveRegistry`) and the remote-librarian scp in `librarian-registry.ts`, which is NOT guarded (legacy; it writes another machine's KB base). Neither can reach the hub's `<kbBase>/domains.yaml`.
7. `PackWolfSchema.tiers` allows the same extra keys as the registry tier schema, so a live `registry.json` still imports; the secret-key check still applies to them.

## Consequences

- An invalid `pack.yaml` at start is logged; hubd keeps serving the registry state it can read, leaves the generated file alone, and refuses registry writes until the pack is fixed.
- `hubd export` carries `pack/pack.yaml` and `pack/wolf-cwd.json` (and `registry/registry.json` while it exists).
- `pack.yaml` holds only the signing PUBLIC key. Doc 03 says "no secrets" and doc 06 says the key is "held in pack.yaml"; the two are reconciled in F5-6, which records that part of the decision.
