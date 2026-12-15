import assert from "node:assert/strict";
import test from "node:test";
import { initialPanelLayout, clampPanelWidth, getDefaultRightPanelWidth, getRightPanelMaxWidth, getSidebarMaxWidth } from "./panel-layout.ts";

test("clamps panel widths to finite bounds", () => {
  assert.equal(clampPanelWidth(420.4, 180, 480), 420);
  assert.equal(clampPanelWidth(120, 180, 480), 180);
  assert.equal(clampPanelWidth(600, 180, 480), 480);
  assert.equal(clampPanelWidth(Number.NaN, 180, 480), 180);
  assert.equal(clampPanelWidth(200, 300, 250), 300);
});

test("keeps the responsive right panel default within useful limits", () => {
  for (const [viewport, expected] of [[1024, 320], [1470, 320], [1600, 320], [1800, 520], [2007, 640], [3000, 640]]) {
    assert.equal(getDefaultRightPanelWidth(viewport), expected);
  }
  assert.equal(getDefaultRightPanelWidth(1800, 380), 400);
});

test("fresh windows reserve the reading column and respect both chosen widths", () => {
  for (const width of [390, 820, 959, 960, 1024, 1470, 1599, 1600, 2007]) {
    assert.deepEqual(initialPanelLayout(width, null, null), { sidebarOpen: width >= 960, rightPanelOpen: width >= 1600 });
  }
  assert.equal(initialPanelLayout(2007, 260, 720).rightPanelOpen, true);
  assert.equal(initialPanelLayout(2007, 260, 900).rightPanelOpen, false);
  assert.equal(initialPanelLayout(2007, 360, 640).rightPanelOpen, false);
});

test("reserves chat space while split panels are visible", () => {
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 700,
    rightPanelOpen: true,
    rightPanelWidth: 560,
  }), 380);
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 1366,
    rightPanelOpen: true,
    rightPanelWidth: 686,
  }), 260);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1024,
    sidebarOpen: true,
    sidebarWidth: 260,
  }), 344);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1366,
    sidebarOpen: true,
    sidebarWidth: 260,
  }), 686);
});

test("does not rewrite desktop widths while the file panel is in overlay mode", () => {
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 900,
    sidebarOpen: true,
    sidebarWidth: 480,
  }), 1200);
});
