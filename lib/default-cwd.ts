import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

export function workspacePath(agentDir: string): string {
  return path.resolve(agentDir, "workspaces", `pi-web-${randomUUID().slice(0, 8)}`);
}

export async function ensureDefaultCwd(agentDir = getAgentDir()): Promise<string> {
  await mkdir(path.resolve(agentDir, "workspaces"), { recursive: true, mode: 0o700 });
  for (;;) {
    const cwd = workspacePath(agentDir);
    try {
      await mkdir(cwd, { mode: 0o700 });
      return cwd;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
