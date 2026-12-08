import assert from "node:assert/strict";
import test from "node:test";

import {
  clearExpandedToolCalls,
  isToolCallCollapsedByUser,
  isToolCallExpanded,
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
