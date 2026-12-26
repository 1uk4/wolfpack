/** Pack-wide skills on the hub: the revisioned document store of `workspace-docs.ts` over `<dataDir>/pack-skills/`. */
import { join } from "node:path";
import { SKILL_MAX_BYTES, SkillIdSchema, validateSkillText, type WorkspaceDoc } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { packSkillsDir } from "../../ports/layout.js";
import { commitScopedDoc, getScopedDoc, listScopedDocs, listScopedRevisions, type DocScope } from "./workspace-docs.js";

function scope(dataDir: string): DocScope {
  const dir = packSkillsDir(dataDir);
  return {
    dir,
    file: (id) => join(dir, `${id}.json`),
    check: (id) => {
      const parsed = SkillIdSchema.safeParse(id);
      if (!parsed.success) throw new HubError("invalid_request", `skill id ${parsed.error.issues[0]!.message}`);
    },
    label: "pack skill",
    maxBytes: SKILL_MAX_BYTES,
  };
}

export const getPackSkill = (dataDir: string, id: string) => getScopedDoc(scope(dataDir), id);
export const listPackSkillRevisions = (dataDir: string, id: string) => listScopedRevisions(scope(dataDir), id);
export const listPackSkills = async (dataDir: string, withText: boolean) =>
  (await listScopedDocs(scope(dataDir))).map(({ text, ...meta }) => (withText ? { ...meta, text } : meta));

export function putPackSkill(dataDir: string, id: string, text: string, based: number, actor: string): Promise<WorkspaceDoc> {
  const s = scope(dataDir);
  s.check(id);
  const check = validateSkillText(id, text);
  if (!check.ok) throw new HubError("invalid_request", check.message);
  return commitScopedDoc(s, id, based, actor, text, false);
}
export const deletePackSkill = (dataDir: string, id: string, based: number, actor: string) => commitScopedDoc(scope(dataDir), id, based, actor, "", true);
