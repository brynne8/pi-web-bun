import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";
import { selectE2ePlan } from "../e2e/suites.mjs";

const workflow = load(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));

const cases = (plan) => [
  ...plan.viewports.flatMap(({ width }) => [...plan.suites]
    .filter((suite) => !["sessions", "projects"].includes(suite)).map((suite) => `${suite}:${width}`)),
  ...["sessions", "projects"].filter((suite) => plan.suites.has(suite)),
];

test("the three CI groups cover exactly the default E2E run, with no duplicate cases", () => {
  const expected = cases(selectE2ePlan());
  assert.deepEqual(expected, [
    "transcript:1280", "interactions:1280", "settings:1280",
    "transcript:390", "interactions:390", "settings:390", "sessions", "projects",
  ]);
  const actual = workflow.jobs.e2e.strategy.matrix.include.flatMap((options) => cases(selectE2ePlan(options)));
  assert.deepEqual(actual.toSorted(), expected.toSorted());
  assert.equal(new Set(actual).size, actual.length);
});

test("the WebKit image and native dependency cache match the locked browser build", () => {
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  const version = lock.packages["node_modules/playwright"].version;
  assert.equal(workflow.jobs.e2e.container.image, `mcr.microsoft.com/playwright:v${version}-noble`);
  const dependencies = workflow.jobs.e2e.steps.find((step) => step.uses === "./.github/actions/dependencies");
  assert.equal(dependencies.with.variant, `playwright-${version}-noble`);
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
    { suite: "settings,settings" }, { suite: "settings,typo" },
    { suite: "settings,sessions", viewport: "desktop" },
  ]) assert.throws(() => selectE2ePlan(options), /E2E_/);
});
