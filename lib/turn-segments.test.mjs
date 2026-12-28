import assert from "node:assert/strict";
import test from "node:test";

import { planTurnRender, splitTurnSegments, turnHasAnswer, unsegmentedTurnMessages, visibleTurnSegment } from "./turn-segments.ts";

const assistant = (content, extra = {}) => ({ role: "assistant", provider: "t", model: "m", content, ...extra });
const text = (value) => ({ type: "text", text: value });
/** Long enough to read as the turn's answer rather than a remark on a call. */
const answer = () => text("A real answer, long enough to be one and not a note beside a call. ".repeat(5));
const thinking = (value = "worked", extra = {}) => ({ type: "thinking", thinking: value, ...extra });
const toolCall = (id) => ({ type: "toolCall", toolCallId: id, toolName: "bash", input: {} });
const image = () => ({ type: "image", source: { type: "url", url: "https://example.com/a.png" } });
const custom = (display = true) => ({ role: "custom", customType: "ext:note", content: "note", display });
const bash = (command) => ({ role: "bashExecution", command, output: "out", exitCode: 0 });
const user = (content) => ({ role: "user", content });
const toolResult = (id) => ({ role: "toolResult", toolCallId: id, content: [] });

const shape = (segments) => segments.map((segment) => [segment.kind, ...segment.parts.map((part) => `${part.index}:${part.start}-${part.end}`)]);

test("the words a turn wrote stay out of the fold, in the order they were written", () => {
  const messages = [assistant([
    thinking(),
    toolCall("call-1"),
    answer(),
    thinking(),
    toolCall("call-2"),
    answer(),
  ])];

  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1)), [
    ["process", "0:0-2"],
    ["answer", "0:2-3"],
    ["process", "0:3-5"],
    ["answer", "0:5-6"],
  ]);
});

test("hidden reasoning leaves no fold before an answer, even with a blank text block", () => {
  const messages = [assistant([thinking(), text(" "), answer()])];
  const [process, reply] = splitTurnSegments(messages, 0, 1);
  assert.equal(visibleTurnSegment(process, messages, false), null);
  assert.equal(visibleTurnSegment(reply, messages, false), reply);
  assert.equal(visibleTurnSegment(process, messages, true), process);
});

test("a process group counts only entries that remain when reasoning is hidden", () => {
  const messages = [assistant([thinking()]), assistant([thinking(), toolCall("a"), thinking()]), custom()];
  const [group] = splitTurnSegments(messages, 0, messages.length);
  const visible = visibleTurnSegment(group, messages, false);
  assert.deepEqual(shape([visible]), [["process", "1:0-2", "2:-1--1"]]);
  assert.equal(visible.messageCount, 2);
  assert.equal(visible.toolCallCount, 1);
  assert.equal(group.messageCount, 3);
});

test("only the current thought remains live; earlier hidden steps do not become raw messages", () => {
  const messages = [user("go"), assistant([thinking()]), assistant([answer(), thinking()])];
  const segments = splitTurnSegments(messages, 1, messages.length);
  const plan = planTurnRender(segments, 0, messages.length);
  assert.deepEqual(plan.filter(item => item.kind === "raw"), [{ kind: "raw", index: 0 }]);
  const visible = plan.filter(item => item.kind === "segment").map(item =>
    visibleTurnSegment(item.segment, messages, false, item.segmentIndex === segments.length - 1)
  ).filter(Boolean);
  assert.deepEqual(shape(visible), [["answer", "2:0-1"], ["process", "2:1-2"]]);
  assert.equal(visibleTurnSegment(segments[2], messages, false), null);
});

test("thinking and tool calls spanning stored entries make one group", () => {
  // pi-web's saved path stores each tool call as its own assistant entry.
  const messages = [
    assistant([thinking()]),
    assistant([toolCall("call-1")]),
    assistant([toolCall("call-2"), thinking("more")]),
    assistant([text("Done.")]),
  ];

  const segments = splitTurnSegments(messages, 0, 4);
  assert.equal(segments.length, 2);
  assert.deepEqual(shape(segments), [
    ["process", "0:0-1", "1:0-1", "2:0-2"],
    ["answer", "3:0-1"],
  ]);
  assert.equal(segments[0].messageCount, 3);
  assert.equal(segments[0].toolCallCount, 2);
});

test("text before a trailing tool call is shown, not filed away under it", () => {
  const messages = [assistant([answer(), toolCall("call-1")])];
  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1)), [
    ["answer", "0:0-1"],
    ["process", "0:1-2"],
  ]);
});

test("an image is output: it stays on screen", () => {
  const messages = [assistant([toolCall("call-1"), image()])];
  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1)), [
    ["process", "0:0-1"],
    ["answer", "0:1-2"],
  ]);
});

test("a range is in stored block indices, so a deferred thinking keeps its own", () => {
  // The empty block is dropped from the display but not from the indices: a part
  // reporting its own offsets would load the wrong stored thinking block.
  const messages = [assistant([thinking(""), answer(), toolCall("call-1")])];
  const segments = splitTurnSegments(messages, 0, 1);
  assert.deepEqual(shape(segments), [
    ["answer", "0:1-2"],
    ["process", "0:2-3"],
  ]);
});

