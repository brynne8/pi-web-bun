# Repository inventory

The tree, listed: each route's methods and parameters, and one line for every module the app is built from.
`AGENTS.md` points here instead of carrying this, because it sits in a model's context every session and
this is read when a change needs to know where something lives.

`lib/doc-inventory.test.mjs` holds it to the tree: a line naming no file fails, every route file on disk has
its line, and the methods named for a route are read back from what that file exports.


## Routes (`app/api/`)

```
app/api/sessions/route.ts                                           GET list all sessions
app/api/sessions/[id]/route.ts                                      GET/PATCH/DELETE a session
app/api/sessions/[id]/context/route.ts                              GET ?leafId=&tail=&before= a page of a leaf's context (tail defaults to 50; before pages upward; leafId defaults to pi's leaf, named in the reply)
app/api/sessions/[id]/entries/[entryId]/thinking/route.ts           GET ?blockIndex= one stored thinking block's text (live wrapper first, file when it lacks it)
app/api/sessions/[id]/entries/[entryId]/tool-result-image/route.ts  GET one stored tool-result image, through the same entry read
app/api/sessions/[id]/entries/[entryId]/user-image/route.ts         GET one stored user message image, via historyImageResponse
app/api/sessions/[id]/export/route.ts                               GET exported HTML
app/api/sessions/[id]/fork/route.ts                                 POST copy the session's current branch into a new session, { side: true } a side chat, or { cwd } a session whose folder is gone into that folder (never starts an AgentSession)
app/api/sessions/delete/route.ts                                    POST { ids } delete sessions and their subagents (a project's Delete all sessions); running ones kept
app/api/sessions/stats/route.ts                                     POST { ids } each session's tokens, cost, tool calls, active time (the agent switcher's rows)
app/api/sessions/[id]/moved-folder/route.ts                         POST { cwd } link a moved project's old path to its new folder
app/api/streams/route.ts                                            POST/PATCH the browser-wide SharedWorker event-stream hub
app/api/web-plugins/channel/route.ts                                GET/POST a web card's binary channel
app/api/sessions/[id]/state/route.ts                                GET live wrapper state while running
app/api/sessions/ui-state/route.ts                                  GET/POST sidebar pins, archive, project order and names, read times (set, restore, pin-project, add-projects, move-project, rename-project, read)
app/api/sessions/[id]/auto-name/route.ts                            POST generate a session title
app/api/sessions/search/route.ts                                    GET session search
app/api/agent/new/route.ts                                          POST { cwd, type: prompt|ensure_session (start only), message?, toolNames?, provider?, modelId?, thinkingLevel? }
app/api/agent/[id]/route.ts                                         GET state (?systemPrompt=0: without the prompt) | POST any command
app/api/agent/[id]/bash-output/route.ts                             GET ?path= a bash result's temp file this session referenced; ?download=1 streams it
app/api/agent/[id]/events/route.ts                                  GET SSE stream
app/api/agent/[id]/lease/route.ts                                   POST reset the selected session's idle timer (with or without its stream; never starts one); reply: running, awaitingInput, subagentsActive
app/api/agent/running/route.ts                                      GET running + awaiting-input session ids, sidebar pins/archive revision, the server's clock
app/api/agent/debug/route.ts                                        GET ?session= the Debug panel's read-only snapshot: wrappers, streams, subagents, MCP, terminals, file watches
app/api/bg-tasks/route.ts                                           GET live background bash tasks + recently finished ones (the rail's activity view)
app/api/bg-tasks/[id]/route.ts                                      POST { action: "kill" } stop a task and note in its session that the user stopped it
app/api/bg-tasks/[id]/output/route.ts                               GET ?offset=&tail= the task's log bytes as base64, for the log tab
app/api/auth/api-key/[provider]/route.ts                            POST/DELETE stored provider API key
app/api/auth/login/[provider]/route.ts                              GET OAuth/device-code SSE | POST manual code
app/api/auth/logout/[provider]/route.ts                             POST OAuth logout
app/api/auth/providers/route.ts                                     GET OAuth and API-key provider lists
app/api/cwd/validate/route.ts                                       POST validate/select a cwd
app/api/cwd/browse/route.ts                                         GET browse any readable directory for the cwd picker | POST create child directory
app/api/default-cwd/route.ts                                        POST create a private workspace for a chat without a project
app/api/starter-project/route.ts                                    POST create the starter project with its sample files
app/api/html-preview/[token]/[...path]/route.ts                     GET a granted HTML preview page and the files it loads
app/api/home/route.ts                                               GET user home directory
app/api/open-in-explorer/route.ts                                   GET availability | POST { cwd } open a folder, or { reveal } show an entry in its folder, in the OS file manager (loopback only)
app/api/files/[...path]/route.ts                                    GET ?type=list|read|download|meta|preview|watch | POST ?type=upload|upload-check|allow-link|mkdir|move|delete|write
app/api/file-index/route.ts                                         GET file list for @-mentions
app/api/file-index/browse/route.ts                                  GET a folder's entries at a typed @ path
app/api/git/status/route.ts                                         GET changed files for a cwd
app/api/git/diff/route.ts                                           GET diff of one changed file
app/api/git/revert/route.ts                                         POST { cwd, path } revert one changed file, or every changed file under a folder (index + working tree)
app/api/worktrees/route.ts                                          GET/POST/DELETE git worktrees
app/api/terminal/route.ts                                           POST create a terminal session
app/api/terminal/[id]/route.ts                                      GET { id, cwd } (404 once closed; stream at [id]/events) | POST input/resize | DELETE kill
app/api/terminal/events/route.ts                                    GET the shared SSE stream of every open terminal
app/api/mcp/route.ts                                                GET [?cwd=] Settings › MCP overview, files only | POST add/enable/disable/remove/undo/set-enabled/set-exposure/set-in-project/sign-out
app/api/mcp/test/route.ts                                           POST { scope, name, cwd? } test one server once (entry read from its file)
app/api/mcp/sign-in/route.ts                                        POST { scope, name, cwd? } start or join an OAuth sign-in
app/api/mcp/sign-in/[flowId]/route.ts                               GET flow state (polled) | POST { redirectUrl } | DELETE cancel
app/api/project-trust/route.ts                                      GET trust status + project .pi/mcp.json servers (files only) | POST trust, rebuild the cwd's wrappers
app/api/tool_schema/[name]/route.ts                                 GET one live session's definition of a tool: description and JSON schema
app/api/keybindings/route.ts                                       GET pi's keybinding table for the interrupt hint (app.interrupt)
app/api/tools/settings/route.ts                                     GET/PUT defaultTools switches: PowerShell (Windows), Code mode automatic/always; codemode.mode, codemode.inlineBudget; bgTasksEnabled
app/api/notices/route.ts                                            GET/PUT { key, shown } pi's global notices.* (Settings › General)
app/api/http-proxy/route.ts                                         GET global httpProxy state and sources | PUT { enabled, httpProxy? } save and apply
app/api/queue-modes/route.ts                                        GET/PUT pi's global steeringMode and followUpMode (Settings › General), applied to open sessions
app/api/models/route.ts                                             GET ?cwd= { models, modelList, defaultModel, … }
app/api/models/enabled/route.ts                                     GET/PUT enabledModels switches
app/api/models/default/route.ts                                     PUT default model / reasoning level for new sessions
app/api/models/refresh/route.ts                                     POST fetch provider catalogs from pi.dev on demand
app/api/models-config/route.ts                                      GET/PUT ~/.pi/agent/models.json
app/api/models-config/catalog/route.ts                              GET models.dev pricing presets
app/api/models-config/discover/route.ts                             POST fetch a configured provider's upstream model list
app/api/models-config/test/route.ts                                 POST test a configured model/provider
app/api/plugins/route.ts                                            GET/POST package plugin management
app/api/plugins/check/route.ts                                      POST check plugin package updates
app/api/web-plugins/route.ts                                        GET ?session=&cwd= the session's web card tools | &tool= one card's module | ?session=&request= an open command card's module (ADR 0008)
app/api/skills/route.ts                                             GET/PATCH loaded skills, disable-model-invocation
app/api/skills/check/route.ts                                       POST { cwd, package?, scope? } installed skills and whether newer copies exist
app/api/skills/update/route.ts                                      POST { cwd, package, scope } update one installed skill package
app/api/skills/content/route.ts                                     GET one loaded skill's bounded Markdown source, or ?document= a Markdown file in its folder
app/api/skills/install/route.ts                                     POST install skills via npx skills add
app/api/skills/search/route.ts                                      POST skills.sh search
app/api/subagents/settings/route.ts                                 GET/PUT built-in subagent switch and maxConcurrent
app/api/subagents/[id]/route.ts                                     GET one delegated run | POST { action: steer|abort }
app/api/subagents/profiles/route.ts                                 GET/PUT/PATCH/DELETE the agent profiles: list, save one, enable, delete (global or project scope; a built-in answers only PATCH)
app/api/web-auth/route.ts                                           GET status | POST login | DELETE logout (browser password)
app/api/provider-usage/query/route.ts                               POST provider usage quotas
app/api/push/events/route.ts                                        GET SSE stream of completion events for the page
app/api/push/config/route.ts                                        GET VAPID public key
app/api/push/subscribe/route.ts                                     POST register a push subscription and its kinds | DELETE forget it
app/api/app-update/route.ts                                         GET current vs latest published pi-web version
```

