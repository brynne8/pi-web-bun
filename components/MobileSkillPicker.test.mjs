import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  tryNative: false,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { MobileSkillPicker, filterMobileSkills, mobileSkillHeight } = await jiti.import("./MobileSkillPicker.tsx");

const commands = [
  { source: "skill", name: "skill:review-pr", description: "Inspect changes" },
  { source: "skill", name: "skill:copy" },
];

function render(props = {}) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(MobileSkillPicker, { commands, dormancy: { copy: true }, ...props })));
}

test("phone search accepts bare and full names and keeps the original command for insertion", () => {
  for (const query of ["review", " PR ", "skill:Review", "/skill:review-pr"]) {
    const matches = filterMobileSkills(commands, query);
    assert.equal(matches.length, 1);
    assert.equal(matches[0], commands[0]);
    assert.equal(matches[0].name, "skill:review-pr");
  }
  assert.deepEqual(filterMobileSkills(commands, "  "), commands);
  assert.deepEqual(filterMobileSkills(commands, "missing"), []);
});

test("the phone picker shows short names, manual-only badges and actions alongside the search count", () => {
  const html = render();
  assert.match(html, /role="dialog" aria-label="Skills"/);
  assert.match(html, /type="search".*aria-label="Search skills".*aria-live="polite">2 skills<.*aria-label="Close"/);
  assert.match(html, /<span>review-pr<\/span>.*<span>copy<\/span><small>Manual only<\/small>.*>Manage skills</);
});

test("management remains reachable while loading and when the skill list is empty", () => {
  assert.match(render({ commands: [], loading: true }), /Loading commands\.\.\..*>Manage skills</);
  assert.match(render({ commands: [] }), /0 skills.*No matching skills.*>Manage skills</);
});

test("without the keyboard the anchored popup fits whole rows above the draft", () => {
  assert.equal(mobileSkillHeight(630, 450), 105 + 3 * 44);
  assert.equal(mobileSkillHeight(667, 450), 105 + 3 * 44);
  assert.equal(mobileSkillHeight(844, 700), 105 + 5 * 44);
  assert.equal(mobileSkillHeight(844, 149), 149);
});

test("keyboard layout replaces the anchor cap and puts Manage beside search above a full-width list", async () => {
  const css = await readFile(new URL("../app/mobile-skill-picker.css", import.meta.url), "utf8");
  const rule = selector => css.split(`html[data-keyboard-open] ${selector} {`)[1]?.split("}")[0];
  assert.ok(css.includes(".mobile-skill-picker { max-height: var(--skill-popup-height,"));
  const panel = rule(".mobile-skill-picker");
  assert.ok(panel.includes("position: fixed;"));
  assert.ok(panel.includes("top: calc(var(--app-viewport-top, 0px) + var(--skill-top-gap));"));
  assert.ok(panel.includes("height: calc(var(--app-viewport-height, 100dvh) - var(--skill-top-gap) - 10px);"));
  assert.ok(panel.includes("max-height: none;"));
  assert.ok(panel.includes("grid-template-rows: auto minmax(0, 1fr);"));
  assert.ok(rule(".mobile-skill-picker .composer-popup-footer").includes("grid-area: 1 / 2;"));
  assert.ok(rule(".mobile-skill-list").includes("grid-area: 2 / 1 / 3 / -1;"));
});

test("Manage skills sits in the pinned footer, outside the scrolling skill list", () => {
  const html = render();
  const footer = html.indexOf('<div class="composer-popup-footer">');
  assert.ok(footer > 0, "renders a pinned footer");
  assert.match(html.slice(footer), /class="mobile-skill-manage"/);
  assert.doesNotMatch(html.slice(0, footer), /mobile-skill-manage/);
});