test("nothing to show opens nothing", () => {
  for (const content of [
    [],
    [thinking("")],
    [text("")],
    [text("   \n ")],
  ]) {
    const segments = splitTurnSegments([assistant(content)], 0, 1);
    assert.deepEqual(segments.map((segment) => segment.kind), [], JSON.stringify(content));
  }
});

test("a displayed custom message sits with the workings around it", () => {
  const messages = [
    assistant([text("First word.")]),
    custom(),
    assistant([toolCall("call-1")]),
    assistant([text("Last word.")]),
  ];

  assert.deepEqual(shape(splitTurnSegments(messages, 0, 4)), [
    ["answer", "0:0-1"],
    ["process", "1:-1--1", "2:0-1"],
    ["answer", "3:0-1"],
  ]);
});

test("a custom message kept for the model alone appears nowhere and counts nowhere (#1043)", () => {
  const messages = [assistant([toolCall("call-1")]), custom(false), assistant([text("Answer")])];
  const segments = splitTurnSegments(messages, 0, 3);
  assert.deepEqual(shape(segments), [
    ["process", "0:0-1"],
    ["answer", "2:0-1"],
  ]);
  assert.equal(segments[0].messageCount, 1);
});

test("only blocks inside the turn's range are read", () => {
  const messages = [
    { role: "user", content: "go" },
    assistant([text("Answer")]),
    { role: "user", content: "next" },
  ];
  assert.deepEqual(shape(splitTurnSegments(messages, 1, 2)), [["answer", "1:0-1"]]);
  assert.deepEqual(splitTurnSegments(messages, 0, 1), []);
});

test("a turn has an answer only when it wrote or returned something", () => {
  assert.equal(turnHasAnswer(splitTurnSegments([assistant([thinking(), toolCall("call-1")])], 0, 1)), false);
  assert.equal(turnHasAnswer(splitTurnSegments([assistant([thinking(), text("Done")])], 0, 1)), true);
  assert.equal(turnHasAnswer(splitTurnSegments([assistant([image()])], 0, 1)), true);
});

test("a deferred thinking stays in the group: the card loads it on demand", () => {
  const messages = [assistant([thinking("", { deferred: true }), text("Answer")])];
  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1)), [
    ["process", "0:0-1"],
    ["answer", "0:1-2"],
  ]);
});

test("every segment of a running message renders, even when several start on it", () => {
  // A response that thinks, writes and then calls a tool is three segments that
  // all start on the same stored message. A plan that walked message indices and
  // advanced one step per rendered thing dropped every segment after the first
  // one on that message, so a running turn's later steps vanished and the foot
  // was left waiting for a model with nothing above it.
  const messages = [
    { role: "user", content: "go" },
    assistant([thinking(), answer(), toolCall("call-1")]),
    { role: "toolResult", toolCallId: "call-1", content: [] },
    assistant([thinking(), answer(), toolCall("call-2")]),
  ];
  const segments = splitTurnSegments(messages, 1, messages.length);
  const plan = planTurnRender(segments, 0, messages.length);
  assert.deepEqual(
    plan.map((item) => (item.kind === "raw" ? `raw:${item.index}` : `${item.segment.kind}:${item.segmentIndex}`)),
    [
      "raw:0",
      "process:0",
      "answer:1",
      "process:2",
      "raw:2",
      "answer:3",
      "process:4",
    ],
  );
});

test("a turn with no words of its own has no answer, so its group stays open (#906)", () => {
  // The cases that used to keep Process details expanded because the turn's only
  // text was filed inside it: now the text is never inside, and what is left is
  // genuinely a turn with nothing to show.
  const unanswered = [
    assistant([thinking("long reasoning")], { stopReason: "length" }),
    assistant([], { stopReason: "error", errorMessage: "terminated" }),
    assistant([thinking(), toolCall("call-1"), text(" \n")]),
  ];
  for (const message of unanswered) {
    assert.equal(turnHasAnswer(splitTurnSegments([message], 0, 1)), false);
  }

  // Text that made it out before the error is an answer, wherever it sits.
  const answered = [
    assistant([text("Partial answer")], { stopReason: "error", errorMessage: "Connection closed" }),
    assistant([toolCall("call-1"), answer()]),
    assistant([answer(), toolCall("call-1")]),
  ];
  for (const message of answered) {
    assert.equal(turnHasAnswer(splitTurnSegments([message], 0, 1)), true);
  }
});

test("a ! command no segment covers renders in its own place in the turn", () => {
  // A session whose only entry is a shell command, and a turn whose reply never
  // came: the segment rewrite dropped upstream's fallback for a turn with no
  // reply, so the chat showed nothing at all once the session was read back.
  assert.deepEqual(unsegmentedTurnMessages([bash("git pull")], [], -1, 1), [0]);
  assert.deepEqual(unsegmentedTurnMessages([user("go"), bash("ls")], [], 0, 2), [1]);
});