## The launcher (`bin/`)

the `pi-web` launcher and its CLI — CommonJS, shipped beside `packaging/`, the other shipped directories outside app/ and public/

```
bin/pi-web.cjs             version check, server start, browser open, then the subcommands; `--phone-access` runs the helper beside the server
bin/pi-web-options.cjs     the options each subcommand and the server start accept, and the strict parse that refuses an unknown one
bin/pi-web-commands.cjs    version | status | stop | open | update, and which run record each one selects
bin/pi-web-update.cjs      the npm invocation, the install kind, and the update run
bin/node-version.cjs       MIN_NODE_VERSION and the message that refuses an older runtime
bin/run-records.cjs        one <agentDir>/pi-web-run/<launcher pid>.json per running server, written once its URL answers
bin/process-lifecycle.cjs  signals and teardown wired onto the server child
bin/browser-opener.cjs     open the browser once GET / has answered, following redirects
bin/network-addresses.cjs  which addresses a bound host is actually reachable at (a wildcard listens on all of them)
bin/pi-web-node-args.cjs   --no-wasm-lazy-compilation for the server child on riscv64
bin/vinext-cli.cjs         locate vinext's ESM-only CLI without relying on .bin symlinks, which npx may not have written
bin/vinext-secrets.cjs     remove vinext's prerender secret file before the production server starts, so no secret ships
bin/prepare-terminal.cjs   restore the executable bit node-pty 1.1.0 drops on its macOS spawn-helper binaries
bin/phone-access-launch.cjs  how --phone-access finds easytier-core, picks the setup page's language, and lays out the helper's state
```

