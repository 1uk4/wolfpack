/** Whether the Workspace panel is shown beside a thread (desktop). A tiny external store; not remembered, a thread page opens without it. */
let openId: string | null = null;
const subs = new Set<() => void>();
export const workspacePanelOpenFor = (): string | null => openId;
export function setWorkspacePanel(threadId: string | null): void {
  openId = threadId;
  subs.forEach((s) => s());
}
export const subscribeWorkspacePanel = (l: () => void): (() => void) => {
  subs.add(l);
  return () => void subs.delete(l);
};
