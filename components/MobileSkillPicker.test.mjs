import assert from "node:assert/strict";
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

test("four or five rows fit above a typical composer; the visual keyboard and a tall draft cap the list", () => {
  assert.equal(mobileSkillHeight(630, 450, false), 105 + 3 * 44);
  assert.equal(mobileSkillHeight(844, 700, false), 105 + 5 * 44);
  assert.equal(mobileSkillHeight(384, 245, true), 93 + 2 * 44);
  assert.equal(mobileSkillHeight(384, 87, true), 87);
  assert.equal(mobileSkillHeight(174, 100, true), 87);
});

test("Manage skills sits in the pinned footer, outside the scrolling skill list", () => {
  const html = render();
  const footer = html.indexOf('<div class="composer-popup-footer">');
  assert.ok(footer > 0, "renders a pinned footer");
  assert.match(html.slice(footer), /class="mobile-skill-manage"/);
  assert.doesNotMatch(html.slice(0, footer), /mobile-skill-manage/);
});