## Phone access (`packaging/`)

```
packaging/phone-access/main.mjs     the helper: runs easytier-core, serves the setup page, prints its URL
packaging/phone-access/gate.mjs     the TLS gate whose key the Android app pins, from a hand-rolled certificate
packaging/phone-access/login.mjs    the one-time login code, traded for a session with the server's password
packaging/phone-access/network.mjs  the network's key, both sides' EasyTier configuration, and easytier-core's connection lines
packaging/phone-access/page.mjs     the setup page and its QR code
packaging/locales/strings.mjs       parseStrings and the self-check that keeps every language table level with the page
packaging/easytier/fetch.sh         download the easytier-core release that packaging/easytier/release pins, by SHA-256
```

## `lib/`

```
lib/agent-client.ts                     typed fetch helper for /api/agent commands
lib/missing-cwd.ts                      client-safe `reason: "cwd-missing"` refusal of a folder that no longer exists: error class, body fields, parsing
lib/debug-types.ts                      client-safe shapes of the Debug panel: GET /api/agent/debug and the page's own snapshot
lib/debug-snapshot.ts                   buildDebugSnapshot(): the debug route's synchronous field reads, each source guarded
lib/stream-client.ts                    an event stream's reported address and "Chrome · macOS" label, for the Debug panel's connected pages and SSE titles only
lib/page-stream-registry.ts             open terminal and file-watch streams with their page (`?holder=`) and client, for the Debug panel's connected pages
lib/page-debug.ts                       client: the page's id (`?holder=` of its streams), EventSources, visibility history, protocol and running-poll record (Debug panel)
lib/file-watch-registry.ts              open ?type=watch streams, counted on globalThis for the Debug panel
lib/browser-flag.ts                     client-safe: one per-browser boolean in localStorage, shared by the minimap's preview lock and the Agents strip's
lib/agent-strip-lock.ts                 client-safe: keeps the Agents strip on the main agent too, per browser
lib/append-system-prompt.ts             the APPEND_SYSTEM.md a session's loader discovers (project when trusted, else global), so a subagent appends the file its parent session reads
lib/startup-issues.ts                   client-safe: what pi's TUI prints as a session starts (extension load errors and conflicts, warnings, session_start errors), as notices; the page shows each id once
lib/rpc-manager.ts                      the registry of live wrappers, startRpcSession and the routes' session queries
lib/agent-session-wrapper.ts            one live session: its commands, extension UI, subagents, events
lib/web-plugins.ts                      per-session web card registrations, tool roots and type stripping
lib/web-card-shell.ts                   the sandboxed card frame's shell and bridge messages
lib/retry-transient-errors.ts           temporary wrap over AgentSession._isRetryableError, so a relay's dropped HTTP/2 stream and its 522 retry (the private name is pinned by its test)
lib/pending-notifications.ts            index of background results that settled before the conversation had room for them, read (and waited on) by the await_results tool
lib/pending-notifications-extension.ts  registers that tool on its own, so switching subagents off cannot hide background commands' results; also steers the turn-boundary reminder while results wait
lib/background-notifications.ts         client-safe: the rail's notification rows — a batch's reports read off the messages, the ids the model took with `get_result` (a row's read state), a result fetched instead of delivered, the server's pushed pending ones merged in, three at a glance
lib/settled-report.ts                   client-safe: one settled report's shape, the batch message's two names and `parseReportOutcome()`, shared by the sink and the rail
lib/get-result-tool.ts                  the get_result tool's name and the two hint spellings the report, the stop note and the pending index print — never the start text — so they cannot drift
lib/get-result-extension.ts             the one tool that fetches a finished result: a command's log page or a subagent's report, offered per switch, a fetch counting as reading
lib/bg-runs.ts                          the `list_bg_runs` table: its name, one row per background run, the answer it prints
lib/bg-runs-extension.ts                the one tool that lists a session's background work: its commands and its delegated runs at once
lib/bg-task-handle.ts                   client-safe: a command's `bash-<8hex>` handle, the log's own random tail, in place of a path the model would read
lib/bg-task-log.ts                      a command's log file: per-session directory, handle lookup, line-numbered slices for get_result, line count for the index
lib/settled-report-note.ts              a batch of settled background reports: one message in the parent's queue, appended in place while it waits, frozen once pi appends it, and taken back when a report is collected; a busy parent is retried on a backoff, a batch pi lost or left undrained by an idle parent is sent again, and an undeliverable batch is dead-lettered
lib/side-chat-client.ts                 client: ask the fork route for a side chat, refusals as translated notices
lib/session-search-hit.ts               client-safe: what a search hit in a side chat opens (its parent, with the side chat's tab) and the label its row carries
lib/session-reader.ts                   SessionManager wrappers, path cache, buildSessionContext adapter
lib/session-fork.ts                     forkSessionBranch(): the sidebar's Fork, a leaf-branch copy on a fresh SessionManager named after its source, typed refusals; createSideSession(): the same copy as a side chat
lib/side-session.ts                     a side chat's metadata entry, hidden boundary message, own entries for usage
lib/session-fork-name.ts                client-safe Fork naming: source title + " · " + 4 hex; splitting the suffix off for the row and toast
lib/session-name-source.ts              who set a session's name (a pi-web:session-name entry), so auto-naming keeps a name a person typed
lib/scroll-parent.ts                    the nearest vertically scrolling ancestor: the box the off-screen row and card folds are measured against
lib/session-delete.ts                   deleteSessions(): session files with their subagents, re-parenting what stays, wrapper shutdown, pins/archive cleanup
lib/session-tree.ts                     sidebar row model: pinned section, project groups and their order, archived predicate, virtual rows, drop targets
lib/session-ui-state.ts                 pi-web-session-state.json (pins, archive, project order and names, read times): lock, atomic write, revision, corrupt backup
lib/session-ui-state-shared.ts          client-safe types and rules of that state: request parsing, apply, undo snapshot
lib/session-ids-request.ts              readSessionIdsRequest(): the ids of a POST { ids } acting on sessions (delete, stats), refusals included
lib/unread-markers.ts                   client-safe: this browser's unread markers dated on the server's clock, cleared by shared reads (readAt), the server-clock estimate
lib/user-attention.ts                   client: whether someone is at the page (visible, focused, an input within 2 min; no pointer moves), and when that starts again
lib/sidebar-prefs.ts                    per-browser sidebar tab, group expand choices, archive folds, pinned-section collapse, files-section fold, changed files as list or tree, folders found outside git
lib/sidebar-actions.ts                  session row menu entries, a project group's name entries and rename request, fork refusal messages, delete-all requests
lib/session-links.ts                    same-instance links: a session's (?session=<id>), a fresh composer's (?cwd=<dir>); the plain-click rule the sidebar keeps in the page
lib/new-session-context.ts              client-safe: what the project/worktree pickers show (project, worktrees, project list), lag-safe contextForCwd, the directory a group's + and Open in new tab use
lib/bash-highlight.ts                   tokenizeBash(): shell scanner behind the tool card's command
lib/project-command-env.ts              the registered bash tool: project env, the timeout sanitizer, background wiring
lib/project-environment.ts              the host environment without this server's own variables, for any child run in a project folder
lib/bash-command-cd.ts                  stripWorkingDirectoryCd(): a leading `cd <cwd> &&` off a shell command
lib/bash-command-normalize.ts           takes that `cd` off at message_end, so file, run, model history and card agree
lib/bash-bg-tasks.ts                    opt-in background bash: the 120 s handoff, log sweep and deletion, the notifier, live tasks per session
lib/bg-task-registry.ts                 globalThis registry of live background tasks: list, promote, output clock, stop, session teardown
lib/bg-task-status.ts                   a task's row state (running/stopping/stopped/succeeded/failed/signal) from its outcome
lib/bg-task-filter.ts                   the activity view's tasks: the current session's own, and none without one
lib/bg-task-types.ts                    client-safe background-task row and output response shapes
lib/bg-tasks-settings.ts                the bgTasksEnabled switch in global settings.json (only /api/tools/settings writes it)
lib/normalize.ts                        normalizeToolCalls(): file-format vs our toolCall field names
lib/cache-aware-compaction.ts           attempts every compaction handoff, reuses Responses system prefixes and falls back only on caught errors
lib/request-compaction.ts               compacts prepared provider requests at the safe threshold and refuses them if they remain oversized
lib/omit-empty-tools.ts                 a request that declares no tools omits the tools field: a chat-completions upstream refuses an empty array
lib/ansi-text.ts                        a powershell result's output as styled runs: SGR codes become styles, every other escape is dropped
lib/message-keys.ts                     client-safe React keys of chat messages: a run's messages keep theirs when the file is read again
lib/done-chime.ts                       client-safe: one completion, one chime across a browser's pages (localStorage claims, a page's own event a few seconds back)
lib/idle-message-read.ts                reads for messages an extension sends while idle: one at a time after the reads under way; a tail read's entries after the window
lib/types.ts                            shared TypeScript types
lib/pi-types.ts                         local structural types for pi SDK objects
lib/pi-sdk-internals.ts                 loader for SDK modules the package does not export (MCP connection, config, OAuth)
lib/tool-presets.ts                     PRESET_NONE/READ_ONLY/DEFAULT/FULL + getPresetFromTools()
lib/tool-preset-preference.ts           browser-persisted default preset for fresh sessions
lib/tool-fields.ts                      a tool call's arguments as flat rows: all of them or no table
lib/turn-segments.ts                    a turn as segments: the words stay on screen, each run of thinking and tool calls folds
lib/turn-views.ts                       the cached block-range copies a turn's segments render from
lib/turn-written-files.ts               the files a turn changed, read off its successful write/edit calls, with the diff each call reported
lib/turn-changes.ts                     one file's changes in one turn as a right-panel tab: its id, its diffs, a write's whole file
lib/builtin-extensions.ts               codemode / tool-search / mcp built-ins, sandbox self-test, -builtin: switches
lib/codemode-settings.ts                Code mode automatic/always (+codemode in global defaultTools), codemode.mode and inlineBudget; project overrides
lib/codemode-view.ts                    display helpers for codemode cards
lib/bg-task-notification.ts             client-safe build/parse of a background task's completion report, which names a handle and never the log's path
lib/subagent-notification.ts            client-safe constant and screen-side strip of a background subagent's report guard
lib/global-settings-file.ts             locked read-modify-write of global settings.json (SettingsManager's lock)
lib/regular-file.ts                     readRegularFileText(): non-blocking read of a regular file only, optional size cap
lib/content-disposition.ts              one Content-Disposition header for a file sent inline or as a download (files, export)
lib/report-guards.ts                    a background report's model-only guard taken back off, and which custom types are one (chat card, minimap)
lib/default-preferences.ts              write defaultModel/defaultThinkingLevel; detect project shadowing
lib/deferred-provider-models.ts         models of providers an extension registers only at session_start, re-added to listings
lib/enabled-models.ts                   pure minimal-edit engine for the enabledModels pattern list
lib/enabled-models-runtime.ts           SDK adapter for enabledModels: pattern resolution, provider kinds, settings IO
lib/model-context.ts                    client-safe: managed models' contextWindow overrides in the models.json draft, the Save check
lib/model-image-limits.ts               client-safe: a custom model's inputLimits.images.resize.maxBytes in the draft, the Save check
lib/model-provider-check.ts             client-safe: Save refuses a models.json provider entry pi rejects on its own (Add provider's empty stub, oauth without a Base URL)
lib/subagent-settings.ts                read/write ~/.pi/agent/agents/settings.json
lib/file-access.ts                      allowed file roots for /api/files and worktrees
lib/file-upload-client.ts               browser upload to /api/files ?type=upload, shared by the explorer and chat drops
lib/linked-directory.ts                 directory links leading outside the allowed roots + the allow-link check
lib/file-paths.ts                       client/server path encoding helpers
lib/file-version.ts                     a watched file's size+mtime version: viewers skip reloading an unchanged file on reconnect
lib/html-sandbox-polyfill.ts            in-memory localStorage/sessionStorage shim injected into the sandboxed HTML preview's srcDoc
lib/html-preview.ts                     folder grants for the HTML preview and the page served through them
lib/html-preview-sandbox.ts             the HTML preview's sandbox policy and path prefix
lib/html-preview-pick.ts                pick an element in the HTML preview: source-line tagging and the in-page picker script
lib/html-preview-pick-client.ts         client-safe: viewer/frame messages for picking an element
lib/delimited-table.ts                  client-safe CSV/TSV parsing (RFC 4180, delimiter detection, file line per record) and table layout
lib/read-snapshot.ts                    one read tool call's slice (what the panel shows), its line span, and when a card keeps its own body
lib/read-snapshot-view-state.ts         a read panel's own Source/Preview and wrap choices, kept per card while the page lives
lib/file-tree-visibility.ts             which entries the file tree lists (git check-ignore, name-list fallback)
lib/file-tree-expansion.ts              the file tree's open directories per cwd: page-memory LRU of 20 folders
lib/display-path.ts                     display-only ~ / ./ path shortening for settings panels
lib/default-cwd.ts                      unique workspaces under the configured agent directory
lib/starter-project.ts                  create the starter project folder with its sample files
lib/file-stream-response.ts             streaming file preview responses with range and disposition support
lib/model-onboarding.ts                 when the "Get started" provider step shows (models listed, availability remembered)
lib/provider-default-model.ts           pi's defaultModelPerProvider table and the default model for a provider
lib/home-dir.ts                         homeDir(): $HOME before the user database, which is all Bun's os.homedir() reads
lib/worktree.ts                         project/worktree resolution and git worktree operations
lib/git-changes.ts                      the working tree's listing: the status, the line counts, and the untracked files' lines
lib/git-revert.ts                       one changed file back to HEAD (the file row's Revert), with its refusals
lib/git-revert-rule.ts                  client-safe: the action each changed file's Revert runs (restore, or delete a file HEAD never held), read by the menu and the server
lib/git-revert-request.ts               the row's revert request and how its answer becomes a toast
lib/git-path-access.ts                  authorizes a working-tree path a git route acts on (diff, revert), absent files included
lib/draft-store.ts                      local draft persistence
lib/extension-ui-queue.ts               FIFO queues for extension dialogs and custom panels, by request id; isBlockingExtensionUiRequest() (which method a run waits on)
lib/extension-ui-theme.ts               the pi Theme extension panels, widgets and statuses get: pi's system theme for a terminal reporting no colors (ANSI palette), plain text until it loads
lib/favicon-badge.ts                    the tab's favicon badge: awaiting and unread counts drawn over the stock icon
lib/session-stats-format.ts             client-safe compact counts, costs and active durations of the stats toolbar and agent switcher
lib/turn-duration.ts                    getTurnDurationMs() / formatTurnDuration(): a finished turn's length from its anchor to its last response's end, on pi's timestamps
lib/turn-usage.ts                       getTurnUsage(): the turn's own requests' usage summed, the buckets kept apart as the footer prints them
lib/tool-clock.ts                       client-safe: a tool card's time before its result message: live elapsed from the start event (a replay's elapsedMs), then pi's durationMs
lib/transcript-notices.ts               client-safe: showCacheMissNotices notices on chat messages, TUI number formats, a fold's cache-miss sum
lib/transcript-notices-server.ts        the notices derived from session entries (cache-stats port), live ones for message_end, the setting
lib/markdown.ts                         shared markdown helpers
lib/markdown-emphasis.ts                CommonMark/GFM flanking rules, for the test that keeps our own Markdown free of literal `**`
lib/markdown-blocks.ts                  splitMarkdownBlocks(): where a streaming reply may be cut into blocks parsed apart
lib/markdown-prose-math.ts              which parsed math is prose: shell variable names, CJK-only punctuation, CJK letter count
lib/readme-sync.ts                      what a translated README must keep level with the English one, and how a heading's anchor and a relative link resolve
lib/highlight-queue.ts                  code fences past a task's highlight budget get their colors in idle slices
lib/prism-languages.ts                  loadPrismLanguages(): every Prism language in a chunk of its own, loaded when a highlighter first needs it
lib/gfm-autolink-lookbehind-loader.cjs  bundler loader: remark-gfm's autolink patterns without a lookbehind literal
lib/node-cli.ts                         locate bundled npm-cli.js / npx-cli.js to spawn npm/npx without a shell (Windows)
lib/npx.ts                              npx runner for skill install
lib/terminal-bun-pty.ts                 node-pty-compatible PTY over Bun.spawn({ terminal }), loaded instead of node-pty on Bun
lib/plugin-updates.ts                   npm view update checks for /api/plugins/check
lib/refreshing-cache.ts                 createRefreshingCache(): one shared fetch per key with its TTL, the last value when a refresh fails
lib/jsonc.ts                            JSON with comments and trailing commas (models.json is read through it)
lib/fetch-json.ts                       readJsonOrThrow(): a route's error, or its JSON, for the settings panels
lib/shell-words.ts                      split a pasted command line into words without a shell; refuses | && ; redirects $(…)
lib/key-serializer.ts                   serializeByKey(): one globalThis promise chain per key
lib/stacked-dialog.ts                   Escape and focus handling for Settings and dialogs stacked above it
lib/project-trust.ts                    project trust status and decisions; fresh-folder trust-and-write
lib/mcp-host.ts                         per-session MCP host: registers mcp.json servers before prompts, reports status
lib/mcp-transport.ts                    MCP transport factory; stdio gets a sanitized env, never PI_WEB_PASSWORD
lib/mcp-command.ts                      client-safe: who owns /mcp (built-in or another extension)
lib/mcp-read-only-policy.ts             read-only sessions block MCP tools without readOnlyHint (nested calls too)
lib/mcp-config-key.ts                   canonicalJson() and mcpConfigKey(), the per-process HMAC statuses are keyed by
lib/mcp-config-values.ts                client-safe: the values pi resolves and the PI_WEB_PASSWORD rule
lib/mcp-config-read.ts                  Settings › MCP reads of both mcp.json files; nothing resolved or run
lib/mcp-config-file.ts                  the mcp.json writer: SDK editor's bytes, lock, atomic write, typed refusals
lib/mcp-override.ts                     project overrides of global servers: the SDK's isOverride() and loader refusals
lib/mcp-json-error.ts                   JSON.parse error messages that never quote the source
lib/mcp-undo.ts                         removed mcp.json entries kept 60 s for undo; only a token reaches the browser
lib/mcp-status.ts                       last known connection state per mcp.json entry (tests and sessions)
lib/mcp-test.ts                         Settings › MCP Test: one bounded, masked SDK connection (sign-in reuses its steps)
lib/mcp-entry-request.ts                route checks before connecting one mcp.json entry (Test, sign-in); guards /api/mcp and /api/project-trust share
lib/mcp-sign-in.ts                      Settings › MCP OAuth sign-in flows (as pi mcp login), polled by id
lib/mcp-sign-out.ts                     OAuth store keys (name + URL); guard barring token writes by runs started before a sign-out
lib/mcp-secrets.ts                      pure secret classification and masking for MCP config values
lib/mcp-add.ts                          POST /api/mcp add's checks before it writes
lib/mcp-import.ts                       pure paste importer (+ mcp-import-core/json/cli/links.ts)
lib/mcp-server-display.ts               client-safe display helpers for McpServerInfo (hidden-character escapes, labels)
lib/mcp-tool-display.ts                 server/tool label of an mcp__ call from its result details, never the name
```

