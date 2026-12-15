import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runStripped } from "../lib/__fixtures__/strip-types.mjs";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const start = source.indexOf("const handleSelectSession = useCallback");
const end = source.indexOf("\n  const handleNewSession", start);
assert.ok(start !== -1 && end > start);
const callback = source.slice(start, end);
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false });
const draftStore = await jiti.import("@/lib/draft-store");

const main = { id: "main", cwd: "/p", projectKey: "/p" };
const child = { id: "child", cwd: "/p", projectKey: "/p" };

function select({ session, open = child, isMobile, options }) {
  const context = vm.createContext({
    noteSessionNavigation() {},
    sidebarControlRef: { current: { visitProject(cwd, key) { context.visit = [cwd, key]; } } },
    ...draftStore,
    URLSearchParams,
    window: { location: { pathname: "/", search: "" } },
    router: { replace() {} },
    workspaceKeyOf: (value) => value.projectKey ?? value.cwd,
    useCallback: (fn) => fn,
    changeFileWorkspace() {},
    invalidateWorkspaceRestore() {},
    activeNewSessionDraftKeyRef: { current: null },
    activeProjectKeyRef: { current: "/p" },
    branchLeafChangeFnRef: { current: null },
    suppressCwdBumpRef: { current: false },
    isMobile,
    activeCwd: "/p",
    newSessionCwd: null,
    selectedSession: open,
    sidebarOpen: true,
    rightPanelOpen: true,
  });
  for (const [setter] of callback.matchAll(/\bset[A-Z]\w*(?=\()/g)) {
    const state = setter[3].toLowerCase() + setter.slice(4);
    context[setter] = (value) => {
      context[state] = typeof value === "function" ? value(context[state]) : value;
    };
  }
  const handleSelectSession = runStripped(`${callback}\nhandleSelectSession`, context);
  handleSelectSession(session, false, undefined, undefined, options);
  assert.deepEqual(context.visit, [session.cwd, session.projectKey]);
  return { sidebarOpen: context.sidebarOpen, rightPanelOpen: context.rightPanelOpen };
}

test("a phone's pick collapses the right panel with the sidebar drawer", () => {
  assert.deepEqual(select({ session: child, open: main, isMobile: true }), { sidebarOpen: false, rightPanelOpen: false });
  // A fork's pick keeps the sidebar open for its row and toast; the panel still goes.
  assert.deepEqual(select({ session: child, open: main, isMobile: true, options: { keepSidebarOpen: true } }), { sidebarOpen: true, rightPanelOpen: false });
});

test("re-picking the open session on a phone collapses both drawers", () => {
  assert.deepEqual(select({ session: main, open: main, isMobile: true }), { sidebarOpen: false, rightPanelOpen: false });
});

test("a desktop pick leaves both drawers alone", () => {
  assert.deepEqual(select({ session: child, open: main, isMobile: false }), { sidebarOpen: true, rightPanelOpen: true });
  assert.deepEqual(select({ session: main, open: main, isMobile: false }), { sidebarOpen: true, rightPanelOpen: true });
});
