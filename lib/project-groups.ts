import type { SessionInfo } from "./types.ts";
import { workspaceKeyOf } from "./workspace-memory.ts";

// Reserved basename across custom agent homes. A display grouping, never a filesystem key.
export const UNASSIGNED = ":unassigned:";
const managedRoot = /^.*[\\/]workspaces[\\/]pi-web-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:[\\/]|$)/i;

export function isManagedWorkspace(cwd: string | null | undefined): boolean {
  return !!cwd && cwd.match(managedRoot)?.[0] === cwd;
}

export function workspaceDisplayPath(path: string): string {
  return path.replace(managedRoot, "");
}

export interface RecentProject {
  /** Stable server-provided identity used for comparison and Map keys. */
  key: string;
  /** Original project path used for display and filesystem operations. */
  root: string;
}

/** Projects sorted by most recent activity and deduplicated by stable key. */
export function getRecentProjects(sessions: readonly SessionInfo[]): RecentProject[] {
  const latestByProject = new Map<string, { root: string; modified: string }>();
  for (const session of sessions) {
    const root = session.projectRoot ?? session.cwd;
    if (!root || isManagedWorkspace(session.cwd)) continue;
    const key = workspaceKeyOf(session);
    const previous = latestByProject.get(key);
    if (!previous || session.modified > previous.modified) {
      latestByProject.set(key, { root, modified: session.modified });
    }
  }
  return [...latestByProject.entries()]
    .sort((a, b) => b[1].modified.localeCompare(a[1].modified))
    .map(([key, { root }]) => ({ key, root }));
}

export function getProjectActivity(
  sessions: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
  unreadSessionIds: ReadonlySet<string>,
): Map<string, { running: number; unread: number }> {
  const counts = new Map<string, { running: number; unread: number }>();
  for (const session of sessions) {
    if (isManagedWorkspace(session.cwd)) continue;
    const key = workspaceKeyOf(session);
    if (!key) continue;
    let entry = counts.get(key);
    if (!entry) {
      entry = { running: 0, unread: 0 };
      counts.set(key, entry);
    }
    if (runningSessionIds.has(session.id)) entry.running++;
    if (unreadSessionIds.has(session.id)) entry.unread++;
  }
  return counts;
}
