export interface ProjectItem {
  kind: string;
  title: string;
  partOf?: string | null;
}
export type WorkItemsOf = (domain: string) => Promise<ReadonlyMap<string, ProjectItem>>;
export interface Project {
  id: string;
  title: string | null;
}

const WORK_ID = /^work-([a-z0-9][a-z0-9-]*)-[A-Za-z0-9]+$/;

/** Item id -> nearest ancestor-or-self of kind feature, else the top of its chain; an unknown item has no entry. */
export async function resolveProjects(itemIds: Iterable<string>, itemsOf: WorkItemsOf): Promise<Map<string, Project>> {
  const domains = new Map<string, ReadonlyMap<string, ProjectItem>>();
  async function find(id: string): Promise<ProjectItem | undefined> {
    const domain = WORK_ID.exec(id)?.[1];
    if (!domain) return undefined;
    let items = domains.get(domain);
    if (!items) domains.set(domain, (items = await itemsOf(domain)));
    return items.get(id);
  }

  const out = new Map<string, Project>();
  for (const start of new Set(itemIds)) {
    const chain = new Map<string, ProjectItem>();
    let id: string | null | undefined = start;
    let project: string | undefined;
    while (id && !chain.has(id)) {
      const item: ProjectItem | undefined = await find(id);
      if (!item) break;
      chain.set(id, item);
      if (item.kind === "feature") {
        project = id;
        break;
      }
      id = item.partOf;
    }
    if (!project && id && chain.has(id)) {
      // A cycle has no top: its smallest id stands for it, so every member lands in the same project.
      const ids = [...chain.keys()];
      project = ids.slice(ids.indexOf(id)).sort()[0];
    }
    project ??= [...chain.keys()].pop();
    if (project) out.set(start, { id: project, title: chain.get(project)!.title || null });
  }
  return out;
}
