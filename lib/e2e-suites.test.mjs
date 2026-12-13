import assert from "node:assert/strict";
import test from "node:test";
import { e2eMatrix, selectE2ePlan } from "../e2e/suites.mjs";

const cases = (plan) => [
  ...plan.viewports.flatMap(({ width }) => [...plan.suites]
    .filter((suite) => !["sessions", "projects"].includes(suite)).map((suite) => `${suite}:${width}`)),
  ...["sessions", "projects"].filter((suite) => plan.suites.has(suite)),
];

test("the CI matrix covers exactly the default E2E run, with no duplicate cases", () => {
  const expected = cases(selectE2ePlan());
  assert.deepEqual(expected, [
    "transcript:1280", "interactions:1280", "settings:1280",
    "transcript:390", "interactions:390", "settings:390", "sessions", "projects",
  ]);
  const actual = e2eMatrix().include.flatMap((options) => cases(selectE2ePlan(options)));
  assert.deepEqual(actual.toSorted(), expected.toSorted());
  assert.equal(new Set(actual).size, actual.length);
});

test("a suite can run alone at both viewports, or all suites at one viewport", () => {
  assert.deepEqual(cases(selectE2ePlan({ suite: "settings" })), ["settings:1280", "settings:390"]);
  assert.deepEqual(cases(selectE2ePlan({ viewport: "mobile" })), [
    "transcript:390", "interactions:390", "settings:390", "sessions", "projects",
  ]);
});

test("an unknown or unsupported selection fails instead of passing with no tests", () => {
  for (const options of [
    { suite: "typo" }, { suite: "" }, { viewport: "phone" }, { viewport: "" },
    { suite: "sessions", viewport: "desktop" }, { suite: "projects", viewport: "mobile" },
  ]) assert.throws(() => selectE2ePlan(options), /E2E_/);
});
