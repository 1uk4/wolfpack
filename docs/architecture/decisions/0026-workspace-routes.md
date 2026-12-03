# 0026. Workspace routes: create and delete added, served over the registry

Status: accepted (work-wolfpack-pO2VBXV F6-4 and F6-13, feature F6). Frozen docs: 01-workspace.md, 06 §3.

## Context

Doc 06 §3 lists four workspace routes (GET list, GET one, PATCH, PUT shape). The CLI's registry-domain calls (`POST`/`DELETE /v1/registry/domains`) created and deleted workspaces, and decision 0001 requires every workspace caller to go through the SDK. The SDK had no create or delete. `<kbBase>/domains.yaml` stays a generated file until F18 (decisions 0003, 0014).

## Decision

1. Two routes are added to the v1 table: `POST /v1/workspaces` (body `{name, label?, description?, color?}`, 201 with the workspace view) and `DELETE /v1/workspaces/:id` (`{deleted}`). SDK methods: `workspaces.list/create/get/update/delete/putShape`.
2. hubd serves the six routes from `workspace-routes.ts`. A workspace is a registry domain plus a stored shape. Create and delete call the registry's own create and remove, so the name rules, the KB folder, the 409 for existing names or subscribed wolves, and the regeneration of `domains.yaml` are unchanged. Create then writes the default shape at revision 1; delete removes the shape and leaves the KB folder. `/v1/registry/domains` stays served (the crawl pipeline and the console still read it; F9 and F18 own those).
3. Scopes: list and get are open to every paired scope; create, update, delete and shape push are owner-only (route scope and an owner-device check in the handler). Update covers label, description, color and the hub-owned gates (roles are derived from pack.yaml, decision 0027).
4. `PUT /v1/workspaces/:id/shape` takes `{shape}` (a push with `basedOnRevision`) and answers `{revision, shape}`. Stale is 409 `conflict`, an invalid shape is 400. A registry workspace with no shape takes its first push at `basedOnRevision` 0.
5. Every shape write (create, push, gate or role update) emits `workspace.shape-changed {workspace, revision, previous}` with the workspace on the envelope.
6. Responses are v1 bodies and `{items, next: null}` pages, so the SDK's transition table maps all six routes `direct`.
7. CLI: `workspace add <name> [--label]` and `workspace rm <name>` are registered in the F3 table over the SDK methods. The CLI no longer has a direct registry call. The one caller left on `/v1/registry/domains` is `memory/src/crawl/hub.ts` (F9).
