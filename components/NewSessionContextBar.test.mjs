import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { NewSessionContextBar } = await jiti.import("./NewSessionContextBar.tsx");
const source = await readFile(new URL("./NewSessionContextBar.tsx", import.meta.url), "utf8");
const chatWindowSource = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};

const context = {
  cwd: "/work/app-worktrees/feature",
  project: { key: "app-key", root: "/work/app" },
  worktrees: [
    { path: "/work/app", branch: "main", isMain: true },
    { path: "/work/app-worktrees/feature", branch: "feature/x", isMain: false },
  ],
  currentWorktreePath: "/work/app-worktrees/feature",
  projects: [{ key: "app-key", root: "/work/app" }],
};

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(NewSessionContextBar, {
    context,
    mobile: false,
    initialFocus: null,
    onInitialFocusDone: noop,
    onPick: noop,
    onUseDefaultDirectory: noop,
    onOpenFolder: noop,
    onRefreshWorktrees: noop,
    onCreateWorktree: async () => ({ error: "unused" }),
    ...props,
  })));
}

/** An effect's body, as code: from its first line to the `}, […]);` that closes it. */
function effectBody(text, firstLine) {
  const opening = `useEffect(() => {\n    ${firstLine}`;
  const start = text.indexOf(opening);
  assert.notEqual(start, -1, `no effect opens with ${firstLine}`);
  const end = text.indexOf("\n  }, [", start);
  assert.notEqual(end, -1, `the effect opening with ${firstLine} never closes`);
  return text.slice(start + "useEffect(() => {".length, end);
}

