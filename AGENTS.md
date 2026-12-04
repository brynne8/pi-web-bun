# Pi Web - Development Notes

## Quick Start

```bash
bun install   # bun.lock is gitignored and resolves fresh; never `npm install` here
bun run dev   # port 30141
```

Tests: `bun test` · Typecheck: `bun check` · Lint: `bun run lint`

Verifying a change while working on it runs on **Bun only**: `bun test`, or just the files you touched. Bun green is what a push waits for. Node's runner belongs to GitHub CI, which installs from the lockfile with `npm ci` and runs `npm test` on Node 22.19.0 — follow that run after the push instead of running node here. Outside CI, node and npm are in no gate: error triage, effect checks, reproductions, ad-hoc scripts and the dev server run under `bun`, and only Bun's result counts locally. The one local `npm test` that earns its keep is the comparison after a rebase onto upstream, whose runner is Node's; compare failures there, never totals.

A whole-suite run in a working checkout is never green by itself, and the reasons are the checkout, not the commit — read [docs/agents/tests.md](docs/agents/tests.md#reading-a-failure). Judge a local run by the files you touched: a failure that belongs to none of the files you are committing goes to GitHub CI to be judged there, and chasing it in this checkout is not the work.

A documentation-only change still runs a test: `bun test lib/markdown-emphasis.test.mjs lib/readme-sync.test.mjs` checks every Markdown file here against CommonMark/GFM's delimiter-flanking rules, which is where `**…全绿。**下面` fails to become bold on GitHub (the closing run sits after punctuation and before a letter, so it cannot close), and holds `docs/README.zh-CN.md` level with `README.md` — the same sections, the same claims in the same order, and every relative link reaching the heading it names. Rendered Markdown is the product of these files, so they are not exempt from a gate.

Bun is the target runtime: `bun check` for types, and `bun test` because the `test` script in `package.json` calls Node's runner. **Both runners are supported and both stay green; locally only Bun is run** — `bun test` is the gate a push waits for, and Node's answer arrives from CI's `npm test` (a real Node.js 22.19.0+ on `PATH` is what upstream's runner needs, and it is CI's machine that carries one). The two count differently, so compare failures, never totals. `bun install` writes only `bun.lock`, which is gitignored and never committed; the tracked `package-lock.json` is what CI installs from with `npm ci`, which refuses a `package.json` the lock does not match — so after a dependency change run `bun x npm install --package-lock-only` and commit the result. Read [docs/agents/tests.md](docs/agents/tests.md) before touching a test or after rebasing onto upstream.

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

## API Routes

Each route's methods and parameters; code elsewhere is found by name (`ls lib components hooks`) and through the topic notes' file lists.

```
app/api/
  sessions/route.ts                GET list all sessions
  sessions/[id]/route.ts           GET/PATCH/DELETE a session
  sessions/[id]/context/route.ts   GET ?leafId=&tail=&before= a page of a leaf's context (tail defaults to 50; before pages upward; leafId defaults to pi's leaf, named in the reply)
  sessions/[id]/export/route.ts    GET exported HTML
  sessions/[id]/entries/[entryId]/…  GET thinking/route.ts ?blockIndex= one stored thinking block's text | tool-result-image/route.ts one stored tool-result image; each reads its entry through lib/session-entry-read.ts (live wrapper first, file when it lacks it)
  sessions/[id]/fork/route.ts      POST copy the session's current branch into a new session, { side: true } a side chat, or { cwd } a session whose folder is gone into that folder (never starts an AgentSession)
  sessions/delete/route.ts         POST { ids } delete sessions and their subagents (a project's Delete all sessions); running ones kept
  sessions/stats/route.ts          POST { ids } each session's tokens, cost, tool calls, active time (the agent switcher's rows)
  sessions/[id]/state/route.ts     GET live wrapper state while running
  sessions/ui-state/route.ts       GET/POST sidebar pins, archive, project order and names, read times (set, restore, pin-project, add-projects, move-project, rename-project, read)
  sessions/[id]/auto-name/route.ts POST generate a session title
  sessions/search/route.ts         GET session search
  agent/new/route.ts               POST { cwd, type: prompt|ensure_session (start only), message?, toolNames?, provider?, modelId?, thinkingLevel? }
  agent/[id]/route.ts              GET state (?systemPrompt=0: without the prompt) | POST any command
  agent/[id]/events/route.ts       GET SSE stream
  agent/[id]/lease/route.ts        POST reset the selected session's idle timer (with or without its stream; never starts one); reply: running, awaitingInput, subagentsActive
  agent/running/route.ts           GET running + awaiting-input session ids, sidebar pins/archive revision, the server's clock
  agent/debug/route.ts             GET ?session= the Debug panel's read-only snapshot: wrappers, streams, subagents, MCP, terminals, file watches
  bg-tasks/route.ts                GET live background bash tasks + recently finished ones (the rail's activity view)
  bg-tasks/[id]/route.ts           POST { action: "kill" } stop a task and note in its session that the user stopped it
  bg-tasks/[id]/output/route.ts    GET ?offset=&tail= the task's log bytes as base64, for the log tab
  auth/api-key/[provider]/route.ts POST/DELETE stored provider API key
  auth/login/[provider]/route.ts   GET OAuth/device-code SSE | POST manual code
  auth/logout/[provider]/route.ts  POST OAuth logout
  auth/providers/route.ts          GET OAuth and API-key provider lists
  cwd/validate/route.ts            POST validate/select a cwd
  cwd/browse/route.ts              GET browse any readable directory for the cwd picker | POST create child directory
  default-cwd/route.ts             POST create ~/pi-cwd/YYYYMMDD (local date)
  home/route.ts                    GET user home directory
  open-in-explorer/route.ts        GET availability | POST { cwd } open a folder, or { reveal } show an entry in its folder, in the OS file manager (loopback only)
  files/[...path]/route.ts         GET ?type=list|read|download|meta|preview|watch | POST ?type=upload|upload-check|allow-link|mkdir|move|delete  file-index/route.ts              GET file list for @-mentions
  git/status/route.ts              GET changed files for a cwd
  git/diff/route.ts                GET diff of one changed file
  git/revert/route.ts              POST { cwd, path } revert one changed file, or every changed file under a folder (index + working tree)
  worktrees/route.ts               GET/POST/DELETE git worktrees
  terminal/route.ts                POST create a terminal session
  terminal/[id]/route.ts           GET { id, cwd } (404 once closed; stream at [id]/events) | POST input/resize | DELETE kill
  mcp/route.ts                     GET [?cwd=] Settings › MCP overview, files only | POST add/enable/disable/remove/undo/set-enabled/set-exposure/set-in-project/sign-out
  mcp/test/route.ts                POST { scope, name, cwd? } test one server once (entry read from its file)
  mcp/sign-in/route.ts             POST { scope, name, cwd? } start or join an OAuth sign-in
  mcp/sign-in/[flowId]/route.ts    GET flow state (polled) | POST { redirectUrl } | DELETE cancel
  project-trust/route.ts           GET trust status + project .pi/mcp.json servers (files only) | POST trust, rebuild the cwd's wrappers
  tool_schema/[name]/route.ts      GET one live session's definition of a tool: description and JSON schema
  tools/settings/route.ts          GET/PUT defaultTools switches: PowerShell (Windows), Code mode automatic/always; codemode.mode, codemode.inlineBudget; bgTasksEnabled
  notices/route.ts                 GET/PUT { key, shown } pi's global notices.* (Settings › General)
  http-proxy/route.ts              GET global httpProxy state and sources | PUT { enabled, httpProxy? } save and apply
  queue-modes/route.ts             GET/PUT pi's global steeringMode and followUpMode (Settings › General), applied to open sessions
  models/route.ts                  GET ?cwd= { models, modelList, defaultModel, … }
  models/enabled/route.ts          GET/PUT enabledModels switches
  models/default/route.ts          PUT default model / reasoning level for new sessions
  models/refresh/route.ts          POST fetch provider catalogs from pi.dev on demand
  models-config/route.ts           GET/PUT ~/.pi/agent/models.json
  models-config/catalog/route.ts   GET models.dev pricing presets
  models-config/discover/route.ts  POST fetch a configured provider's upstream model list
  models-config/test/route.ts      POST test a configured model/provider
  plugins/route.ts                 GET/POST package plugin management
  plugins/check/route.ts           POST check plugin package updates
  web-plugins/route.ts             GET ?session=&cwd= the session's web card tools | &tool= one card's module | ?session=&request= an open command card's module (ADR 0008)
  skills/route.ts                  GET/PATCH loaded skills, disable-model-invocation
  skills/content/route.ts          GET one loaded skill's bounded Markdown source, or ?document= a Markdown file in its folder
  skills/install/route.ts          POST install skills via npx skills add
  skills/search/route.ts           POST skills.sh search
  subagents/settings/route.ts      GET/PUT built-in subagent switch and maxConcurrent
  web-auth/route.ts                GET status | POST login | DELETE logout (browser password)
  provider-usage/query/route.ts    POST provider usage quotas
  push/config/route.ts             GET VAPID public key
  push/subscribe/route.ts          POST register a push subscription
  app-update/route.ts              GET current vs latest published pi-web version

bin/                        the `pi-web` launcher and its CLI — CommonJS, and the only shipped directory outside app/ and public/
  pi-web.cjs                version check, server start, browser open, then the subcommands
  pi-web-options.cjs        the options each subcommand and the server start accept, and the strict parse that refuses an unknown one
  pi-web-commands.cjs       version | status | stop | open | update, and which run record each one selects
  pi-web-update.cjs         the npm invocation, the install kind, and the update run
  node-version.cjs          MIN_NODE_VERSION and the message that refuses an older runtime
  run-records.cjs           one <agentDir>/pi-web-run/<launcher pid>.json per running server, written once its URL answers
  process-lifecycle.cjs     signals and teardown wired onto the server child
  browser-opener.cjs        open the browser once GET / has answered, following redirects
  network-addresses.cjs     which addresses a bound host is actually reachable at (a wildcard listens on all of them)
  pi-web-node-args.cjs      --no-wasm-lazy-compilation for the server child on riscv64
  vinext-cli.cjs            locate vinext's ESM-only CLI without relying on .bin symlinks, which npx may not have written
  vinext-secrets.cjs        remove vinext's prerender secret file before the production server starts, so no secret ships
  prepare-terminal.cjs      restore the executable bit node-pty 1.1.0 drops on its macOS spawn-helper binaries

lib/
  agent-client.ts           typed fetch helper for /api/agent commands
  missing-cwd.ts            client-safe `reason: "cwd-missing"` refusal of a folder that no longer exists: error class, body fields, parsing
  debug-types.ts            client-safe shapes of the Debug panel: GET /api/agent/debug and the page's own snapshot
  debug-snapshot.ts         buildDebugSnapshot(): the debug route's synchronous field reads, each source guarded
  stream-client.ts          an event stream's reported address and "Chrome · macOS" label, for the Debug panel's connected pages and SSE titles only
  page-stream-registry.ts   open terminal and file-watch streams with their page (`?holder=`) and client, for the Debug panel's connected pages
  page-debug.ts             client: the page's id (`?holder=` of its streams), EventSources, visibility history, protocol and running-poll record (Debug panel)
  file-watch-registry.ts    open ?type=watch streams, counted on globalThis for the Debug panel
  browser-flag.ts           client-safe: one per-browser boolean in localStorage, shared by the minimap's preview lock and the Agents strip's
  agent-strip-lock.ts       client-safe: keeps the Agents strip on the main agent too, per browser
  append-system-prompt.ts  the APPEND_SYSTEM.md a session's loader discovers (project when trusted, else global), so a subagent appends the file its parent session reads
  startup-issues.ts         client-safe: what pi's TUI prints as a session starts (extension load errors and conflicts, warnings, session_start errors), as notices; the page shows each id once
  rpc-manager.ts            AgentSessionWrapper, registry, startRpcSession
  web-plugins.ts            per-session web card registrations, tool roots and type stripping
  web-card-shell.ts         the sandboxed card frame's shell and bridge messages
  retry-http2-stream-drops.ts temporary wrap over AgentSession._isRetryableError, so a relay's dropped HTTP/2 stream retries (the private name is pinned by its test)
  pending-notifications.ts   index of background results that settled before the conversation had room for them, read (and waited on) by the await_results tool
  pending-notifications-extension.ts  registers that tool on its own, so switching subagents off cannot hide background commands' results; also steers the turn-boundary reminder while results wait
  background-notifications.ts  client-safe: the rail's notification rows — a batch's reports read off the messages, the ids the model took with `get_result` (a row's read state), a result fetched instead of delivered, the server's pushed pending ones merged in, three at a glance
  settled-report.ts         client-safe: one settled report's shape, the batch message's two names and `parseReportOutcome()`, shared by the sink and the rail
  get-result-tool.ts        the get_result tool's name and the two hint spellings the report, the stop note and the pending index print — never the start text — so they cannot drift
  get-result-extension.ts   the one tool that fetches a finished result: a command's log page or a subagent's report, offered per switch, a fetch counting as reading
  bg-runs.ts                the `list_bg_runs` table: its name, one row per background run, the answer it prints
  bg-runs-extension.ts      the one tool that lists a session's background work: its commands and its delegated runs at once
  bg-task-handle.ts         client-safe: a command's `bash-<8hex>` handle, the log's own random tail, in place of a path the model would read
  bg-task-log.ts            a command's log file: per-session directory, handle lookup, line-numbered slices for get_result, line count for the index
  settled-report-note.ts     a batch of settled background reports: one message in the parent's queue, appended in place while it waits, frozen once pi appends it, and taken back when a report is collected; a busy parent is retried on a backoff, a batch pi lost or left undrained by an idle parent is sent again, and an undeliverable batch is dead-lettered
  side-chat-client.ts       client: ask the fork route for a side chat, refusals as translated notices
  session-search-hit.ts     client-safe: what a search hit in a side chat opens (its parent, with the side chat's tab) and the label its row carries
  session-reader.ts         SessionManager wrappers, path cache, buildSessionContext adapter
  session-fork.ts           forkSessionBranch(): the sidebar's Fork, a leaf-branch copy on a fresh SessionManager named after its source, typed refusals; createSideSession(): the same copy as a side chat
  side-session.ts           a side chat's metadata entry, allowed tools, hidden boundary message, own entries for usage
  session-fork-name.ts      client-safe Fork naming: source title + " · " + 4 hex; splitting the suffix off for the row and toast
  session-name-source.ts    who set a session's name (a pi-web:session-name entry), so auto-naming keeps a name a person typed
  session-delete.ts         deleteSessions(): session files with their subagents, re-parenting what stays, wrapper shutdown, pins/archive cleanup
  session-tree.ts           sidebar row model: pinned section, project groups and their order, archived predicate, virtual rows, drop targets
  session-ui-state.ts       pi-web-session-state.json (pins, archive, project order and names, read times): lock, atomic write, revision, corrupt backup
  session-ui-state-shared.ts client-safe types and rules of that state: request parsing, apply, undo snapshot
  session-ids-request.ts    readSessionIdsRequest(): the ids of a POST { ids } acting on sessions (delete, stats), refusals included
  unread-markers.ts         client-safe: this browser's unread markers dated on the server's clock, cleared by shared reads (readAt), the server-clock estimate
  user-attention.ts         client: whether someone is at the page (visible, focused, an input within 2 min; no pointer moves), and when that starts again
  sidebar-prefs.ts          per-browser sidebar tab, group expand choices, archive folds, pinned-section collapse, files-section fold, changed files as list or tree, folders found outside git
  sidebar-actions.ts        session row menu entries, a project group's name entries and rename request, fork refusal messages, delete-all requests
  session-links.ts          same-instance links: a session's (?session=<id>), a fresh composer's (?cwd=<dir>); the plain-click rule the sidebar keeps in the page
  new-session-context.ts    client-safe: what the project/worktree pickers show (project, worktrees, project list), lag-safe contextForCwd, the directory a group's + and Open in new tab use
  bash-highlight.ts         tokenizeBash(): shell scanner behind the tool card's command
  project-command-env.ts    the registered bash tool: project env, the timeout sanitizer, background wiring
  project-environment.ts    the host environment without this server's own variables, for any child run in a project folder
  bash-command-cd.ts        stripWorkingDirectoryCd(): a leading `cd <cwd> &&` off a shell command
  bash-command-normalize.ts takes that `cd` off at message_end, so file, run, model history and card agree
  bash-bg-tasks.ts          opt-in background bash: the 120 s handoff, log sweep and deletion, the notifier, live tasks per session
  bg-task-registry.ts       globalThis registry of live background tasks: list, promote, output clock, stop, session teardown
  bg-task-status.ts         a task's row state (running/stopping/stopped/succeeded/failed/signal) from its outcome
  bg-task-filter.ts         the activity view's tasks: the current session's own, and none without one
  bg-task-types.ts          client-safe background-task row and output response shapes
  bg-tasks-settings.ts      the bgTasksEnabled switch in global settings.json (only /api/tools/settings writes it)
  normalize.ts              normalizeToolCalls(): file-format vs our toolCall field names
  omit-empty-tools.ts       a request that declares no tools omits the tools field: a chat-completions upstream refuses an empty array
  ansi-text.ts              a powershell result's output as styled runs: SGR codes become styles, every other escape is dropped
  message-keys.ts           client-safe React keys of chat messages: a run's messages keep theirs when the file is read again
  done-chime.ts             client-safe: one completion, one chime across a browser's pages (localStorage claims, a page's own event a few seconds back)
  idle-message-read.ts      reads for messages an extension sends while idle: one at a time after the reads under way; a tail read's entries after the window
  types.ts                  shared TypeScript types
  pi-types.ts               local structural types for pi SDK objects
  pi-sdk-internals.ts       loader for SDK modules the package does not export (MCP connection, config, OAuth)
  tool-presets.ts           PRESET_NONE/READ_ONLY/DEFAULT/FULL + getPresetFromTools()
  tool-preset-preference.ts browser-persisted default preset for fresh sessions
  tool-fields.ts            a tool call's arguments as flat rows: all of them or no table
  turn-segments.ts          a turn as segments: the words stay on screen, each run of thinking and tool calls folds
  turn-views.ts             the cached block-range copies a turn's segments render from
  turn-written-files.ts     the files a turn changed, read off its successful write/edit calls, with the diff each call reported
  turn-changes.ts           one file's changes in one turn as a right-panel tab: its id, its diffs, a write's whole file
  builtin-extensions.ts     codemode / tool-search / mcp built-ins, sandbox self-test, -builtin: switches
  codemode-settings.ts      Code mode automatic/always (+codemode in global defaultTools), codemode.mode and inlineBudget; project overrides
  codemode-view.ts          display helpers for codemode cards
  bg-task-notification.ts   client-safe build/parse of a background task's completion report, which names a handle and never the log's path
  subagent-notification.ts  client-safe constant and screen-side strip of a background subagent's report guard
  global-settings-file.ts   locked read-modify-write of global settings.json (SettingsManager's lock)
  regular-file.ts           readRegularFileText(): non-blocking read of a regular file only, optional size cap
  content-disposition.ts    one Content-Disposition header for a file sent inline or as a download (files, export)
  report-guards.ts          a background report's model-only guard taken back off, and which custom types are one (chat card, minimap)
  default-preferences.ts    write defaultModel/defaultThinkingLevel; detect project shadowing
  deferred-provider-models.ts models of providers an extension registers only at session_start, re-added to listings
  enabled-models.ts         pure minimal-edit engine for the enabledModels pattern list
  enabled-models-runtime.ts SDK adapter for enabledModels: pattern resolution, provider kinds, settings IO
  model-context.ts          client-safe: managed models' contextWindow overrides in the models.json draft, the Save check
  model-image-limits.ts     client-safe: a custom model's inputLimits.images.resize.maxBytes in the draft, the Save check
  model-provider-check.ts   client-safe: Save refuses a models.json provider entry pi rejects on its own (Add provider's empty stub, oauth without a Base URL)
  subagent-settings.ts      read/write ~/.pi/agent/agents/settings.json
  file-access.ts            allowed file roots for /api/files and worktrees
  file-upload-client.ts     browser upload to /api/files ?type=upload, shared by the explorer and chat drops
  linked-directory.ts       directory links leading outside the allowed roots + the allow-link check
  file-paths.ts             client/server path encoding helpers
  file-version.ts           a watched file's size+mtime version: viewers skip reloading an unchanged file on reconnect
  html-sandbox-polyfill.ts  in-memory localStorage/sessionStorage shim injected into the sandboxed HTML preview's srcDoc
  delimited-table.ts        client-safe CSV/TSV parsing (RFC 4180, delimiter detection, file line per record) and table layout
  read-snapshot.ts          one read tool call's slice (what the panel shows), its line span, and when a card keeps its own body
  read-snapshot-view-state.ts  a read panel's own Source/Preview and wrap choices, kept per card while the page lives
  file-tree-visibility.ts   which entries the file tree lists (git check-ignore, name-list fallback)
  file-tree-expansion.ts    the file tree's open directories per cwd: page-memory LRU of 20 folders
  display-path.ts           display-only ~ / ./ path shortening for settings panels
  default-cwd.ts            dated ~/pi-cwd/YYYYMMDD path for "Use default directory"
  home-dir.ts               homeDir(): $HOME before the user database, which is all Bun's os.homedir() reads
  worktree.ts               project/worktree resolution and git worktree operations
  git-changes.ts            the working tree's listing: the status, the line counts, and the untracked files' lines
  git-revert.ts             one changed file back to HEAD (the file row's Revert), with its refusals
  git-revert-rule.ts        client-safe: the action each changed file's Revert runs (restore, or delete a file HEAD never held), read by the menu and the server
  git-revert-request.ts     the row's revert request and how its answer becomes a toast
  git-path-access.ts        authorizes a working-tree path a git route acts on (diff, revert), absent files included
  draft-store.ts            local draft persistence
  extension-ui-queue.ts     FIFO queues for extension dialogs and custom panels, by request id; isBlockingExtensionUiRequest() (which method a run waits on)
  extension-ui-theme.ts     the pi Theme extension panels, widgets and statuses get: pi's system theme for a terminal reporting no colors (ANSI palette), plain text until it loads
  favicon-badge.ts          the tab's favicon badge: awaiting and unread counts drawn over the stock icon
  session-stats-format.ts   client-safe compact counts, costs and active durations of the stats toolbar and agent switcher
  turn-duration.ts          getTurnDurationMs() / formatTurnDuration(): a finished turn's length from its anchor to its last response's end, on pi's timestamps
  turn-usage.ts             getTurnUsage(): the turn's own requests' usage summed, the buckets kept apart as the footer prints them
  tool-clock.ts             client-safe: a tool card's time before its result message: live elapsed from the start event (a replay's elapsedMs), then pi's durationMs
  transcript-notices.ts     client-safe: showCacheMissNotices notices on chat messages, TUI number formats, a fold's cache-miss sum
  transcript-notices-server.ts the notices derived from session entries (cache-stats port), live ones for message_end, the setting
  markdown.ts               shared markdown helpers
  markdown-emphasis.ts      CommonMark/GFM flanking rules, for the test that keeps our own Markdown free of literal `**`
  markdown-blocks.ts        splitMarkdownBlocks(): where a streaming reply may be cut into blocks parsed apart
  markdown-prose-math.ts    which parsed math is prose: shell variable names, CJK-only punctuation, CJK letter count
  readme-sync.ts            what a translated README must keep level with the English one, and how a heading's anchor and a relative link resolve
  highlight-queue.ts        code fences past a task's highlight budget get their colors in idle slices
  prism-languages.ts        loadPrismLanguages(): every Prism language in a chunk of its own, loaded when a highlighter first needs it
  gfm-autolink-email-loader.cjs  bundler loader: remark-gfm's email regex without a lookbehind literal
  node-cli.ts               locate bundled npm-cli.js / npx-cli.js to spawn npm/npx without a shell (Windows)
  npx.ts                    npx runner for skill install
  terminal-bun-pty.ts       node-pty-compatible PTY over Bun.spawn({ terminal }), loaded instead of node-pty on Bun
  plugin-updates.ts         npm view update checks for /api/plugins/check
  refreshing-cache.ts       createRefreshingCache(): one shared fetch per key with its TTL, the last value when a refresh fails
  jsonc.ts                  JSON with comments and trailing commas (models.json is read through it)
  fetch-json.ts             readJsonOrThrow(): a route's error, or its JSON, for the settings panels
  shell-words.ts            split a pasted command line into words without a shell; refuses | && ; redirects $(…)
  key-serializer.ts         serializeByKey(): one globalThis promise chain per key
  stacked-dialog.ts         Escape and focus handling for Settings and dialogs stacked above it
  project-trust.ts          project trust status and decisions; fresh-folder trust-and-write
  mcp-host.ts               per-session MCP host: registers mcp.json servers before prompts, reports status
  mcp-transport.ts          MCP transport factory; stdio gets a sanitized env, never PI_WEB_PASSWORD
  mcp-command.ts            client-safe: who owns /mcp (built-in or another extension)
  mcp-read-only-policy.ts   read-only sessions block MCP tools without readOnlyHint (nested calls too)
  mcp-config-key.ts         canonicalJson() and mcpConfigKey(), the per-process HMAC statuses are keyed by
  mcp-config-values.ts      client-safe: the values pi resolves and the PI_WEB_PASSWORD rule
  mcp-config-read.ts        Settings › MCP reads of both mcp.json files; nothing resolved or run
  mcp-config-file.ts        the mcp.json writer: SDK editor's bytes, lock, atomic write, typed refusals
  mcp-override.ts           project overrides of global servers: the SDK's isOverride() and loader refusals
  mcp-json-error.ts         JSON.parse error messages that never quote the source
  mcp-undo.ts               removed mcp.json entries kept 60 s for undo; only a token reaches the browser
  mcp-status.ts             last known connection state per mcp.json entry (tests and sessions)
  mcp-test.ts               Settings › MCP Test: one bounded, masked SDK connection (sign-in reuses its steps)
  mcp-entry-request.ts      route checks before connecting one mcp.json entry (Test, sign-in); guards /api/mcp and /api/project-trust share
  mcp-sign-in.ts            Settings › MCP OAuth sign-in flows (as pi mcp login), polled by id
  mcp-sign-out.ts           OAuth store keys (name + URL); guard barring token writes by runs started before a sign-out
  mcp-secrets.ts            pure secret classification and masking for MCP config values
  mcp-add.ts                POST /api/mcp add's checks before it writes
  mcp-import.ts             pure paste importer (+ mcp-import-core/json/cli/links.ts)
  mcp-server-display.ts     client-safe display helpers for McpServerInfo (hidden-character escapes, labels)
  mcp-tool-display.ts       server/tool label of an mcp__ call from its result details, never the name

components/
  AppShell.tsx             layout, URL state, tab management
  SessionSidebar.tsx       toolbar row (Sessions | Files tabs, or the Pi Web brand with the files below them; new, search): tree, archive, menus, toast; files section (resizable, foldable; one header row with the file keys and changed-files count, the picker's row) or tab (picker boxes + file buttons), FileExplorer
  PiWebTitle.tsx           the sidebar's "Pi Web" brand (files below the sessions only): a click scrambles it into the versions
  SessionTree.tsx          virtualized rows of the session tree and the archive view
  SidebarMenu.tsx          sidebar popup menu (bottom sheet on phones), portaled to body: filter field, item secondary actions, the files tab's classic look
  ProjectWorktreePicker.tsx project and worktree boxes + menus: the files' (one row below the sessions, stacked in the tab) and the new-session bar's
  NewSessionContextBar.tsx the picker in its own row under the brand, right above the empty new-session composer; moves go through the sidebar
  WorktreeCreateForm.tsx   "New worktree…" form, a SidebarMenu body
  SidebarToast.tsx         sidebar one-line toast: archive Undo/View, failed saves
  SidebarIcons.tsx         sidebar stroke icons
  ChatWindow.tsx           chat composition + completion sound
  ChatInput.tsx            input bar + model/thinking/tools/compact controls
  MessageView.tsx          one message (user/assistant/toolCall/toolResult)
  PluginToolCard.tsx       an extension tool's sandboxed web card and its fallback
  web-card-context.ts     client-safe web card context
  BashCommand.tsx          token-coloured shell command for a tool card
  PowerShellOutput.tsx     a powershell result's output, drawn with the colours PowerShell wrote it in
  BgTaskNotificationView.tsx  a settled background task as fields plus its output tail
  ActivityNotifications.tsx  the rail's Notifications section: what finished in the background as its id and how it ended, arriving / delivered / taken, three at a glance and the rest folded, a row leaving 30 s after its result reached the model, a click scrolling to its card
  ActivityPanel.tsx      the rail's activity view: faults, agents, notifications, commands, the server's sessions, then the numbers in one fold (open by default)
  ActivityAgents.tsx     its Agents section: the chat and the subagents it delegated, with the transcript tab's icon
  BgTaskOutputView.tsx   one task's log as its own right-panel tab: header state, byte-offset tail, scroll arrow
  CodemodeToolView.tsx     codemode card: the tool calls its script made
  KeyValueTable.tsx         shared label/value rows: a background task, a tool card's arguments
  TurnFooter.tsx            a turn's own footer: its token counts, changed files, and a Copy of all its words
  TurnWrittenFiles.tsx      that changed-file list as chips: basename, dimmed directory, click to open what this turn did to it
  TurnFileChangesViewer.tsx one file's turn diff in the right panel: merged rows, a write's whole file, or the ways to look at a file with neither
  BranchNavigator.tsx      in-session branch switcher
  ChatMinimap.tsx          scroll minimap beside the message list
  MarkdownBody.tsx         markdown renderer
  SvgBlock.tsx             a ```svg fence: preview only as an <img> data URL, source toggle, zoom, download (MermaidBlock's pieces)
  ModelsConfig.tsx         Settings › Models: models.json editor
  LockToggle.tsx           the padlock toggle the minimap's preview lock and the Agents strip share: open and dim, closed and gold
  EnabledModelsSection.tsx model switches inside ModelsConfig (enabledModels)
  ModelContextWindow.tsx   a managed model row's context-window field (blank: no override)
  OAuthPastePanel.tsx      paste box for a sign-in's redirected address or code (Models, MCP)
  ProjectTrustDialog.tsx   trust confirmation listing the project's MCP servers
  AgentsConfig.tsx         built-in subagent toggle + agent profile editor
  SessionChatPanel.tsx     right-panel tab of a subagent or side chat: a ChatWindow for that session
  ActivityDiagnostics.tsx the read-out's two parts: `DiagnosticsSessions` (the server's rows) and `DiagnosticsNumbers` (the fold), plus `DiagnosticsBoundary`
  debug-readout.ts       useDebugReadout(): the read-out's clocks — 1 s client tick, the server poll at the beat the fold asks for, tooltips held still
  debug-panel-state.ts     pure helpers of the read-out: formatting, server clock, issues, session grouping, poll samples
  AgentMiniStrip.tsx       the Agents strip under the chat toolbar while the main chat shows a subagent or a side chat: chips to the main agent and each member
  PluginsConfig.tsx        Settings › Plugins: installed package plugins
  SkillsConfig.tsx         Settings › Skills: loaded, search, install
  McpConfig.tsx            Settings › MCP: servers, switches, exposure, remove/undo, Test, sign-in, Code mode, trust
  mcp-config-helpers.ts    pure helpers and requests for McpConfig
  McpSignIn.tsx            a server's Sign-in row in Settings › MCP
  mcp-sign-in-helpers.ts   pure helpers and requests for McpSignIn
  McpAddServer.tsx         Settings › MCP add pane: paste, preview, values, name, scope
  mcp-add-helpers.ts       pure helpers and the add request for McpAddServer
  FileExplorer.tsx         file tree in the sidebar
  FileIcons.tsx            file icon helpers
  FileViewer.tsx           file content in a tab; exports the shared code/line-number styles (FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE)
  DelimitedTable.tsx       a CSV/TSV file's Preview: virtualized table, gutter of file lines; a read slice too (firstLine / hasHeader)
  ReadSnapshotViewer.tsx   one read call's slice in a right-panel tab: markdown, table, or source numbered from the offset (source styles shared with FileViewer)
  TabBar.tsx               file panel tab bar (file, terminal, subagent and read snapshot tabs)
  TranscriptNotices.tsx    a message's cache and cost notice lines, the fold header's cache-miss text

hooks/
  useAgentSession.ts       messages, streaming, SSE, fork/navigate, reconciliation; built-in slash commands (/session, bare /mcp)
  useWebCards.ts            web card list, claimed requests and fallback state
  useStreamingSelector.ts  one value of the streaming store (lib/streaming-message.ts): a chunk re-renders only its subscribers
  useAudio.ts              completion sound + AudioContext unlock
  useBgTasks.ts            polls GET /api/bg-tasks for the activity view and the panel button's running badge
  useDragDrop.ts           chat drop zone: dropped files, folders marked
  useFilesPlacement.ts     per-browser choice: the desktop sidebar's file browser below the sessions or in its own tab
  useGroupDrag.ts          dragging a sidebar project group: mouse threshold, touch/pen long-press, auto-scroll, drop
  useIsMobile.ts           responsive breakpoint
  useHorizontalStrip.ts    a sideways-scrolling row with a hidden scrollbar: vertical wheel, current item kept in view (TabBar, Agents strip)
  usePageHidden.ts         HIDDEN_PAGE_GRACE_MS; true once the page has been hidden that long (file watches pause)
  useSessionUiState.ts     sidebar pins, archive, project order: optimistic writes in order, refetch on revision change
  useSidebarMotion.ts      the sidebar's fold and archive-view motion: phase, end fallback, reduced motion, what shows meanwhile
  useStoredChoice.ts       one localStorage-backed choice, shared across components and tabs (Enter to send, files placement, terminal theme)
  useKeyboardShortcuts.ts  Esc stops the running agent unless a field or nearer handler took it; Ctrl+Alt+N
  useResizablePanel.ts     drag/keyboard panel size kept per key; persistClamp: false never saves a short window's clamp
  usePrismLanguages.ts     usePrismLanguage(lang, enabled): load only the requested Prism language
  useTheme.ts              theme state
  useTerminalTheme.ts      the terminal's own dark/light choice (localStorage), apart from the app theme
```

---

## Topic Notes

Design decisions and traps live in `docs/agents/`, one note per area. Read every note whose files a change touches before making it. Add new notes to the area's file, not here.
- [sessions.md](docs/agents/sessions.md): AgentSession lifecycle and shutdown, fork vs in-session branching, the sidebar's on-disk Fork, session file rewrites, a user's session name surviving automated naming, toolCall normalization, a run's message keys across the file read, SSE reconnect and tool events, transcript system / usage / context-edit entries, running-state polling, bash card highlighting, a tool card's flat arguments as rows, a turn's text shown outside the fold, a turn's own footer and failure at its end, custom-message collapsing, streamed chunks re-rendering only the reply, streaming markdown block by block, a finished turn's duration, which parsed math is a formula and which is prose in disguise, history caches (tool-result images, subagent runs, session views) and deferred code highlighting with Prism languages loaded on demand, a read card's slice in the right panel, a patch shown in one column or two, a chip opening what this turn did to that file, the composer's run-control row, a Stop and the messages still queued, prompts parked while compaction runs, the session sidebar (toolbar row and its brand, project groups, their order and display names, pins, archive, new-session project adoption, the files below the sessions or in a tab), the project/worktree bar above a fresh composer (the header: brand, then the bar) and what it carries across the remount, exported HTML, the extension status bar and its `command:` buttons, extension UI colors (pi's palette theme, the page's ANSI palette), cache and cost notices (`showCacheMissNotices`), the extension and startup issues a session reports to every page (`lib/startup-issues.ts`), a message an extension posts while idle showing at once, hand-written anchors landing after the sanitizer's id prefix, Windows drive-letter links, user messages' raw HTML as text, an `svg` fence shown as an `<img>`, display math's Copy button, thinking rendered as Markdown at the card's own size and the size guard that bounds a thinking loop, the read-out in the activity view (the server's session rows, the page's and the server's numbers behind one fold), the chat top bar's right-hand group. Files: `lib/rpc-manager.ts`, `lib/startup-issues.ts`, `lib/session-reader.ts`, `lib/session-reference*.ts`, `lib/session-markdown.ts`, `lib/session-fuzzy.ts`, `lib/session-drag.ts`, `components/SessionReferenceBlock.tsx`, `components/ExpandableBlock.tsx`, `components/open-session-context.ts`, `lib/retry-http2-stream-drops.ts`, `lib/session-fork*.ts`, `lib/session-name-source.ts`, `lib/session-delete.ts`, `lib/normalize.ts`, `lib/message-keys.ts`, `lib/bash-highlight.ts`, `lib/ansi-text.ts`, `components/PowerShellOutput.tsx`, `lib/session-tree.ts`, `lib/session-ui-state*.ts`, `lib/unread-markers.ts`, `lib/user-attention.ts`, `lib/sidebar-prefs.ts`, `lib/sidebar-actions.ts`, `lib/session-links.ts`, `lib/new-session-context.ts`, `hooks/useAgentSession.ts`, `hooks/useSessionUiState.ts`, `hooks/useSidebarMotion.ts`, `hooks/useGroupDrag.ts`, `hooks/useFilesPlacement.ts`, `hooks/useResizablePanel.ts`, `app/api/agent/**`, `app/api/sessions/**`, `components/SessionSidebar.tsx`, `components/PiWebTitle.tsx`, `components/SessionTree.tsx`, `components/SidebarMenu.tsx`, `components/SidebarToast.tsx`, `components/SidebarIcons.tsx`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/WorktreeCreateForm.tsx`, `handleNewSession`, `handleSelectSession` and the bar's handlers in `components/AppShell.tsx`, `components/BranchNavigator.tsx`, `components/MessageView.tsx`, `lib/message-display.ts`, `lib/markdown-prose-math.ts`, `lib/markdown.ts`, `lib/markdown-blocks.ts`, `lib/streaming-message.ts`, `hooks/useStreamingSelector.ts`, `components/MermaidBlock.tsx`, `components/SvgBlock.tsx`, `lib/highlight-queue.ts`, `lib/prism-languages.ts`, `hooks/usePrismLanguages.ts`, `lib/session-view-cache.ts`, `lib/session-view-prefetch.ts`, `lib/prism-language-table.ts`, `components/CodemodeToolView.tsx`, `components/ExtensionStatusBar.tsx`, `components/ExtensionWidgets.tsx`, `lib/extension-ui-theme.ts`, `components/AnsiText.tsx`, `lib/read-snapshot.ts`, `lib/read-snapshot-view-state.ts`, `components/ReadSnapshotViewer.tsx`, `lib/tool-fields.ts`, `components/KeyValueTable.tsx`, `lib/patch.ts`, `components/FileViewer.tsx`, `lib/turn-segments.ts`, `lib/turn-views.ts`, `lib/turn-duration.ts`, `lib/turn-usage.ts`, `lib/transcript-notices*.ts`, `components/TranscriptNotices.tsx`, `app/api/cache-miss-notices/**`, `app/api/notices/**`, `lib/debug-*.ts`, `lib/session-liveness.ts`, `lib/stream-client.ts`, `lib/page-stream-registry.ts`, `lib/page-debug.ts`, `lib/file-watch-registry.ts`, `components/ActivityDiagnostics.tsx`, `components/debug-readout.ts`, `components/DebugPanel.tsx`, `components/debug-panel-state.ts`, `components/SessionChatPanel.tsx`, `lib/side-session.ts`, `lib/side-chat-client.ts`, `lib/session-search-hit.ts`, `lib/json-response.ts`, `lib/composer-builtin-command.ts`, `components/QuoteSelectionPopover.tsx`, `hooks/useSkipOffscreenRows.ts`, `components/PlantUmlBlock.tsx`, `lib/plantuml.ts`, `lib/turn-changes.ts`, `components/TurnFileChangesViewer.tsx`, `components/ChatWindow.tsx`.
- [bg-runs.md](docs/agents/bg-runs.md): the one listing of a session's background work — commands and subagent runs in one table, the state words each backend keeps, where each backend's rows come from and how long they live, the description each switch leaves it, and the old name still read from older transcripts. Files: `lib/bg-runs.ts`, `lib/bg-runs-extension.ts`, the rows' sources in `lib/bg-task-registry.ts` and `SubagentExtensionRuntime.list()` in `lib/subagent-runtime.ts`.
- [get-result.md](docs/agents/get-result.md): the one tool that fetches a finished background result — its own extension because the two switches are independent, what it offers per switch, the `bash-<8hex>` handle in place of a log path, line paging from the top, with `offset`/`limit` as `read`, and a fetch that withdraws the report so a result is paid for once. Files: `lib/get-result-extension.ts`, `lib/get-result-tool.ts`, `lib/bg-task-log.ts`, `lib/bg-task-handle.ts`, `lookupSubagentResult()` in `lib/subagent-extension.ts`, the consumed mark in `lib/bash-bg-tasks.ts`, `components/BgTaskNotificationView.tsx`. The rail's list of what finished is in [background-bash.md](docs/agents/background-bash.md#notifications).
- [tools.md](docs/agents/tools.md): tool presets and Chat only, exact system prompts, tool exposure, the codemode / tool-search / mcp built-ins, the read-only MCP policy, the Code mode and PowerShell switches. Files: `lib/tool-presets.ts`, `lib/tool-preset-preference.ts`, `lib/chat-only.ts`, `lib/exact-system-prompt.ts`, `lib/builtin-extensions.ts`, `lib/mcp-read-only-policy.ts`, `lib/codemode-settings.ts`, `lib/powershell-settings.ts`, `lib/global-settings-file.ts`, `app/api/agent/new/route.ts`, `app/api/tools/settings/route.ts`, tool selection in `lib/rpc-manager.ts`.
- [mcp-runtime.md](docs/agents/mcp-runtime.md): the per-session MCP host (when servers register and connect, reported states, trust read on every sync, idle release); `/mcp` in the composer. Files: `lib/mcp-host.ts`, `lib/mcp-transport.ts`, `lib/mcp-status.ts`, `lib/mcp-command.ts`, `lib/mcp-config-key.ts`, MCP wiring in `lib/rpc-manager.ts` and `lib/builtin-extensions.ts`, `/mcp` handling in `hooks/useAgentSession.ts`.
- [mcp-settings.md](docs/agents/mcp-settings.md): Settings › MCP reads without running anything, masking, the trust dialog's server list, row states, notices, the read-only Code mode it reports for exposure notices, trust from Settings, Escape stacking, every `mcp.json` write and undo. Files: `app/api/mcp/route.ts`, `app/api/project-trust/route.ts`, `lib/mcp-config-read.ts`, `lib/mcp-config-file.ts`, `lib/mcp-override.ts`, `lib/mcp-undo.ts`, `lib/mcp-secrets.ts`, `lib/mcp-server-display.ts`, `lib/mcp-json-error.ts`, `lib/project-trust.ts`, `lib/regular-file.ts`, `lib/stacked-dialog.ts`, `lib/settings-navigation.ts`, `components/McpConfig.tsx`, `components/mcp-config-helpers.ts`, `components/ProjectTrustDialog.tsx`, `components/SettingsPanel.tsx`.
- [mcp-test-sign-in.md](docs/agents/mcp-test-sign-in.md): Settings › MCP Test (route checks, bounded connection, `!command` queue, redaction, status store) and OAuth sign-in / sign-out. Files: `app/api/mcp/test/**`, `app/api/mcp/sign-in/**`, `lib/mcp-test.ts`, `lib/mcp-entry-request.ts`, `lib/mcp-status.ts`, `lib/mcp-sign-in.ts`, `lib/mcp-sign-out.ts`, `components/McpSignIn.tsx`, `components/mcp-sign-in-helpers.ts`, `components/OAuthPastePanel.tsx`.
- [mcp-add.md](docs/agents/mcp-add.md): Settings › MCP add (paste re-parsed on the server, host-variable confirmation, literal secrets kept global, fresh-folder trust, the add pane) and the paste importer's escaping and grammars. Files: `lib/mcp-add.ts`, `lib/mcp-import*.ts`, `lib/shell-words.ts`, fresh-folder trust in `lib/project-trust.ts`, `components/McpAddServer.tsx`, `components/mcp-add-helpers.ts`, the `add` action of `app/api/mcp/route.ts`.
- [models.md](docs/agents/models.md): default model and reasoning level, providers registered at session_start, mid-run reasoning changes, remote provider catalogs, `enabledModels` scoping and minimal edits, managed models' context-window overrides, provider auth listing and credentials, the extension-loaded runtime those routes share. Files: `app/api/models/**`, `app/api/models-config/**`, `app/api/auth/**`, `lib/model-runtime.ts`, `lib/default-preferences.ts`, `lib/model-scope.ts`, `lib/enabled-models*.ts`, `lib/model-context.ts`, `lib/model-image-limits.ts`, `lib/model-provider-check.ts`, `lib/model-catalog-refresh.ts`, `lib/deferred-provider-models.ts`, `lib/provider-listing*.ts`, `components/ModelsConfig.tsx`, `components/EnabledModelsSection.tsx`, `components/ModelContextWindow.tsx`, `components/ModelSelector.tsx`, `components/SelectorRow.tsx`.
- [files-and-access.md](docs/agents/files-and-access.md): worktrees and project grouping, the directory picker's typed path, the file access allow-list (the `/api/files` security boundary), file tree visibility and its open directories per folder, a row's own right-click menu (with new folder, rename, move and delete) and a changed file's Revert, uploads (the explorer's own drag-and-drop and the chat's drop zone) and chat file drops, the source view's languages by extension, the CSV/TSV table view, which source and diff lines wrap, the file viewer's watch and its version, web password throttling. Files: `app/api/files/**`, `app/api/cwd/**`, `app/api/worktrees/**`, `app/api/file-index/**`, `app/api/web-auth/**`, `app/api/git/**`, `proxy.ts`, `lib/path-security.ts`, `lib/file-access.ts`, `lib/linked-directory.ts`, `lib/html-sandbox-polyfill.ts`, `lib/session-file-references*.ts`, `lib/file-tree-visibility.ts`, `lib/file-tree-expansion.ts`, `lib/file-upload*.ts`, `lib/file-manage.ts`, `lib/file-manage-client.ts`, `lib/file-version.ts`, `lib/worktree.ts`, `lib/git-changes.ts`, `lib/git-status.ts`, `lib/git-revert*.ts`, `lib/git-path-access.ts`, `lib/git-environment.ts`, `lib/project-environment.ts`, `lib/paths.ts`, `lib/auth-throttle.ts`, `components/ProjectWorktreePicker.tsx`, `components/NewSessionContextBar.tsx`, `components/FileExplorer.tsx`, `components/DirectoryPicker.tsx`, `components/SessionSidebar.tsx`, `components/SidebarIcons.tsx`, `lib/delimited-table.ts`, `components/DelimitedTable.tsx`, the table branch of `components/FileViewer.tsx`, `lib/file-viewer-state.ts`, `components/file-tab-state.ts`, `hooks/useDragDrop.ts`; for the encryption-driver section also `lib/text-preview.ts`, `lib/dlp-realpath-compat.ts` and its import in `instrumentation-node.ts`.
- [settings-ui.md](docs/agents/settings-ui.md): General's sidebar file-browser choice, pi's steering and follow-up modes and the global HTTP proxy, Plugins and Skills routes, sidebar group switches, the shared `SettingsUi` blocks every settings panel and add pane uses. Files: `app/api/plugins/**`, `app/api/skills/**`, `app/api/queue-modes/**`, `app/api/http-proxy/**`, `lib/skills-service.ts`, `lib/http-dispatcher.ts`, `components/SettingsUi.tsx`, `components/HttpProxyForm.tsx`, `components/settings-ui-helpers.ts`, `components/SkillsConfig.tsx`, `components/PluginsConfig.tsx`, `hooks/useFilesPlacement.ts`; also before adding a settings section or add pane.
- [subagents.md](docs/agents/subagents.md): the built-in subagent setting, profiles and their files, run status, completion notifications, the subagent tab, the Agents strip while the main chat shows a child, the report rendered as Markdown. Files: `lib/subagent*.ts`, `app/api/subagents/**`, `components/AgentsConfig.tsx`, `components/SessionChatPanel.tsx`, `components/AgentMiniStrip.tsx`, `lib/agent-strip-lock.ts`, `lib/browser-flag.ts`, `components/LockToggle.tsx`, the report's Markdown in `components/MessageView.tsx`.
- [side-sessions.md](docs/agents/side-sessions.md): side chats (ADR 0007): the Fork copy with a `pi-web:side` entry inside the bounded head read, the `side` relation kind and family fold, the parent's session minus tools (an allow-list of exactly its tools), the hidden boundary message and where each provider's request puts the tool change, `/side`, the tab shared with subagents, usage that skips inherited entries. Files: `lib/side-session.ts`, `lib/session-fork.ts`, `lib/session-family.ts`, `lib/session-delete.ts`, `lib/session-reader.ts`, side handling in `lib/rpc-manager.ts`, `app/api/sessions/[id]/fork/route.ts`, `app/api/sessions/stats/route.ts`, `components/SessionChatPanel.tsx`, `components/TabBar.tsx`, `components/ActivityAgents.tsx`, `components/ChatInput.tsx`, `hooks/useAgentSession.ts`, `lib/side-chat-client.ts`, side handling in `components/AppShell.tsx`.
- [web-plugins.md](docs/agents/web-plugins.md): web cards for extension tools and commands (ADR 0008): registration and claims on the session's event bus, the card's root and module, the sandboxed frame, the fallback, a command card's placement and its right-panel tab. Files: `lib/web-plugins.ts`, `lib/web-card-shell.ts`, `app/api/web-plugins/**`, `components/WebCardFrame.tsx`, `components/PluginToolCard.tsx`, `components/PluginUiCard.tsx`, `components/LongLivedUiTab.tsx`, `lib/long-lived-ui-feed.ts`, `components/web-card-context.ts`, `hooks/useWebCards.ts`, `examples/pi-ask-user/**`, `examples/pi-tic-tac-toe/**`, the web card parts of `lib/rpc-manager.ts`, `hooks/useAgentSession.ts`, `components/ChatWindow.tsx` and `components/AppShell.tsx`, and `ToolCallBlock` in `components/MessageView.tsx`.
- [client-platform.md](docs/agents/client-platform.md): the global shortcuts (Ctrl+Alt+N on macOS's dead-key Option+N and Windows AltGr, Esc stacking), mobile software keyboard and viewport height, the terminal's shell (PowerShell first on Windows), the terminal's extra keys, its own dark/light theme and its font size following the chat's, its lifecycle, completion sound (one chime per run across a browser's pages), and why `bin/` is CommonJS. Files: `lib/done-chime.ts`, `hooks/useKeyboardShortcuts.ts`, `hooks/useViewportHeight.ts`, `hooks/useAudio.ts`, `terminalShell()` in `lib/terminal-manager.ts`, `components/TerminalExtraKeys.tsx`, `lib/terminal-extra-keys.ts`, `lib/terminal-theme.ts`, `hooks/useTerminalTheme.ts`, `terminalFontSize()` in `hooks/useChatAppearance.ts`, `lib/terminal-manager.ts`, `lib/terminal-bun-pty.ts`, the keyboard-open CSS, `bin/browser-opener.cjs`, the browser opening in `bin/pi-web.cjs`, and the launcher's other modules (`bin/start-supervised.cjs`, `bin/run-records.cjs`, `bin/process-lifecycle.cjs`, `bin/network-addresses.cjs`, `bin/vinext-cli.cjs`, `bin/vinext-secrets.cjs`, `bin/pi-web-options.cjs`, `bin/pi-web-commands.cjs`, `bin/pi-web-update.cjs`, `bin/node-version.cjs`, `bin/pi-web-node-args.cjs`, `bin/prepare-terminal.cjs`), `lib/server-process.ts`.
- [tests.md](docs/agents/tests.md): what behaves differently under Bun and what to use instead — one `globalThis`, one module registry and one set of product globals on `globalThis` for the whole suite instead of one per file, jiti's `tryNative`, frozen named builtin imports, the `node:module` exports Bun does not have and the `runStripped` replacement, Bun's own `fetch` and its proxy, the 5 s test timeout, a fixture that runs Git giving each command that writes one an identity and never swallowing the command's own failure; how to read a failure and how to tell an upstream one from a fork regression, and the documentation gates: CommonMark on every Markdown file, the translated README pinned to the English one, every relative link reaching the heading it names. Files: every `**/*.test.mjs`, `lib/__fixtures__/strip-types.mjs`, `lib/__fixtures__/session-scan-index.mjs`, `hooks/__fixtures__/react-hook-shim.mjs`, `lib/markdown-emphasis.ts`, `lib/readme-sync.ts`, the `test` script in `package.json`. Its first rule, before writing a browser check: a claim about logic or a route's answer is a test, never an e2e check, while anything a reader sees is measured where it is applied — the browser suite owns layout, paint, a computed colour, real input and page wiring. Read it before touching a test and after any rebase onto upstream.
- [readme-entries.md](docs/agents/readme-entries.md): how a *Features this fork adds* entry is written — one claim per title, the section's word band, no implementation numbers, no bare commit hash, no story about our own iterations, and where each cut detail goes instead. Read it before writing or trimming a README entry, in either language copy — `lib/readme-sync.test.mjs` fails the suite when the two copies stop matching.

---

## Old Safari (iOS 16.2)

- `/` renders entirely on the client, so one script chunk the browser cannot parse is a blank page. Vite 8's baseline is newer than Safari 16.2, so `vite.config.ts` sets `build.target: "safari16.2"`, which lowers class `static {}` blocks and the rest of the client graph for it. A dependency's pre-bundled code skips that lowering unless `transpilePackages` in `next-config.ts` names it: mermaid and `@mermaid-js/parser` are listed for their lazy diagram chunks. The `browserslist` entries in `package.json` stay as they are; `build.target` is what Vite compiles for.
- Never write a RegExp lookbehind (`(?<=`, `(?<!`) in client code: Vite's transform does not downlevel it and Safari parses it only from 16.4. `lib/markdown.ts` emulates its leading lookbehinds with `replaceNotPrecededBy()`. A lookbehind built at runtime (`new RegExp("(?<=…)")` in `try`) fails only when run; that is how `lib/gfm-autolink-email-loader.cjs` fixes `mdast-util-gfm-autolink-literal`'s email regex. The plugin in `vite.config.ts` applies that rewrite to the dependency's source (`optimizeDeps.exclude` keeps it out of the pre-bundle) and fails the build if the regex changes upstream.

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

