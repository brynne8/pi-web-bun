import assert from "node:assert/strict";
import test from "node:test";

import {
  contextPercent,
  formatActiveDuration,
  formatCompactCount,
  formatContextCount,
  formatCostShort,
  formatSessionSummary,
} from "./session-stats-format.ts";
import { translateMessage } from "./i18n/format.ts";
import { getLocalePlugin } from "./i18n/registry.ts";
const messages = Object.fromEntries(["en", "zh-CN", "zh-TW"].map((locale) => [locale, getLocalePlugin(locale).messages]));
const translate = (locale) => (key, params) => translateMessage(locale, key, messages, params);
const t = translate("en");

test("context occupancy distinguishes unknown and empty and keeps tenths", () => {
  assert.deepEqual([null, 0, 985, 68200, 200000].map(formatContextCount), ["—", "0", "985", "68.2k", "200k"]);
});

test("toolbar context counts preserve the review's large and small readings", () => {
  assert.deepEqual([32142, 272000, 1073052, 1200000].map(formatContextCount), ["32.1k", "272k", "1.07M", "1.2M"]);
  const usage = { contextWindow: 272000, tokens: 32142, percent: null };
  assert.equal(Math.round(contextPercent(usage)), 12);
  assert.equal(contextPercent({ ...usage, percent: 11.8 }), 11.8);
  assert.equal(contextPercent({ ...usage, tokens: 0 }), 0);
  assert.equal(contextPercent({ ...usage, tokens: null }), null);
  assert.equal(contextPercent({ ...usage, contextWindow: 0 }), null);
});

test("a tab's /session says what the popover's first lines say", () => {
  assert.equal(formatSessionSummary({ totalMessages: 4, tokens: { total: 18_400 }, cost: 0.12 }, t), "4 messages · 18k tokens · $0.12");
  assert.equal(formatSessionSummary({ totalMessages: 2, tokens: { total: 950 }, cost: 0 }, t), "2 messages · 950 tokens");
  assert.equal(formatSessionSummary(null, t), "No usage yet");
});

test("a tab's /session follows the locale for usage and the empty state", () => {
  const stats = { totalMessages: 4, tokens: { total: 18_400 }, cost: 0.004 };
  assert.equal(formatSessionSummary(stats, translate("zh-CN")), "4 条消息 · 18k Token · <$0.01");
  assert.equal(formatSessionSummary(stats, translate("zh-TW")), "4 則訊息 · 18k Token · <$0.01");
  assert.equal(formatSessionSummary(null, translate("zh-CN")), "暂无用量");
  assert.equal(formatSessionSummary(null, translate("zh-TW")), "暫無用量");
  assert.equal(formatSessionSummary({ ...stats, totalMessages: 1, cost: 0 }, t), "1 message · 18k tokens");
});

test("formats counts, costs and durations as the stats toolbar shows them", () => {
  assert.equal(formatCompactCount(950), "950");
  assert.equal(formatCompactCount(18_400), "18k");
  assert.equal(formatCompactCount(1_240_000), "1.2M");
  // Just under a million rounds up to the next unit instead of reading 1000k.
  assert.equal(formatCompactCount(999_499), "999k");
  assert.equal(formatCompactCount(999_500), "1.0M");
  assert.equal(formatCompactCount(999_999), "1.0M");
  assert.equal(formatCostShort(0), null);
  assert.equal(formatCostShort(0.004), "<$0.01");
  assert.equal(formatCostShort(0.456), "$0.46");
  assert.equal(formatActiveDuration(0, "en"), "0s");
  assert.equal(formatActiveDuration(42_000, "en"), "42s");
  assert.equal(formatActiveDuration(185_000, "en"), "3m 5s");
  assert.equal(formatActiveDuration(4_800_000, "en"), "1h 20m");
  // An hour on screen still keeps its seconds: this row and a
  // turn's footer read the same length the same way.
  assert.equal(formatActiveDuration(3_725_000, "en"), "1h 2m 5s");
});