test("a ! command run after the turn's last reply stays on screen", () => {
  const messages = [user("go"), assistant([text("Pulled.")], { stopReason: "stop" }), bash("ls")];
  const segments = splitTurnSegments(messages, 1, 3);
  assert.deepEqual(unsegmentedTurnMessages(messages, segments, 0, 3), [2]);

  // The same command after a later turn's reply, which is where a session that
  // talked first and then ran commands keeps them.
  const longer = [
    user("a"),
    assistant([text("one")], { stopReason: "stop" }),
    user("b"),
    assistant([text("two")], { stopReason: "stop" }),
    bash("ls"),
  ];
  assert.deepEqual(unsegmentedTurnMessages(longer, splitTurnSegments(longer, 3, 5), 2, 5), [4]);
});

test("a message before the turn's reply is the reply's own, and stays folded with it", () => {
  // Upstream skips it too: between a turn's anchor and its answer only replies
  // and custom messages render, so a command run before the reply belongs to the
  // turn's workings rather than beside them.
  const messages = [user("go"), bash("ls"), assistant([text("Listed.")], { stopReason: "stop" })];
  const segments = splitTurnSegments(messages, 1, 3);
  assert.deepEqual(unsegmentedTurnMessages(messages, segments, 0, 3), []);
});

test("a custom message after the last reply is a segment's, so it renders once", () => {
  const messages = [user("go"), assistant([text("Done.")], { stopReason: "stop" }), custom()];
  const segments = splitTurnSegments(messages, 1, 3);
  assert.deepEqual(unsegmentedTurnMessages(messages, segments, 0, 3), []);
});

test("a tool result past the last reply is listed, and renders inside its call's card", () => {
  // MessageView draws a tool result under its tool call and returns null for the
  // message on its own, so listing it costs nothing and matches upstream.
  const messages = [user("go"), assistant([toolCall("call-1")]), toolResult("call-1")];
  const segments = splitTurnSegments(messages, 1, 3);
  assert.deepEqual(unsegmentedTurnMessages(messages, segments, 0, 3), [2]);
});


const pinnedCall = (id) => ({ type: "toolCall", toolCallId: id, toolName: "finish_goal", input: {} });
const pinsFinish = (toolName) => toolName === "finish_goal";

test("a pinned call stands between the workings as the turn's own row", () => {
  const messages = [assistant([
    thinking(),
    toolCall("call-1"),
    pinnedCall("call-2"),
    toolCall("call-3"),
    answer(),
  ])];

  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1, pinsFinish)), [
    ["process", "0:0-2"],
    ["pinned", "0:2-3"],
    ["process", "0:3-4"],
    ["answer", "0:4-5"],
  ]);

  // With nothing pinned, the same turn segments exactly as it always did.
  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1)), [
    ["process", "0:0-4"],
    ["answer", "0:4-5"],
  ]);
});

test("runs of pinned calls merge with each other, and never with the workings", () => {
  const messages = [assistant([pinnedCall("call-1"), pinnedCall("call-2"), toolCall("call-3")])];
  assert.deepEqual(shape(splitTurnSegments(messages, 0, 1, pinsFinish)), [
    ["pinned", "0:0-2"],
    ["process", "0:2-3"],
  ]);
});

test("a pinned card is not the words the turn wrote", () => {
  // The turn's answer decides whether a run cut off by the output limit offers to be
  // recovered: a pinned card is not a reply the model wrote.
  const messages = [assistant([thinking(), pinnedCall("call-1")])];
  const segments = splitTurnSegments(messages, 0, 1, pinsFinish);
  assert.equal(turnHasAnswer(segments), false);
  assert.deepEqual(shape(segments), [["process", "0:0-1"], ["pinned", "0:1-2"]]);
});

test("a pinned custom message stands at the top level; others file with the workings", () => {
  // The fold policy for a custom message type is the extension's declaration, not the
  // page's guess: a pinned type gets its own segment wherever it sits in the turn.
  const goalStart = { role: "custom", customType: "goal-start", content: "Goal: do the thing", display: true };
  const note = { role: "custom", customType: "plain-note", content: "a note", display: true };
  const messages = [goalStart, assistant([toolCall("call-1")]), note, assistant([answer()])];
  const pinsGoal = (customType) => customType === "goal-start";

  assert.deepEqual(shape(splitTurnSegments(messages, 0, 4, never, pinsGoal)), [
    ["pinned", "0:-1--1"],
    ["process", "1:0-1", "2:-1--1"],
    ["answer", "3:0-1"],
  ]);

  // Unpinned, the goal instruction joins the workings exactly as it always did.
  assert.deepEqual(shape(splitTurnSegments(messages, 0, 4)), [
    ["process", "0:-1--1", "1:0-1", "2:-1--1"],
    ["answer", "3:0-1"],
  ]);
});

const never = () => false;
