import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { ensureDefaultCwd } from "./default-cwd.ts";
import { isManagedWorkspace, workspaceDisplayPath, getRecentProjects } from "./project-groups.ts";

test("fresh unassigned chats have private workspaces, not recent projects", async () => {
  const agent = await mkdtemp(path.join(os.tmpdir(), "pi-web-agent-"));
  try {
    const [a, b] = await Promise.all([ensureDefaultCwd(agent), ensureDefaultCwd(agent)]);
    assert.notEqual(a, b);
    for (const cwd of [a, b]) {
      assert.match(path.basename(cwd), /^pi-web-[0-9a-f]{8}$/);
      assert.equal(path.dirname(cwd), path.join(agent, "workspaces"));
      assert.ok((await stat(cwd)).isDirectory());
      assert.ok(isManagedWorkspace(cwd));
      assert.equal(workspaceDisplayPath(cwd + "/folder/result.txt"), "folder/result.txt");
      assert.ok(isManagedWorkspace(cwd.replaceAll("/", "\\")));
    }
    const real = "/workspaces/pi-web-client";
    assert.deepEqual(getRecentProjects([a, real, b].map(cwd => ({ cwd }))), [{ key: real, root: real }]);
  } finally {
    await rm(agent, { recursive: true, force: true });
  }
});