test("the bar shows the project's name and the worktree's branch as two menu buttons", () => {
  const html = render();
  // No visible label: the folder icon says what the row is; the group keeps its name.
  assert.match(html, /^<div class="new-session-context"><div class="project-picker is-inline" role="group" aria-label="New session location"><button /);
  assert.equal((html.match(/New session location/g) ?? []).length, 1);
  // The project: a 12px folder icon, its name in code type, a chevron; the
  // full path is the tooltip (and the menu's rows), never the button's text.
  assert.match(html, /<button type="button" class="project-picker-button is-project" title="\/work\/app" aria-haspopup="menu" aria-expanded="false"><svg width="12" height="12"[^>]*class="project-picker-icon" aria-hidden="true"><path d="M3 8a2[^"]*"><\/path><\/svg><span class="project-picker-name"><span class="project-picker-leaf">app<\/span><\/span><svg width="9" height="9"[^>]*class="project-picker-chevron sidebar-icon-down" aria-hidden="true">/);
  assert.doesNotMatch(html, /project-picker-path"><span>\/work\/app</);
  // The worktree: the branch icon (the accent for a linked checkout), the
  // branch cut at its left, a chevron; no "main" note and no count.
  assert.match(html, /<button type="button" class="project-picker-button" title="Worktree: \/work\/app-worktrees\/feature" aria-haspopup="menu" aria-expanded="false"><svg width="11" height="11"[^>]*class="project-picker-icon is-linked"[\s\S]*?<\/svg><span class="project-picker-path"><span>feature\/x<\/span><\/span><svg width="9" height="9"[^>]*class="project-picker-chevron sidebar-icon-down"[\s\S]*?<\/svg><\/button><\/div><\/div>$/);
  const main = render({ context: { ...context, currentWorktreePath: "/work/app" } });
  assert.match(main, /class="project-picker-icon" aria-hidden="true">[\s\S]*?<span class="project-picker-path"><span>main<\/span><\/span><svg width="9"/);
  assert.doesNotMatch(main, /project-picker-note|is-linked/);
  assert.doesNotMatch(html, /project-picker-note|project-picker-divider|style=/);
  // The side padding is the header's (ChatWindow), on phones too.
  assert.match(render({ mobile: true }), /^<div class="new-session-context"><div class="project-picker is-inline"/);
});

test("the project's name is the menus': its display name, else its folder's, its parent only where names collide", () => {
  const twins = { ...context, projects: [{ key: "app-key", root: "/work/app" }, { key: "other", root: "/other/app" }] };
  // The parent and "/" outside the name's own span: the parent is cut first.
  assert.match(render({ context: twins }), /<span class="project-picker-name"><span class="project-picker-parent">work<\/span>\/<span class="project-picker-leaf">app<\/span><\/span>/);
  // A project the user named: that name alone, the path still the tooltip.
  const named = { ...twins, project: { ...context.project, alias: "Thermal <b>Models</b>" } };
  const html = render({ context: named });
  assert.match(html, /title="\/work\/app"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span class="project-picker-name"><span class="project-picker-leaf">Thermal &lt;b&gt;Models&lt;\/b&gt;<\/span><\/span>/);
  assert.doesNotMatch(html, /project-picker-parent|is-alias/);
  // A name only the list knows (a move names its project by key and root).
  const listed = { ...context, projects: [{ key: "app-key", root: "/work/app", alias: "Listed" }] };
  assert.match(render({ context: listed }), /<span class="project-picker-name"><span class="project-picker-leaf">Listed<\/span><\/span>/);
});

test("the worktree button needs a worktree list: a non-git folder or a subdirectory has none", () => {
  const html = render({ context: { ...context, cwd: "/work/app/sub", project: { key: "/work/app/sub", root: "/work/app/sub" }, worktrees: null, currentWorktreePath: null } });
  assert.match(html, /title="\/work\/app\/sub"[^>]*>[\s\S]*?<span class="project-picker-name"><span class="project-picker-leaf">sub<\/span><\/span>/);
  assert.doesNotMatch(html, /Worktree:|project-picker-divider|is-inactive/);
  assert.equal((html.match(/aria-haspopup="menu"/g) ?? []).length, 1);
  // A detached checkout shows its path, cut at its left as a branch is.
  assert.match(
    render({ context: { ...context, worktrees: [{ path: "/work/app", branch: null, isMain: true }], currentWorktreePath: "/work/app" } }),
    /title="Worktree: \/work\/app"[^>]*>[\s\S]*?picker-path"><span>\/work\/app<\/span>/,
  );
});

/**
 * The bar's mount effect that hands focus to the control the move came from,
 * run with a picker handle in place of the mounted one. A static render never
 * runs an effect and never attaches the picker's imperative handle, so this is
 * where the choice of control can be watched.
 */
function runFocusEffect({ initialFocus, shown = {} }) {
  const effect = ts.transpileModule(`(() => {${effectBody(source, "const from = initialFocusRef.current;")}})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const asked = [];
  const lookedUp = [];
  const done = [];
  const page = { name: "the page's document" };
  const initialFocusRef = { current: initialFocus };
  const run = vm.runInNewContext(effect, {
    initialFocusRef,
    onInitialFocusDoneRef: { current: () => done.push(1) },
    pickerRef: { current: { button: (control) => { lookedUp.push(control); return shown[control] ?? null; } } },
    focusIfLost: (document, element) => asked.push([document, element]),
    document: page,
  });
  return { run, asked, lookedUp, done, initialFocusRef };
}

test("the control a move came from takes focus in the bar of the new composer", () => {
  const worktree = { name: "the worktree button" };
  const project = { name: "the project button" };

  // A move from the worktree's menu goes back to the worktree's button.
  const fromWorktree = runFocusEffect({ initialFocus: "worktree", shown: { worktree, project } });
  fromWorktree.run();
  assert.deepEqual(fromWorktree.asked, [[{ name: "the page's document" }, worktree]]);
  assert.deepEqual(fromWorktree.lookedUp, ["worktree"], "the worktree's button is the one asked for");
  assert.equal(fromWorktree.done.length, 1, "the composer is told the focus landed");

  // A move from the project's menu never looks for a worktree button.
  const fromProject = runFocusEffect({ initialFocus: "project", shown: { worktree, project } });
  fromProject.run();
  assert.deepEqual(fromProject.lookedUp, ["project"]);
  assert.deepEqual(fromProject.asked.map(([, element]) => element), [project]);

  // The worktree went away with the move that chose the project's own folder:
  // the button the bar has is the one it takes.
  const noWorktree = runFocusEffect({ initialFocus: "worktree", shown: { project } });
  noWorktree.run();
  assert.deepEqual(noWorktree.lookedUp, ["worktree", "project"]);
  assert.deepEqual(noWorktree.asked.map(([, element]) => element), [project]);

  // No picker at all: nothing is asked for, and the composer is still told.
  const noButtons = runFocusEffect({ initialFocus: "worktree", shown: {} });
  noButtons.run();
  assert.deepEqual(noButtons.asked.map(([, element]) => element), [null]);

  // A composer that did not come from a move leaves the focus where it is.
  const noMove = runFocusEffect({ initialFocus: null, shown: { worktree, project } });
  noMove.run();
  assert.deepEqual(noMove.asked, []);
  assert.deepEqual(noMove.lookedUp, []);
  assert.deepEqual(noMove.done, []);

  // Once: React's double-invoked mount effect finds the ref already cleared,
  // so the same move does not report a second focus landing.
  const twice = runFocusEffect({ initialFocus: "worktree", shown: { worktree, project } });
  twice.run();
  assert.equal(twice.initialFocusRef.current, null);
  twice.run();
  assert.equal(twice.done.length, 1);
  assert.equal(twice.lookedUp.length, 1);
});

test("the header: the brand and its versions line, then the bar right above the composer, only while the page is empty", () => {
  // Source text, on purpose: it is ChatWindow's own rendering, and no unit test can render
  // it — the component mounts useAgentSession (a fetch and an EventSource graph) and imports
  // next/image, which nothing here resolves (`next` is not installed; only `vinext` is).
  // Exporting the hero, or a browser check, is what would be needed.
  const start = chatWindowSource.indexOf("{isEmptyNew && (\n          <div className=\"new-session-hero\"");
  assert.ok(start > 0);
  const hero = chatWindowSource.slice(start, chatWindowSource.indexOf("{chatInputElement}", start));
  // The composer's side padding and width; the logo, then "Pi Web" over its
  // versions line; then the bar, the header's last child, so the composer
  // follows it. Nothing on the right: no versions block, no float.
  const shape = hero.match(/^\{isEmptyNew && \(\s*<div className="new-session-hero" style=\{\{ paddingLeft: 16, paddingRight: isMobile \? 16 : 52 \}\}>\s*<div className="new-session-hero-inner" style=\{\{ maxWidth: "var\(--chat-content-max-width, 820px\)" \}\}>\s*<div className="new-session-brand">\s*<Image src="\/icons\/apple-touch-icon\.png" width=\{40\} height=\{40\} alt="" priority className="new-session-logo" \/>\s*<div className="new-session-brand-text">\s*<span className="new-session-brand-name">Pi Web<\/span>\s*<span className="new-session-meta">([\s\S]*?)<\/span>\s*<\/div>\s*<\/div>\s*\{newSessionContextBar\}\s*<\/div>\s*<\/div>\s*\)\}\s*$/);
  assert.ok(shape, hero);
  // The versions line: the version in use, the update link when there is
  // one (→ v<latest> ↗), then pi's.
  assert.match(shape[1], /^\s*<span>web v\{process\.env\.NEXT_PUBLIC_APP_VERSION \?\? "0\.0\.0"\}<\/span>\s*<NewSessionUpdateLink label=\{\(version\) => t\("appUpdate\.releaseNotes", \{ version \}\)\} \/>\s*<span aria-hidden="true">·<\/span>\s*<span className="new-session-meta-pi">pi v\{process\.env\.NEXT_PUBLIC_PI_VERSION \?\? "0\.0\.0"\}<\/span>\s*$/);
  // Nothing renders the bar elsewhere: one use of the prop in the whole file.
  assert.equal((chatWindowSource.match(/newSessionContextBar\}/g) ?? []).length, 1);
});

test("the update link: once per page, in the versions line, styled by classes", () => {
  // Source text, on purpose: the link and the page's one check are module private (ChatWindow
  // exports nothing of them), and the check runs in an effect, which a static render never
  // runs. Rendering ChatWindow — or a browser — is what would be needed to watch them.
  assert.match(chatWindowSource, /let appUpdateCheck: Promise<AppUpdateResponse \| null> \| null = null;\s*let appUpdateFound: AppUpdateResponse \| null = null;/);
  assert.match(chatWindowSource, /appUpdateCheck \?\?= fetch\("\/api\/app-update"\)/);
  // A failure is forgotten: a later header asks again.
  assert.match(chatWindowSource, /\.catch\(\(\) => \{[^}]*appUpdateCheck = null;\s*return null;/);
  // A later header has the link in its first paint.
  assert.match(chatWindowSource, /useState<AppUpdateResponse \| null>\(\(\) => appUpdateFound\);/);
  assert.match(chatWindowSource, /if \(appUpdateFound\) return;\s*let cancelled = false;/);
  // Bounded by the next function, not by a name: this branch keeps
  // getUserInputText() and the turn's own components between the link and
  // hasFinalAssistantAnswer(), so a slice to that name reads the styles of
  // functions the assertion says nothing about.
  const linkStart = chatWindowSource.indexOf("function NewSessionUpdateLink(");
  const link = chatWindowSource.slice(linkStart, chatWindowSource.indexOf("\nfunction ", linkStart + 1));
  assert.match(link, /if \(!update\) return null;/);
  assert.match(link, /<>\s*<span className="new-session-meta-arrow" aria-hidden="true">→<\/span>\s*<a\s+className="new-session-update"\s+href=\{update\.releaseUrl\}\s+target="_blank"\s+rel="noopener noreferrer"\s+title=\{accessibleLabel\}\s+aria-label=\{accessibleLabel\}\s*>\s*v\{update\.latestVersion\}\s*<svg width="10" height="10"[^>]*aria-hidden="true">/);
  assert.match(link, /const accessibleLabel = label\(update\.latestVersion\);/);
  assert.doesNotMatch(link, /style=|onMouseEnter|onMouseLeave/, "its look is the CSS's");
});

test("client code stays parseable by Safari 16.2 and its CSS flat", () => {
  const header = css.slice(css.indexOf(".new-session-hero-inner {"), css.indexOf("/* The project and worktree picker (ProjectWorktreePicker)"));
  const rules = css.slice(css.indexOf(".new-session-hero-inner {"), css.indexOf(".file-viewer-icon-button {"));
  assert.ok(header.length > 0 && rules.length > header.length);
  assert.doesNotMatch(rules.replace(/@media[^{]*\{/g, ""), /\{[^}]*\{|&/, "no nested rules");
  // The link's box: padding offset by equal negative margins, so hover and
  // focus never move the line.
  const update = header.match(/\.new-session-update \{[^}]*\smargin: -(\d+)px -(\d+)px;\s*padding: (\d+)px (\d+)px;/);
  assert.ok(update);
  assert.deepEqual([update[1], update[2]], [update[3], update[4]]);
  // The bar is pulled left by the project button's own padding, so its
  // folder icon stands on the logo's and the composer card's edge.
  const row = header.match(/\.new-session-context \{[^}]*\smargin: 0 0 \d+px -(\d+)px;/);
  assert.ok(row);
  const button = rules.match(/\.project-picker\.is-inline \.project-picker-button \{[^}]*\spadding: 0 (\d+)px;/);
  assert.ok(button);
  assert.equal(row[1], button[1]);
  // The inline boxes never take a share of the row (60% of a lone project
  // button, in a repo subdirectory, once left it 0px wide).
  assert.doesNotMatch(rules.slice(0, rules.indexOf(".project-picker.is-stacked {")), /max-width: [1-9]\d?%/);
});
