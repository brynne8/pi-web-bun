import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { runStripped } from "../lib/__fixtures__/strip-types.mjs";
import { createJiti } from "jiti";

// tryNative: false — under Bun jiti would import TabBar.tsx natively and its
// `@/hooks/useI18n` would be a second copy of the module, so the component and
// the provider would read two Context instances.
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { TabBar, FilePicker, FilePickerRows, FilePickerFallback, FileTabsContext, fileTabLabel } = await jiti.import("./TabBar.tsx");
const { startFileDraft, setFileDraftText, endFileDraft, getFileDraft, hasUnsavedFileDraft } = await jiti.import("@/lib/file-drafts");

function renderPicker(component, tabs, mode) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(component, { tabs, activeTabId: tabs[0].id, mode, onSelectTab() {}, onCloseTab() {}, onReorderTab() {} })));
}

test("the compact trigger uses the shortest distinct path, including repeated parent names and Windows paths", () => {
  const tabs = ["C:\\p\\a\\src\\cart.ts", "/p/b/src/cart.ts", "/p/c/cart.ts"].map((filePath) => ({
    id: filePath, label: "cart.ts", filePath,
  }));
  assert.deepEqual(tabs.map(tab => fileTabLabel(tab, tabs)), ["a/src/cart.ts", "b/src/cart.ts", "c/cart.ts"]);
  const html = renderPicker(FilePicker, tabs, "Diff");
  assert.match(html, /aria-haspopup="dialog" aria-expanded="false"/);
  assert.match(html, /<small>a\/src · Diff<\/small>/);
  assert.equal(html.match(/<button/g).length, 1);
  assert.doesNotMatch(html, /role="tablist"/);
  assert.equal(fileTabLabel(tabs[0], [tabs[0], { ...tabs[1], kind: "read-snapshot" }]), "cart.ts");
});

test("the file list shows drafts, keeps mixed tabs and never exposes a managed root in labels, titles or close actions", () => {
  const root = "/private/workspaces/pi-web-deadbeef/";
  const tabs = ["src/cart.ts", "other/cart.ts", "/project/cart.ts"].map(path => ({
    id: path, label: "cart.ts", filePath: path.startsWith("/") ? path : root + path,
  }));
  tabs.push({ id: "term", kind: "terminal", label: "shell", filePath: root, closing: true });
  const path = tabs[0].filePath;
  startFileDraft(path, { text: "old", base: "base", returnMode: "source" });
  try {
    setFileDraftText(path, "changed");
    const trigger = renderPicker(FilePicker, tabs);
    const rows = renderPicker(FilePickerRows, tabs);
    assert.doesNotMatch(trigger + rows + renderPicker(TabBar, tabs), /private|pi-web-deadbeef/);
    assert.ok(trigger.includes('data-file-hint="src/cart.ts"'));
    assert.match(rows, /data-sidebar-menu-autofocus="" aria-current="true" title="src\/cart.ts"/);
    assert.match(rows, /cart.ts •/);
    assert.match(rows, /aria-label="Close other\/cart.ts"/);
    assert.match(rows, /aria-label="\/project\/cart.ts"/);
    assert.match(rows, /aria-label="Terminal: shell"/);
    assert.match(rows, /disabled="" data-file-hint="Terminate terminal"/);
    assert.equal(rows.match(/data-sidebar-menu-item=/g).length, tabs.length);
  } finally {
    endFileDraft(path);
  }
});

test("read previews distinguish two slices of one file without borrowing its draft", () => {
  const path = "/src/cart.ts";
  const tabs = ["120–159", "474–480"].map(readRange => ({
    id: "read:" + readRange, kind: "read-snapshot", filePath: path, label: "cart.ts", readRange,
  }));
  startFileDraft(path, { text: "old", base: "base", returnMode: "source" });
  try {
    setFileDraftText(path, "changed");
    const trigger = renderPicker(FilePicker, tabs);
    assert.match(trigger, /Read-only snapshot/);
    assert.doesNotMatch(trigger, /file-picker-dirty|Excerpt/);
    const rows = renderPicker(FilePickerRows, tabs);
    for (const tab of tabs) assert.ok(rows.includes("Excerpt · L" + tab.readRange));
  } finally {
    endFileDraft(path);
  }
});

test("the active loading or error toolbar ends with a labelled close button", () => {
  const tab = { id: "file:a", label: "a", filePath: "/a" };
  const value = { tabs: [tab], activeTabId: tab.id, onSelectTab() {}, onCloseTab() {} };
  const render = props => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(FileTabsContext.Provider, { value: props }, React.createElement(FilePickerFallback))));
  assert.equal(render(null), "");
  const html = render(value);
  assert.equal(html.match(/<button/g).length, 2);
  assert.match(html, /class="file-viewer-close" data-file-hint="Close current file" aria-label="Close current file"[^>]*>.*<\/button><\/div><\/div>$/);
});

test("closing the current file keeps a refused draft and selects the other file only after confirmation", () => {
  const source = readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8");
  const start = source.indexOf("const handleCloseFileTab = useCallback");
  const end = source.indexOf("\n  }, [", start);
  assert.ok(start >= 0 && end > start);
  const file = { id: "file:a", label: "a", filePath: "/a" };
  const other = { id: "file:b", label: "b", filePath: "/b" };
  let active = file.id;
  let tabs = [file, other];
  let discard = false;
  const context = vm.createContext({
    fileTabs: tabs, terminalTabs: [], LONG_LIVED_UI_TAB_PREFIX: "extension:",
    window: { confirm: () => discard }, translate: key => key, hasUnsavedFileDraft, endFileDraft,
    setFileTabs: update => { tabs = update(tabs); }, setActiveFileTabId: update => { active = update(active); },
  });
  const close = runStripped(source.slice(start, end).replace("const handleCloseFileTab = useCallback(", "(") + "\n})", context);
  startFileDraft(file.filePath, { text: "old", base: "base", returnMode: "source" });
  try {
    setFileDraftText(file.filePath, "changed");
    close(active);
    assert.equal(getFileDraft(file.filePath).text, "changed");
    assert.equal(active, file.id);
    assert.deepEqual(tabs, [file, other]);
    discard = true;
    close(active);
    assert.equal(getFileDraft(file.filePath), undefined);
    assert.equal(active, other.id);
    assert.deepEqual(tabs, [other]);
  } finally {
    endFileDraft(file.filePath);
  }
});

function renderTabBar(count, onReorderTab) {
  const tabs = Array.from({ length: count }, (_, index) => ({ id: `t${index}`, label: `file-${index}.ts`, filePath: `/p/file-${index}.ts` }));
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TabBar, { tabs, activeTabId: "t0", onSelectTab() {}, onCloseTab() {}, onReorderTab })));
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

test("duplicate file tabs keep their distinct labels when the directory moves below the name", () => {
  const tabs = ["src/catalog", "src/checkout"].map((id) => ({ id, label: "cart.ts", filePath: `/p/${id}/cart.ts` }));
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TabBar, { tabs, activeTabId: tabs[0].id, onSelectTab() {}, onCloseTab() {} })));
  for (const folder of ["catalog", "checkout"]) {
    assert.ok(html.includes('title="/p/src/' + folder + '/cart.ts"'));
    assert.ok(html.includes('aria-label="' + folder + '/cart.ts"'));
    assert.ok(html.includes('cart.ts<small>' + folder + '</small>'));
  }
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
