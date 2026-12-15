import assert from "node:assert/strict";
import test from "node:test";

import {
  clearExpandedToolCalls,
  isToolCallCollapsedByUser,
  isToolCallExpanded,
  rememberShellScroll,
  shellScrollTop,
  setToolCallExpanded,
} from "./tool-call-expansion.ts";

test("remembers expanded tool calls across remounts by toolCallId", () => {
  clearExpandedToolCalls();
  assert.equal(isToolCallExpanded("call_1"), false);

  setToolCallExpanded("call_1", true);
  assert.equal(isToolCallExpanded("call_1"), true);
  assert.equal(isToolCallExpanded("call_2"), false);

  setToolCallExpanded("call_1", false);
  assert.equal(isToolCallExpanded("call_1"), false);
});

test("shell logs follow live output until scrolled up and remember the offset through folds", () => {
  clearExpandedToolCalls();
  assert.equal(shellScrollTop("history", false, 500), 0);
  assert.equal(shellScrollTop("live", true, 500), 500);
  assert.equal(rememberShellScroll("live", true, 498, 500), false);
  assert.equal(shellScrollTop("live", true, 800), 800);
  assert.equal(rememberShellScroll("live", true, 137, 800), true);
  setToolCallExpanded("live", false);
  setToolCallExpanded("live", true);
  assert.equal(shellScrollTop("live", true, 1200), 137);
  assert.equal(shellScrollTop("history", false, 800), 0);
  assert.equal(rememberShellScroll("live", true, 1200, 1200), false);
  assert.equal(shellScrollTop("live", false, 1500), 1500, "follow through the final chunk");
  rememberShellScroll("history", false, 320, 800);
  assert.equal(shellScrollTop("history", false, 800), 320);
  clearExpandedToolCalls();
  assert.equal(shellScrollTop("history", false, 800), 0);
});

test("ignores tool calls without an id", () => {
  clearExpandedToolCalls();
  setToolCallExpanded(undefined, true);
  assert.equal(isToolCallExpanded(undefined), false);
  assert.equal(isToolCallExpanded(undefined, { defaultOpen: true }), false);
  assert.equal(isToolCallCollapsedByUser(undefined), false);
});

test("a card that starts open stays open until the reader closes it", () => {
  clearExpandedToolCalls();
  const options = { defaultOpen: true };
  assert.equal(isToolCallExpanded("call_open", options), true, "nothing was ever touched: it is up");

  setToolCallExpanded("call_open", false);
  assert.equal(isToolCallExpanded("call_open", options), false, "the reader closed it: that is their own");
  assert.equal(isToolCallCollapsedByUser("call_open"), true);
  assert.equal(isToolCallExpanded("call_other", options), true, "another call of the same tool is untouched");

  setToolCallExpanded("call_open", true);
  assert.equal(isToolCallExpanded("call_open", options), true);
  assert.equal(isToolCallCollapsedByUser("call_open"), false, "opening it again takes the choice back");

  // A card that opens on its own cannot read as one the reader opened: an ordinary call
  // of the same session stays folded by default whatever the outcome card did.
  assert.equal(isToolCallExpanded("call_open"), true);
  clearExpandedToolCalls();
  assert.equal(isToolCallExpanded("call_open"), false);
  assert.equal(isToolCallExpanded("call_open", options), true);
});
