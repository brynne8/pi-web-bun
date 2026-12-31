# Pi Web（Bun 版）

[English](../README.md) | [日本語](./README.ja.md)

> **这是 [agegr/pi-web](https://github.com/agegr/pi-web) 的 Bun 专用分支。** 无需安装 Node.js、`npm` 或 `npx`，用 [Bun](https://bun.sh) 就能跑。我们对「一个编码 agent 在浏览器里应该怎么读」有自己的判断：长命令自己移交后台，而不是把整个回合吊在半空；`read` 卡片直接打开它真正读到的那一段；输入框不会在你手指底下换人；中继掐断 HTTP/2 流也不再赔上一次运行。哪些仍然与原版不同、哪些上游已经自己实现，见[与原版的区别](#与原版的区别)；安装方式见 [Bun 安装](#bun-安装)。其余部分沿用原版文档。

[pi 编程智能体](https://github.com/earendil-works/pi)的本地浏览器界面。Pi Web 与 pi 共用本机配置和会话文件，可在浏览器中查找和继续对话、运行智能体、配置模型与资源，并查看项目文件。

**[在线体验演示 →](https://agegr.github.io/pi-web/)**：真实的 Pi Web 界面直接在浏览器里运行，带有示例会话、文件和模型。无需安装；回复都是预设内容，不会调用任何模型。那个演示是原版构建的——本分支不发布自己的演示，所以它不会展示下面列出的那些差异。

中文微信群：请查看 [GitHub Discussions 帖子](https://github.com/agegr/pi-web/discussions/271)。

![Pi Web 展示包含结构化 Markdown、工具调用和项目导航的 pi 会话](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## 功能

- **属于自己的一套外观**：全应用共用一个琥珀强调色和一种玻璃材质，控制台就是页面本身而不是浮在上面的一张卡片，品牌用衬线体，等宽体只留给数据。
- **会话工作区**：按项目查找、继续、重命名、导出和删除对话，并查看运行状态、上下文占用、花费和压缩信息。
- **两种分支方式**：**新会话**会从较早的消息创建独立会话文件；**从此处编辑**会在当前会话内创建分支。
- **后台 bash 任务**（默认关闭）：长时间运行的命令会移交成后台任务，结束后以一张已结算的卡片回来，而不是一直占着这一轮。
- **不会错过的后台结果**：已结算的报告汇成一批、只把模型唤醒一次，每份保留自己那张卡片；`await_results` 在还没有结果时会一直等到下一
- **引用另一段会话**：在输入框里打 `#`，选一段对话，它那段有上限的记录就会作为历史上下文跟在你这条消息后面。份。
- **项目文件工具**：浏览和上传文件、查看 Git Diff，并预览源码、Markdown、图片、音频、PDF 和 DOCX；文件变化后会自动刷新。
- **文件行自己的右键菜单**：在项目文件树里右键某一行，可以把路径插入聊天、下载文件、撤销它未提交的改动、删掉 Git 从未提交过的文件、撤销整个文件夹下的改动，或者在系统文件管理器里看到这个文件（选中它本身）；悬停时不会再有东西盖在文件名上面。
- **侧栏里的读取切片与表格**：点开 `read` 工具卡片会在侧栏打开它真正读到的那一段——Markdown 按 Markdown 渲染，源码行号从读取的偏移接着往下数；CSV 和 TSV 的切片以表格打开，行号沿用文件自己的行号。
- **长文件也能顺畅阅读**：源码视图只渲染视口附近的行，大文件滚动不卡，屏幕上的行无论文件多长都保持语法高亮，文件内查找搜索每一行而不只是渲染出来的窗口。
- **切回项目时文件树一次展开**：你在这个项目里留在打开状态的文件夹会一起列出；Git 在后台判断哪些条目被忽略时，树继续显示它已经知道的内容。
- **命令高亮**：shell 工具卡片把命令按 token 着色，不再是一整条暗色字符串，并在旁边保留 `timeout` 与后台标记。
- **`powershell` 卡片保留自己的颜色**：红色和绿色以颜色到来，而不是 `[7mError:[0m` 这样的字母；移动光标或清除整行的转义什么都不显示。
- **转圈动画的帧不会留在卡片上**：shell 工具的结果是动画最后停下的那一行，而不是它画过的每一帧——卡片如此，为它花 token 的模型也如此。
- **工具卡片上的参数按行排**：参数全是普通值的工具调用，会一行一个参数地排成表格，而不是一整块 JSON——不必数引号、也不必展开嵌套。只要有一个值是对象或数组，这张卡片就退回 JSON，因为藏掉一棵子树的表格等于让你看不到那个参数。
- **放得下的 diff**：edit 和 apply_patch 的改动两栏并排——左边改动前、右边改动后；在手机上改为单栏，因为两个代码栏并排时哪一栏都没法读，删掉的那一行就排在替换它的那一行上面。
- **按顺序读下来的运行**：模型写的句子留在它写下的位置，中间连着的思考和工具调用各自折进自己那一组「处理详情」，这次运行最后由单独一行收尾——token 数、这一轮改过的文件，和一个把写下的全部内容交出去的「复制」按钮。
- **思考过程按 Markdown 渲染**：展开的思考卡片会把标题、列表、表格和围栏代码渲染出来，而不是露出一堆标记符号。
- **文中的 shell 变量不会变成公式**：句子里的 `$HOME`、`$PATH`，还有夹在两个美元符号中间的中文句子，都按原样显示，不再被渲染成数学公式。
- **Git worktree**：从侧边栏切换 checkout，同时把同一仓库不同 worktree 的会话归在一起。
- **网页配置**：无需离开 Pi Web，即可管理 Provider 登录和 API Key、模型、模型测试、插件包及技能。
- **手机跨网络访问**：`pi-web --phone-access` 会在设了密码的服务端旁运行一条 EasyTier 隧道，并打印一个供手机扫描的配对页面；手机随后在自己的 `127.0.0.1` 上访问到这台电脑——不需要 HTTPS，也不用改路由器设置。
- **Code mode 默认开着，设置单占一页**：Code mode 的选项、模式、工具列表预算和沙箱都在「设置 › 工具」里，旁边就是当前会话可用的工具名。
- **英文、简体中文、繁体中文界面**：Pi Web 首次打开时跟随浏览器语言，也可在**设置 › 常规 › 语言**里切换语言。

## Bun 安装

本分支面向 Bun，不需要任何 Node.js 工具链。要求 [Bun](https://bun.sh) 1.4.4 或更高版本，可用 `bun --version` 检查。

```bash
git clone https://github.com/brynne8/pi-web-bun.git
cd pi-web-bun
bun install
bun run dev
```

开发服务器启动在 [http://127.0.0.1:30141](http://127.0.0.1:30141)。构建、生产服务器和开发服务器都支持 Bun 1.4.4。已安装的可执行启动器仍可能选择 Node.js，Windows 上也会如此；生产诊断日志会记录实际运行时。若所用的 Bun 还没有带上 [oven-sh/bun#42759](https://github.com/oven-sh/bun/issues/42759) 的修复，`bun run dev` 让 Vite 跑在 Bun 上时会丢掉写请求的方法，每个 `POST` 到达时都成了 `GET`；那种情况改用 Node.js 跑 `npm run dev`，或者用 `bunx bun-pr 46528` 装上带修复的构建。

本分支不发布 npm 包，按上面的方式从仓库运行即可。`bun.lock` 已加入忽略列表，每次 `bun install` 都会重新解析依赖，也不要把它提交。真正被跟踪的是 `package-lock.json`：CI 靠它 `npm ci`，以改依赖后用 `bun x npm install --package-lock-only` 记录并提交结果。

如果尚未配置模型 Provider，请打开**模型面板**（Models）登录或添加 API Key。`~/.pi/agent` 会在首次使用时自动创建。

### 常用命令

```bash
bun install                            # 安装依赖
bun run dev                            # 开发服务器，监听 127.0.0.1:30141
bun run dev:lan                        # 开发服务器，监听 0.0.0.0:30141
bun run build                          # 生产构建，输出到 dist/
bun run start                          # 在 127.0.0.1:30141 上提供 dist/
bun run test                           # 运行测试，即 bun test --isolate
bun check                              # 类型检查
bun run lint                           # 代码检查
```

在 Bun 下运行检查命令有三点说明：

- `bun run test` 运行整套测试（即 `bun test --isolate`）；`npm run test:node` 是 Node 自己的运行器，CI 跑的就是它。Bun 的运行器不需要任何参数，会自己找出全部测试文件，而 Node 运行器收到的 glob 由它的 shell 展开。`--isolate` 让两边的一次运行含义相同：不加它时整套测试共用一个全局与一份模块注册表，所以一个文件会看到邻居留下的东西——同一棵树上 31 个失败，加了就是全绿。同理用 `bun check` 代替 `node_modules/.bin/tsc --noEmit`，因为 `.bin` 下的启动脚本带 `#!/usr/bin/env node` shebang，没有 Node 时会执行失败。
- **两种运行器在本分支都受支持，并且都必须保持全绿**：真实的 Node.js 22.19.0+ 上跑 `npm run test:node` 是第二意见，也是上游唯一有的那个，所以 rebase 上游后要靠它对比。两边计数方式不同——Node 会自己统计 subtest 与 suite——所以只比失败项，不比总数。Bun 下哪里行为不同、该怎么写，记在 [docs/agents/tests.md](./agents/tests.md)。
- 整个测试套件在 `bun test` 下也全部通过——`app/`、`components/`、`hooks/`、`lib/`、`public/` 下的每个文件。只有在某个运行时才能观察到的行为，测试会说明并跳过不适用的那一半，而不是失败：Bun 的 `fetch` 不使用 undici 的全局 dispatcher，Bun 的 `node:module` 既不导出 `stripTypeScriptTypes` 也不导出 `registerHooks`。

### Bun 下的插件安装

需要一项设置，写在 `~/.pi/agent/settings.json`：

```json
{ "npmCommand": ["bun"] }
```

pi SDK 会读取该设置，并按包管理器（`npm`、`pnpm`、`bun`）调整安装参数。请通过 SDK（`SettingsManager.setNpmCommand(["bun"])`）设置，而不是手动改文件，以便遵守它自己的锁。Pi Web 只为自己的插件更新检查读这个键，界面上没有它的开关。

## 与原版的区别

两类差异。[在 Bun 上运行](#在-bun-上运行)是不装 Node.js 工具链所必需的改造。[这个分支新增的功能](#这个分支新增的功能)是在原版之上多做的那部分，两边做法不同的地方各附一句原版的处理。

### 在 Bun 上运行

| 部分 | 原版 | 本分支 |
| --- | --- | --- |
| 运行时 | Node.js 22.19.0+ | Bun 1.4.4+ |
| 分发方式 | npm 包、Docker 镜像以及 macOS/Windows 桌面应用 | 在克隆目录里用 Bun 运行：不发布 npm 包、镜像或桌面应用 |
| 内置终端 | 通过 `node-pty` 正常工作 | 通过一层薄薄的 node-pty 兼容封装使用 Bun 原生 PTY（见下，另见 [docs/terminal.md](./terminal.md)） |
| SDK 包解析 | `node:module` 的 `findPackageJSON()` | `lib/pi-sdk-internals.ts` 里的 `findPackageManifest()` 向上遍历 `node_modules`，因为 Bun 不实现 `node:module` 的任何具名导出 |
| 用户目录 | `os.homedir()` | 先看 `$HOME`，再回落到用户数据库（`lib/home-dir.ts` 的 `homeDir()`），因为 Bun 的 `os.homedir()` 会忽略 `$HOME`——agent 目录、默认 cwd、目录浏览器的根、路径里的 `~`，以及 HTTP dispatcher 读超时所在的 agent 目录。Windows 上通常没有 `$HOME`，所以那里同样走用户数据库 |
| HTTP 代理 | 把 undici 的 `EnvHttpProxyAgent` 装成全局 dispatcher，请求开始时再读代理变量 | Bun 的 fetch 不查 dispatcher，代理变量它自己读，所以保存的地址会写进 `HTTP_PROXY` 和 `HTTPS_PROXY` 供它读取；进程启动时已有的地址原样留给设它的人；`ALL_PROXY` 一个地址管两种协议这里不提供，因为 Bun 是一种协议一个代理 |
| 技能安装 | `npx skills add …` | `bun x skills add …` |
| 插件更新检查 | `npm view … version --json` | `bun pm view … version --json` |
| 测试套件 | Node 运行器（`npm test`） | `npm test` 跑 Bun 的运行器（`bun test --isolate`），`npm run test:node` 保留 Node 的；两边都绿 |
| 浏览器回归测试 | Playwright Chromium（`npx playwright install --with-deps chromium`） | 用 Playwright 自带的 Apple WebKit：`npm run test:e2e:install` 拉取，CI 则把 e2e 整个 job 跑在 Playwright 官方镜像里——匹配版本的 WebKit 和它的 Linux 依赖都在镜像中；本分支不安装也不启动任何 Chromium 二进制（见 [docs/agents/tests.md](./agents/tests.md#e2e-playwright)） |
| 构建工具链 | Next.js 16（Turbopack；开发状态与构建产物都在 `.next/`） | vinext 跑在 Vite 8/Rolldown 上，由 `vite.config.ts` 与 `next-config.ts` 配置：`bun run dev` 的状态在 `.vinext/`，`bun run build` 输出到 `dist/`，`bun run start` 提供 `dist/` |
| 停止服务器 | `next start` 用 `server.close()` 应答 SIGINT/SIGTERM，并等连接结束 | `bun run start` 在 `vinext start` 前面加一个父观察者（`bin/start-supervised.cjs`），后者本身仍然不应答信号：观察者记下信号、转发给服务器，等清理动作跑完后带子进程的状态退出（`lib/server-shutdown.ts`；[说明](./agents/sessions.md#stopping-the-server-libserver-shutdownts)） |
| 锁文件 | `package-lock.json` | `bun.lock` 已加入忽略列表；`bun-types` 则写进被跟踪的 `package-lock.json`，因为 CI 的 `npm ci` 不接受与它对不上的 `package.json` |
| CI | Node.js 上跑 `.github/workflows/ci.yml` | 一个 job 跑 lint 和类型检查，两个分片覆盖完整 Node 测试集，一个 WebKit 任务在与锁文件版本匹配的 Playwright 镜像中运行桌面和手机核心流程。原生导入避免重复转译测试代码，精简日志把完整报告保留为失败产物。宿主机和该镜像分别使用按精确锁文件区分的依赖缓存。推送 `dev` 也触发 CI；Bun 检查仍在本地跑。上游在各自的 job 内串行执行普通检查和浏览器场景。（[说明](./agents/tests.md)） |

**终端。** node-pty 的原生插件在 Bun 下无法维持 pty master fd 的生命周期：fd 在 `spawn()` 之后立即被关闭，子进程的 stdin 直接读到 EOF，交互式 shell 还没来得及打印提示符就退出了（[agegr/pi-web#745](https://github.com/agegr/pi-web/issues/745)，另见 [oven-sh/bun#7362](https://github.com/oven-sh/bun/issues/7362)）。Bun 原生的 PTY 支持（`Bun.spawn({ terminal })`）会为进程的整个生命周期持有该 fd，因此 `lib/terminal-bun-pty.ts` 实现了 `lib/terminal-manager.ts` 所需要的那一小部分 node-pty 兼容接口——spawn、`onData`、`onExit`、`write`、`resize`、`kill` 和 `pid`——Node.js 和 Windows 则继续使用 node-pty。没有轮询读取器，没有 fd 生命周期补丁，也没有额外依赖。Alpine 下的 Bun 也不会加载未使用的 node-pty 插件；原版的普通 `require()` 可能被 vinext 提升为提前导入。（[加载说明](./agents/client-platform.md#terminal-native-module-loading-libterminal-managerts)）

**技能与插件检查。** `lib/node-cli.ts` 把两个只读的包管理器调用映射到 Bun 的等价命令（npx 用 `bun x`，`bun pm view` 输出的 JSON 与 npm 一致）。安装仍走 SDK 自己的包管理器路径，由上面的 `npmCommand` 指向 bun。

### 这个分支新增的功能

装上第一次就能用，除非条目里另有说明，都不需要额外配置。每条末尾写明原版的处理，方便两边对照。

**对话是为新内容腾地方的，不是跳一下。** 一条新消息、一张工具卡片、思考里刚放下的一段：上面的对话会在几帧里向上滑动，让出它需要的空间，视图也跟着回复一步步走。往上翻页、搜索命中、重新打开一个会话，仍然一步落在要它去的地方。原版每个事件都用一帧把视图移到新的末尾，于是每来一条内容，整个页面就按它带来的高度腾一次。（[说明](./agents/sessions.md#the-tail-is-followed-with-a-slide-libchat-lazy-loadts)）

**滚动的过程中，长对话不会乱动。** 长会话的每一行都留在页面里，屏幕外的行会跳过排版——随着会话变长，一次鼠标按压的代价不再跟着增长。跳过排版是无感的：每一行都保留它原本占的空间，所以把一行折走再放回来，你面前的字和滚动条都不会动。原版会把载入的每条消息都排版一遍，其代价随会话增长。（[说明](./agents/chat-transcript.md#rows-far-off-screen-skip-layout-hooksuseskipoffscreenrowsts)）

**你已经翻过去的卡片会自己收起来。** 一张工具卡片、一段思考、一个回合的处理详情：只要你已经读过去、屏幕上不再剩下它的任何一部分，它自己就收起来，页面也不再一直带着你一路点开的那些高度。你还能看见一部分的卡片，保持你离开它时的样子；还在你下面、没有读到的那些，不去动它。折叠发生时你面前的东西也不会动——那份高度是从文档里消失的，不是从你屏幕上消失的。原版会一直摊开你打开的卡片，直到你自己合上它。（[说明](./agents/chat-transcript.md#a-card-the-reader-scrolled-past-folds-itself-hooksuseoffscreencollapsets)）

**一眼就能找到自己发的消息。** 默认浅色和深色主题下，你的消息气泡带有暖琥珀色渐变。其他主题保留各自的气泡底色、强调色和语法配色。文件路径是带下划线的链接。工具调用收起时直接显示在页面上，展开后，输出区域与代码块用同一种底色。工具报错时只在行尾标注「失败」，不加红框。字体来自 Google Fonts。原版用整张工具卡片的底色表示状态：运行中为中性色，成功后变绿，失败后变红（[#2064](https://github.com/agegr/pi-web/pull/2064)）。（[说明](./agents/design.md)）

**跑得久的命令，交给后台。** 展开 Bash 调用时，标题原位显示完整命令，下方直接展示输出，两者可分别复制。 shell 命令跑过两分钟就移交成后台任务：agent 继续往下做，命令结束后以一张已完成的卡片回来。开关在**设置 → 常规 → 后台 bash 任务**，默认关闭；关着的时候就是原版那个 bash 工具，一模一样。原版的立场是：后台执行该由 pi 自己提供，而不是由网页包装层提供（[#1132](https://github.com/agegr/pi-web/pull/1132)）。（[移交是怎么发生的](./agents/background-bash.md#two-ways-into-the-background)）

**这次会话在做的一切，收在右侧面板里。** 使用默认栏宽时，新标签页在窗口宽度不足 960 px 时只显示聊天，达到 960 px 时展开左栏，达到 1600 px 时也展开活动面板。右栏随可用空间从 320 px 增至 640 px。拖动分隔线可记住自选宽度，双击恢复默认。刷新会保留本标签页的桌面侧栏开关。 点击对话中像 `src/cart.ts` 这样的行内代码路径即可预览。活动与文件预览独立切换，返回活动不会关闭文件。点击工具栏最右侧的 × 关闭当前文件，点击文件名可切换或关闭其他预览。将鼠标悬停在图标上，或用 Tab 聚焦，即可查看操作提示。即使打开了多个预览，面板顶部的提示也不会挡住文件操作。悬停在文件名上或打开「更多操作」即可查看完整路径。「定位」展开左侧文件树并选中预览文件；「引用」将文件路径或选中行插入草稿。显示模式、换行、下载、文件属性和同步状态在「更多操作」中。焦点在预览内时，按 ⌘/Ctrl+A 只选中预览内容，不会选中整页；复制得到不含行号的正文。点击驻留会话即可切换对话，左栏同步选中；右侧箭头只展开详情。切换会话和后台输出不会改变驻留列表顺序。活动栏先显示当前对话的异常、结果通知、后台命令和执行成员，再显示驻留会话。未结束的命令排在最前，两组都按启动时间从新到旧排列。默认显示前五条，其余可以展开。命令和通知都为空时只占一行。同名文件下方显示用于区分它们的目录。驻留会话先显示标题、项目和状态，原位展开才看事件流和下次空闲检查。诊断默认只显示连接摘要。原版把运行中的命令留在它的工具卡片里，没有这样的活动视图。（[说明](./agents/background-bash.md#the-rails-activity-view)）

**对话工作区。** 桌面顶栏显示会话标题，从「更多操作」查看历史、生成标题或打开系统和工具。展开和收起菜单时，顶栏按钮保持原位。输入框里，思考强度紧挨模型名，两者都能直接点击修改。思考强度菜单在桌面紧贴按钮向上展开，在手机上显示于草稿上方。命令返回非零退出码时，行尾以红色感叹号和退出码提示。展开可查看原始输出。「更多控件」在桌面向左展开，手机上则在草稿上方分行显示工具预设、完成提示音和压缩上下文。思考强度菜单和可搜索的技能列表都可在内部滚动。技能列表通常最多占屏幕高度的 40%。手机键盘弹出时，搜索框和「管理技能」并排显示，下方的列表可以滚动。在「设置 → 技能 → 添加技能」中，滚到最后一个安装按钮时仍能看到搜索框。选中技能后将完整命令插到草稿前，不会自动发送。键盘弹出后仍能操作工具栏，多张图片可左右滑动查看。 无论侧栏展开还是收起，顶栏都显示会话标题；原版只在侧栏收起时在顶栏显示。

**对照文件查看会话用量。** 点击顶栏用量可查看当前上下文已用和剩余的 Token、累计费用及缓存命中率。拉宽文件预览时，数字会随聊天区宽度重新排列。「更多」可打开系统提示词、工具定义或分支。系统提示词按 Markdown 排版，XML 段落可按标签名展开，全文可查找和复制。点 ×、按 Esc 或点击面板外即可关闭。完整历史在新标签页打开。原版根据浏览器窗口宽度，在手机单列和桌面三列之间切换。（[说明](./agents/client-platform.md#chat-header-panels)）

**查找其他项目的会话。** 在文件区主动切到另一个项目，列表就只显示该项目的会话，当前对话不变。打开会话或点击项目名旁的 × 即可解除筛选。原有搜索词和分组方式都会保留。在同一项目内切换工作树，或文件区自动跟随会话时，不会触发筛选。原版只切换文件区的目录，不筛选会话。（[说明](./agents/session-sidebar.md#temporary-project-filter)）

**最近会话与文件抽屉。** 侧栏默认跨项目按日期显示。向模型发送消息、会话运行或等待操作时才加入「当前工作」，驻留期间保留，服务端释放后移出。刷新或换个标签页也一样。仅打开阅读、新建或写草稿不会加入。等待操作的排在最前。切换已有会话不会改变顺序，新加入的会话排在同状态会话的末尾。「按项目」先显示未归属项目，再显示置顶项目，其余项目按最近访问排序。打开会话、新建会话或切换项目都会更新访问顺序，展开分组和后台输出不会。置顶项目可拖动排序，也可在菜单中上移或下移。昨天的会话显示时刻，更早的显示月日。列表上方可搜索会话和项目。会话按钮在当前页切换，按住 Ctrl/Cmd 点击或用中键点击可在新标签页打开已保存的会话。点击底部的项目文件行即可打开抽屉，上方仍可切换会话。在抽屉内可以切换项目，也能回到当前会话的文件，不会切走对话。项目与工作树并排，下方是搜索、终端、变更、刷新和更多。点放大镜在文件树右上角浮出搜索框，回车保留筛选，Esc 先清空再关闭搜索。手机上搜索或重命名时，当前列表占用键盘上方的空间，结束后恢复另一栏。「更多」里可上传文件或文件夹，勾选「忽略项」可查看被忽略的文件。右键或长按文件，选择「新建文件夹」可在同级创建；对文件夹执行同一操作则创建子文件夹。右键或长按项目名或文件树空白处可在根目录新建。手机上可用右上角的关闭按钮收起侧栏。设置在新建按钮旁，侧栏收起后移到对话顶栏。输入框旁能切换模型和插入技能指令，两个菜单都能直达对应的设置页。桌面端更多控件向左展开，不遮挡草稿。「新建」首项是当前或最近使用的项目。在临时目录中，首项是「继续在当前临时目录工作」，新会话可沿用原有文件。要单独存放文件，点击底部的「新建临时目录」。下方的田字格最多列出四个其他最近使用的项目，点击即可新建会话。更多项目可通过「查找或新建项目」打开。手机键盘弹出时，项目搜索框不会随结果数量上下移动，选择和新建目录的确认按钮也留在键盘上方。将鼠标悬停在底部的「不在项目里工作」上可查看文件保存说明。项目选择页把浏览入口放在最近项目上方，首项不重复列出，搜索时仍可找到。无项目会话统一列在「未归属项目」下。「临时」表示未关联项目，不会自动删除会话或文件。按时间查看时，置顶会话也保留第二行的项目和状态。可按名称或路径搜索项目，也可浏览目录并新建文件夹。原版按项目分组，新建直接使用当前目录。（[说明](./agents/session-sidebar.md#workspace-entry-and-files-drawer)）

**一个 subagent 在右栏里只出现一次。** 委派出去的那次运行占一行，切过去就是它的对话，或者读它的 transcript，三个子会话因此只是一份清单、一个地方；下面那份读数里的会话列表不再给一个 family 的子会话单列行，父会话的细节用一行把它们的运行合计起来。原版没有这份清单：subagent 只有启动它的那张工具卡片。（[说明](./agents/subagents.md#agents-in-the-activity-view)）

**后台跑完的会说一声，然后退场。** 活动视图里的一行用命令自己报告里的那个 id 来称呼它（`bash-3f2a9b1c`），而不是把命令原文再念一遍；它说明这条是怎么结束的——退出就算跑完，不管退出码——以及模型有没有拿到：待送达、已送达、还是已被取走。结果抵达模型三十秒之后这一行就走了，于是这份清单永远只是「还没人取走的那些」，点一下则把对话滚到它那张卡片。原版没有一份「跑完了什么」的清单。（[说明](./agents/background-bash.md#notifications)）

**后台跑完的结果，不会没人知道。** 后台命令或子代理没法在父会话运行途中报告自己。已结算的报告汇成一批送达，只把父会话唤醒一次，每份仍保留自己的卡片；在还没有结果、而后台仍在跑的时候，`await_results` 会等到下一份报告；等待有上限，默认十分钟，调用可以用 `timeout` 要最多一小时，预算用完只结束等待、不结束工作；等待期间每个轮次都会收到一次提醒。模型已经用 `get_result` 取过的结果会从这一批里撤下。原版会在父会话还在运行时把每份报告直接 steer 进去，否则等父会话空闲后一份发一条消息。（[说明](./agents/pending-notifications.md)）

**任何后台结果，都用一个工具取。** 已经结束的后台命令或子代理运行都用 `get_result` 取，凭的是它报告里给出的那个 id：子代理用最后八位，命令用 `bash-3f2a9b1c` 这样的句柄。命令的输出像读文件一样读——默认从第一行起，要往后再给起始行和行数上限；而且取过就算读过，那份报告会被撤回，不会事后再来一遍。原版只有一个取结果的工具，名字按它取的那类结果取（`get_subagent_result`），它给出的结果仍然会作为报告被 steer 进来。（[说明](./agents/get-result.md)）

**服务停了，故障证据还在。** 生产启动会留下本地诊断日志，终端输出丢失后仍可查看。日志记录实际运行时、进程关系、资源趋势和会话/事件流数量；独立父进程另存子进程的退出状态。重启时，未完成的日志会标出中断的运行。日志自动轮转，不记录对话正文或凭据。原版直接启动生产服务器，不保留持久化故障日志。（[说明](./agents/sessions.md#persistent-runtime-diagnostics)）

**断流不再赔上整次运行。** 有些中继会在响应中途掐断 HTTP/2 流，运行就连同写到一半的回答一起停下。pi 自己的重试表从 1.4.0 起收录了常见的措辞，本分支再补上它还没收的那些，沿用 pi 自己的重试次数与退避，同时仍然把你按下的「停止」、额度被拒、上下文装满当作致命错误处理。原版的立场是浏览器应当和终端里的 pi 重试得一模一样（[#1134](https://github.com/agegr/pi-web/pull/1134)）。（[重试什么、不重试什么](./agents/sessions.md#agentsession-lifecycle-librpc-managerts)）

**一眼能读懂的 shell 命令。** Bash 卡片和其他工具一样以状态小方块开头，后续每条命令前也有小方块。命令名用正文色加粗，选项和字符串保留语法配色。单行命令原位展开，超时信息显示在输出上方。连续调用合并后，组标题仍显示工具名。模型主动要求放到后台跑的命令另有 `(background)` 标记。原版会在参数行里随着流量显示出命令的文字（[#1396](https://github.com/agegr/pi-web/pull/1396)），其余部分仍选择不带样式（[#1135](https://github.com/agegr/pi-web/pull/1135)）。（[说明](./agents/sessions.md#tool-execution-events-on-the-sse-stream)）

**多余的 `cd` 不会再出现在卡片上。** 指向会话自身目录的 `cd` 会在命令执行前被剥掉，于是模型写 `cd ~/repo && make`，卡片上显示的是 `make`。这个前缀也一并从会话文件和模型自己的历史里消失，而它原本就是从那里被一遍遍抄下去的。进子目录的 `cd` 原样保留。原版照模型写的那样执行，也照那样显示。（[说明](./agents/tools.md#tool-selection-and-built-in-extensions)）

**转圈动画的帧不算输出。** 会动的命令——装依赖、进度条、测试计数——是在同一行上反复重画，而不是写新行；输出被捕获下来时，它画过的每一帧都留在字节里。shell 工具把命令最后停在哪一行交回来，卡片和模型看到的都是这一行，于是 `npx skills add …` 读起来是最后那句 `Repository cloned`，而不是一遍又一遍的克隆动画。普通输出、颜色和其他工具的结果都原样保留。原版把转义序列删掉，那些帧的文字于是连成一行（[#1764](https://github.com/agegr/pi-web/pull/1764)）。（[说明](./agents/tools.md#a-shell-commands-redrawn-frames-are-not-output-libansi-overwritets)）

**在 Mac 上，shell 命令跑在 zsh 里。** 会话执行的每条命令——模型的、你用 `!` 敲的、以及 pi 自带的 bash 工具——在 macOS 上都跑在 zsh 里，而不是系统自带的 bash 3.2，于是同一条命令在对话里和在你的终端里行为一致。pi 设置里的 `shellPath`（全局或按项目）仍然由你决定用哪个 shell；Linux 和 Windows 上一切照旧。原版除非某一层设置另有指定，否则都用 `/bin/bash` 执行命令。（[说明](./agents/tools.md#settings--tools)）

**`!` 命令跑在会话选定的 shell 里。** 在 Windows 上，PowerShell 开关会把会话的 shell 工具换成 PowerShell；现在你用 `!` 敲的命令也跑在 PowerShell 里——和模型命令用的是同一个 shell——所以 `ls`、`Get-ChildItem` 和管道都跟你在终端里表现一致，而且不管有没有装 Git Bash 都能跑。开关关掉，或在其他任何平台上，`!` 仍按你的 `shellPath` 跑 bash。原版在每个平台上都用 bash 执行 `!` 命令，所以在 Windows 上一个 PowerShell 会话会把 `!` 敲进它可能并没有的 bash 里。（[说明](./agents/tools.md#settings--tools)）

**会话跑在哪台机器上，写进提示里。** 每个会话的系统提示都带一个 `<platform>` 段，写明操作系统——在 Linux 上还有发行版、libc 和是否 WSL，因为这些 `process.platform` 只会说一句 "linux"——以及架构、内核版本，还有用户终端使用的 shell，并把它的符号链接解出来，于是 `/bin/sh → busybox` 读起来就知道是 ash 而不是 bash。在 Mac 上就是 `macOS (darwin, arm64)` 和 `zsh (/bin/zsh)`。它随 Pi Web 自带，不需要安装任何扩展；机器答不出的行就直接不写。原版的提示不说明平台，模型只能按它假定的那一个写命令。（[说明](./agents/tools.md#settings--tools)）

**卡片里的路径从项目目录读起。** `edit`、`write` 或 diff 的文件头从会话所在的目录起写文件——模型写的是 `/Users/you/repo/src/x.ts`，卡片上是 `src/x.ts`——那段永远不变的前缀不再占掉卡片的宽度。只有该目录下的路径才会缩短：只是撞了同名前缀的兄弟目录、目录之外的路径，以及展开后列出的参数，都照模型写的样子显示。原版把每个路径原样显示。（[说明](./agents/sessions.md#tool-execution-events-on-the-sse-stream)）

**`powershell` 卡片显示自己的颜色。** 不管有没有终端在看，PowerShell 都会给自己的输出上色，而这张卡片会把那些转义显示成字母——`SQLite[7mError:[0m no such column`——因为开启一次转义的那个字符本身什么都不画。现在是红色和绿色告诉你哪一条测试失败了，而反相视频（`bun test` 打印 `(fail)` 用的就是它）变成一块底色。移动光标或清除整行的转义什么都不显示。基本颜色跟随你选的那套主题。原版把工具的输出显示成纯文本，和终端里的 pi 一样。（[说明](./agents/sessions.md#a-powershell-card-draws-its-outputs-colours-libansi-textts-componentspowershelloutputtsx)）

**在对话旁边读文件的一段内容。** 点击已完成的 `read` 卡片，右侧「文件预览」会打开只读快照。只读取部分内容时，正文上方会固定显示原文件行号范围和实际读取行数。点击文件名可切换不同的快照，点 × 关闭当前快照。预览保留本次调用返回的内容：Markdown 按 Markdown 渲染、一键就能切回它的源码，源码行号从这次读取起始的那一行接着数，CSV 和 TSV 直接成表格、用的还是文件真实行号。如果 Markdown 切片从第 1 行开始，且包含完整的 YAML 前置信息，预览会用单独的卡片展示这些字段，保留字段值中的换行。面板显示的是模型拿到的内容，不是文件此刻的样子——不重新请求、也不重新读盘。卡片保留自己的表头，把文字交给面板。原版把 read 的输出留在卡片里，并把那张分隔符表格用在文件预览中（[#1136](https://github.com/agegr/pi-web/pull/1136)、[#1150](https://github.com/agegr/pi-web/pull/1150)）。（[说明](./agents/sessions.md#a-read-card-opens-its-slice-in-the-right-panel-toolcallblock-componentsreadsnapshotviewertsx)）

**行号在代码的滚动区之外。** 在右侧面板里把一行宽代码横向挪动时，行号那一栏钉在原地。在源码视图里，横向滚动条只走在代码下面，不会横穿行号。代码字号比原版小一号，源码视图、Diff 视图和读取快照面板一起跟着这一套字号走。原版也在 [#1200](https://github.com/agegr/pi-web/pull/1200) 里把行号钉住了，只是钉在代码自己的滚动容器里，于是横向滚动条仍然从行号下面穿过去。（[说明](./agents/files-and-access.md#the-line-number-gutter-beside-the-code)）

**再长的文件也能滚动，并且一直有颜色。** 源码视图只渲染视口附近的那些行，不再一次渲染全部，于是多大的文件滚动起来标签页都不会卡，屏幕上的行无论文件多长都保持语法高亮。文件内查找——工具栏的放大镜，或指针在查看器内时按 ⌘/Ctrl+F——搜索全部已加载的行，而不只是渲染出来的窗口，匹配落在很靠下时也会滚动到眼前。原版渲染每一行，并在一千行之后停止高亮。（[说明](./agents/files-and-access.md#long-files-a-window-of-lines-and-find-across-all-of-them)）

**JSON 文件以缩进排版打开。** 文件查看器中的 `.json` 文件按两空格缩进排版显示，查找和复制都作用于排版后的文本；被截断或无法解析的文件以及 JSONL 文件保持原样。原版按存储的字节原样显示。（[说明](./agents/files-and-access.md#source-view-languages)）

**切回一个项目，它的文件树一次展开。** 你在这个项目里留在打开状态的文件夹会在切过来时一起列出，而不是等每个父目录列出后一层一层往下；一个目录在 Git 判断哪些条目被忽略期间继续显示它上一次列到的内容，于是一次列出也不会等一个树已经知道的目录。期间已经消失的文件夹会被无声丢掉。原版一层一层地恢复展开状态，并让每次列出都等到 Git 给出答案。（[说明](./agents/files-and-access.md#when-the-file-tree-reloads)）

**运行时按钮不挪位。** 「停止」放在输入框里，与「引导」和「后续消息」并排，输入框下方那一排在运行中和结束后只有一套摆法——你正要点的东西不会在这次运行结束的一瞬变成别的东西。输入 `!` 命令时也能按「停止」。没有可用模型时，输入区只显示一个配置入口。模型、技能图标与设置一致，回形针表示可附加文件，相册表示仅支持图片。键盘聚焦时显示消息操作。触屏上可直接复制回复；自己发出的消息可从「更多操作」复制或创建分支。原版在一次运行进行时把工具和压缩这两个控件从这一排里撤走，运行结束再放回「停止」自己的位置上，另外挡住一次运行刚结束时的误点（[#1131](https://github.com/agegr/pi-web/pull/1131)）。（[说明](./agents/sessions.md#composer-action-row-nothing-moves-under-the-pointer-at-a-run-boundary)）

**「停止」会先回应你排队的消息。** 按下「停止」结束这次运行，还在排队等引导的消息会送进属于它自己的那次运行：模型照着你写的内容回答，而不是被压在下面没人理。队列在运行停下之前清空，所以不会有消息被送进一个正在死去的运行；召回的那条消息连附件一起保留。队列空了之后再按一次「停止」，结束一切。原版的「停止」只收回它自己的召回覆盖的那一段：挡在压缩后面的提示词（[#1426](https://github.com/agegr/pi-web/pull/1426)）和服务端根本没收到的发送（[#1457](https://github.com/agegr/pi-web/pull/1457)）；自 [#1576](https://github.com/agegr/pi-web/pull/1576) 起它也会清空 pi 的队列，把文字交回输入框，等着你再发一次。（[说明](./agents/sessions.md#stop-and-the-messages-still-queued-librpc-managerts-hooksuseagentsessionts)）

**模型没回答的消息，「停止」把它还给你。** 在一次什么都没产出的运行上按「停止」——没有一个字、没有一段思考、没有启动过工具——那条消息就回到输入框里，对话也退回到它之前：记录里不会留着一条没有人回答的消息，再试一次也不需要开分支。已经开始思考的运行算已经有了回答，在那里按「停止」只是停下它。被放弃的提示词仍留在会话文件里，所以分支切换器还能把它显示出来。原版把那条消息连同一条空回复留在原处，而从那条消息编辑就会在你旁边另开一个分支。（[说明](./agents/sessions.md#stop-and-the-prompt-that-got-no-reply-librpc-managerts-hooksuseagentsessionts)）

**切回会话时，接着看选中的分支。** 选中一条旧分支的末尾，再切到别的会话。即使没有继续发消息，会话也已因闲置而关闭，回来时仍会打开选中的分支。如果扩展取消了切换，画面会留在原来的分支。原版在 pi 确认前就显示目标分支，重新打开文件时则从最后一条记录继续（[135b2509](https://github.com/agegr/pi-web/commit/135b2509)）。（[说明](./agents/sessions.md#in-session-branching-waits-for-the-run)）

**压缩可以复用提示缓存。** 主会话和侧聊每次压缩都会尝试一次交接请求，包括上下文溢出恢复和带自定义要求的 `/compact`。使用 OpenAI Responses 时，有上一请求的系统前缀就复用。只有捕获交接错误后才回退到原生摘要。交接失败时，压缩卡片会合计这次尝试和回退摘要的用量。普通会话在真正发请求之前，如果准备好的上下文已经达到压缩阈值，Pi Web 还会先给 pi 一次压缩机会；如果压缩后仍高于安全预算，就在本地拦住这个超大请求，不再发给提供商。原版会把两段对话分别转成文本，各发一次摘要请求，并可能在阈值压缩没有成功后继续发送原请求。（[说明](./agents/sessions.md#cached-automatic-compaction)）

**压缩会重新读取提示词文件。** 压缩对话时，会话会重新读取 `APPEND_SYSTEM.md` 和各个 `AGENTS.md`，所以你在会话进行中改过的文字，下一次请求就能读到。不跟着压缩走的那些运行，发出去的请求和原来一模一样，提供商的提示缓存因此一直命中。原版会一直沿用会话开始时的提示词，直到你输入 `/reload` 或开一个新会话。（[说明](./agents/sessions.md#a-compaction-re-reads-the-prompt-text-files-libprompt-sourcests-librpc-managerts)）


**模型写下的文字留在屏幕上，只折叠中间的过程。** 一次运行按片段渲染：它写的文字就在写下的位置显示，中间连着的思考块和工具调用各自折进自己那一组「处理详情」。隐藏推理过程后，分组只统计展开后能看到的消息，空组不显示。同一个工具连着调用几次的行只写一次（`bash ×4`），展开后它的那些调用往行内缩进一格。最后一组下面只有一个结尾，写着这次运行的事：token 数与耗时、这一轮改过的文件、交出全部文字的「复制」；运行停在 Provider 报错或输出上限上时，那句原因就写在它上面一行（[#906](https://github.com/agegr/pi-web/issues/906)）。原版把一次运行的过程折进一个「处理详情」组，并把数字、改动文件清单和失败原因挂到那条回复消息上。（[说明](./agents/sessions.md#a-turn-shows-every-word-it-wrote-only-the-workings-fold-processdetailsgroup-componentschatwindowtsx)）

**点哪个文件，看的就是这个文件这一轮改了什么。** 点一次运行结尾处的文件名，右侧面板打开的就是这个文件自己的改动：这一轮删掉的那一行挨着补上的那一行，按它 `edit`、`apply_patch` 调用记录的补丁画出来，同一个文件的多次改动合成一个 diff。它拿的不是文件和 HEAD 比，所以提交之后读起来还是这一轮，也不会夹带上一轮还没提交的改动；`write` 没有旧内容可比，就把它写下的整个文件画出来。原版在那里打开的是文件本身。（[说明](./agents/sessions.md#a-chip-opens-what-this-turn-did-to-that-file-componentsturnfilechangesviewertsx)）

**子代理的报告按 Markdown 渲染。** `Agent` 或 `get_result` 的结果会把标题、列表、表格和围栏代码真的渲染出来，字号仍是这张卡片自己那一号，不再把子代理写下的标记符号直接摆给你看。其他工具的输出仍是原始文本——在那里 `*` 和 `#` 只是字符，不是标题。后台运行的通知和子代理自己的标签页本来就已经按 Markdown 渲染，这一份报告在两处读起来是同一个样子。原版是把报告原样打印。（[说明](./agents/subagents.md#the-report-on-screen)）

**思考过程按 Markdown 渲染。** 展开的思考块走的是和回复同一套 Markdown 流水线：标题、列表、表格和围栏代码都渲染出来，不再把标记符号直接摆给你看，写成链接的路径也能在应用里打开。字号仍是这张卡片一贯的那一号。公式是唯一的例外：`$…$`、`$$…$$` 和 `` ```math `` 围栏都原样留着模型写下的样子。原版的处理是把整段思考当成一串保留换行的纯文本，长了就切成好几段（[#1196](https://github.com/agegr/pi-web/pull/1196)）。（[说明](./agents/sessions.md#thinking-renders-as-markdown-at-the-cards-own-size-thinkingblock-componentsmessageviewtsx)）

**一次子代理调用不带文件清单。** `Agent` 收的参数只有 `subagent_type`、`prompt`、`description`、`run_in_background`、`resume`、`model` 和 `isolation`：要让子代理看哪些文件，就写在 `prompt` 里，它用自己的 `read` 去打开。思考档位、轮次上限、是否继承这段对话都由 profile 决定，思考档位跟着模型引用一起写（写成 `x:high`）。原版在调用上保留 `input_files` 列表，和它从同一个 PR 拿到的 profile 参数并列（[#1138](https://github.com/agegr/pi-web/pull/1138)）。（[说明](./agents/subagents.md#what-the-model-may-choose-when-spawning-a-subagent)）

**子代理默认在后台跑。** `Agent` 把任务交出去就返回，子代理干完再把报告送回来。写 `run_in_background: false` 就改成在前台等结果，最多等到 `wait_timeout`；profile 也可以把这个前台等待变成自己的默认。`explore` 和 `plan` 出厂就是前台，所以调研结果和计划都在要用它们的那件事之前到手。原版除非调用明确要后台，否则每次委派都在前台等。（[说明](./agents/subagents.md#what-the-model-may-choose-when-spawning-a-subagent)）

**一份指令，子代理也读。** `APPEND_SYSTEM.md`——`~/.pi/agent/APPEND_SYSTEM.md`，或受信项目里的 `.pi/APPEND_SYSTEM.md`——会追加进主会话的系统提示，也会追加进它委派出去的每一个 subagent 的系统提示，独立 worktree 的那次运行也在内，位置在 profile 自己的提示词之前。项目目录受信时读项目那一份，否则由全局那一份回答。原版只把它追加进主会话，subagent 一个字都收不到。（[说明](./agents/subagents.md#instructions-a-child-shares-with-its-parent)）

**工具不认识的字段，会让这次调用被拦下。** 模型给某个工具传了它的 schema 里没有的参数，这次调用就被停掉，回答里指出它编出来的那个字段，并指向这个工具的定义，由 `/api/tool_schema/<tool>` 提供——正是工具菜单读的那一份，于是模型是去读字段，而不是再猜一遍。只查字段名：已经声明的字段值仍交给 pi 自己的校验，schema 不限定字段的工具照原样调用。原版让多出来的字段原样通过，调用照跑，那个字段什么也不做。（[说明](./agents/tools.md#tool-selection-and-built-in-extensions)）

**子代理的最后一轮，不能再接着干活。** profile 里的 `max_turns` 给的那最后一轮，工具全被收走，这一次请求只能写答案；这一轮一个字都没交出来，就再给一次同样的机会，之后这次运行才算失败——报错里点出轮次上限，孩子已经写下的部分照样留着。运行一结束工具就还回来，resume 起来的孩子也会被告知这件事，用的是一条只有模型读得到、界面不显示的消息。resume 会把这个预算从零开始重算，所以每一次运行拿到的都是 profile 给的那一整套。原版的收尾轮保留全部工具；自 [#1755](https://github.com/agegr/pi-web/pull/1755) 起，它也把 resume 的预算从零开始算。（[说明](./agents/subagents.md#built-in-subagents)）

**没有工具时就不声明工具。** chat completions 上游会把没有 `tools` 字段读作「没有工具」，严格一点的直接拒掉空数组：`400: tools must not be an empty array`。pi 的客户端只要这一次请求不声明工具、而对话里已经有工具调用，就会发出那个空数组，于是子代理不收工具的最后一轮、或者用过工具之后切到 **No tools** 的聊天都死在请求上，而不是交出回答。本分支干脆不带这个字段。原版对每一个上游都发那个空数组。（[说明](./agents/tools.md#tool-selection-and-built-in-extensions)）

**委派规则单独成段。** 目标一清楚就该委派——这句话现在单独成块，作为 `<delegation>` 出现在系统提示的末尾，读起来是 `Agent` 自己的策略。它给 `explore` 和 `plan` 各写了规则——面对陌生的代码库要建立理解，或一处改动波及尚未摸清、必须小心处理的代码，就用 `explore`；需要先想清楚步骤的大型复杂任务，就用 `plan`，而且绝不和它所规划的工作同时进行，plan 也应该始终在前台运行——其余启用的子代理只列名字。它还会说出这个会话一次能跑几个子代理，多出来的排在队列里等。它随每一次运行的提示发出，**系统提示**面板也能看到，包括被插件改写了提示的会话。原版把委派建议放在工具的 prompt guidelines 里，由 Pi 追加到扁平的 `<rules>` 列表。（[说明](./agents/subagents.md#delegation-policy)）

**模型可以停掉它委派出去的运行。** `abort_subagent` 让发起子代理的 agent 结束一个它不再想要的运行，被它停掉的运行不会再额外报一条；父会话上的「停止」不影响后台运行。你在子代理自己的聊天里按的停止，会如实说是你停的：它没有做完，不要 resume，也不要为同一个任务再开一个子代理。这次停止如果收回了排队中的消息，就把它们交给下一轮运行，父会话不会收到任何通知。原版把同样的停止写成一个没有界面入口的调用，而它那三个子代理工具里，没有一个能结束一次运行。（[说明](./agents/subagents.md#stopping-a-run)）

**模型能查到自己名下的后台活。** 一次 `list_bg_runs` 就把本会话的后台命令和委派出去的子代理列成同一张 TSV——id、类别、状态、最后活动时间、描述；还在跑的排在前，接着是最近一小时里以坏结果收场的那几个，子代理那一行还带着跑它的那个 profile。它不会等待、启动或抓取结果，所以查一个忘了的运行不会把它唤醒。没列出的内容只用一行计数带过，要它就把 `status` 传进来。原版不让模型列出本会话的子代理，后台命令也没有这样的列表。（[说明](./agents/bg-runs.md)）

**子代理可以只报短 id。** 每份报告、每次停止和转向的回答、每一行运行列表，用的都是会话 id 的最后八位，`Agent` 的 `resume`、`get_result`、`steer_subagent`、`abort_subagent` 也都认这个写法，完整 id 仍然可用。会话 id 的尾部才是区分两次运行的唯一部分，也是唯一值得在调用之间抄下来的部分。两次运行尾部相同时会被拒绝，不会替你猜。原版打印完整 UUID，也只接受完整 UUID。（[说明](./agents/subagents.md#short-subagent-ids)）

**内置子代理跟随会话的 Code mode。** Explore、Plan 和 General purpose 启动时沿用父会话正在用的 Code mode，不再永远直接调用工具；于是开着 Code mode 的会话不会在一委派出去就把它丢掉。工具权限不变，这三个配置也仍然只读——但在磁盘上放一个同名文件照样可以整体替换其中一个。原版把这三个的 Code mode 默认关着，而「设置 › 子代理」早就能按配置单独改它（[#1097](https://github.com/agegr/pi-web/pull/1097)），只是你不改就一直是关。（[说明](./agents/subagents.md)）

**只读的那两个内置子代理会停下来汇报。** Explore 和 Plan 自带轮次预算，于是一个还在到处翻的委派运行会停下，把已经查到的东西写成报告交出来，而不是一直跑到上下文被塞满；General purpose 要改文件、要跑检查，所以给它的是更大的那个数。新建 agent 时面板填的也是同一个数，磁盘上的同名文件则照样能改掉内置的那个。原版这三个都不带预算。（[说明](./agents/subagents.md#built-in-subagents)）

**子代理的报告不会被压缩吞掉。** 子会话以一段回答结束那次运行时不会被压缩：报告送到父会话之前，中间不会夹一次生成摘要的请求。在子代理自己的对话里 `/compact`、以及上下文溢出之后的恢复仍旧会压缩，发给它的下一条提示词也会先压缩再开始那次运行。原版每条消息之后都会像检查任何会话一样检查子代理的上下文，所以填满上下文的子代理在把报告交出去之前，要先为刚刚作答的那次运行付一次摘要。（[说明](./agents/subagents.md#compaction-held-while-the-child-writes-its-report)）

**你自己回答的子代理也算一次运行。** 在子代理自己的对话里输入内容，它的运行会像任何一次 `resume` 那样被记录下来：agent 切换器显示它正在运行，`get_result` 会等它，结果落进它自己的记录，父会话收到完成报告。这是重启把子代理切断之后的回来之路：给它发一行，状态就不再撒谎。原版把输入到子代理里的提示词留在子代理记录之外，于是没有状态、没有结果，也没有报告跟着来。（[说明](./agents/subagents.md#built-in-subagents)）

**side chat 是一条命令，不是一个按钮。** 输入 `/btw`，这次会话就分叉成一个 side chat，在右侧面板打开，命令后面跟着的东西成为它的第一条消息；单独一个 `/btw` 打开一个空的。它在一轮正在流式输出的时候也能开，因为分叉是文件的一份拷贝，agent 从来看不见它。原版还会从输入框里的 Side chat 图标、Agents 弹出层里的 New side chat，以及选中文字弹出的弹出层开一个（[#1469](https://github.com/agegr/pi-web/pull/1469)）。（[说明](./agents/side-sessions.md#creation)）
**side chat 完全没有工具。** `/btw` 把这次会话分叉成旁边的一个对话，它只能从你已经有的对话里回答，别的都不行：读不了文件、跑不了命令、改不了任何东西，而且在它发出第一条消息之前就告诉模型这件事，而不是让它对着一个空的工具列表发愣。side chat 自己的扩展、技能和上下文文件照常加载，插件加进提示词的内容和 provider 模型都还在。原版把父会话偏只读的内置工具发给 side chat 并允许执行，父会话跑过 Code mode 时连 `codemode` 一起。（[说明](./agents/side-sessions.md#tools-and-prompt)）

**文中的 shell 变量不再被当成公式。** 一个单独的 `$`，只要后面还有另一个 `$`，就会开一个公式，所以一句讲 `$HOME` 和 `$PATH` 的话会以数学斜体显示出来，夹在两个美元符号中间的中文句子也一样。这个分支会看两个定界符中间是什么——shell 变量名、只有 CJK 文本才有的标点、若干个汉字——并把那段文字原样留下，而 `$E=mc^2$`、`$PV=nRT$` 和一个短汉字量名仍按公式渲染。原版照 remark-math 本来的样子运行：任意两个 `$` 就开一个公式，中间是什么它都不读（[remark-math](https://github.com/remarkjs/remark-math)）。（[说明](./agents/sessions.md#math-delimiters-and-prose-that-only-looks-like-a-formula)）

**加粗的网址仍然加粗。** 模型写下 `**http://192.168.1.1:8080/**（已确认）` 时，自动成链的网址会把收尾的 `**` 当成路径字符吃掉，星号只好原样显示，链接自己也带着这两颗星。本分支会把这段收尾的星号从网址里剥回来，把链接放回作者要的那个加粗里；链接前面没有配对的起始星号时，网址原样保留，真的以星号结尾的路径不受影响。原版的渲染和 GitHub 一致：星号露在链接外面，链接里带着星号（[github/cmark-gfm#377](https://github.com/github/cmark-gfm/issues/377)）。（[说明](./agents/chat-transcript.md#a-bare-url-and-the-emphasis-around-it-libmarkdownts)）

**改动过的文件有自己的“还原”。** 在项目文件树或 Git 变更列表的某一行上右键：**还原改动**把它退回 Git 最后一次提交的样子，已暂存的改动一并还原；Git 从未提交过的文件，这一项是**删除文件**；文件夹的这一项覆盖它下面所有改动过的文件，问句里会数清覆盖多少个、其中多少个会被删除。手工找回这些改动要去终端。原版的行菜单有插入路径、下载、在访达中显示、重命名、新建文件夹和删除，没有撤销改动的入口（[#907](https://github.com/agegr/pi-web/pull/907)）。（[说明](./agents/files-and-access.md#a-rows-own-actions)）

**删除会带走会话在别处留下的东西。** 隔离运行的 subagent 在自己的 git worktree 里工作，它的会话文件因此记在那个 worktree 路径下，自成目录。删除父会话时会通读整个 sessions 根目录去找这样的子会话，连它一起删，并把留下来的重新挂到最近一个仍然存在的祖先。被删空的东西也跟着走：它清空的目录，还有你在应用外删掉某个项目目录之后侧栏仍替它保有的位置和名称。原版寻找子会话、也寻找该改挂谁，只看被删文件所在的那些目录。（[说明](./agents/sessions.md#session-sidebar-project-groups-pins-and-archive)）

**worktree 沿用你给整个仓库的信任。** 隔离运行的 subagent 在 git worktree 里工作，从侧边栏打开的每一个检出也是：项目的 `.pi/` 文件跟着一起过去，但那个目录住在仓库旁边，顺着路径往上找不到任何决定，于是被当作受限模式——项目的扩展、skills、设置和 MCP server 一个也不加载。自己没有决定的检出用主检出的那一个，连拒绝也跟着；为这个 worktree 本身写过的决定仍然优先。原版只按路径认信任，所以同一个仓库的每个 worktree 都要重新问一遍；委派出去的子会话跑在父会话的信任决定上（[#1613](https://github.com/agegr/pi-web/pull/1613)），对你自己打开的检出什么也没说。（[说明](./agents/files-and-access.md#worktrees-and-project-grouping)）

**删到一半的检出仍留在自己的项目里。** `git worktree remove` 被打断时会先删掉检出的 `.git` 指针，留下一个装满仓库文件的文件夹，Git 不再认得它——在那里跑过的会话于是被当成一个独立项目，在侧栏里多出一行本来就不存在的项目。这个 fork 按文件夹与仓库的相邻位置推断出仓库，就像它早已对文件夹消失的检出所做的那样。原版只在文件夹已经不存在时才把工作树归回项目。（[说明](./agents/files-and-access.md#worktrees-and-project-grouping)）

**你改过的名字，不会被「生成标题」覆盖。** 在侧边栏里改过名字、或用过 `/name` 之后，再按「生成标题」，你取的名字原样保留：按钮会说明它保留了你取的名字。应用归不到自己名下的名字同样保留——pi TUI 取的、扩展取的、旧版本取的，都一样。只有没有名字的会话，或者名字本来就是「生成标题」自己取的，才会得到一个新名字。原版用模型写下的标题盖掉这个会话原本被叫做什么。（[说明](./agents/sessions.md#auto-naming-never-replaces-a-name-a-person-set-post-apisessionsidauto-name)）

**Code mode 默认开着，设置自成一页。** 会话一开始就能用 Code mode——模型写一小段脚本来调用工具——除非你的设置另有说法；它的设置都在同一页：始终开启或自动、内置工具是否同时声明给模型、工具列表能花多少 token、沙箱自检，以及当前会话可用的工具名。每个服务器自己的工具公开方式仍然留在那个服务器旁边。原版要等 MCP 服务器连上才打开 Code mode，设置放在 MCP 那一页，内置工具的开关则在「设置 › 常规」。（[说明](./agents/tools.md#settings--tools)）

**打开历史侧栏不用等所有会话读完。** 刷新页面或打开会话链接时，侧栏用第一份轻量清单找到你的对话，运行中的轮询会等这份清单答覆，不会拿一次完整扫描把它顶掉。某一行还欠着的详情会一再去要，直到到手为止。原版同样会按住第一份摘要清单（[#1755](https://github.com/agegr/pi-web/pull/1755)）；但它只要一次详情。（[说明](./agents/sessions.md#running-state-polling--reconciliation)）

**翻看旧消息时，复用已经读到的内容。** 向上翻看长会话时，同一分支的历史页面复用已经读出的轮次编号和模型设置。旧消息补进来时，小地图上的编号保持不变，包括压缩前后的轮次和扩展发起的轮次。原版每翻一页都重建条目索引，并重新回溯此前的历史。（[说明](./agents/sessions.md#loading-older-history-componentschatwindowtsx)）

**Git 变更列表一次问完三件事。** 侧边栏这份变更列表每次刷新都重新从 Git 读，所以它显示的就是此刻的目录树。仓库根目录、状态清单、改动行数这三个问题是一起发出的，不是一个接一个；未跟踪文件的行数只数一遍，只要它的字节数、时间戳和 inode 说明没变，就沿用这个结果。原版先等仓库根目录答复，再问另外两个，并且每次刷新都把所有未跟踪文件重数一遍。（[说明](./agents/files-and-access.md#when-the-file-tree-reloads)）

**被替换的刷新会就地停下。** 当一次更新的刷新替换掉还在扫描的那一次时，旧的那次就停在这里，不会再跑到一个没人会读的清单末尾：它启动的 Git 子进程会被终止，而不是让它们跑完。这些只读调用也不再索取 `.git/index.lock`，于是终端里的 `git add` 或 `git commit` 不会因为页面正在读目录而被拒绝。原版会让被替换的扫描跑完，而且它的清单在整段运行期间占着索引锁。（[说明](./agents/files-and-access.md#when-the-file-tree-reloads)）

**一个文件的 diff 只问这一个文件。** 点击变更列表里的一行，diff 马上出来，不再先把整个仓库清点一遍：答复读的是 Git 自己对这一个路径的记录——它与上次提交的内容差别、为它暂存了什么、它是被跟踪还是被忽略——而不是那份把每个文件都列出来的清单。重命名的文件仍然带着它原来的名字显示，删除、冲突、被忽略、从未提交过的文件答复和以往一样。原版在答复一个文件的 diff 之前，先读整个仓库的状态清单。（[说明](./agents/files-and-access.md#a-changed-files-diff-get-apigitdiff)）

**「系统」面板显示模型拿到的那份提示词。** 「系统」面板列出完整的系统提示词，改写过它的插件也属于这份文本：插件自己写的那段话会出现在模型读到它的地方，而不是只留在插件的文件里。原版从记录里重放 pi 自己的那些段落，插件强制的那份提示词在那里从不出现——pi 在这次运行里送出它，记录里仍留着 pi 自己的段落。（[说明](./agents/sessions.md#the-system-panel-shows-the-prompt-the-model-receives)）

**右侧那一栏里的任何标签页，都能拖到你想要的位置。** 把一个标签页拖到另一个上面，这一栏就照这个次序排到这一页结束——文件排在打开它的那个终端旁边，你正在读的 side chat 排在已经跑完的 sub-agent 前面。这一栏在本分支承载的每一类标签页都算数：文件、终端、sub-agent 和 side chat、一次 `read` 返回的那一段、任务清单，以及某个任务的日志。预览文件时拖动文件名菜单里的行，其他视图中直接拖动标签。活动视图不参与排序。原版的文件、终端和 sub-agent 标签页也是这样重排的（[#1511](https://github.com/agegr/pi-web/pull/1511)）；它那一栏里没有另外这三类。（[说明](./agents/background-bash.md#the-rails-activity-view)）

**side chat 会跟着它的会话一起回来；右侧那一栏的临时标签页不会。** 切到另一个对话，这一栏就只显示那个会话的 side chat；切回来或者刷新，同一批又都回来了，你原先看的那一个还在最前面。你已经切到别的会话之后分出来的那个 side chat 会存到自己那个父会话名下，不会开在你此刻看着的东西旁边。一次 `read` 的那一段和某个任务的日志从不参加这次恢复，而活动视图就是关掉一个 side 标签页之后你落脚的那一页。原版给它自己的面板恢复 side 标签页（[#1512](https://github.com/agegr/pi-web/pull/1512)），那边既没有活动视图可落，也没有 read 切片要排除在外。（[说明](./agents/side-sessions.md#panel-and-switcher)）

**扩展的颜色和命令的颜色分属两套。** 扩展打印出来的东西按 pi 自己的配色主题来画，用的是终端的亮色和暗色取值，于是一条带颜色的状态、一个小部件、一个自定义面板，在这套设计上和换了一套配色时读起来一样，两种主题下都看得清。shell 命令的输出保留它自己那一套颜色，朝主题的墨色调配，好让它们待在卡片里面而不是压在卡片上面。原版也给同样的那些扩展调用上色（[一样是这个做法](https://github.com/agegr/pi-web/commit/da6d538a)），而它只有一套，因为它根本不用颜色来打印命令的输出。（[说明](./agents/design.md#one-stylesheet-imported-last-appnew_designcss-applayouttsx)）

**任何文件夹里的图片都能在对话里渲染出来。** Markdown 里的图片或片段只要写了项目文件夹之外的路径，就照常显示而不会变成破图：为了渲染而读取文件，不论是对话、文件预览还是技能里画的，都不再询问文件允许清单。列出文件夹、写入、移动和删除文件仍限制在会话文件夹里。原版会拒绝允许清单之外的读取，图片只剩下替代文字。（[说明](./agents/chat-transcript.md#local-media-in-markdown-componentsmarkdownbodytsx)）

**手机在任何网络下都能连上 Pi Web。** `pi-web --phone-access` 会在设了密码的服务端旁运行一条 EasyTier 隧道，并打印一个设置页面；手机用 Pi Web Android 版或 EasyTier 应用扫描页面上的码后，就在自己的 `127.0.0.1` 上拿到这台电脑——不需要 HTTPS，也不用改路由器设置。原版只把该功能装进桌面应用（[#2361](https://github.com/agegr/pi-web/pull/2361)），npm 包和 Docker 镜像都不带；本分支由命令行运行它，npm 包也会带上。（[说明](./agents/phone-access.md)）

## 快速开始（原版，Node.js）

### 通过 npm

Pi Web 要求 Node.js 22.19.0 或更高版本。先用 `node --version` 检查版本，然后运行：

```bash
npx @agegr/pi-web@latest
```

服务就绪后，命令行会尝试自动打开浏览器。如果没有打开，请访问 [http://127.0.0.1:30141](http://127.0.0.1:30141)。Pi Web 默认仅监听 `127.0.0.1`。

如需全局安装 `pi-web` 命令：

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

命令：

```bash
pi-web version          # 打印已安装的版本
pi-web status           # 列出正在运行的服务
pi-web stop [--port N]  # 停止正在运行的服务
pi-web open [--port N]  # 在浏览器中打开正在运行的服务
pi-web update [--check] # 更新全局 npm 安装
```

更新时先运行 `pi-web stop`，再运行 `pi-web update`。卸载时运行 `npm uninstall -g @agegr/pi-web`。

## 配置

`pi-web` 命令的选项。命令行参数优先于对应的环境变量。

| 参数或环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `--help`、`-h` | 打印启动选项并退出 | — |
| `--port <端口>`、`-p <端口>` 或 `PORT` | 服务端口 | `30141` |
| `--hostname <主机>`、`-H <主机>` 或 `PI_WEB_HOSTNAME` | 监听主机名 | `127.0.0.1` |
| `--no-open` 或 `PI_WEB_NO_OPEN=1` | 不自动打开浏览器 | 自动打开 |
| `PI_WEB_APP_NAME` | 安装后的 PWA 名称 | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | 关闭 Pi Web 的更新检查 | 未设置 |
| `PI_WEB_ALLOWED_HOSTS` | Pi Web 还接受的主机名，例如反向代理的主机名，用逗号分隔 | 未设置 |
| `PI_WEB_FRAME_ANCESTORS` | 允许用 iframe 嵌入 Pi Web 的来源，用逗号分隔 | 仅限同源 |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | 新建 worktree 所在文件夹名的后缀 | `-worktrees` |
| `PI_WEB_PASSWORD` | 登录密码；API 客户端用 Basic Auth，用户名 `pi` | 不设密码 |
| `PI_WEB_IDLE_TIMEOUT_MS` | 会话空闲多少毫秒后关闭；`0` 表示不关闭 | `600000`（10 分钟） |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | 留给扩展处理 `session_shutdown` 的毫秒数 | `5000`（5 秒） |
| `PI_CODEMODE_MAX_WORKERS` | 所有会话合计可同时运行的 codemode 脚本数；每个脚本最多用 256 MB | `8` |

例如：

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='工作 Pi' pi-web
```

### 远程访问

能访问 Pi Web 的人，都能通过智能体在你的电脑上执行命令。只有设置了足够长的随机密码、并且在可信网络中，才监听非回环地址：

```bash
PI_WEB_PASSWORD='足够长的随机密码' pi-web --hostname 0.0.0.0
```

密码不会加密连接。要通过互联网访问，请用反向代理提供 HTTPS，或者用 VPN；并把代理的主机名加入 `PI_WEB_ALLOWED_HOSTS`。若只要让手机访问，`pi-web --phone-access` 会改开一条 EasyTier 隧道：它需要 `PI_WEB_PASSWORD` 和一个 `easytier-core` 程序（[说明](./agents/phone-access.md)）。

在不支持 Shared Worker 的浏览器里（部分 Android 浏览器），明文 HTTP 下同时开着很多会话、终端或预览时请求会排队；见 [Serving Pi Web over HTTP/2](./http2.md)。

### Docker

每次发布都会把镜像推到 `ghcr.io/agegr/pi-web`。镜像本身、Compose 示例和该保留哪些卷，见 [在 Docker 里运行 Pi Web](./docker.md)。

### HTTP 代理

服务端的模型和 API 请求会读取标准的 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY` 环境变量。下面几条跑的是本分支从仓库启动的那个启动器；原版用的是 `npx @agegr/pi-web@latest`。

macOS 或 Linux：

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
pi-web
```

Windows PowerShell：

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
pi-web
```

Settings › General › Network 也可以不靠环境变量而存一个地址：它写进 pi 全局的 `httpProxy`，下一个请求就生效、不需重启，而环境里已有的地址比它优先。在 Bun 下这一存是把 `HTTP_PROXY` 和 `HTTPS_PROXY` 写下去，因为 Bun 的 fetch 在每个请求开始时读这两个变量、也不配置任何 dispatcher——所以会话跑的命令也看得见这个地址，关掉设置只拿回本进程自己写的那一份。原版把同一个 key 交给 undici 的 dispatcher，环境变量一律不碰。

## 注意事项

- **和 pi 共用**：Pi Web 使用 pi 的 `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`），会话、模型、设置和登录状态两边都一样。要共用会话，就把 Pi Web 运行在 pi 所在的地方：同一台机器、容器或 WSL。
- **文件访问**：文件浏览器只显示 Pi Web 已知的项目文件夹，不能浏览整个磁盘。
- **Git worktree**：见 [Pi Web 里的 Worktree](./worktrees.zh-CN.md)。
- **扩展的网页卡片**：pi 扩展可以把它的工具调用和命令画成聊天里或侧边标签页里的卡片，在 pi CLI 里仍是原来的 TUI。装上两个示例，再开一个新会话，它会提示你试什么：

  ```bash
  pi install npm:@agegr/pi-ask-user
  pi install npm:@agegr/pi-tic-tac-toe
  ```

  `/ask-user-demo` 让 agent 用卡片问你几道选择题；`/tic-tac-toe` 打开一个和 agent 对弈的棋盘。扩展钉住（`pin: true`）的卡片不会折进过程详情里，也不会自己收起，直到你自己关掉它。自己写一个：见 [Integration Hooks](./integrations.md#web-cards-for-extension-tools-and-commands)。
- **pi 插件**：为 pi CLI 写的插件可以直接用。怎么安装、显示在哪里、和终端有什么区别，见 [在 Pi Web 里使用 pi 插件](./extensions.zh-CN.md)。
- **集成接口**：嵌入 Pi Web 的应用可以替换会话行的右键菜单，服务端的 pi 扩展可以让会话不因空闲被关闭；见 [Integration Hooks](./integrations.md)。

## 插件

Pi Web 可以直接使用 [pi 的插件](./extensions.zh-CN.md)。除此之外，插件在这里还能做到比终端更多的事：在聊天里或侧边标签页里显示可以操作的[网页卡片](./integrations.md#web-cards-for-extension-tools-and-commands)。下面这些 Pi Web 自己的插件，展示了卡片能做什么：

| 额外的能力 | 示例插件 | 功能 |
| --- | --- | --- |
| 工具调用变成聊天里可以操作的卡片 | [`npm:@agegr/pi-ask-user`](../examples/pi-ask-user/README.md) | AI 向你提选择题，可以先试 `/ask-user-demo` |
| 你和 AI 在聊天旁边操作同一张卡片 | [`npm:@agegr/pi-tic-tac-toe`](../examples/pi-tic-tac-toe/README.md) | `/tic-tac-toe`：和 AI 下井字棋 |
| 侧边标签页里的 3D 画面，实时跟随 AI 的状态 | [`npm:@agegr/pi-buddy`](../examples/pi-buddy/README.md) | `/buddy`：会对 AI 状态作出反应的 3D 机器人 |

安装时，在 **设置 › 插件** 里填表中的名称，或运行 `pi install <名称>`，再开一个新会话。

## 开发

本节沿用原版，仅供参考。在本仓库里请改用 [Bun 安装](#bun-安装) 中的命令：那里的 `npm install` 会重写被跟踪的 `package-lock.json`，而本分支只用 `npm install --package-lock-only` 记录它。

```bash
npm install
npm run dev
```

开发服务器运行在 [http://127.0.0.1:30141](http://127.0.0.1:30141)。常用检查命令：

```bash
npm test
bun check
npm run lint
```

日常开发时不要运行 `npm run build`；构建属于发布流程。构建写入 `dist/`，开发服务器只用 `.vinext/dev/` 里的状态，两者不再互相打扰——但构建仍属于发布流程。

开始做新功能之前，请先阅读[参与贡献](./CONTRIBUTING.zh-CN.md)，了解哪些改动在范围内以及提交 PR 前的检查项。

贡献者文档：[国际化](./i18n.md)和[发布流程](./release.md)。

## 仓库结构

```text
app/             App Router 界面和 API 路由，由 vinext 跑在 Vite 上
components/      React 界面组件
hooks/           客户端状态和交互 hooks
lib/             会话、智能体、模型、文件、Git 和安全逻辑
public/          静态资源和 PWA 文件
bin/             `pi-web` 启动器及其 CLI：CommonJS，在任何构建之前被加载
                 （`pi-web.cjs`、`pi-web-options.cjs`、`pi-web-commands.cjs`、
                 `pi-web-update.cjs`，以及旁边的进程、浏览器、网络、node 参数、
                 vinext 和终端辅助模块）
docs/            面向用户和贡献者的专题文档
e2e/             跑在 Apple WebKit 上的 Playwright 回归检查及其框架
demo/            上游的静态演示站，为同步上游而保留；本 fork 不发布
```

开发说明和 `docs/agents/` 下的专题笔记见 [AGENTS.md](../AGENTS.md)。

## 许可证

[MIT](../LICENSE)
