import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { subagentTitle } = await jiti.import("./ActivityAgents.tsx");

/** A subagent row's session: the file's `session_info` name, the relation's first
 *  description, and what the fallback chain reads when neither says anything. */
function subagent({ name, description = "first task", firstMessage = "first question", id = "child-1" } = {}) {
  return {
    path: `/sessions/${id}.jsonl`,
    id,
    cwd: "/work",
    created: "2026-11-01T00:00:00.000Z",
    modified: "2026-11-01T00:01:00.000Z",
    messageCount: 1,
    firstMessage,
    ...(name === undefined ? {} : { name }),
    relation: { kind: "subagent", parentSessionId: "main", profile: "explore", description, status: "completed" },
  };
}

test("a resumed child's renamed session name wins over the first run's description", () => {
  // Resume renames the child through setSessionName() (#1735), so the row follows
  // the current task rather than the description the first dispatch carried.
  assert.equal(subagentTitle(subagent({ name: "second task" })), "second task");
  // An empty name is what the server writes for a session never renamed.
  assert.equal(subagentTitle(subagent({ name: "" })), "first task");
});

test("a subagent row falls back through the description, the first message and the id", () => {
  assert.equal(subagentTitle(subagent()), "first task");
  assert.equal(subagentTitle(subagent({ description: "" })), "first question");
  assert.equal(subagentTitle(subagent({ description: "", firstMessage: "" })), "child-1");
});
