# CI and browser regression tests

Adapted from @Nuctori's CI/E2E proposal in #617 and #599. The performance
scanner, reverse reader, sidebar changes, and timing benchmarks are not included.

```sh
npm ci
npm run test:e2e:install   # downloads the WebKit build only; never Chromium
npm run test:e2e
```

These tests drive Apple WebKit (`playwright`'s `webkit` build) through `launchBrowser`
in `e2e/browser.mjs`; Chromium is not used and must not be reintroduced.

Three entry points share that browser, and only one of them is a gate:

- `npm run test:e2e` (`e2e/run.mjs`) is what CI runs, once per pull request and push
  to `main`/`dev`.
- `npm run test:e2e:themes` (`e2e/themes.mjs`) and `npm run test:terminal`
  (`e2e/terminal.mjs`) are manual: they drive a dev server the developer already has
  running (themes) or start their own (terminal), and neither is in CI. Themes carries
  the palette's contrast floors, which no unit test can take over; terminal's
  monospace-font assertion stays red on WebKit on purpose (see `docs/agents/tests.md`).
- `e2e/pdf-page-fragment.mjs` is history: nothing runs it, and its `#page=` path was
  measured against a Chromium PDF viewer this suite does not use.

On Linux the browser needs system libraries too, so run
`sudo npx playwright install --with-deps webkit` once. Windows (win64), WSL and the
Ubuntu x64/arm64 builds all exist; nothing here is macOS-only.

The script starts and stops its own Vite dev server (through the vinext CLI) on
an available loopback port. Run it in a checkout without an active dev server;
vinext shares `.vinext/dev/lock.json` within a checkout. All fixtures are created
before startup in a temporary `PI_CODING_AGENT_DIR` and removed on completion.
No model credentials or existing Pi sessions are needed. Git is required for
the linked-worktree fixture.

CI runs lint, type checking, and unit tests in one job. A separate job builds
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

Coverage:

- A 5,000-message session opens with exactly the last 50 entries and no
  browser errors. The transfer itself is bounded by a route test
  (`app/api/sessions/[id]/detail-route.test.mjs`).
- Folding rows of that transcript away for layout leaves the reader on the same
  screen. A placeholder sized to the row's box rather than to the room it took in the
  flow moves the rows below it, which reads as the transcript jumping up and down
  while the reader scrolls. The check parks in the middle of the session, rolls the
  fold boundary over the rows around it and comes back: the same rows must be in
  front of the reader, in the same order (`e2e/offscreen-rows.mjs`,
  `hooks/useSkipOffscreenRows.ts`).
- Desktop and mobile scrolling load two consecutive older pages. Each response
  has the expected IDs, no gaps or duplicates, and the messages appear once in
  the chat. A small session checks pagination through the root.
- Branch context follows the selected leaf and excludes the other branch. The
  leaf and root pages are a route test (`context-route.test.mjs`).
- Markdown, code blocks, and real tool-call/tool-result blocks render.
- A merged tool run reads as a level: its "bash ×N" header counts the calls, and opening it sets
  those calls inside the header while the rows after the run come back on the header's own edge.
  Measured on the compacted session's 48-call run; rows outside the viewport hold no content, so the
  header is brought to the top first (`e2e/tool-run.mjs`).
- Chat width and font size persist, existing drafts resize, and short settings
  panels keep every language option reachable on desktop and mobile.
- Interface/chat and monospace font lists and weights apply live, survive
  refresh, sync between tabs and reset independently without changing width or
  font size. Headings and Markdown emphasis retain their weights.
- On a desktop the sidebar shows the files below the sessions; Settings ›
  General › File browser brings back the Sessions | Files tabs and returns,
  without remounting the file tree (its file search keeps its query).
- Unknown sessions and paths outside the fixture project are rejected.
- Settings › General's theme swatches (`themes.mjs`, a desktop and two phone
  widths, each in its own context): every theme applies its palette, class and
  `color-scheme`, is stored, and its name fits its swatch. The desktop run also
  checks each palette's text contrast (WCAG AA), a reload keeping the choice,
  System following the browser's scheme, and the arrow keys.
- Sidebar sessions open in browser tabs (`session-navigation.mjs`, desktop
  WebKit, one context so tabs share storage): a plain click and Enter
  select in place without a page load; Ctrl+click and the row
  menu's Open in new tab (right-click, ⋯, T; just before Delete) open the clicked row's session in
  a new tab while the original keeps its own; both tabs keep their session
  through reloads; pinned and archived rows link the same way; nothing
  creates, copies or prompts a session; a missing session's link selects none
  in a fresh profile; a keyboard Fork puts focus on the copy row's link.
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
- A local extension checks dialog keyboard navigation, Esc cancellation,
  collapse/expand draft preservation, countdown display, server-side expiry,
  and that `setEditorText` replaces the composer's draft while `pasteToEditor`
  inserts at the caret.
- A session whose folder is gone shows the "Project folder not found" banner
  with Fork into another folder…; the directory picker's choice forks it there
  (pi 1.5.2's Fork), the copy opens with the refused prompt still in its
  composer, and the source stays (`missing-cwd-fork.mjs`, 1280 and 390px). A
  chat in a removed worktree, whose models load from its repository, shows the
  banner too, before any prompt.
- A new session never starts in a folder the sidebar knows is gone
  (`missing-cwd-new-session.mjs`, 1280 and 390px): from a removed
  `<repo>-worktrees/` worktree's session, New starts in the repository at
  once; from a removed plain project folder's session, New (its tooltip says
  the folder is gone), the project's "+" and Ctrl+Alt+N open "Select
  directory". Cancel keeps the session selected and gives focus back; the
  chosen folder gets the fresh composer. Another project's "+" and New in a
  folder that exists start at once. No session is created.
- The production assistant header keeps its height and numeric columns when streaming metrics appear, update and disappear. Static component renders cover digit boundaries with proportional and monospace fonts, without a live model. Run this check alone with `node e2e/streaming-metrics.mjs` (1280, 390 and 320px).

Model prompts, live model streaming, and agent execution are outside this suite.
Failures save a screenshot, Playwright trace, and server log under
`test-results/e2e/`; CI uploads that directory. Open a trace with
`npx playwright show-trace test-results/e2e/trace.zip`.
