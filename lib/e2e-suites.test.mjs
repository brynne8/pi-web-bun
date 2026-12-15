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

test("CI and local WebKit run the same desktop and phone core once", () => {
  const job = workflow.jobs.e2e;
  const runs = job.steps.filter((step) => step.run === "npm run test:e2e");
  assert.equal(runs.length, 1);
  assert.equal(job.strategy?.matrix, undefined);
  const env = runs[0].env;
  assert.equal(env.E2E_SERVER_MODE, "start");
  const expected = ["core:1280", "core:390"];
  assert.deepEqual(cases(selectE2ePlan()), expected);
  assert.deepEqual(cases(selectE2ePlan({ suite: env.E2E_SUITE, viewport: env.E2E_VIEWPORT })), expected);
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
  assert.deepEqual(cases(selectE2ePlan({ viewport: "mobile" })), ["core:390"]);
  assert.deepEqual(cases(selectE2ePlan({ suite: "all", viewport: "mobile" })), [
    "core:390", "transcript:390", "interactions:390", "settings:390", "sessions", "projects",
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
