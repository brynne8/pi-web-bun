import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

export function workspacePath(agentDir: string): string {
  return path.resolve(agentDir, "workspaces", `pi-web-${randomUUID()}`);
}

export async function ensureDefaultCwd(agentDir = getAgentDir()): Promise<string> {
  const cwd = workspacePath(agentDir);
  await mkdir(path.dirname(cwd), { recursive: true, mode: 0o700 });
  await mkdir(cwd, { mode: 0o700 });
  return cwd;
}
