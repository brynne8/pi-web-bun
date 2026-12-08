import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

// tryNative: false — under Bun jiti would import TabBar.tsx natively and its
// `@/hooks/useI18n` would be a second copy of the module, so the component and
// the provider would read two Context instances.
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { TabBar } = await jiti.import("./TabBar.tsx");

function renderTabBar(count, onReorderTab) {
  const tabs = Array.from({ length: count }, (_, index) => ({ id: `t${index}`, label: `file-${index}.ts`, filePath: `/p/file-${index}.ts` }));
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TabBar, { tabs, activeTabId: "t0", onSelectTab() {}, onCloseTab() {}, onReorderTab })));
}

// One tab of every kind the rail holds, each named the way AppShell names it there.
const PANEL_TABS = [
  { id: "bg-tasks", label: "Activity", filePath: "Activity", kind: "bg-tasks" },
  { id: "bg:task-1", label: "npm-run-dev", filePath: "npm-run-dev", kind: "bg-output" },
  { id: "term:/p/pi-web", label: "pi-web", filePath: "/p/pi-web", kind: "terminal" },
  { id: "agent:s-1", label: "Explore the parser", filePath: "Explore the parser", kind: "agent" },
  { id: "agent:s-2", label: "Reader notes", filePath: "Reader notes", kind: "side" },
  { id: "read:call-1", label: "parser.ts", filePath: "/p/src/parser.ts", kind: "read-snapshot" },
  { id: "turn:call-2", label: "reader.ts", filePath: "/p/src/reader.ts", kind: "turn-changes" },
  { id: "extension:ask", label: "ask_user", filePath: "ask_user", kind: "extension" },
  { id: "file:/p/src/a.ts", label: "a.ts", filePath: "/p/src/a.ts" },
];

const panelTab = (kind) => PANEL_TABS.find((tab) => (tab.kind ?? "file") === kind);

function renderPanelTabs(tabs = PANEL_TABS) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TabBar, { tabs, activeTabId: tabs[0].id, onSelectTab() {}, onCloseTab() {} })));
}

/** The inline style of every element with that role, as property maps. */
function styles(html, role) {
  return [...html.matchAll(new RegExp(`<div role="${role}"[^>]* style="([^"]*)"`, "g"))].map(([, style]) =>
    Object.fromEntries(style.split(";").filter(Boolean).map((declaration) => {
      const colon = declaration.indexOf(":");
      return [declaration.slice(0, colon), declaration.slice(colon + 1)];
    })));
}

test("right-panel tabs can be dragged when a reorder handler is provided", () => {
  assert.match(renderTabBar(2, () => {}), /role="tab"[^>]*draggable="true"/);
  assert.doesNotMatch(renderTabBar(2), /role="tab"[^>]*draggable="true"/);
});

test("overflowing tabs keep the whole bar: the strip has no scrollbar", () => {
  // The app's 10px (6px on touch) scrollbar took its height out of the 36px
  // bar: 36px tabs were clipped (#1225), stretched ones squeezed to 26px.
  const html = renderTabBar(12);
  assert.match(html, /<div role="tablist" class="tabbar-scroll"/);
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.tabbar-scroll \{\s*scrollbar-width: none;\s*\}/);
  assert.match(css, /\.tabbar-scroll::-webkit-scrollbar \{\s*display: none;\s*\}/);
  const [list] = styles(html, "tablist");
  // The bar's height (36px, 44px on a phone or touch screen).
  assert.equal(list.height, "var(--top-bar-height)");
  assert.equal(list["overflow-x"], "auto");
  assert.equal(list["overflow-y"], "hidden");
  assert.equal(list["align-items"], "stretch");
  const tabs = styles(html, "tab");
  assert.equal(tabs.length, 12);
  for (const tab of tabs) {
    assert.equal(tab.height, undefined);
    assert.equal(tab["align-items"], "center");
  }
});

/** Every tab's accessible name, in bar order: what each row reads as. */
function tabNames(html) {
  return [...html.matchAll(/<div role="tab"[^>]*aria-label="([^"]*)"/g)].map(([, name]) => name);
}

/** Every tab's close key's accessible name, in bar order. */
function closeNames(html) {
  return [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map(([, name]) => name);
}

test("each kind of panel tab reads as what it is", () => {
  // `kind` is a type, so the union is no behaviour to assert; the name the bar draws
  // for each member is. A sub-agent's tab, a terminal's, one read's snapshot, and the
  // file the panel is showing all read differently, and two of them read as their file.
  const names = Object.fromEntries(PANEL_TABS.map((tab) => [
    tab.kind ?? "file",
    tabNames(renderPanelTabs([tab]))[0],
  ]));
  assert.deepEqual(names, {
    "bg-tasks": "Activity",
    "bg-output": "npm-run-dev",
    "terminal": "Terminal: pi-web",
    "agent": "Sub-agent Explore the parser",
    // A side chat's tab is not named by its title: the row says what it is and nothing else.
    "side": "Side chat",
    "read-snapshot": "Read snapshot parser.ts",
    // A turn's tab is the file it changed, so it is read by that file's name.
    "turn-changes": "reader.ts",
    "extension": "ask_user",
    "file": "a.ts",
  });
});

test("a read snapshot's tab shows the file and says it is that read's slice", () => {
  const html = renderPanelTabs([panelTab("read-snapshot")]);
  // The words on the tab stay the file's; the phrase that says where they came from
  // is the accessible name, which is what a screen reader gets and what a tab elided
  // to 180px still says.
  assert.match(html, /title="\/p\/src\/parser\.ts">parser\.ts</);
  assert.match(html, /aria-label="Read snapshot parser\.ts"/);
});

test("a turn's changed-file tab is the file itself, not a snapshot of a read", () => {
  const html = renderPanelTabs([panelTab("turn-changes")]);
  assert.match(html, /aria-label="reader\.ts"/);
  assert.ok(!html.includes("Read snapshot"), "the panel's two slice tabs do not share a label");
  assert.match(html, /title="\/p\/src\/reader\.ts">reader\.ts</);
});

test("closing a terminal ends the shell; closing any other tab only takes the tab", () => {
  assert.deepEqual(closeNames(renderPanelTabs()), [
    "Close Activity",
    "Close npm-run-dev",
    "Terminate terminal pi-web",
    "Close Explore the parser",
    "Close Reader notes",
    "Close parser.ts",
    "Close reader.ts",
    "Close ask_user",
    "Close a.ts",
  ]);
});
