# Pi Web - Development Notes

## Quick Start

```bash
bun install   # bun.lock is gitignored and resolves fresh; never `npm install` here
bun run dev   # port 30141
```

Tests: `bun run test` (= `bun test --isolate`) · Typecheck: `bun check` · Lint: `bun run lint`

Verifying a change while working on it runs on **Bun only**: `bun run test`, or just the files you touched (a single file needs no flag). Bun green is what a push waits for. Node's runner is `npm run test:node`, and it belongs to GitHub CI, which installs from the lockfile with `npm ci` and runs it on Node 22.19.0 — follow that run after the push instead of running node here. Outside CI, node and npm are in no gate: error triage, effect checks, reproductions, ad-hoc scripts and the dev server run under `bun`, and only Bun's result counts locally. The one local `npm run test:node` that earns its keep is the comparison after a rebase onto upstream; compare failures there, never totals.

A whole-suite run in a working checkout is never green by itself, and the reasons are the checkout, not the commit — read [docs/agents/tests.md](docs/agents/tests.md#reading-a-failure). Judge a local run by the files you touched: a failure that belongs to none of the files you are committing goes to GitHub CI to be judged there, and chasing it in this checkout is not the work.

A documentation-only change still runs a test: `bun test lib/markdown-emphasis.test.mjs lib/readme-sync.test.mjs` checks every Markdown file here against CommonMark/GFM's delimiter-flanking rules, which is where `**…全绿。**下面` fails to become bold on GitHub (the closing run sits after punctuation and before a letter, so it cannot close), and holds `docs/README.zh-CN.md` level with `README.md` — the same sections, the same claims in the same order, and every relative link reaching the heading it names. Rendered Markdown is the product of these files, so they are not exempt from a gate.

Bun is the target runtime: `bun check` for types, and `bun run test` — the `test` script — for the suite. **Both runners are supported and both stay green; locally only Bun is run** — the Bun run is the gate a push waits for, and Node's answer arrives from CI's `npm run test:node` (a real Node.js 22.19.0+ on `PATH` is what upstream's runner needs, and it is CI's machine that carries one). The two count differently, so compare failures, never totals. `bun install` writes only `bun.lock`, which is gitignored and never committed; the tracked `package-lock.json` is what CI installs from with `npm ci`, which refuses a `package.json` the lock does not match — so after a dependency change run `bun x npm install --package-lock-only` and commit the result. Read [docs/agents/tests.md](docs/agents/tests.md) before touching a test or after rebasing onto upstream.

**A test asserts what the product has, not what it lacks.** Remove a feature and its tests go in the same commit: no test is kept to stop the removal being reverted, and `assert.doesNotMatch(source, /the identifier we deleted/)` cannot break, so it reports nothing except history. What a live feature does when refused, guarded, switched off, or faced with a folder that is gone is what the product has, and stays asserted. Rule and boundary: [docs/agents/tests.md#writing-one](docs/agents/tests.md#writing-one).

### Dev server troubleshooting

- First run `lsof -nP -iTCP:30141 -sTCP:LISTEN` and reuse a healthy Pi Web process. A second `vinext dev` on another port is no workaround: both contend for `.vinext/dev/lock.json`.
- A browser-only `Module ... factory is not available` overlay usually means that tab has a stale Vite HMR graph, not a broken server or source. Use the browser's explicit reload, then compare the server log and a direct HTTP/API request.
- Restart only when the failure reproduces from a fresh page and the server-side checks fail too: stop that exact dev process gracefully, move `.vinext` into a `mktemp -d` backup, restart with `bun run dev`.
- There is no webpack fallback to reach for: Vite 8's Rolldown pipeline is the only build, and `vinext dev` has no bundler switch.
- A browser-only `SyntaxError: Importing binding name 'parse' is not found`, with React recovering by client-rendering the page, is a CommonJS dependency served to the browser as its raw file. `components/MessageView.tsx` imports pi-ai's `utils/json-parse`, which imports `partial-json`; the dep enters the client graph behind `ChatWindow`'s lazy import, past Vite's initial scan, so nothing pre-bundles it. Name the package in `optimizeDeps.include` in `vite.config.ts` — the component and the import are fine. A `node_modules/.vite` left by an earlier run shows the same line: clear it and hard-reload the tab before believing a code change fixed anything.
- A write (`POST`, `PUT`, `DELETE`) that reaches a route as a `GET` is Bun's bug, not the app's: `new Request(requestLike, init)` drops `method` when `init` has no `method` ([oven-sh/bun#42759](https://github.com/oven-sh/bun/issues/42759)), which is how vinext's Node adapter rebuilt the request under Bun. Bun 1.4.4 answers the write as a write here (`POST /api/cwd/validate` 400, `GET` 405); on a Bun that still shows the bug install a build carrying the fix with `bunx bun-pr 46528`. Production (`vinext start`) is unaffected.

### Production crash troubleshooting

- Preserve journals and markers from `<agentDir>/pi-web/diagnostics` before retention or restarts remove evidence (default `~/.pi/agent/pi-web/diagnostics`; `PI_CODING_AGENT_DIR` overrides `<agentDir>`). Read `supervisor-*.jsonl` for the parent observer, `run-*.jsonl` and rotated `.jsonl.N` segments for runtime records, and `.run.json` markers for observed run state.
- Correlate supervisor `childPid` with runtime startup `pid`/`ppid`: on Windows the child may be a shim, not the runtime. Inspect resource samples, fatal and shutdown records together with raw exit `code` and `signal`; numeric code 9 is not SIGKILL evidence. A run marker is observer evidence, not proof of the cause or a successful shutdown. See [persistent runtime diagnostics](docs/agents/sessions.md#persistent-runtime-diagnostics) and the [supervisor note](docs/agents/client-platform.md#the-launchers-own-modules-bincjs) for interpretation and limits.
- A running old `dist` lacks the new runtime instrumentation until rebuild/restart. Do not stop an active service or overwrite live `dist` just to investigate; preserve existing evidence first and defer deployment to a planned rebuild/restart.

### Upgrading pi

pi's packages up to 1.2.0 depend on each other with `^` ranges (1.3.0 pins them exactly), and the published pi-web's dependencies resolve afresh on install (no lockfile ships). Install every `@earendil-works/*` package the tree holds, the SDK's own dependencies included (`pi-codemode`, `pi-mcp`, `pi-telemetry`, …), with `bun add --exact`, so npm reuses those exact versions for the SDK's ranges. `lib/pi-packages.test.mjs` fails on any pi package that is not pinned that way; pi-web 0.12.0 pinned four, and installs after pi 1.2.0 paired pi-coding-agent 1.1.0 with pi-codemode 1.2.0.

---

## Making a change

- **A changed default gets no comment.** When a diff only moves a default — a value a settings layer, a project file or a caller can still set — the diff says what changed and the tests pin it. Do not write a comment above the literal explaining the new default, why it is the default, or what upstream does instead: that belongs in the `docs/agents` note that owns the behaviour and in the README's *Differences from upstream* entry, not in the code. The same goes for a test assertion whose expectation the assertion already names. A comment is for a constraint a reader cannot see in the diff, never for the change itself. A doc comment above a function or a variable is capped at 5 content lines and at 100 characters a content line, counted the way a reader counts them (`lib/doc-comment-limit.test.mjs`, whose scanner sits in `lib/__fixtures__/doc-comment-limit.mjs` because it reads TypeScript from devDependencies); a comment that needs more belongs in the note that owns the behaviour.

---

## Architecture

- **Browsing** (read-only, no AgentSession): `GET /api/sessions` lists `~/.pi/agent/sessions/`; `GET /api/sessions/[id]` reads the `.jsonl` through SDK `SessionManager` helpers and `lib/session-reader.ts`, or an open wrapper's in-memory `SessionManager`. `GET /api/agent/running` snapshots the running ids.
- **Sending**: `POST /api/agent/[id]` → `startRpcSession()` (`lib/rpc-manager.ts`) creates the AgentSession in-process (`createAgentSessionFromServices()`); `session.send(cmd)` → `session.prompt()`.
- **Events**: `GET /api/agent/[id]/events` streams SSE `data: {...}` from `session.onEvent()`, fed by `session.subscribe()`.
- **Every difference from upstream is written down.** This branch is a delta on upstream `main`, so a change is not finished when it works: it is finished when a reader can tell what upstream does instead. Anything the user can see belongs in the README's *Differences from upstream* section, ending with what upstream does (dry fact, PR or commit link); anything the model or a developer can see belongs in the `docs/agents` note that owns that behaviour. A README entry is written to [docs/agents/readme-entries.md](docs/agents/readme-entries.md): what the reader gets, one dry sentence on upstream, the note link — the feature, not the work behind it. A rebase onto upstream re-lands our deleted files and reopens our closed questions, so check the delta list after one — and the note list above is where each area's detail lives, not a second index to keep in step.
- **Product scope**: a light web wrapper around pi, not an IDE or a platform of its own. Before adding a feature, check the out-of-scope list in [CONTRIBUTING.md](CONTRIBUTING.md). (This file is upstream's own contributing guide, kept as reference only -- see its top-of-file note.)
- **`demo/` is frozen**: the GitHub Pages demo keeps its own copies of the UI files, taken in November 2026, and is no longer synced with the app. A change to `components/`, `hooks/` or `lib/` never needs a matching change in `demo/`; leave it alone unless a task is about the demo itself.
- **Extension compatibility (principle)**: extensions written for the pi CLI must behave the same here. Fix display problems in the web client; never add pi-web-only options or fields to the extension API (`ctx.ui.*` options, `extension_ui_request`). pi's TUI (`node_modules/@earendil-works/pi-tui`) is the reference for what an extension asking for something means. The one exception is a web card's two `pi-web/v1/*` messages on pi's event bus, which the CLI ignores ([ADR 0008](docs/adr/0008-web-plugins.md)); a field the server sets on an event for its own page, which no extension sets or reads (`webCard`), is display, not extension API.
- **Extending pi-web (principle)**: the standard way is a **pi package**, not a change to this tree. A tool, a command, a skill, injected system-prompt text or a provider goes in a package — pi already has the mechanism and pi-web needs no code for it (installed from `pi install git:…` or Settings › Plugins › Add, switched from the panel). The `extensionFactories` inline list in `lib/rpc-manager.ts` is pi-web's own plumbing, not a feature slot: what goes there exists only in this repo, cannot be installed from a URL, and cannot be switched off without editing source. What is pi-web's alone stays here — how a session is displayed, the routes and panels serving it, and the extension API's compatibility (the principle above). Recipe and this repo's traps: [docs/agents/packages.md](docs/agents/packages.md).

## UI Copy

Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

## Bug Fixes

Fix a bug at its cause, reasoning from first principles and established best practice. Do not patch over the symptom.

---

## Where the code lives

[docs/inventory.md](docs/inventory.md) lists the tree: every route with its methods and parameters, and a line
for each module in `lib/`, `components/`, `hooks/` and `bin/`. Read it when a change needs to know where
something goes. `lib/doc-inventory.test.mjs` holds it to the tree — a line naming no file fails, every route
file on disk has its line, and a route's methods are read back from what its file exports — so a rename that
forgets the listing is a failing test rather than a stale map. Anything the listing does not name is found by
name: `ls lib components hooks` and a grep for the symbol.

---

## Topic Notes

Design decisions and traps live in `docs/agents/`, one note per area. Read every note whose files a change touches before making it. Add new notes to the area's file, not here.

- [sessions.md](docs/agents/sessions.md): AgentSession lifecycle, `!` commands, fork and branching, session file reads and rewrites, SSE reconnect and running state, history caches, the Debug panel. Files: `lib/rpc-manager.ts`, `lib/agent-session-wrapper.ts`, `lib/extension-ui-host.ts`, `lib/rpc-session-lifecycle.ts`, `lib/startup-issues.ts`, `lib/session-reader.ts`, `lib/session-fork*.ts`, `lib/session-file-write.ts`, `lib/session-delete.ts`, `lib/normalize.ts`, `lib/types.ts`, `lib/image-content.ts`, `lib/idle-message-read.ts`, `lib/session-view-cache.ts`, `lib/session-view-prefetch.ts`, `lib/highlight-queue.ts`, `hooks/useAgentSession.ts`, `hooks/useExtensionUi.ts`, `hooks/useSessionEventStream.ts`, `app/api/agent/**`, `app/api/sessions/**`, `components/BranchNavigator.tsx`, `lib/debug-*.ts`, `lib/chat-toolbar-feed.ts`, `lib/agent-events.ts`, `app/debug-panel.css`, `app/session-info.css`, `lib/stream-client.ts`, `lib/page-stream-registry.ts`, `lib/page-debug.ts`, `lib/file-watch-registry.ts`, `components/ActivityDiagnostics.tsx`, `components/debug-panel-state.ts`.
- [chat-transcript.md](docs/agents/chat-transcript.md): the chat transcript's rendering (messages, tool cards and their SSE events, Markdown, code, math, diagrams, notices, streaming, turn grouping, row performance) and the composer's focus and auto-grow. Files: `components/MessageView.tsx`, `lib/message-display.ts`, `lib/message-keys.ts`, `lib/patch.ts`, `components/FileViewer.tsx` (diffs), `lib/file-viewer-source.ts`, `components/MarkdownBody.tsx`, `lib/markdown.ts`, `lib/markdown-blocks.ts`, `lib/streaming-message.ts`, `hooks/useStreamingSelector.ts`, `hooks/useSkipOffscreenRows.ts`, `hooks/useOffscreenCollapse.ts`, `lib/scroll-parent.ts`, `lib/turn-duration.ts`, `lib/tool-clock.ts`, `lib/tool-fields.ts`, `components/MermaidBlock.tsx`, `components/SvgBlock.tsx`, `lib/prism-languages.ts`, `lib/prism-language-table.ts`, `hooks/usePrismLanguages.ts`, `components/CodemodeToolView.tsx`, `components/ExpandableBlock.tsx`, `components/ExtensionStatusBar.tsx`, `components/ExtensionWidgets.tsx`, `components/CustomUiKeyInput.tsx`, `lib/extension-ui-theme.ts`, `components/AnsiText.tsx`, `lib/transcript-notices*.ts`, `lib/notice-queue.ts`, `hooks/useNoticeQueue.ts`, `components/TranscriptNotices.tsx`, `app/api/notices/**`, `lib/draft-store.ts`, `components/ChatWindow.tsx`, `lib/chat-lazy-load.ts`, `lib/chat-drop.ts`, `hooks/useTranscriptScroll.ts`, `components/ChatInput.tsx`, `lib/composer-*.ts`, `hooks/useTokenMenu.ts`.
- [session-sidebar.md](docs/agents/session-sidebar.md): the session sidebar (project groups, pins, archive, rows, toolbar and layouts), session search, the new-session bar, `#` session mentions, a session or folder that is gone. Files: `lib/session-tree.ts`, `lib/session-ui-state*.ts`, `lib/unread-markers.ts`, `lib/user-attention.ts`, `lib/sidebar-prefs.ts`, `lib/sidebar-actions.ts`, `lib/forget-requested-cwd.ts`, `lib/panel-tab-order.ts`, `lib/sidebar-menus.ts`, `lib/sidebar-open.ts`, `lib/session-links.ts`, `lib/session-search*.ts`, `lib/session-reference*.ts`, `lib/session-markdown.ts`, `lib/session-fuzzy.ts`, `lib/session-drag.ts`, `components/SessionReferenceBlock.tsx`, `components/open-session-context.ts`, `lib/favicon-badge.ts`, `lib/new-session-context.ts`, `lib/initial-navigation.ts`, `lib/tab-session.ts`, `hooks/useSessionUiState.ts`, `hooks/useSessionCatalog.ts`, `hooks/useWorktreeListing.ts`, `hooks/useCustomProjectPath.ts`, `hooks/useSidebarMotion.ts`, `hooks/useGroupDrag.ts`, `hooks/useFilesPlacement.ts`, `hooks/useResizablePanel.ts`, `components/SessionSidebar.tsx`, `components/PiWebTitle.tsx`, `components/SessionTree.tsx`, `components/SidebarMenu.tsx`, `components/SidebarToast.tsx`, `components/SidebarIcons.tsx`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/WorktreeCreateForm.tsx`, `handleNewSession`, `handleSelectSession` and the bar's handlers in `components/AppShell.tsx`.
- [tools.md](docs/agents/tools.md): tool presets and Chat only, exact system prompts, tool exposure, the codemode / tool-search / mcp built-ins, the read-only MCP policy, the Code mode and PowerShell switches. Files: `lib/tool-presets.ts`, `lib/tool-preset-preference.ts`, `lib/chat-only.ts`, `lib/exact-system-prompt.ts`, `lib/builtin-extensions.ts`, `lib/mcp-read-only-policy.ts`, `lib/codemode-settings.ts`, `lib/powershell-settings.ts`, `lib/global-settings-file.ts`, `app/api/agent/new/route.ts`, `app/api/tools/settings/route.ts`, tool selection in `lib/rpc-manager.ts`, `app/system-panels.css`.
- [mcp-runtime.md](docs/agents/mcp-runtime.md): the per-session MCP host and `/mcp` in the composer. Files: `lib/mcp-host.ts`, `lib/mcp-transport.ts`, `lib/mcp-status.ts`, `lib/mcp-command.ts`, `lib/mcp-config-key.ts`, MCP wiring in `lib/rpc-manager.ts` and `lib/builtin-extensions.ts`, `/mcp` handling in `hooks/useAgentSession.ts`.
- [mcp-settings.md](docs/agents/mcp-settings.md): Settings › MCP: reads that run nothing, masking, row states and notices, the Code mode choice, trust, every `mcp.json` write and undo. Files: `app/api/mcp/route.ts`, `app/api/project-trust/route.ts`, `lib/mcp-config-read.ts`, `lib/mcp-config-file.ts`, `lib/mcp-override.ts`, `lib/mcp-undo.ts`, `lib/mcp-secrets.ts`, `lib/mcp-server-display.ts`, `lib/mcp-json-error.ts`, `lib/project-trust.ts`, `lib/regular-file.ts`, `lib/stacked-dialog.ts`, `lib/settings-navigation.ts`, `components/McpConfig.tsx`, `components/mcp-config-helpers.ts`, `components/ProjectTrustDialog.tsx`, `components/SettingsPanel.tsx`.
- [mcp-test-sign-in.md](docs/agents/mcp-test-sign-in.md): Settings › MCP Test and OAuth sign-in / sign-out. Files: `app/api/mcp/test/**`, `app/api/mcp/sign-in/**`, `lib/mcp-test.ts`, `lib/mcp-entry-request.ts`, `lib/mcp-status.ts`, `lib/mcp-sign-in.ts`, `lib/mcp-sign-out.ts`, `components/McpSignIn.tsx`, `components/mcp-sign-in-helpers.ts`, `components/OAuthPastePanel.tsx`.
- [mcp-add.md](docs/agents/mcp-add.md): Settings › MCP add pane and the paste importer. Files: `lib/mcp-add.ts`, `lib/mcp-import*.ts`, `lib/shell-words.ts`, fresh-folder trust in `lib/project-trust.ts`, `components/McpAddServer.tsx`, `components/mcp-add-helpers.ts`, the `add` action of `app/api/mcp/route.ts`.
- [models.md](docs/agents/models.md): default model and reasoning level, provider catalogs and credentials, `enabledModels`, the models.json editor. Files: `hooks/useSessionModels.ts`, `app/api/models/**`, `app/api/models-config/**`, `app/api/auth/**`, `lib/model-runtime.ts`, `lib/default-preferences.ts`, `lib/model-scope.ts`, `lib/enabled-models*.ts`, `lib/model-context.ts`, `lib/model-image-limits.ts`, `lib/model-provider-check.ts`, `lib/model-catalog-refresh.ts`, `lib/deferred-provider-models.ts`, `lib/provider-listing*.ts`, `components/ModelsConfig.tsx`, `components/EnabledModelsSection.tsx`, `components/ModelContextWindow.tsx`, `components/ModelSelector.tsx`, `components/SelectorRow.tsx`.
- [files-and-access.md](docs/agents/files-and-access.md): the `/api/files` allow-list (the security boundary), worktrees and project grouping, the file tree, new folder / rename / move / delete, in-place text editing (ADR 0009), uploads and chat drops, file previews, web password throttling. Files: `app/api/files/**`, `app/api/cwd/**`, `app/api/worktrees/**`, `app/api/file-index/**`, `app/api/web-auth/**`, `proxy.ts`, `lib/path-security.ts`, `lib/file-access.ts`, `lib/linked-directory.ts`, `lib/session-file-references*.ts`, `lib/file-tree-visibility.ts`, `lib/file-tree-expansion.ts`, `lib/file-upload-client.ts`, `lib/file-manage.ts`, `lib/file-manage-client.ts`, `lib/text-edit*.ts`, `lib/text-editor.ts`, `lib/file-drafts.ts`, `components/FileTextEditor.tsx`, `lib/file-version.ts`, `lib/file-languages.ts`, `lib/file-viewer-source.ts`, `lib/chat-drop.ts`, `lib/html-sandbox-polyfill.ts`, `lib/worktree.ts`, `hooks/useWorktreeListing.ts`, `hooks/useCustomProjectPath.ts`, `lib/paths.ts`, `lib/auth-throttle.ts`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/FileExplorer.tsx`, `hooks/useFileWatch.ts`, `lib/delimited-table.ts`, `components/DelimitedTable.tsx`, the table branch of `components/FileViewer.tsx`, `hooks/useDragDrop.ts`, `components/DirectoryPicker.tsx`.
- [settings-ui.md](docs/agents/settings-ui.md): General settings, the Plugins and Skills routes, sidebar group switches, the shared `SettingsUi` blocks. Files: `app/api/plugins/**`, `app/api/skills/**`, `app/api/queue-modes/**`, `lib/skills-service.ts`, `components/SettingsUi.tsx`, `components/settings-ui-helpers.ts`, `components/SkillsConfig.tsx`, `components/PluginsConfig.tsx`, `hooks/useFilesPlacement.ts`, `lib/settings-draft.ts`; also before adding a settings section or add pane.
- [side-sessions.md](docs/agents/side-sessions.md): side chats (ADR 0007): the fork copy, the tool allow-list, the hidden boundary message, the shared tab, usage. Files: `lib/side-session.ts`, `lib/session-fork.ts`, `lib/session-family.ts`, `lib/session-delete.ts`, `lib/session-reader.ts`, side handling in `lib/rpc-manager.ts`, `app/api/sessions/[id]/fork/route.ts`, `app/api/sessions/stats/route.ts`, `components/SessionChatPanel.tsx`, `components/TabBar.tsx`, `components/AgentSessionPanel.tsx`, `components/ChatInput.tsx`, `components/QuoteSelectionPopover.tsx`, `hooks/useAgentSession.ts`, `lib/side-chat-client.ts`, side handling in `components/AppShell.tsx`.
- [subagents.md](docs/agents/subagents.md): the built-in subagent setting, profiles, run status, completion notifications, the subagent tab, the Agents strip. Files: `lib/subagent*.ts`, `app/api/subagents/**`, `components/AgentsConfig.tsx`, `components/agents-config-helpers.ts`, `components/SessionChatPanel.tsx`, `components/AgentMiniStrip.tsx`, `lib/agent-strip-lock.ts`, `components/LockToggle.tsx`.
- [web-plugins.md](docs/agents/web-plugins.md): web cards for extension tools and commands (ADR 0008): registration and claims on the session's event bus, the card's root and module, the sandboxed frame, the fallback, a command card's placement and its right-panel tab. Files: `lib/web-plugins.ts`, `lib/web-card-shell.ts`, `app/api/web-plugins/**`, `components/WebCardFrame.tsx`, `components/PluginToolCard.tsx`, `components/PluginUiCard.tsx`, `components/LongLivedUiTab.tsx`, `lib/long-lived-ui-feed.ts`, `components/web-card-context.ts`, `hooks/useWebCards.ts`, `examples/pi-ask-user/**`, `examples/pi-tic-tac-toe/**`, the web card parts of `lib/rpc-manager.ts` and `lib/extension-ui-host.ts`, `hooks/useAgentSession.ts`, `hooks/useExtensionUi.ts`, `components/ChatWindow.tsx` (the floating panel, the tab feed) and `components/AppShell.tsx` (the `extension:` tabs), and `ToolCallBlock` in `components/MessageView.tsx`.
- [client-platform.md](docs/agents/client-platform.md): global shortcuts, hover and opening motion, the mobile keyboard and viewport, the terminal (shell, keys, theme, font size), the completion sound, the launcher. Files: `hooks/useKeyboardShortcuts.ts`, `hooks/useViewportHeight.ts`, `lib/composer-paste.ts`, `hooks/useAudio.ts`, `lib/done-chime.ts`, the Motion block of `app/globals.css`, `applyDomTheme()` in `hooks/useTheme.ts`, `terminalShell()` in `lib/terminal-manager.ts`, `components/TerminalExtraKeys.tsx`, `lib/terminal-extra-keys.ts`, `lib/terminal-theme.ts`, `hooks/useTerminalTheme.ts`, `terminalFontSize()` in `hooks/useChatAppearance.ts`, the keyboard-open CSS, `bin/browser-opener.cjs`, the browser opening in `bin/pi-web.cjs`, `bin/process-lifecycle.cjs`, `lib/server-process.ts`.

---

## Old Safari (iOS 16.2)

- `/` renders entirely on the client, so one script chunk the browser cannot parse is a blank page. Vite 8's baseline is newer than Safari 16.2, so `vite.config.ts` sets `build.target: "safari16.2"`, which lowers class `static {}` blocks and the rest of the client graph for it. A dependency's pre-bundled code skips that lowering unless `transpilePackages` in `next-config.ts` names it: mermaid and `@mermaid-js/parser` are listed for their lazy diagram chunks. The `browserslist` entries in `package.json` stay as they are; `build.target` is what Vite compiles for.
- Never write a RegExp lookbehind (`(?<=`, `(?<!`) in client code: Vite's transform does not downlevel it and Safari parses it only from 16.4. `lib/markdown.ts` emulates its leading lookbehinds with `replaceNotPrecededBy()`. A dependency's lookbehind gets the same treatment one step away from the browser: `lib/gfm-autolink-lookbehind-loader.cjs` rewrites every pattern of `mdast-util-gfm-autolink-literal` (remark-gfm's autolink literals — URLs, `mailto:`, xmpp addresses, bare emails, all four of them since 2.1.x) that opens with one. Each pattern is rebuilt from its own source, which carries no lookbehind — one built with `new RegExp("(?<=…)")` would fail where the literal failed to parse, only later — and the lookbehind's decision moves into the pair's find function, reading the text before the match and returning false, which makes find-and-replace retry one character later: what a failing lookbehind does to the engine. The plugin in `vite.config.ts` applies that rewrite to the dependency's source (`optimizeDeps.exclude` keeps it out of the pre-bundle) and fails the build when a pattern changes upstream or arrives with a lookbehind nobody has written a guard for.

## Pi Session File Format

Location: `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"/abs/path/to/parent.jsonl"}
{"type":"model_change","id":"<8hex>","parentId":null,"provider":"zenmux","modelId":"claude-sonnet-4-6","timestamp":"..."}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"user","content":"..."}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"assistant","content":[...],...}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"toolResult","toolCallId":"...","content":[...]}}
{"type":"compaction","id":"<8hex>","parentId":"<8hex>","summary":"...","firstKeptEntryId":"<8hex>","tokensBefore":N}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

`SessionContext.entryIds[]` parallels `messages[]`: each displayed message's `.jsonl` entry id, used for fork and navigate_tree.

## CSS Variables (`app/globals.css`)

```
--bg --bg-panel --bg-hover --bg-selected --border
--text --text-muted --text-dim
--accent --user-bg --tool-bg
--font-mono
```

Status text, icon strokes and borders use `--danger` / `--warning` / `--success` (Tailwind: `text-danger`, …), never a literal red, amber or green: each theme's value is readable on its background, and on a diff line's tint over it. A background under white text keeps its own color, since a light token there would not read. `app/status-color-contrast.test.mjs` checks both: the contrast per theme, and that no component sets a status color literally.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
