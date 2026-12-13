import assert from "node:assert/strict";
import test from "node:test";
import { newTestContext } from "../e2e/browser.mjs";

test("E2E contexts disable completion sound before each document loads", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const stored = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { setItem: (key, value) => stored.set(key, value) },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  let initialize;
  const context = { addInitScript: async (script) => { initialize = script; } };
  const browser = {
    async newContext(options) {
      assert.deepEqual(options, { locale: "en-US", serviceWorkers: "block" });
      return context;
    },
  };
  assert.equal(await newTestContext(browser, { locale: "en-US" }), context);
  assert.equal(stored.size, 0);
  initialize();
  assert.equal(stored.get("pi-sound-enabled"), "false");
  stored.set("pi-sound-enabled", "true");
  initialize();
  assert.equal(stored.get("pi-sound-enabled"), "false");
});
