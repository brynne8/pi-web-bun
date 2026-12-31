# CI and browser regression tests

Adapted from @Nuctori's CI/E2E proposal in #617 and #599. The performance
scanner, reverse reader, sidebar changes, and timing benchmarks are not included.

```sh
npm ci
npm run test:e2e:install   # downloads the WebKit build only; never Chromium
npm run test:e2e
```

Locally with Bun, use `bun e2e/run.mjs` (dev) or, in an isolated checkout
with its own dependencies, `bun node_modules/.bin/vite build` followed by
`E2E_SERVER_MODE=start bun e2e/run.mjs`. Keep WebKit runs serial. Run the default once: CI runs the same core against
the production bundle. The local target is under 60 seconds including startup
and shutdown, not a deadline that makes a slower machine fail.

## Daily core

- Desktop: open the transcript, expand and collapse a command, change a font
  size and refresh, return to an older reading position, edit/save/reopen a file,
  submit a local extension command, accept a selection and dismiss a confirmation,
  stop a streaming local command, switch sessions and start a chat in another project.
- Phone: open a file from the drawer, return to chat and type into the composer.
- No paid model or external account is involved. The local producer is stopped
  as soon as its output is visible. Its lifetime cap is not a test delay.

## Focused checks

Set `E2E_SUITE` when changing one of these features:

| Suite | Additional coverage |
| --- | --- |
| `transcript` | Pagination, minimap, folding, tables, branches, tools and turn changes |
| `interactions` | HTML previews, file menus, extension UI, composer focus and toolbar |
| `settings` | Themes on messages, fonts, sidebar placement and model management |
| `sessions` | Cross-tab navigation, menus, pins and archive |
| `projects` | Temporary project filtering, worktrees, directories, missing folders and recovery |

Combine suites with commas or request `all` explicitly. `E2E_VIEWPORT=desktop`
or `mobile` restricts the regular page checks; standalone navigation suites
manage their own contexts and need the default viewport selection.