## `components/`

```
components/AppShell.tsx                layout, URL state, tab management
components/SessionSidebar.tsx          toolbar row (Sessions | Files tabs, or the Pi Web brand with the files below them; new, search): tree, archive, menus, toast; files section (resizable, foldable; one header row with the file keys and changed-files count, the picker's row) or tab (picker boxes + file buttons), FileExplorer
components/PiWebTitle.tsx              the sidebar's "Pi Web" brand (files below the sessions only): a click scrambles it into the versions
components/SessionTree.tsx             virtualized rows of the session tree and the archive view
components/SidebarRenameInput.tsx      inline file and session names, list reveal and keyboard actions
components/SidebarMenu.tsx             sidebar popup menu (bottom sheet on phones), portaled to body: filter field, item secondary actions, the files tab's classic look
components/ProjectWorktreePicker.tsx   project and worktree boxes + menus: the files' (one row below the sessions, stacked in the tab) and the new-session bar's
components/NewSessionContextBar.tsx    the picker in its own row under the brand, right above the empty new-session composer; moves go through the sidebar
components/WorktreeCreateForm.tsx      "New worktree…" form, a SidebarMenu body
components/SidebarToast.tsx            sidebar one-line toast: archive Undo/View, failed saves
components/SidebarIcons.tsx            sidebar stroke icons
components/ChatWindow.tsx              chat composition + completion sound
components/GetStarted.tsx              the "Get started" steps: project choices, then model providers
components/ModelOnboarding.tsx         the provider list for a first session with no model
components/MobileMinimap.tsx           the phone's full-screen turn navigator
components/SessionStatsContent.tsx      current context, cumulative totals and expandable session details
components/panel-reading.ts             per-chat scroll positions and tool selection in the header panels
components/ChatInput.tsx               input bar + model/thinking/tools/compact controls
components/MobileSkillPicker.tsx       searchable skill list above the phone draft
components/MessageView.tsx             one message (user/assistant/toolCall/toolResult)
components/PluginToolCard.tsx          an extension tool's sandboxed web card and its fallback
components/web-card-context.ts         client-safe web card context
components/BashCommand.tsx             token-coloured shell command for a tool card
components/PowerShellOutput.tsx        a powershell result's output, drawn with the colours PowerShell wrote it in
components/BgTaskNotificationView.tsx  a settled background task as fields plus its output tail
components/ActivityNotifications.tsx   the rail's Notifications section: what finished in the background as its id and how it ended, arriving / delivered / taken, three at a glance and the rest folded, a row leaving 30 s after its result reached the model, a click scrolling to its card
components/ActivityPanel.tsx           the rail's activity view: faults, agents, notifications, commands, the server's sessions, then the numbers in one fold (open by default)
components/ActivityAgents.tsx          its Agents section: the chat and the subagents it delegated, with the transcript tab's icon
components/BgTaskOutputView.tsx        one task's log as its own right-panel tab: header state, byte-offset tail, scroll arrow
components/CodemodeToolView.tsx        codemode card: the tool calls its script made
components/KeyValueTable.tsx           shared label/value rows: a background task, a tool card's arguments
components/TurnFooter.tsx              a turn's own footer: its token counts, changed files, and a Copy of all its words
components/TurnWrittenFiles.tsx        that changed-file list as chips: basename, dimmed directory, click to open what this turn did to it
components/TurnFileChangesViewer.tsx   one file's turn diff in the right panel: merged rows, a write's whole file, or the ways to look at a file with neither
components/BranchNavigator.tsx         in-session branch switcher
components/ChatMinimap.tsx             scroll minimap beside the message list
components/MarkdownBody.tsx            markdown renderer
components/SvgBlock.tsx                a ```svg fence: preview only as an <img> data URL, source toggle, zoom, download (MermaidBlock's pieces)
components/ModelsConfig.tsx            Settings › Models: models.json editor
components/LockToggle.tsx              the padlock toggle the minimap's preview lock and the Agents strip share: open and dim, closed and gold
components/EnabledModelsSection.tsx    model switches inside ModelsConfig (enabledModels)
components/ModelContextWindow.tsx      a managed model row's context-window field (blank: no override)
components/OAuthPastePanel.tsx         paste box for a sign-in's redirected address or code (Models, MCP)
components/ProjectTrustDialog.tsx      trust confirmation listing the project's MCP servers
components/AgentsConfig.tsx            built-in subagent toggle + agent profile editor
components/SessionChatPanel.tsx        right-panel tab of a subagent or side chat: a ChatWindow for that session
components/ActivityDiagnostics.tsx     the read-out's two parts: `DiagnosticsSessions` (the server's rows) and `DiagnosticsNumbers` (the fold), plus `DiagnosticsBoundary`
components/debug-readout.ts            useDebugReadout(): the read-out's clocks — 1 s client tick, the server poll at the beat the fold asks for, tooltips held still
components/debug-panel-state.ts        pure helpers of the read-out: formatting, server clock, issues, session grouping, poll samples
components/AgentMiniStrip.tsx          the Agents strip under the chat toolbar while the main chat shows a subagent or a side chat: chips to the main agent and each member
components/PluginsConfig.tsx           Settings › Plugins: installed package plugins
components/SkillsConfig.tsx            Settings › Skills: loaded, search, install
components/McpConfig.tsx               Settings › MCP: servers, switches, exposure, remove/undo, Test, sign-in, Code mode, trust
components/mcp-config-helpers.ts       pure helpers and requests for McpConfig
components/McpSignIn.tsx               a server's Sign-in row in Settings › MCP
components/mcp-sign-in-helpers.ts      pure helpers and requests for McpSignIn
components/McpAddServer.tsx            Settings › MCP add pane: paste, preview, values, name, scope
components/mcp-add-helpers.ts          pure helpers and the add request for McpAddServer
components/FileExplorer.tsx            file tree in the sidebar
components/FileIcons.tsx               file icon helpers
components/FileViewer.tsx              file content in a tab; exports the shared code/line-number styles (FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE)
components/DelimitedTable.tsx          a CSV/TSV file's Preview: virtualized table, gutter of file lines; a read slice too (firstLine / hasHeader)
components/ReadSnapshotViewer.tsx      one read call's slice in a right-panel tab: markdown, table, or source numbered from the offset (source styles shared with FileViewer)
components/TabBar.tsx                  file panel tab bar (file, terminal, subagent and read snapshot tabs)
components/TranscriptNotices.tsx       a message's cache and cost notice lines, the fold header's cache-miss text
```

## `hooks/`

```
hooks/useAgentSession.ts       messages, streaming, SSE, fork/navigate, reconciliation; built-in slash commands (/session, bare /mcp)
hooks/useWebCards.ts           web card list, claimed requests and fallback state
hooks/useExtensionUi.ts        extension dialogs, custom UIs and web cards, statuses, widgets and notices
hooks/useStreamingSelector.ts  one value of the streaming store (lib/streaming-message.ts): a chunk re-renders only its subscribers
hooks/useAudio.ts              completion sound + AudioContext unlock
hooks/useBgTasks.ts            polls GET /api/bg-tasks for the activity view and the panel button's running badge
hooks/useDragDrop.ts           chat drop zone: dropped files, folders marked
hooks/useFilesPlacement.ts     per-browser choice: the desktop sidebar's file browser below the sessions or in its own tab
hooks/useGroupDrag.ts          dragging a sidebar project group: mouse threshold, touch/pen long-press, auto-scroll, drop
hooks/useIsMobile.ts           responsive breakpoint
hooks/useHorizontalStrip.ts    a sideways-scrolling row with a hidden scrollbar: vertical wheel, current item kept in view (TabBar, Agents strip)
hooks/usePageHidden.ts         HIDDEN_PAGE_GRACE_MS; true once the page has been hidden that long (file watches pause)
hooks/useSessionUiState.ts     sidebar pins, archive, project order: optimistic writes in order, refetch on revision change
hooks/useOffscreenCollapse.ts  folds an expanded card once the reader has scrolled it out past the top of the scroll container, with the reader's view held by what they can see
hooks/useSidebarMotion.ts      the sidebar's fold and archive-view motion: phase, end fallback, reduced motion, what shows meanwhile
hooks/useStoredChoice.ts       one localStorage-backed choice, shared across components and tabs (Enter to send, files placement, terminal theme)
hooks/useKeyboardShortcuts.ts  Esc stops the running agent unless a field or nearer handler took it; Ctrl+Alt+N
hooks/useResizablePanel.ts     drag/keyboard panel size kept per key; persistClamp: false never saves a short window's clamp
hooks/usePrismLanguages.ts     usePrismLanguage(lang, enabled): load only the requested Prism language
hooks/useTheme.ts              theme state
hooks/useTerminalTheme.ts      the terminal's own dark/light choice (localStorage), apart from the app theme
hooks/useTerminalColumns.ts    measure the terminal columns an extension panel holds
hooks/useTurnNavigation.ts     measure a transcript's turns and jump to them, shared by the minimap and phone navigator
```
