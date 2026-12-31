# Pi Web (Bun)

[中文文档](./docs/README.zh-CN.md) | [日本語](./docs/README.ja.md)

> **This is a Bun-focused fork of [agegr/pi-web](https://github.com/agegr/pi-web).** It runs on [Bun](https://bun.sh) with no Node.js, `npm` or `npx` installed, and it has its own opinion about how a coding agent should read in a browser: a long command hands off instead of holding the turn open, a `read` call opens the exact slice it returned, the composer never changes what is under your finger, and a relay dropping its HTTP/2 stream no longer costs you the run. [Differences from upstream](#differences-from-upstream) says what still differs; [Bun setup](#bun-setup) gets it running. Everything else below is upstream's documentation.

Local browser UI for the [pi coding agent](https://github.com/earendil-works/pi). Pi Web uses the same local configuration and session files as pi, so you can browse and resume conversations, run agent turns, configure models and resources, and inspect project files from a browser.

**[Try the interactive demo →](https://agegr.github.io/pi-web/)** The real Pi Web UI runs entirely in your browser, with sample sessions, files and models. There is nothing to install; replies are pre-written and no model is called. That demo is upstream's build — this fork publishes none, so it will not show the differences listed below.

![Pi Web displaying a pi session with structured Markdown, tool calls, and project navigation](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## Features

- **A look of its own**: one amber accent and one glass material across the app, a full-bleed console instead of a card on one, and a serif wordmark with the mono kept for data.
- **Session workspace**: browse, resume, rename, export, and delete conversations grouped by project, with running state, context usage, cost, and compaction details.
- **Two ways to branch**: **New session** creates an independent session file from an earlier message; **Edit from here** creates a branch inside the current session.
- **Background bash tasks** (off by default): a long-running command hands off to a background task and comes back as a settled card instead of holding the turn open.
- **Background results that cannot be missed**: settled reports arrive as one batch that wakes the agent once, each keeping its own card, and `await_results` waits for the next one when nothing is waiting yet.
- **Reference another session**: type `#` in the composer, choose a conversation, and include its bounded transcript as historical context in your message.
- **Project file tools**: browse and upload files, inspect Git diffs, and preview source, Markdown, images, audio, PDFs, and DOCX files with automatic refresh.
- **A file row's own menu**: right-click a row of the project tree to put its path in the chat, download the file, undo its uncommitted changes, delete a file Git has never committed, undo a whole folder's changed files, or show it in the OS file manager with the file itself selected — nothing is drawn over the name while you hover it.
- **Reads and tables in the side panel**: a `read` tool call opens the exact slice it returned — Markdown rendered, or source with line numbers continuing from the read's offset — and a `.csv` or `.tsv` slice opens as a table with the file's own line numbers in the gutter.
- **Long files that stay readable**: the source view renders the lines around the viewport, so a large file scrolls without stalling, and Find searches every line rather than only what is on screen.
- **A project switch that opens the tree at once**: the folders you left open in a project are listed together when you come back to it, and the tree keeps showing what it already knows while Git works out in the background which entries it ignores.
- **Highlighted commands**: a shell tool card colours the command's tokens instead of showing it as one dim string, and keeps its `timeout` and its background flag beside it.
- **A `powershell` card that keeps its colours**: red and green arrive as colours rather than as `[7mError:[0m` letters, and a code that moves the cursor or clears a line shows nothing at all.
- **A spinner's frames stay off the card**: a shell tool's result is the row the animation ended on rather than every frame it painted — for the card, and for the model whose tokens those frames were spending.
- **Flat arguments on tool cards**: a tool call whose arguments are all plain values shows them as one row per argument instead of a block of JSON — nothing to count quotes through. One nested value takes the card back to JSON, because a row that hides a subtree is an argument you never see.
- **A diff that fits the screen**: an edit or applied patch opens as two columns, before and after — and on a phone, where two code columns leave no room to read either, as one column with each removed line above the line that replaces it.
- **A turn you can read in order**: the model's sentences stay on screen where it wrote them, each run of thinking and tool calls folds into its own "Process details" group, and the turn ends with one line of its own — its token counts, the files it changed, and a copy of everything it wrote.
- **Thinking in Markdown**: an opened reasoning block shows its headings, lists, tables and fenced code instead of the markup around them.
- **Shell variables that stay out of the math**: `$HOME` and `$PATH` in a sentence, and a Chinese sentence between two dollar signs, read as typed instead of turning into a formula.
- **Git worktrees**: switch checkouts from the sidebar while keeping sessions from the same repository grouped together.
- **Web-based configuration**: manage provider login and API keys, models, model tests, plugin packages, and skills without leaving Pi Web.
- **Phone access from any network**: `pi-web --phone-access` runs an EasyTier tunnel beside a password-protected server and prints a setup page whose code a phone scans, and the phone reaches this computer at its own `127.0.0.1` — no HTTPS and no router settings.
- **Code mode on, and a Tools page**: Code mode's choice, mode, tool-list budget and sandbox live under Settings › Tools, beside the names of the tools the open session offers.
- **English, Simplified Chinese, and Traditional Chinese UI**: Pi Web follows the browser language initially and provides a language switcher under **Settings › General → Language**.

## Bun setup

This fork targets Bun and needs no Node.js toolchain. Requires [Bun](https://bun.sh) 1.4.4 or newer; check with `bun --version`.

```bash
git clone https://github.com/brynne8/pi-web-bun.git
cd pi-web-bun
bun install
bun run dev
```

The development server starts at [http://127.0.0.1:30141](http://127.0.0.1:30141). The build, the production server and the dev server support Bun 1.4.4. Installed executable shims can still select Node.js, including on Windows; production diagnostic journals record the actual runtime. On a Bun that has not taken [oven-sh/bun#42759](https://github.com/oven-sh/bun/issues/42759)'s fix, `bun run dev` puts Bun under Vite and the method of a write request is dropped there, so every `POST` arrives as a `GET`; run `npm run dev` on Node.js there instead, or install a build carrying the fix with `bunx bun-pr 46528`.

There is no npm-published package for this fork; run it from a clone as above. `bun.lock` is gitignored, so `bun install` resolves fresh each time — and it stays out of the repository. The tracked `package-lock.json` is what CI installs from with `npm ci`, so a dependency change is recorded with `bun x npm install --package-lock-only` and committed.

If no model provider is configured yet, open the **Models** panel to sign in or add an API key. `~/.pi/agent` is created on first use.

### Development commands

```bash
bun install                            # install dependencies
bun run dev                            # dev server on 127.0.0.1:30141
bun run dev:lan                        # dev server on 0.0.0.0:30141
bun run build                          # production build into dist/
bun run start                          # serve dist/ on 127.0.0.1:30141
bun run test                           # the suite: bun test --isolate
bun check                              # typecheck
bun run lint                           # lint
```

Three notes on running the checks:

- `bun run test` runs the suite (`bun test --isolate`); `npm run test:node` is Node's own runner, which is what CI runs. Bun's runner needs no arguments and picks up every test file itself, where the glob arguments Node's runner takes are expanded by its shell. The flag is what makes one run mean what the other does: without it the whole suite shares one global and one module registry, so a file sees what its neighbours left behind — 31 red where `--isolate` is green, measured on the same tree. Likewise `bun check` replaces `node_modules/.bin/tsc --noEmit`, because the `.bin` shims carry a `#!/usr/bin/env node` shebang and fail without Node on `PATH`.
- **Both runners are supported here, and both are kept green.** `npm run test:node` on a real Node.js 22.19.0+ is the second opinion, and the only one upstream has, so it is the runner to compare after a rebase onto upstream. The two do not count alike — Node counts subtests and suites of its own accord — so compare failures, never totals. [docs/agents/tests.md](./docs/agents/tests.md) records what behaves differently under Bun and what to write instead.
- The whole suite passes under Bun's runner as well: every file under `app/`, `components/`, `hooks/`, `lib/` and `public/`. Where a behaviour can only be observed on one runtime the test says so and skips that half instead of failing — Bun's `fetch` ignores undici's global dispatcher, and Bun's `node:module` exports neither `stripTypeScriptTypes` nor `registerHooks`.

### Plugin installs on Bun

One setting, written to `~/.pi/agent/settings.json`:

```json
{ "npmCommand": ["bun"] }
```

The pi SDK reads it and adapts its install arguments per package manager (`npm`, `pnpm`, `bun`). Set it through the SDK (`SettingsManager.setNpmCommand(["bun"])`) rather than by hand-editing the file, so the lock pi takes on that file is respected. Pi Web reads that key for its own plugin update check and offers no control for it.

## Differences from upstream

Two kinds of difference. [Running on Bun](#running-on-bun) is what it takes to run without a Node.js toolchain. [Features this fork adds](#features-this-fork-adds) is the behaviour it ships on top of upstream, with one line on what upstream does where the two differ.

### Running on Bun

| Area | Upstream | Here |
| --- | --- | --- |
| Runtime | Node.js 22.19.0+ | Bun 1.4.4+ |
| Distribution | npm package, Docker image and macOS/Windows desktop apps | Run from a clone with Bun: no npm package, published image or desktop apps |
| Integrated terminal | Works via `node-pty` | Works via Bun's native PTY behind a small node-pty-compatible shim (see below, and [docs/terminal.md](./docs/terminal.md)) |
| SDK package resolution | `findPackageJSON()` from `node:module` | `findPackageManifest()` in `lib/pi-sdk-internals.ts` walks `node_modules` upward, because Bun implements none of `node:module`'s named exports |
| Home directory | `os.homedir()` | `$HOME` first, then the user database (`homeDir()` in `lib/home-dir.ts`), because Bun's `os.homedir()` ignores `$HOME` — the agent directory, the default cwd, the browser's root, `~` in a path, and the agent directory the HTTP dispatcher reads its timeouts from. On Windows `$HOME` is normally unset, so the database is what applies |
| HTTP proxy | undici's `EnvHttpProxyAgent` installed as the global dispatcher, which reads the proxy variables when a request starts | Bun's fetch consults no dispatcher and reads the proxy variables itself, so a saved address is written to `HTTP_PROXY` and `HTTPS_PROXY` for it to read, an address the process started with is left to whoever set it, and one `ALL_PROXY` serving both protocols is not offered, since Bun takes one proxy per protocol |
| Skills install | `npx skills add …` | `bun x skills add …` |
| Plugin update check | `npm view … version --json` | `bun pm view … version --json` |
| Test suite | Node's runner (`npm test`) | `npm test` runs Bun's runner (`bun test --isolate`), and `npm run test:node` keeps Node's. Both are green |
| Browser regression tests | Playwright Chromium (`npx playwright install --with-deps chromium`) | Playwright's Apple WebKit build: `npm run test:e2e:install` fetches it, and CI runs the e2e job inside Playwright's own image, which carries the matching WebKit and its Linux libraries; no Chromium binary is installed or launched here ([docs/agents/tests.md](./docs/agents/tests.md#e2e-playwright)) |
| Build toolchain | Next.js 16 (Turbopack; dev state and build output in `.next/`) | vinext on Vite 8/Rolldown, configured by `vite.config.ts` and `next-config.ts`: `bun run dev` keeps state in `.vinext/`, `bun run build` writes `dist/`, and `bun run start` serves it |
| Stopping the server | `next start` answers SIGINT/SIGTERM with `server.close()` and waits for the connections to end; an IPC channel also stops the server when its launcher dies | `bun run start` puts a parent observer (`bin/start-supervised.cjs`) in front of `vinext start`, which still answers no signal itself: the observer records the signal, forwards it to the server, and exits with the child's status once the cleanups settle (`lib/server-shutdown.ts`; [note](./docs/agents/sessions.md#stopping-the-server-libserver-shutdownts)). Bun has no child-process IPC, so if the observer itself is killed the server checks its recorded parent pid once a second and runs the same cleanup |
| Lockfiles | `package-lock.json` | `bun.lock` is gitignored; `bun-types` is recorded in the tracked `package-lock.json`, because CI's `npm ci` refuses a `package.json` the lock does not match |
| CI | `.github/workflows/ci.yml` on Node.js | One job runs lint and types, two shards cover the Node suite, and one WebKit job runs the core desktop and phone flows in Playwright's lockfile-matched image. Native imports avoid redundant test transpilation, and compact logs retain full reports as failure artifacts. Exact-lockfile dependency caches are separate for the host and that image. Pushes to `dev` also trigger CI; Bun checks stay local. Upstream runs its checks and browser scenarios serially within their respective jobs. ([Note](./docs/agents/tests.md)) |

**Terminal.** node-pty's native addon cannot keep the pty master fd alive under Bun: the fd is closed right after `spawn()`, the child reads EOF on stdin and an interactive shell exits before it can print a prompt ([agegr/pi-web#745](https://github.com/agegr/pi-web/issues/745), cf. [oven-sh/bun#7362](https://github.com/oven-sh/bun/issues/7362)). Bun's own PTY support (`Bun.spawn({ terminal })`) holds the fd for the process's lifetime, so `lib/terminal-bun-pty.ts` implements the small node-pty-compatible surface `lib/terminal-manager.ts` drives — spawn, `onData`, `onExit`, `write`, `resize`, `kill` and `pid` — and node-pty keeps serving Node.js and Windows. No polling reader, no fd lifetime hack, no extra dependency. Bun on Alpine also leaves the unused node-pty addon unloaded; upstream's plain `require()` can be hoisted by vinext into an eager import. ([Loading note](./docs/agents/client-platform.md#terminal-native-module-loading-libterminal-managerts))

**Skills and plugin checks.** `lib/node-cli.ts` maps the two read-only package-manager calls onto their Bun equivalents (`bun x` for npx; `bun pm view`, whose JSON matches npm's). Installs are left to the SDK's package-manager path, which the `npmCommand` setting above points at bun.

### Features this fork adds

Useful on the first run; none of it needs configuring unless the entry says otherwise. Each entry ends with what upstream does instead, for anyone comparing the two.

**A transcript that makes room instead of jumping.** A new message, a tool card, one more paragraph of reasoning: the conversation above it slides up over a few frames to give it room, and the view keeps up with a reply as it writes itself. Older history, a search hit and a reopened session still land where they are sent, in one frame. Upstream moves the transcript to the new tail in a single frame, so every arrival shifts the whole page by the height it brought. ([Note](./docs/agents/sessions.md#the-tail-is-followed-with-a-slide-libchat-lazy-loadts))

**A transcript that holds still while you scroll it.** Every row of a long session stays in the page, and the rows off screen skip their layout — the transcript no longer grows the work a mouse press costs as the session gets longer. Skipping is invisible: each row keeps the room it took, so folding one away and bringing it back moves nothing, not the words in front of you and not the scrollbar. Upstream lays every loaded message out, and the cost of that grows with the session. ([Note](./docs/agents/chat-transcript.md#rows-far-off-screen-skip-layout-hooksuseskipoffscreenrowsts))

**Cards you have scrolled past fold themselves.** A tool card, a run of thinking, a turn's process details: once you have read past one and no part of it is left on screen, it closes itself, and the page stops carrying the height of everything you opened on the way there. A card you can still see a piece of stays exactly as you left it, and one still ahead of you is left alone until you get to it. Nothing in front of you moves when a fold happens — the height leaves the document, not your screen. Upstream leaves a card open until you close it. ([Note](./docs/agents/chat-transcript.md#a-card-the-reader-scrolled-past-folds-itself-hooksuseoffscreencollapsets))

**Your messages stand out in the transcript.** In the default light and dark themes, your messages have a warm amber gradient. Other palettes keep their own message backgrounds, accents and syntax colours. File paths are underlined links. Collapsed tool calls sit directly on the page. Expand one to see its output against the same background as code blocks. Tool errors appear at the end of the row without a red outline. Fonts come from Google Fonts. Upstream tints the whole tool card neutral while running, green on success and red on failure ([#2064](https://github.com/agegr/pi-web/pull/2064)). ([Note](./docs/agents/design.md))

**Long-running commands in the background.** Expand a Bash call to read the full command in its header, with output directly below. Copy either separately. A shell command that passes two minutes hands off to a background task: the agent keeps working, and the command comes back as a finished card when it ends. Turn it on in **Settings → General → Background bash tasks**; it is off by default, and with the switch off the tool is upstream's bash tool exactly. Upstream would take background execution from pi itself rather than from the web wrapper ([#1132](https://github.com/agegr/pi-web/pull/1132)). ([How the hand-off works](./docs/agents/background-bash.md#two-ways-into-the-background))

**Everything this session is doing, in one rail panel.** With default widths, a fresh tab starts with chat alone below 960 px, adds the sidebar at 960 px and opens Activity too at 1600 px. The right panel grows from 320 to 640 px as space permits. Drag to set a preferred width; double-click the divider to reset it. Refreshing keeps your desktop panel toggles in this tab. Select an inline code path like `src/cart.ts` in chat to preview it. Switch between Activity and file preview without closing files. Close the current file with × at the end of the toolbar, or select the filename to switch or close other previews. Hover over an icon or focus it with Tab for its action. Panel hints stay clear of the file controls even with several previews open. Hover over the filename or open More for the full path. Locate expands the file tree to the exact previewed file. Reference inserts its path or selected lines into the draft. More holds display modes, wrapping, download, file details and sync status. With focus inside a preview, ⌘/Ctrl+A selects its content instead of the whole page, and Copy takes the file’s text without line numbers. Select a resident chat to open it in the conversation and sidebar; the arrow only expands its readings. Switching chats and background updates leave resident rows in place. The rail shows this chat's faults, reports, background commands and agents before resident sessions. Commands are grouped unfinished first, newest start first per group; only five show until expanded. Empty commands and results share one line. Matching filenames show the distinguishing directory below the name. Resident rows show title, project and state; expand for streams and the next idle check. Diagnostics expand from a connection summary. Upstream leaves a running command in its tool card and has no such activity view. ([Note](./docs/agents/background-bash.md#the-rails-activity-view))

**Chat workspace.** The desktop header shows the conversation title. More actions opens history, naming, system and tools without moving the header buttons. Select the model or the reasoning level beside it to change either directly. The reasoning menu opens just above its button on desktop and above the draft on phones. Nonzero shell exits show a red alert icon and exit code at the end of the command. Expand the command to see the original output. More controls expands to the left on desktop. On phones it opens a labeled list above the draft with tool preset, completion sound and context compaction. The compact reasoning menu and searchable Skills list scroll internally. Skills uses at most 40% of the screen until the phone keyboard opens. Then search and Manage skills share a row above the scrollable list. In Settings → Skills → Add skill, you can scroll to the last install button without losing the search field. Choosing a skill inserts the command before your draft without sending. The keyboard leaves the controls visible, and image attachments scroll sideways. The header carries the title whether the sidebar is open or hidden; upstream names the chat there only while its sidebar is hidden.

**Session details that fit beside a file.** Select the context reading to see tokens used and remaining, cumulative cost and cache hits. Widening the file panel rearranges these figures. More opens the system prompt, tool definitions or branches. Read the prompt as Markdown, expand XML sections by tag name, or search and copy the full text. Close with ×, Escape or a click outside. Full history opens in a new tab. Upstream switches between a single column on phones and three columns based on desktop window width. ([Details](./docs/agents/client-platform.md#chat-header-panels))

**Find a conversation in another project.** Choose a different project in Files to see just its conversations without leaving the current chat. Open a conversation or click × beside the project name to remove the filter. Your search terms and grouping stay in place. Switching worktrees within a project or letting Files follow a chat doesn’t apply the filter. Upstream changes the folder in Files without filtering conversations. ([Note](./docs/agents/session-sidebar.md#temporary-project-filter))

**Recent conversations and a file drawer.** The sidebar opens by date across projects. A chat joins Current work when you send to the model, it runs or it needs input. It stays until the server releases it, even after a refresh or in another tab. Opening a chat, starting a new one or writing a draft does not add it. Requests for input come first. Switching between these chats does not reorder them. New arrivals follow existing chats of the same priority. By project shows unassigned chats first, then pinned projects, then projects you visited most recently. Opening a chat, starting one or switching projects counts as a visit. Expanding a group and background output do not. Drag pinned projects or use Move up and Move down to arrange them. Yesterday’s rows show the time of day; older rows show the month and day. Search chats and projects above the list. Session buttons switch in place; Ctrl/Cmd-click or middle-click opens a saved chat in another tab. The whole project files row opens a drawer below the still usable session list. Switch projects inside the drawer or return to the session’s files without changing chats. The drawer pairs the project and worktree above Search, Terminal, Changes, Refresh and More. Search floats over the top right of the file tree. On phones, search and rename use the space above the keyboard. The other pane returns when you finish. Enter keeps the filter; Escape clears the query, then closes search. More holds upload and the ignored-files toggle. Right-click or long-press a file and choose New folder to create a folder beside it. On a folder, the same action creates a subfolder. The project name and empty tree space target the root. On phones, close the sidebar from its top right. Settings is next to New or, with the sidebar closed, in the chat header. Choose models and insert skills beside the message field. Both menus link to their settings. On desktop, extra controls expand to the left without covering the draft. New lists the current or last used project first. In a temporary directory, the first choice starts a new chat with the same files. Choose “Create a new temporary directory” at the bottom for separate files. A 2×2 grid below it lets you start a chat in up to four other recent projects. Choose “Find or create a project” for more options. With the phone keyboard open, project search stays in place as results change, and the directory picker keeps its confirmation buttons in view. Hover over “Work outside a project” at the bottom for details about file storage. The project picker puts browsing above recent projects and omits the first choice until you search. Chats without a project share one group. “Temporary” identifies a chat outside a project, not an expiration date. Date-view pins keep the same two lines as other chats. Search by name or path, or browse to create a folder. Upstream groups conversations by project and starts New in the current directory. ([Note](./docs/agents/session-sidebar.md#workspace-entry-and-files-drawer))

**A subagent appears in the rail, once.** A delegated run's row switches the chat to it or reads its transcript, so three children are one list in one place; the read-out's session list below gives a family's children no rows of their own, and the parent's detail sums its runs up in one line. Upstream has no such list: a subagent is the tool card that started it. ([Note](./docs/agents/subagents.md#agents-in-the-activity-view))

**What finished in the background says so, then gets out of the way.** An activity-view row names a finished command by the id its report uses (`bash-3f2a9b1c`) instead of echoing the command, says how it ended — a command that exited finished, whatever its code — and says whether the model has it yet: on its way, delivered, or taken. The row leaves thirty seconds after the result reached the model, so the list is only what nobody has picked up, and a click scrolls the transcript to its card. Upstream has no list of what finished. ([Note](./docs/agents/background-bash.md#notifications))

**Nothing that finished is invisible.** A background command or subagent run cannot report itself while the parent is mid-run. Settled reports arrive as one batch that wakes the parent once, each keeping its own card, and `await_results` waits for the next report when nothing is waiting yet while background work is still running. The wait is bounded: ten minutes by default, and a call can ask for up to an hour with `timeout`; a budget that runs out ends the wait, never the work. While results wait, it is reminded each turn. A result the model has already fetched with `get_result` leaves the batch as well. Upstream steers each report into the parent's running run as it settles, and otherwise delivers one message per report once the parent is idle. ([Note](./docs/agents/pending-notifications.md))

**One tool fetches any background result.** A finished background command or subagent run is fetched with `get_result`, by the id its report shows: a subagent's eight characters, or a command's `bash-3f2a9b1c` handle. A command's output reads like a file — its first lines, then an offset and a line limit for the rest — and a fetch counts as reading, so the report is withdrawn instead of arriving afterwards as well. Upstream's one fetch tool is `get_subagent_result`, named after the kind of result it takes, and a result it hands back is still steered in as its report. ([Note](./docs/agents/get-result.md))

**Crash evidence that survives a stopped server.** Production starts keep local diagnostic journals when terminal output is gone. They record runtime identity, process relationships, resource trends and session/stream counts; a parent observer saves child exit status separately. On restart, unfinished journals flag interrupted runs. Journals rotate automatically and omit conversation content and credentials. Upstream starts the production server directly and keeps no persistent crash journal. ([Note](./docs/agents/sessions.md#persistent-runtime-diagnostics))

**A run that survives a dropped stream.** Some relays cut the HTTP/2 stream mid-response, and the run dies there with the answer half-written; one that is timing out to its origin answers with nothing but `522 status code (no body)`. pi's own retry table covers the common wordings since 1.4.0, and this fork adds the ones it still misses along with that 522, with pi's own attempt limit and backoff, still treating a Stop you pressed, a quota refusal and a full context as fatal. Upstream would rather the browser retry exactly what pi in a terminal retries ([#1134](https://github.com/agegr/pi-web/pull/1134)). ([What is retried and what is not](./docs/agents/sessions.md#agentsession-lifecycle-librpc-managerts))

**Shell commands you can read at a glance.** Each Bash card starts with the same status square as other tools. Another square marks each subsequent command. The command name is bold in the theme’s text color; flags and strings keep their syntax colors. The single-line command expands in place, with its timeout above the output. A merged run keeps its tool name. A command the model asked to run in the background carries a `(background)` marker. Upstream shows the command's text in the argument rows as it streams ([#1396](https://github.com/agegr/pi-web/pull/1396)) and keeps the card otherwise unstyled ([#1135](https://github.com/agegr/pi-web/pull/1135)). ([Note](./docs/agents/sessions.md#tool-execution-events-on-the-sse-stream))

**A redundant `cd` never reaches the card.** A `cd` to the session's own directory is taken off a shell command before it runs, so the card shows `make` where the model wrote `cd ~/repo && make`. The prefix leaves the session file and the model's own history too, which is where it kept being copied from. A `cd` into a subdirectory stays. Upstream runs and shows the command exactly as the model wrote it. ([Note](./docs/agents/tools.md#tool-selection-and-built-in-extensions))

**A spinner's frames are not output.** A command that animates — an installer, a progress bar, a test runner's counter — repaints one row instead of writing new ones, and captured output keeps every frame it drew. A shell tool hands the card and the model the row the command ended on, so `npx skills add …` reads as its final `Repository cloned` rather than as its cloning spinner over and over down the page. Plain output, colours and every other tool's result are left exactly as they came. Upstream removes the escape sequences instead, which leaves all that frame text joined into one line ([#1764](https://github.com/agegr/pi-web/pull/1764)). ([Note](./docs/agents/tools.md#a-shell-commands-redrawn-frames-are-not-output-libansi-overwritets))

**Shell commands run in zsh on a Mac.** Every command a session runs — the model's, the ones you type with `!`, and pi's own bash tool — executes in zsh on macOS instead of the bash 3.2 the system ships, so a command behaves the same in the chat as in your terminal. A `shellPath` in pi's settings, global or per project, still chooses the shell; on Linux and Windows nothing changes. Upstream runs commands in `/bin/bash` unless a settings layer says otherwise. ([Note](./docs/agents/tools.md#settings--tools))

**The `!` command runs in the shell your session picked.** On Windows the PowerShell switch makes the session's shell tool PowerShell, and a command you type with `!` now runs in PowerShell too — the same shell the model's commands use — so `ls`, `Get-ChildItem` and pipes behave as in your terminal, and they run whether or not Git Bash is installed. With the switch off, and on every other platform, `!` keeps running bash at your `shellPath`. Upstream runs a `!` command in bash on every platform, so on Windows a PowerShell session typed `!` into a bash it may not have. ([Note](./docs/agents/tools.md#settings--tools))

**The machine the session runs on, in the prompt.** Every session's system prompt carries a `<platform>` section naming the operating system — on Linux the distribution, its libc and WSL, where `process.platform` says only "linux" — its architecture and kernel, and the shell the user's terminal uses, resolved through its symlink so `/bin/sh → busybox` reads as ash rather than bash. On a Mac that is `macOS (darwin, arm64)` and `zsh (/bin/zsh)`. It ships with Pi Web and needs no extension to install; a line the machine cannot answer is left out. Upstream's prompt names no platform, so a model writes commands for whichever one it assumes. ([Note](./docs/agents/tools.md#settings--tools))

**A path in a tool card reads from the project.** An `edit`, a `write` or a diff's file header names the file from the directory the session runs in — `src/x.ts` where the model wrote `/Users/you/repo/src/x.ts` — so the leading folder that never changes stops taking the card's width. Only a path under that folder is shortened: a sibling folder that merely shares the prefix, a path outside it, and the arguments a card shows expanded stay exactly as the model wrote them. Upstream shows every path as it was written. ([Note](./docs/agents/sessions.md#tool-execution-events-on-the-sse-stream))

**A `powershell` card shows its colours.** PowerShell paints its own output whether or not a terminal is watching, and the card printed those escapes as letters — `SQLite[7mError:[0m no such column` — because the character that opens an escape draws nothing. Now red and green say which test failed, and inverse video, which is how `bun test` prints its `(fail)`, comes back as a chip. A code that moves a cursor or erases a line shows nothing. The base colours follow the theme you picked. Upstream shows a tool's output as plain text, as pi in a terminal does. ([Note](./docs/agents/sessions.md#a-powershell-card-draws-its-outputs-colours-libansi-textts-componentspowershelloutputtsx))

**Read a file's slice beside the conversation.** Click a completed `read` card to open a read-only snapshot in File preview. For partial reads, a strip above the scrolling content shows the original line range and actual line count. Use the filename menu to switch snapshots or × to close one. The preview shows exactly what the call returned: Markdown rendered as Markdown with its Source one click away, source numbered from the line the read started on, CSV and TSV as a table with the file's own line numbers. When a Markdown slice starts at line 1 and includes the full YAML front matter, the preview shows it in a separate card and preserves line breaks in field values. It shows what the model was given, not the file as it stands now — nothing is fetched or re-read. The card keeps its header and gives the text to the panel. Upstream keeps a read's output inside the card and uses its delimited table in the file viewer ([#1136](https://github.com/agegr/pi-web/pull/1136), [#1150](https://github.com/agegr/pi-web/pull/1150)). ([Note](./docs/agents/sessions.md#a-read-card-opens-its-slice-in-the-right-panel-toolcallblock-componentsreadsnapshotviewertsx))

**Line numbers outside the code's scroller.** Scrolling a wide line sideways in the right panel keeps the line-number gutter where it is. In the source view the sideways scrollbar runs under the code only, never across the numbers. The code is a step smaller than upstream's, and the Source view, the Diff view and the read-snapshot panel all move with it. Upstream pins its numbers too ([#1200](https://github.com/agegr/pi-web/pull/1200)), but inside the code's own scroller, so its sideways scrollbar still runs under them. ([Note](./docs/agents/files-and-access.md#the-line-number-gutter-beside-the-code))

**A long file scrolls and stays colored.** The source view renders the lines around the viewport instead of all of them, so a file of any size scrolls without the tab stalling, and the lines on screen stay syntax-highlighted however long the file is. Find in file — the toolbar's magnifier or ⌘/Ctrl+F with the viewer under the pointer — searches every loaded line, not only the rendered window, and scrolls a match into view even when it sits far below. Upstream renders every line and stops highlighting past a thousand lines. ([Note](./docs/agents/files-and-access.md#long-files-a-window-of-lines-and-find-across-all-of-them))

**A JSON file opens indented.** A `.json` file in the file viewer is shown pretty-printed with two-space indentation, and Find and Copy work on that indented text; a truncated or unparsable file and a JSONL file stay as written. Upstream shows the bytes as stored. ([Note](./docs/agents/files-and-access.md#source-view-languages))

**Coming back to a project opens its tree at once.** The folders you left open there are listed together when you switch to it, instead of one level after another as each parent's listing arrives, and a folder keeps showing what it last listed while Git works out which entries it ignores, so a listing never waits on a folder the tree already knows. A folder that went missing meanwhile is dropped without a trace. Upstream restores a tree level by level and holds each listing until Git has answered for it. ([Note](./docs/agents/files-and-access.md#when-the-file-tree-reloads))

**Controls that stay put during a run.** Stop sits in the composer beside Steer and Follow-up, and the row below the input has one layout whether a run is live or finished — nothing you are about to click turns into something else when the run ends. Stop stays available while you type a `!` command. When no models are available, the composer offers one action to set one up. The model and skill icons match Settings; a paperclip accepts files, a picture accepts images only. Keyboard focus reveals message actions. On touchscreens, copy replies directly and open More on your own messages for copy and branch actions. Upstream takes its tools and compact controls out of that row while a run streams and puts them back when it ends, beside Stop's own slot, and guards against the click made just after a run ends ([#1131](https://github.com/agegr/pi-web/pull/1131)). ([Note](./docs/agents/sessions.md#composer-action-row-nothing-moves-under-the-pointer-at-a-run-boundary))

**A stop answers what you queued.** Stop ends the run, and a message still waiting to be steered is sent to a run of its own, so the model replies to what you wrote. The queue empties before the run stops, so nothing lands in a dying run, and a recalled prompt keeps its attachments. A second Stop, with the queue now empty, ends everything. Upstream's Stop takes back a prompt parked behind a compaction ([#1426](https://github.com/agegr/pi-web/pull/1426)) or a send the server never received ([#1457](https://github.com/agegr/pi-web/pull/1457)), and since [#1576](https://github.com/agegr/pi-web/pull/1576) it clears pi's queue too and hands the texts back to the composer, where they wait to be sent again. ([Note](./docs/agents/sessions.md#stop-and-the-messages-still-queued-librpc-managerts-hooksuseagentsessionts))

**A stop takes back a message the model never answered.** Press Stop on a run that produced nothing at all — no word, no reasoning, no tool started — and the message comes back to the input box with the conversation put back to before it: nothing sits in the transcript unanswered. A run that had begun thinking is an answer that started; Stop there only stops it. The abandoned prompt stays in the session file for the branch switcher. Upstream leaves the message there with an empty reply under it, and editing from that message starts a branch beside the one you are on. ([Note](./docs/agents/sessions.md#stop-and-the-prompt-that-got-no-reply-librpc-managerts-hooksuseagentsessionts))

**Reopen a session on the branch you picked.** Select an older branch tip and switch to another session. When you come back, the same conversation opens, even if the session went idle and you never sent another message. If an extension cancels the switch, the conversation stays where it was. Upstream shows the requested branch before pi confirms the move and reopens the file at its last entry ([135b2509](https://github.com/agegr/pi-web/commit/135b2509)). ([Note](./docs/agents/sessions.md#in-session-branching-waits-for-the-run))

**Compaction can reuse a warm prompt.** Main and side chats attempt one handoff request for every compaction, including overflow recovery and `/compact` with your own instructions. OpenAI Responses reuses the earlier system prefix when available. Only a caught handoff error falls back to the native summarizer. If the handoff fails, the compaction card includes its billed usage alongside the fallback. Before an ordinary chat sends a provider request that is already at the compaction threshold, Pi Web also gives pi one chance to compact it; if that does not bring the request below the safe budget, the oversized request is stopped locally instead of being sent. Upstream sends a separate text transcript for each summary and can continue with the original request after an unsuccessful threshold compaction. ([Note](./docs/agents/sessions.md#cached-automatic-compaction))

**A compaction re-reads the prompt text files.** Compact the conversation and the session reads `APPEND_SYSTEM.md` and the `AGENTS.md` files again, so text you edited while it ran reaches the next request. A run that follows no compaction sends the request it would have sent, so a provider's prompt cache keeps hitting. Upstream keeps the prompt the session started with until you type `/reload` or start a new session. ([Note](./docs/agents/sessions.md#a-compaction-re-reads-the-prompt-text-files-libprompt-sourcests-librpc-managerts))


**What the model wrote stays on screen; only the workings fold.** A turn renders as segments: its sentences stay where they were written, and each run of thinking and tool calls between them folds into its own "Process details" group. With reasoning hidden, groups count only the messages you can open and empty groups disappear. A row of the same tool counts itself once ("bash ×4"), and its calls open one step inside that row. One footer below the last group gives the turn's token counts and time, the files it changed and a Copy of everything it wrote; a run that stopped on a provider error or an output limit says so just above it ([#906](https://github.com/agegr/pi-web/issues/906)). Upstream folds a turn's workings into one Process details group, and keeps the counts, the changed-file list and the failure notice on the answer message itself. ([Note](./docs/agents/sessions.md#a-turn-shows-every-word-it-wrote-only-the-workings-fold-processdetailsgroup-componentschatwindowtsx))

**A chip shows what this turn did to that file.** Click a file in a turn's footer and the right panel opens that file's own change: the line the turn took out beside the line it put in, drawn from the patch its `edit` or `apply_patch` call reported, and several calls to one file merged into a single diff. It is not the file against HEAD, so it reads the same after a commit and never carries an earlier turn's work; a `write`, which has no old content to diff, shows the whole file it wrote instead. Upstream opens the plain file there. ([Note](./docs/agents/sessions.md#a-chip-opens-what-this-turn-did-to-that-file-componentsturnfilechangesviewertsx))

**A subagent's report reads as Markdown.** The result of an `Agent` or `get_result` call renders its headings, lists, tables and fenced code as such, at the card's own size, instead of showing the markup the child wrote. Every other tool's output stays raw text, where a `*` or a `#` is a character and not a heading. The report reads the same as it does in a background run's notification and in the child's own tab, which rendered Markdown already. Upstream prints the report verbatim. ([Note](./docs/agents/subagents.md#the-report-on-screen))

**Thinking reads as Markdown.** An opened reasoning block runs through the same Markdown pipeline as an answer: its headings, lists, tables and fenced code render instead of showing their markup, and a path written as a link opens in the app. It stays at the card's own compact size. Its formulas are the exception: `$…$`, `$$…$$` and a `` ```math `` fence stay exactly as the model wrote them. Upstream prints the block as plain text, cut into pieces once it grows long ([#1196](https://github.com/agegr/pi-web/pull/1196)). ([Note](./docs/agents/sessions.md#thinking-renders-as-markdown-at-the-cards-own-size-thinkingblock-componentsmessageviewtsx))

**A subagent call carries no file list.** `Agent` takes `subagent_type`, `prompt`, `description`, `run_in_background`, `resume`, `model` and `isolation`, and nothing else: which files to look at are named in the `prompt` and opened with the subagent's own `read`. Its thinking level, turn limit and whether it inherits the conversation come from the profile, and a level rides inside the model reference as `x:high`. Upstream keeps an `input_files` list on the call, beside the profile-owned parameters it took from the same PR ([#1138](https://github.com/agegr/pi-web/pull/1138)). ([Note](./docs/agents/subagents.md#what-the-model-may-choose-when-spawning-a-subagent))

**A subagent runs in the background by default.** `Agent` hands the task over and returns while the child works; its report arrives when the run ends. A call asking for `run_in_background: false` waits for the result instead, for up to `wait_timeout`, and a profile can make that foreground default its own. The `explore` and `plan` profiles ship that way, so the mapping and the plan arrive before the work that needs them. Upstream starts every delegated run in the foreground unless the call asks for the background. ([Note](./docs/agents/subagents.md#what-the-model-may-choose-when-spawning-a-subagent))

**One file of instructions the subagents read too.** An `APPEND_SYSTEM.md` — `~/.pi/agent/APPEND_SYSTEM.md`, or `.pi/APPEND_SYSTEM.md` in a trusted project — is appended to the system prompt of the main session and of every subagent it delegates, an isolated worktree run included, ahead of the profile's own prompt. The project file answers while its folder is trusted, the global one otherwise. Upstream appends it to the main session only, never to a subagent. ([Note](./docs/agents/subagents.md#instructions-a-child-shares-with-its-parent))

**A tool call that names a field the tool does not have is refused.** A call naming a field the tool's schema does not declare is stopped, and the answer names the field it invented and points at that tool's definition, served at `/api/tool_schema/<tool>` — the same definition the tools menu shows, so a model that lost it reads the fields instead of guessing. Only the names are checked: a declared field's value is left to pi's own validation, and a tool whose schema leaves its fields open is called as before. Upstream passes the extra field through untouched, so the call runs and the field does nothing. ([Note](./docs/agents/tools.md#tool-selection-and-built-in-extensions))

**A subagent's last turn cannot keep working.** A profile's `max_turns` grants one final turn with every tool taken away, so its single request can only write the answer; a turn that ends in silence gets one more such attempt before the run fails, naming the limit and keeping whatever the child had written. The tools return when the run settles, and a resumed child is told so in a message only the model reads. A `resume` counts the budget from zero, so each run gets the profile's whole allowance. Upstream's wrap-up turn keeps every tool, and since [#1755](https://github.com/agegr/pi-web/pull/1755) it counts a resumed run's budget from zero as well. ([Note](./docs/agents/subagents.md#built-in-subagents))

**A request with no tools declares none.** A chat-completions upstream reads an absent `tools` field as "no tools", and a strict one refuses an empty array outright: `400: tools must not be an empty array`. pi's client sends that empty array whenever a request declares no tool while the conversation already holds tool calls, so a subagent's tool-less final turn, or a chat left on **No tools** after it used tools, died on the request instead of answering. Here the field is left out. Upstream sends the empty array to every relay. ([Note](./docs/agents/tools.md#tool-selection-and-built-in-extensions))

**Delegation rules stand on their own.** The instruction to delegate work worth a session of its own ends the system prompt as a `<delegation>` block of its own; the same sentence leaves work that a few tool calls finish with the parent, and a rule states that a delegated result is checked before anything builds on it. It gives `explore` and `plan` rules — `explore` to map an unfamiliar codebase or code a change ripples through; `plan` for a task whose steps need thought before work starts, in the foreground, never alongside that work — and lists any other enabled subagents by name. It also states how many subagent runs the session lets through at once, the rest waiting in the queue. It rides on every prompt, forced prompts included, and the **System** panel shows it. Upstream ships delegation advice as the tool's prompt guidelines in Pi's flat `<rules>` list. ([Note](./docs/agents/subagents.md#delegation-policy))

**A delegated run the model can stop.** `abort_subagent` lets the agent that started a subagent end one it no longer wants, and a run it stopped does not report back; a Stop on the parent leaves a background run alone. A Stop you press in the child's own chat is reported as yours: not finished, do not resume it and do not start another subagent for that task. A Stop that took queued messages back hands them to the next run, with its parent told nothing. Upstream writes the same stop as a call no screen makes, and its three subagent tools include nothing that ends a run. ([Note](./docs/agents/subagents.md#stopping-a-run))

**The model can look up its own background work.** One `list_bg_runs` call lists this session's background commands and delegated subagents in one TSV — id, kind, state, last activity, description — live runs first, then bad exits from the last hour, and a subagent's row naming the profile that ran it. It never waits, starts or fetches a result, so looking up a forgotten run does not wake it. Everything it leaves out is counted in one line, which `status` asks for. Upstream gives the model no way to list a session's subagents, and none for its background commands. ([Note](./docs/agents/bg-runs.md))

**A subagent answers to its short id.** Every report, stop answer, steering answer and run row names a subagent by the last eight characters of its session id, and `Agent`'s `resume`, `get_result`, `steer_subagent` and `abort_subagent` take that form as well as the full one. A session id's tail is the only part that tells two runs apart and the only part worth copying between calls. Two runs sharing a tail are refused, never guessed between. Upstream prints the full UUID and accepts only that. ([Note](./docs/agents/subagents.md#short-subagent-ids))

**Built-in subagents follow the session's Code mode.** Explore, Plan and General purpose spawn with the Code mode the parent session is running under, instead of always calling tools directly, so a session that has Code mode on does not lose it the moment it delegates. Their tool permissions are unchanged and the profiles stay read-only, though a same-name file on disk still replaces one. Upstream ships all three with Code mode off, and its Subagents page has had a per-profile Code mode switch since [#1097](https://github.com/agegr/pi-web/pull/1097), off until you turn it on. ([Note](./docs/agents/subagents.md))

**The read-only built-ins stop and report.** `explore` and `plan` ship with a turn budget, so a delegated run that is still looking stops, writes up what it found and reports instead of running until its context fills; `general-purpose` edits and runs checks, so it gets a larger one. The same budget is what the Agents panel fills in for a new agent, and a same-name file on disk changes a built-in's. Upstream ships all three without a budget. ([Note](./docs/agents/subagents.md#built-in-subagents))

**A subagent's report is not summarised away.** A child session that ends its run by writing an answer is not compacted at that moment: the report reaches its parent with no summarising request in between. A `/compact` in the child's own chat and recovery from a context overflow still compact, and the next prompt to the child compacts before that run starts. Upstream checks a subagent's context after every message like any other session, so a child that filled its context pays for a summary of the run that just answered before reporting it. ([Note](./docs/agents/subagents.md#compaction-held-while-the-child-writes-its-report))

**A subagent you answer yourself is still a run.** Type into a subagent's own chat and its run is recorded like any `resume`: the rail's Agents section shows it running, `get_result` waits on it, the result lands in its transcript, and its parent gets the completion report. This is the way back after a restart cut a child off: send it a line, and the state stops lying. Upstream settles a run a restart cut off once a turn in that child's chat ends, but a prompt typed into a child otherwise stays outside the subagent record: no running status while it works, and no report to its parent. ([Note](./docs/agents/subagents.md#built-in-subagents))

**A side chat is a command, not a button.** Type `/btw` and this session is forked into a side chat that opens in the right rail, with whatever follows the command as its first message; `/btw` alone opens an empty one. It runs while a turn streams, because the fork is a copy of the file and the agent never sees it. Upstream also starts one from a Side chat icon in the composer, from New side chat on its Agents popover, and from the selected-text popover ([#1469](https://github.com/agegr/pi-web/pull/1469)). ([Note](./docs/agents/side-sessions.md#creation))
**A side chat has no tools at all.** `/btw` forks this session into a chat beside it that answers from the conversation you already have and nothing else: it cannot read a file, run a command or change anything, and the model is told so before its first message rather than left facing an empty tool list. The side chat's own extensions, skills and context files still load, so a plugin's prompt additions and provider models stay. Upstream sends the parent's read-mostly built-in tools to a side chat and runs them, `codemode` with them when the parent ran it. ([Note](./docs/agents/side-sessions.md#tools-and-prompt))

**Shell variables stay out of the formulas.** A single `$` needs nothing but a matching `$` further along to open a formula, so a message about `$HOME` and `$PATH` reads as math italics, and a Chinese sentence between two dollars does too. This fork reads what sits between the delimiters — a shell variable's name, punctuation only CJK text has, several CJK letters — and leaves that text as written, while `$E=mc^2$`, `$PV=nRT$` and a short CJK variable name stay formulas. Upstream runs remark-math as written: any two `$` open a formula and nothing between them is read ([remark-math](https://github.com/remarkjs/remark-math)). ([Note](./docs/agents/sessions.md#math-delimiters-and-prose-that-only-looks-like-a-formula))

**A bold URL stays bold.** When a model writes `**http://192.168.1.1:8080/**（已确认）`, the auto-linked URL takes the closing `**` as path characters, so the stars show as text and the link itself carries them. This fork peels that closing run back off the URL and puts the link inside the bold the writer asked for; with no matching opener right before the link the URL stays exactly as written, so a path that genuinely ends in stars is untouched. Upstream renders it as GitHub does: stars outside the URL and inside the link ([github/cmark-gfm#377](https://github.com/github/cmark-gfm/issues/377)). ([Note](./docs/agents/chat-transcript.md#a-bare-url-and-the-emphasis-around-it-libmarkdownts))

**A changed file's own Revert.** Right-click a row of the project tree or of the changes list: **Revert changes** puts it back to what Git last committed, staged changes included, and for a file Git never held the item is **Delete file**; a folder's item covers every changed file under it and its question counts them, the ones it deletes included. Recovering any of them by hand means a terminal. Upstream's row menu carries insert, download, reveal, rename, new folder and delete, and no way to undo a change ([#907](https://github.com/agegr/pi-web/pull/907)). ([Note](./docs/agents/files-and-access.md#a-rows-own-actions))

**A delete takes what the session filed elsewhere.** A subagent that ran isolated works in a git worktree, so its transcript is filed under that worktree's path, in a session folder of its own. Deleting the parent reads the whole session root for such a child, takes it with the parent, and re-points what stays at the nearest ancestor still there. What the delete leaves empty goes too: the folder it emptied, and the sidebar's place and name for a project folder you removed outside the app. Upstream searches for a session's children, and for what to re-parent, only in the folders the deleted files sat in. ([Note](./docs/agents/sessions.md#session-sidebar-project-groups-pins-and-archive))

**A worktree knows the trust you gave its repository.** An isolated sub-agent runs in a git worktree, as does every checkout opened from the sidebar: the project's `.pi/` files come with it, but the folder sits beside the repository, where walking up the path finds no decision, so it read as Restricted mode — no project extensions, skills, settings or MCP servers. A checkout with no decision takes its main checkout's, refusals included; one written for the worktree still wins. Upstream trusts by path alone, so every worktree asks again, and a delegated child runs on its parent's decision ([#1613](https://github.com/agegr/pi-web/pull/1613)), which says nothing for a checkout you open yourself. ([Note](./docs/agents/files-and-access.md#worktrees-and-project-grouping))

**A checkout Git stopped halfway through removing stays in its project.** An interrupted `git worktree remove` deletes the checkout's `.git` pointer first, leaving a folder of the repository's files that Git no longer answers for, so the session that ran there read as a project of its own — a row beside the repository that was never a project. This fork infers the repository from the folder's place beside it, as it already did for a checkout whose folder is gone. Upstream groups a worktree back only once its folder is missing. ([Note](./docs/agents/files-and-access.md#worktrees-and-project-grouping))

**A name you set survives the Generate title button.** Naming a session yourself — in the sidebar, or with `/name` — and then pressing Generate title leaves your name alone: the button says it kept your name. A name the app cannot attribute to itself is kept the same way, so one the pi TUI set, an extension set, or one an older build named is kept too. Only a session with no name, or one Generate title named itself, gets a new one. Upstream writes the model's title over whatever the session was called. ([Note](./docs/agents/sessions.md#auto-naming-never-replaces-a-name-a-person-set-post-apisessionsidauto-name))

**Code mode is on, with a Tools page of its own.** A session starts with Code mode available — the model writes a short script that calls tools — unless your settings say otherwise, and one page owns it: Always on or Automatic, whether the built-in tools stay declared beside it, how many tokens its tool list may spend, the sandbox self-test, and the names of the tools the open session offers. A server's own exposure stays beside that server. Upstream keeps Code mode off until an MCP server turns it on, its settings sit on the MCP page, and its built-in tool switches sit in Settings › General. ([Note](./docs/agents/tools.md#settings--tools))

**The history sidebar opens without waiting for every transcript.** When you reload the page or follow a session link, the sidebar uses its first lightweight list to find your conversation, and its running poll holds that list until it has answered instead of replacing it with a full scan. A row whose details the scan still owes is asked for again until they land, rather than once. Upstream holds its first summary list the same way ([#1755](https://github.com/agegr/pi-web/pull/1755)); it asks for the missing details once. ([Note](./docs/agents/sessions.md#running-state-polling--reconciliation))

**Older pages reuse work from the open conversation.** As you scroll back through a long session, pages on the same branch reuse the turn numbering and model settings already read for that branch. The minimap keeps the same turn numbers as earlier messages arrive, including around compaction and extension-started turns. Upstream rebuilds the entry lookup and walks back through the earlier history for each page. ([Note](./docs/agents/sessions.md#loading-older-history-componentschatwindowtsx))

**The Git list asks its three questions at once.** The sidebar's Git list is read from Git on every reload, so it shows the tree as it is now. The repository root, the status listing and the line counts go out together rather than one after the other, and an untracked file's lines are counted once and remembered while its size, times and inode say nothing has changed. Upstream waits for the repository root before asking the other two, and counts every untracked file's lines again on every reload. ([Note](./docs/agents/files-and-access.md#when-the-file-tree-reloads))

**A replaced refresh stops reading.** When a newer reload replaces one that is still scanning, the older scan ends there instead of running to the end of a listing nobody will read: the Git children it started are killed, not left to finish. And these read-only calls never take `.git/index.lock`, so a `git add` or `git commit` in a terminal is not refused because the page was reading the tree. Upstream lets a replaced scan finish, and its listing holds the index lock while it runs. ([Note](./docs/agents/files-and-access.md#when-the-file-tree-reloads))

**A file's diff asks about that file alone.** Clicking a row of the changed list opens its diff without the repository being inventoried first: the answer is read from Git's own records of that one path — its content against the last commit, what was staged for it, whether it is tracked or ignored — rather than from a listing of every file in the folder. A rename is still shown with the name the file had, and a deleted, conflicted, ignored or never-committed file answers as it did before. Upstream reads the whole repository's status listing before it answers one file's diff. ([Note](./docs/agents/files-and-access.md#a-changed-files-diff-get-apigitdiff))

**The System panel shows the prompt the model gets.** The **System** panel lists the whole system prompt, and a plugin that rewrites it is part of that text: the plugin's own words show up where the model reads them, not only in the plugin's file. Upstream replays Pi's own sections from the transcript, where a plugin's forced prompt never appears — pi sends it for the run and keeps its own sections in the transcript. ([Note](./docs/agents/sessions.md#the-system-panel-shows-the-prompt-the-model-receives))

**Whatever tab the rail holds, you can drag it into order.** Drop a tab onto another and the rail keeps that order for the page — a file beside the terminal you opened it from, the side chat you are reading ahead of the sub-agent that finished. Every kind of tab this rail carries takes part: files, terminals, sub-agents and side chats, one read's slice, the task list and one task's log. Drag rows in the filename menu or tabs in other views. Activity stays outside this order. Upstream reorders its file, terminal and sub-agent tabs the same way ([#1511](https://github.com/agegr/pi-web/pull/1511)); its panel has none of those other three kinds. ([Note](./docs/agents/background-bash.md#the-rails-activity-view))

**Side chats come back with their chat; the rail's transient tabs don't.** Switch conversations and the rail shows only that session's side chats; come back or reload and the same set returns, with the tab you had in front. A side chat forked while you had moved on is saved under its own parent, not beside whatever is on screen. A read's slice and a task's log never join the restore, and a closed side tab leaves you on the activity view. Upstream restores its side tabs for its own panel ([#1512](https://github.com/agegr/pi-web/pull/1512)), with no activity view to land on and no read slice to leave out. ([Note](./docs/agents/side-sessions.md#panel-and-switcher))

**An extension's colours and a command's colours are two sets.** What an extension prints is drawn in pi's own palette theme, in the terminal's light and dark values, so a coloured status, widget or custom panel reads the same on this design as under a chosen palette and stays legible in either theme. A shell command's output keeps its own colours, mixed toward the theme's ink so they sit inside the card instead of on top of it. Upstream colours those same extension calls ([the same way](https://github.com/agegr/pi-web/commit/da6d538a)) and has one set, because it prints no command output in colour. ([Note](./docs/agents/design.md#one-stylesheet-imported-last-appnew_designcss-applayouttsx))

**Images from any folder render in a chat.** A Markdown image or clip naming a path outside the project folders shows up instead of breaking: reading a file to render it never asks the file allow-list, whether it is drawn in a transcript, a file preview or a skill. Listing folders, writing, moving and deleting files stay inside the session folders. Upstream refuses the read outside its allow-list, so the picture appears as its alt text. ([Note](./docs/agents/chat-transcript.md#local-media-in-markdown-componentsmarkdownbodytsx))

**A phone reaches Pi Web on any network.** `pi-web --phone-access` runs an EasyTier tunnel beside the password-protected server and prints a setup page whose code a phone scans; the Pi Web app for Android or the EasyTier app then holds this computer at the phone's own `127.0.0.1` — no HTTPS, no router settings. Upstream ships the feature inside its desktop apps only ([#2361](https://github.com/agegr/pi-web/pull/2361)), in neither the npm package nor Docker; here the CLI runs it and the npm package ships it. ([Note](./docs/agents/phone-access.md))

## Quick Start (upstream, Node.js)

### From npm

Pi Web requires Node.js 22.19.0 or newer. Check your version with `node --version`, then run:

```bash
npx @agegr/pi-web@latest
```

The CLI opens a browser after the server is ready. If it does not, open [http://127.0.0.1:30141](http://127.0.0.1:30141). Pi Web listens only on `127.0.0.1` by default.

To install the `pi-web` command globally:

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

Commands:

```bash
pi-web version          # print the installed version
pi-web status           # list running servers
pi-web stop [--port N]  # stop a running server
pi-web open [--port N]  # open a running server in the browser
pi-web update [--check] # update a global npm install
```

To update, run `pi-web stop`, then `pi-web update`. To uninstall, run `npm uninstall -g @agegr/pi-web`.

## Configuration

Options of the `pi-web` command. A command-line option overrides its environment variable.

| Option or environment variable | Purpose | Default |
| --- | --- | --- |
| `--help`, `-h` | Print startup options and exit | — |
| `--port <port>`, `-p <port>`, or `PORT` | Server port | `30141` |
| `--hostname <host>`, `-H <host>`, or `PI_WEB_HOSTNAME` | Bind hostname | `127.0.0.1` |
| `--no-open` or `PI_WEB_NO_OPEN=1` | Do not open a browser automatically | Browser opens |
| `PI_WEB_APP_NAME` | Name of the installed PWA | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | Disable Pi Web update checks | Unset |
| `PI_WEB_ALLOWED_HOSTS` | Other hostnames Pi Web answers to, such as a reverse proxy's, comma-separated | Unset |
| `PI_WEB_FRAME_ANCESTORS` | Origins allowed to embed Pi Web in an iframe, comma-separated | Same origin only |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | Suffix of the folder new worktrees are created in | `-worktrees` |
| `PI_WEB_PASSWORD` | Password to sign in with; API clients use Basic Auth with username `pi` | No password |
| `PI_WEB_IDLE_TIMEOUT_MS` | Milliseconds before an idle session closes; `0` keeps it open | `600000` (10 min) |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | Milliseconds extensions get to handle `session_shutdown` | `5000` (5 s) |
| `PI_CODEMODE_MAX_WORKERS` | Codemode scripts running at once, across all sessions; each may use up to 256 MB | `8` |

For example:

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='Work Pi' pi-web
```

### Remote Access

Anyone who can reach Pi Web can run commands on your computer through the agent. Bind to a non-loopback address only with a long random password, and only on a network you trust:

```bash
PI_WEB_PASSWORD='a-long-random-password' pi-web --hostname 0.0.0.0
```

The password does not encrypt the connection. Over the internet, use HTTPS through a reverse proxy, or a VPN; add the proxy's hostname to `PI_WEB_ALLOWED_HOSTS`. For a phone alone, `pi-web --phone-access` opens an EasyTier tunnel instead: it needs `PI_WEB_PASSWORD` and an `easytier-core` program ([Note](./docs/agents/phone-access.md)).

In a browser without shared workers (some on Android), many open chats, terminals or previews over plain HTTP make requests wait; see [Serving Pi Web over HTTP/2](./docs/http2.md).

### Docker

Each release publishes an image to `ghcr.io/agegr/pi-web`. See [Running Pi Web in Docker](./docs/docker.md).

### HTTP Proxy

Server-side model and API requests honor the standard `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` environment variables. The commands below start this fork's launcher from a clone; upstream runs the same through `npx @agegr/pi-web@latest`.

On macOS or Linux:

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
pi-web
```

On Windows PowerShell:

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
pi-web
```

Settings › General › Network can hold one address instead of an environment: it goes to pi's global `httpProxy` key, applies to the next request without a restart, and an address already in the environment outranks it. Under Bun that save writes `HTTP_PROXY` and `HTTPS_PROXY`, because Bun's fetch reads those variables as each request starts and configures no dispatcher — so a command a session runs sees the address too, and clearing the setting takes back only what this process wrote. Upstream hands the same key to undici's dispatcher and leaves the environment as it is.

## Notes

- **Shared with pi**: Pi Web uses pi's `~/.pi/agent` (or `PI_CODING_AGENT_DIR`), so sessions, models, settings and sign-ins are the same in both. To share sessions, run Pi Web where pi runs: the same machine, container or WSL.
- **File access**: the file browser shows only the project folders Pi Web knows about, not the whole disk.
- **Git worktrees**: see [Worktrees in Pi Web](./docs/worktrees.md).
- **Web cards for extensions**: a pi extension can draw its tool calls and commands as cards in the chat or a side tab, and keeps its TUI in the pi CLI. Try the two examples, then start a new session; it tells you what to run:

  ```bash
  pi install npm:@agegr/pi-ask-user
  pi install npm:@agegr/pi-tic-tac-toe
  ```

  `/ask-user-demo` has the agent ask you multiple-choice questions in a card; `/tic-tac-toe` opens a board you play against the agent. A card an extension pins (`pin: true`) stays outside the folded workings and stays open until you close it yourself. Writing your own: [Integration Hooks](./docs/integrations.md#web-cards-for-extension-tools-and-commands).
- **pi plugins**: plugins written for the pi CLI work as they are. How to install them, where they show up, and what differs from the terminal: [Using pi Plugins in Pi Web](./docs/extensions.md).
- **Integration hooks**: apps that embed Pi Web can replace the session row's context menu, and server-side pi extensions can keep a session from idle shutdown; see [Integration Hooks](./docs/integrations.md).

## Plugins

Pi Web runs [pi's plugins](./docs/extensions.md) as they are. A plugin can also do more here than in a terminal: draw interactive [web cards](./docs/integrations.md#web-cards-for-extension-tools-and-commands) in the chat or in a side tab. Pi Web's own plugins show what that makes possible:

| What Pi Web adds | Example | What it does |
| --- | --- | --- |
| A tool call becomes an interactive card in the chat | [`npm:@agegr/pi-ask-user`](./examples/pi-ask-user/README.md) | The agent asks you multiple-choice questions. Try `/ask-user-demo` |
| You and the agent act on the same card, beside the chat | [`npm:@agegr/pi-tic-tac-toe`](./examples/pi-tic-tac-toe/README.md) | `/tic-tac-toe`: play against the agent |
| 3D graphics in a side tab, following the agent live | [`npm:@agegr/pi-buddy`](./examples/pi-buddy/README.md) | `/buddy`: a 3D robot that reacts to the agent |

Install one by its name in the table, under **Settings › Plugins** or with `pi install <name>`, then start a new session.

## Development

This section is upstream's, for reference. In this clone use the commands in [Bun setup](#bun-setup): `npm install` there would rewrite the tracked `package-lock.json`, which this branch commits from `npm install --package-lock-only` instead.

```bash
npm install
npm run dev
```

The development server runs at [http://127.0.0.1:30141](http://127.0.0.1:30141). Run the common checks with:

```bash
npm test
bun check
npm run lint
```

Do not run `npm run build` during normal development; leave builds for release work. A build writes `dist/` and leaves the dev server's `.vinext/dev/` state alone, so a build no longer disturbs a running dev server — but it still belongs to release work.

Before starting on a feature, read [Contributing](./CONTRIBUTING.md) for what is in scope and the pull request checklist.

Contributor guides: [Internationalization](./docs/i18n.md) and [Release process](./docs/release.md).

## Repository Layout

```text
app/             App Router UI and API routes, served by vinext on Vite
components/      React UI components
hooks/           Client state and interaction hooks
lib/             Session, agent, model, file, Git, and security logic
public/          Static assets and PWA files
bin/             The `pi-web` launcher and its CLI: CommonJS, loaded before any build
                 (`pi-web.cjs`, `pi-web-options.cjs`, `pi-web-commands.cjs`,
                 `pi-web-update.cjs`, and the process, browser, network, node-args,
                 vinext and terminal helpers beside it)
docs/            Focused user and contributor guides
e2e/             Playwright regression checks on Apple WebKit and their harness
demo/            Upstream's static browser demo, kept in sync; not published by this fork
```

See [AGENTS.md](./AGENTS.md) for the development notes and the topic notes in `docs/agents/`.

## License

[MIT](./LICENSE)