These tests drive Apple WebKit (`playwright`'s `webkit` build) through `launchBrowser`
in `e2e/browser.mjs`; Chromium is not used and must not be reintroduced.

Three entry points share that browser, and only one of them is a gate:

- `npm run test:e2e` (`e2e/run.mjs`) is what CI runs, once per pull request and push
  to `main`/`dev`.
- `npm run test:e2e:themes` (`e2e/themes.mjs`) and `npm run test:terminal`
  (`e2e/terminal.mjs`) are manual: they drive a dev server the developer already has
  running (themes) or start their own (terminal), and neither is in CI. Themes carries
  the palette's contrast floors. Use `E2E_BASE_URL` to target an isolated server
  with an empty agent directory. Terminal checks live font changes, reattachment
  and workspace isolation with real shells. Its touch test supplies clipboard text
  without reading or overwriting the host clipboard.
- `e2e/pdf-page-fragment.mjs` is history: nothing runs it, and its `#page=` path was
  measured against a Chromium PDF viewer this suite does not use.

On Linux the browser needs system libraries too, so run
`sudo npx playwright install --with-deps webkit` once. Windows (win64), WSL and the
Ubuntu x64/arm64 builds all exist; nothing here is macOS-only.

The script starts and stops its own Vite dev server (through the vinext CLI) on
an available loopback port. Run it in a checkout without an active dev server;
vinext shares `.vinext/dev/lock.json` within a checkout. All fixtures are created
before startup in a temporary `PI_CODING_AGENT_DIR` and removed on completion.
No model credentials or existing Pi sessions are needed: the agent dir's `models.json` gives one model that is never called, so fresh composers show as they do for a user with a model rather than the provider list. Git is required for
the linked-worktree fixture.

CI runs lint and type checking together and unit tests in two shards. A separate job builds
the application in a clean checkout and runs the same browser tests with
`E2E_SERVER_MODE=start` against `vinext start`. Do not build in a checkout used
for development.

`test-results/e2e/` is emptied before the first navigation, so the
`e2e-failure` artifact CI uploads on a failure carries this run's evidence and
not a previous job's leftovers in a reused runner workspace.

No check waits for `networkidle`. With a session selected the page keeps that
session's event stream open and polls `/api/agent/running` every 2.5 s, so the
network going quiet says more about the runner's load than about the interface:
a reload waits for the document and then for the element the check reads. A
`BrowserContext.waitForEvent("page")` carries its own timeout for the same
reason — `page.setDefaultTimeout` does not reach a context wait.

## Coverage across the core and focused suites

- A 5,000-message session opens with exactly the last 50 entries, bounded detail/context responses, and no browser errors.
- A PDF link with `#page=` opens the viewer at that page, a plain link to the
  same file clears it, and the first jumps again (`pdf-page-fragment.mjs`, run
  after `run.mjs` with a server of its own: it needs the full Chromium, since
  the headless shell has no PDF viewer).
- A 5,000-message session opens with exactly the last 50 entries, bounded
  detail/context responses, and no browser errors.
- Folding rows of that transcript away for layout leaves the reader on the same
  screen. A placeholder sized to the row's box rather than to the room it took in the
  flow moves the rows below it, which reads as the transcript jumping up and down
  while the reader scrolls. The check parks in the middle of the session, rolls the
  fold boundary over the rows around it and comes back: the same rows must be in
  front of the reader, in the same order (`e2e/offscreen-rows.mjs`,
  `hooks/useSkipOffscreenRows.ts`).
- Desktop and mobile scrolling load two consecutive older pages. Each response
  has the expected IDs, no gaps or duplicates, and the messages appear once in
  the chat. A smaller session checks the reading position on return after pagination.
- The header's More menu keeps the usage and Activity buttons in place on desktop
  and mobile. In interactions, `toolbar.mjs` opens a 2007 × 1147 window, drags the
  right rail from 640 to 720 and 1047 CSS pixels and widens the window again.
  Text ranges and hit testing check the numbers themselves, not just horizontal
  overflow. The same session checks keyboard focus, nested Escape, outside clicks,
  switching panels and the close button after scrolling long prompts and tool definitions.
- Branch context follows the selected leaf and excludes the other branch. The
  leaf and root pages are a route test (`context-route.test.mjs`).
- Markdown, code blocks, and real tool-call/tool-result blocks render.
- A merged tool run reads as a level: its "bash ×N" header counts the calls, and opening it sets
  those calls inside the header while the following answer keeps its original left edge.
  Measured on the compacted session's 48-call run; rows outside the viewport hold no content, so the
  header is brought to the top first (`e2e/tool-run.mjs`).
- Chat width and font size persist, existing drafts resize, and short settings
  panels keep every language option reachable on desktop and mobile.
- Interface/chat and monospace font lists and weights apply live, survive
  refresh, sync between tabs and reset independently without changing width or
  font size. Headings and Markdown emphasis retain their weights.
- On a desktop Files opens a drawer over the sessions; Settings ›
  General › File browser brings back the Sessions | Files tabs and returns,
  without remounting the file tree (its file search keeps its query).
- Opening a missing session does not select another chat. Path rejection belongs
  to the files route tests, not this browser check.
- Settings › General's theme swatches (`themes.mjs`, a desktop and two phone
  widths, each in its own context): every theme applies its palette, class and
  `color-scheme` on desktop. Each distinct palette is checked once for contrast
  (4.5 for text and links, 3.0 for muted metadata). All widths check swatch fit,
  a representative selection after reload, System following the browser's scheme,
  arrow keys and language switching.
- Sidebar sessions open in browser tabs (`session-navigation.mjs`, desktop
  WebKit, one context so tabs share storage): a plain click and Enter
  select in place without a page load; Ctrl+click and the row
  menu's Open in new tab (right-click, ⋯, T; just before Delete) open the clicked row's session in
  a new tab while the original keeps its own; both tabs keep their session
  through reloads; pinned and archived rows link the same way; nothing
  creates, copies or prompts a session; a missing session's link selects none
  in a fresh profile; a keyboard Fork puts focus on the copy row's button.
- Project groups offer Open in new tab (`project-navigation.mjs`, desktop and
  mobile WebKit): the current linked worktree, another project's root,
  and a pinned project without sessions open as fresh composers. Reload keeps
  that destination, not a remembered session. The original tab keeps its
  session, directory, draft, files and group expansion; + still opens in the
  same tab, and no session is created, copied, prompted or stopped. An
  unavailable directory shows the validation error instead of another session.
- The model picker, with a synthetic catalog: on a phone, a simulated keyboard
  (visual viewport shrink, pan, a late height with no event) keeps the same
  filter focused and the list in the visible viewport, sideways pan included.
  Native phone keyboards and iOS auto-zoom still need real-device verification.
- Settings › Models drags a custom provider's models within it (never into
  another provider) and moves them with Alt+↑/↓, keeps the moved row focused,
  keeps the selected model open and its row mounted while it is edited, sorts
  shown names once with A–Z, appends later additions, and saves only the changed array order
  while preserving rename tracking (`model-order.mjs`, desktop and phone widths,
  mocked config routes).
- `/compact` leaves the composer focused and accepts the next draft while its
  POST is pending, on desktop and phone widths. The compaction response is mocked;
  no model is called (`composer-focus.mjs`).
- Text typed at full speed reaches the composer with no character lost
  (`composer-focus.mjs`).
- A local extension uses a separate session per viewport so a previous agent or
  result cannot satisfy the next assertion. Only the model picker catalog is synthetic: the
  composer submits the commands to the real extension even on a host with no models configured.
  It checks dialog keyboard navigation, Esc cancellation,
  collapse/expand draft preservation, countdown display, server-side expiry,
  and that `setEditorText` replaces the composer's draft while `pasteToEditor`
  inserts at the caret.
- A next message suggested by a local extension's editor (`editor-suggestion.mjs`,
  1280 and 390px) shows in the empty composer, whole when it wraps; typing hides
  it; Tab (on a phone, the button) fills it in without sending; Esc dismisses
  it; it survives a reload. No model is called.
- A session whose folder is gone shows the "Project folder not found" banner
  with Copy to another project…; the directory picker's choice copies it there
  (pi 1.5.2's Fork), the copy opens with the refused prompt still in its
  composer, and the source stays (`missing-cwd-fork.mjs`, 1280 and 390px). A
  chat in a removed worktree, whose models load from its repository, shows the
  banner too, before any prompt.
- A session's row menu copies it to a project of the sidebar's list, or to a
  folder from the directory picker (its own is refused there); the source stays
  open, and the toast opens the copy (`copy-to-project.mjs`, 1280 and 390px).
- A renamed project's session links its old path to the new folder from that
  banner (Link to new location…): the session keeps its id, draft and file, and
  the project's other session is back too (`missing-cwd-link.mjs`, 1280 and
  390px).
- A new session never starts in a folder the sidebar knows is gone
  (`missing-cwd-new-session.mjs`, 1280 and 390px): from a removed
  `<repo>-worktrees/` worktree, Continue offers its repository. From a removed
  plain project, New and Ctrl+Alt+N open the project chooser, while the group's
  + asks for a directory. Keyboard navigation covers search, Browse, creating
  a folder and backing out one level at a time. Cancel preserves the selection
  and draft; choosing a folder opens a fresh composer without creating a session.
- The production assistant header keeps its height and numeric columns when streaming metrics appear, update and disappear. Static component renders cover digit boundaries with proportional and monospace fonts, without a live model. Run this check alone with `node e2e/streaming-metrics.mjs` (1280, 390 and 320px).

Live model prompts and model streaming are outside this suite.
Failures save a screenshot, Playwright trace, and server log under
`test-results/e2e/`; CI uploads that directory. Open a trace with
`npx playwright show-trace test-results/e2e/trace.zip`.
