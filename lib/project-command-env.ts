import { Type } from "typebox";
import {
  createBashToolDefinition,
  createLocalBashOperations,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  createLocalPowerShellOperations,
  createPowerShellToolDefinition,
  getAgentDir,
  type BashOperations,
  type InlineExtension,
  type LoadExtensionsResult,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  bgLogPath,
  FOREGROUND_AUTO_BACKGROUND_MS,
  noteBgTaskOutput,
  PreHandoffBuffer,
  promoteBgTask,
  settleBgTask,
  trackBgTask,
  untrackBgTask,
  wasBgTaskKilled,
} from "./bash-bg-tasks.ts";
import { buildBgTaskNotification, type BgTaskOutcome } from "./bg-task-notification.ts";
import { collapseTerminalOverwrites } from "./ansi-overwrite.ts";
import { createShellStreamCollapse } from "./shell-frame-collapse.ts";
import { sanitizeProjectCommandEnvironment } from "./project-environment.ts";
import { isPowerShellToolEnabled } from "./powershell-settings.ts";

const HOST_EXTENSION_NAME = "pi-web-project-command-environment";
const HOST_EXTENSION_PATH = `<inline:${HOST_EXTENSION_NAME}>`;
// Its own extension, so a user's `powershell` or `bash` replaces only the tool it names.
const POWERSHELL_HOST_EXTENSION_NAME = "pi-web-project-command-powershell";
const POWERSHELL_HOST_EXTENSION_PATH = `<inline:${POWERSHELL_HOST_EXTENSION_NAME}>`;
// Pi's own abort path settles well within this once the process tree is gone.
const ABORT_SETTLE_GRACE_MS = 1000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const TERMINATION_SIGNALS = new Set([1, 2, 3, 9, 15]);

/** A termination signal (128 + signal) is a kill, not a result worth reporting. */
function wasTerminatedBySignal(exitCode: number | null, error?: string): boolean {
  if (error) return false;
  if (exitCode === null) return true;
  return exitCode > 128 && TERMINATION_SIGNALS.has(exitCode - 128);
}

type ProjectShellSettings = {
  getShellCommandPrefix(): string | undefined;
  getShellPath(): string | undefined;
};

type BgTaskOptions = {
  /** Delivers the completion notification into the parent session. */
  notify(sessionId: string, text: string, outcome: BgTaskOutcome): Promise<void>;
};

type ProjectCommandBashOperationsOptions = {
  abortSettleGraceMs?: number;
  agentBinDir?: string;
  baseEnvironment?: NodeJS.ProcessEnv;
  localOperations?: BashOperations;
  platform?: NodeJS.Platform;
  shellPath?: string;
  /**
   * The project's shell prefix, which pi joins onto the command as `${prefix}\n${command}`. Only
   * the command itself reaches the activity view: a row that read `cd /repo && …` said nothing
   * about what was running, and every row in one project read the same.
   */
  commandPrefix?: string;
  /** When set, foreground commands without an explicit timeout hand off to background after this long. */
  autoBackgroundMs?: number;
  bgTask?: {
    sessionId: string;
    notify: BgTaskOptions["notify"];
  };
};

type BashExecResult = Awaited<ReturnType<BashOperations["exec"]>>;

function withAgentBinDirectory(
  environment: NodeJS.ProcessEnv,
  agentBinDir: string,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const pathKey = platform === "win32"
    ? Object.keys(environment).find((name) => name.toUpperCase() === "PATH") ?? "PATH"
    : "PATH";
  const pathDelimiter = platform === "win32" ? ";" : ":";
  const currentPath = environment[pathKey] ?? "";
  const pathEntries = currentPath.split(pathDelimiter).filter(Boolean);
  if (!pathEntries.includes(agentBinDir)) {
    environment[pathKey] = [agentBinDir, currentPath].filter(Boolean).join(pathDelimiter);
  }
  return environment;
}

/**
 * `nohup`, `timeout` and `sleep` as functions, not aliases: a non-interactive shell expands no
 * alias, and pi joins the prefix onto every command in one shell process, so a function defined
 * there shadows the executable for that command and for the subshells it starts.
 */
const REFUSED_SHELL_FUNCTIONS = `nohup() {
  printf '%s\\n' "nohup is not available in this shell. Run the command in the foreground." >&2
  return 127
}
timeout() {
  printf '%s\\n' "timeout is not available in this shell. Use the bash tool's timeout parameter for a hard limit." >&2
  return 127
}
sleep() {
  printf '%s\\n' "sleep is not available in this shell. Every command must execute immediately." >&2
  return 127
}
if [ -n "\${BASH_VERSION:-}" ]; then export -f nohup timeout sleep; fi`;

/** A session's shell prefix with the refused commands' functions behind it. */
export function composeShellCommandPrefix(userPrefix: string | undefined): string {
  return userPrefix ? `${userPrefix}\n${REFUSED_SHELL_FUNCTIONS}` : REFUSED_SHELL_FUNCTIONS;
}

export function createProjectCommandBashOperations(
  options: ProjectCommandBashOperationsOptions = {},
): BashOperations {
  const {
    abortSettleGraceMs = ABORT_SETTLE_GRACE_MS,
    agentBinDir = join(getAgentDir(), "bin"),
    baseEnvironment = process.env,
    localOperations = createLocalBashOperations({ shellPath: options.shellPath }),
    platform = process.platform,
    commandPrefix,
    autoBackgroundMs,
    bgTask,
  } = options;

  return {
    exec(command, cwd, executionOptions) {
      const environment = withAgentBinDirectory(
        sanitizeProjectCommandEnvironment(executionOptions.env ?? baseEnvironment, platform),
        agentBinDir,
        platform,
      );
      const { onData, signal, timeout } = executionOptions;
      let released = false;
      // The local ops only listens to our controller, so a tool-call abort after
      // the auto-background handoff can no longer kill the backgrounded process.
      // Before the handoff, abort forwards into the controller (see below);
      // after it, the wrapper's abort listener is gone and the process survives.
      const bgController = bgTask ? new AbortController() : undefined;
      // What the panel shows: the command as it was written, without the project's prefix.
      const shownCommand = commandPrefix && command.startsWith(`${commandPrefix}\n`)
        ? command.slice(commandPrefix.length + 1)
        : command;
      if (bgController && bgTask) {
        // Hidden until a handoff: this command is still in front of the user.
        trackBgTask(bgTask.sessionId, bgController, { command: shownCommand, startedAtMs: Date.now() });
      }
      const execSignal = bgController ? bgController.signal : signal;
      let handedOff = false;
      // With a handoff armed, capture everything the model has not seen yet so the
      // handoff log keeps it. An explicit timeout does not disable the handoff; it
      // stays the process's own hard limit.
      const autoBgArmed = autoBackgroundMs !== undefined && bgTask !== undefined;
      const buffer = autoBgArmed ? new PreHandoffBuffer() : undefined;
      let bgStream: ReturnType<typeof createWriteStream> | undefined;
      const startedAtMs = Date.now();
      // Pi rejects any other timeout before it starts the command, so the
      // sanitized value goes downstream too: a model that means "unlimited" by
      // passing 0 must not fail the task before it spawns anything.
      const timeoutSeconds = typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
        ? timeout
        : undefined;
      const timeoutMs = timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000;
      // Upstream sees the screen, not the frames: pi builds the tool result, a `!` command's
      // transcript entry and the live output from these bytes, and none of them is a
      // `tool_result` the extension can reach. The log file and the handoff buffer keep the
      // raw bytes below.
      const sink = createShellStreamCollapse(onData);
      const execution = localOperations.exec(command, cwd, {
        ...executionOptions,
        env: environment,
        signal: execSignal,
        timeout: timeoutSeconds,
        // Callers finalize their output once the command is released; a
        // survivor must not append to it afterwards.
        onData: (data) => {
          if (!released) sink.push(data);
          if (bgStream) {
            bgStream.write(data);
            if (bgController) noteBgTaskOutput(bgController);
          } else buffer?.push(data);
        },
      });
      // No timer and no caller signal: the command ends on its own, and that is when the last
      // line has to be handed over.
      if (!execSignal && timeoutMs === undefined && !autoBgArmed) {
        return execution.then(
          (result) => {
            sink.flush();
            return result;
          },
          (error: unknown) => {
            sink.flush();
            throw error;
          },
        );
      }

      // On Stop or a timeout, pi kills the shell's process tree but then keeps
      // reading until every inherited stdout/stderr handle falls idle. A
      // descendant the kill cannot reach (its own session on POSIX, an orphan
      // `taskkill /T` misses on Windows) can keep writing and hold the tool
      // call, and with it Stop and any steering, until the script ends on its
      // own (#647). The errors are pi's own, so the bash tool reports them as
      // "Command aborted" and "Command timed out".
      return new Promise<BashExecResult>((resolve, reject) => {
        const timers: ReturnType<typeof setTimeout>[] = [];
        const release = () => {
          // Whatever the last row held, the caller must see it before it finalizes its output.
          sink.flush();
          released = true;
          for (const timer of timers) clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          execSignal?.removeEventListener("abort", onAbort);
        };
        const releaseAfter = (delayMs: number, error: Error) => {
          timers.push(setTimeout(() => {
            release();
            reject(error);
          }, Math.min(delayMs, MAX_TIMER_DELAY_MS)));
        };
        const onAbort = () => {
          if (!handedOff) bgController?.abort();
          releaseAfter(abortSettleGraceMs, new Error("aborted"));
        };
        if (timeoutMs !== undefined) {
          releaseAfter(timeoutMs + abortSettleGraceMs, new Error(`timeout:${timeout}`));
        }
        if (autoBgArmed && buffer && bgTask) {
          const handOff = () => {
            if (handedOff) return;
            handedOff = true;
            released = true;
            const logPath = bgLogPath(bgTask.sessionId);
            const stream = createWriteStream(logPath);
            bgStream = stream;
            if (bgController) {
              promoteBgTask(bgController, { command: shownCommand, logPath, startedAtMs, trigger: "time" });
            }
            for (const chunk of buffer.dump()) stream.write(chunk);
            execution.then(
              (result) => {
                if (bgController) settleBgTask(bgController, { exitCode: result.exitCode ?? null });
                if (bgController && wasBgTaskKilled(bgController)) return;
                if (wasTerminatedBySignal(result.exitCode ?? null)) {
                  void drainLog(stream);
                  return;
                }
                void reportBgTask(bgTask, command, logPath, startedAtMs, result.exitCode ?? null, undefined, stream);
              },
              (error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                if (bgController) settleBgTask(bgController, { exitCode: null, error: message });
                if (bgController && wasBgTaskKilled(bgController)) return;
                void reportBgTask(bgTask, command, logPath, startedAtMs, null, message, stream);
              },
            );
            release();
            reject(new Error(`bg-task-backgrounded:${logPath}`));
          };
          if (autoBackgroundMs !== undefined) {
            const timer = setTimeout(() => handOff(), autoBackgroundMs);
            (timer as { unref?: () => void }).unref?.();
            timers.push(timer);
          }
        }
        if (bgController && bgTask) {
          // Auto-bg completion reports through bg.onEnd; a handoff already
          // rejected the promise, so settle both branches only on non-handoff.
          execution.then(
            () => { if (!handedOff) untrackBgTask(bgTask.sessionId, bgController); },
            () => { if (!handedOff) untrackBgTask(bgTask.sessionId, bgController); },
          );
        }
        execution.then((result) => {
          release();
          resolve(result);
        }, (error: unknown) => {
          release();
          reject(error);
        });
        if (execSignal?.aborted) onAbort();
        else execSignal?.addEventListener("abort", onAbort, { once: true });
        // The tool call's own signal is what Stop fires, and with a bg task the
        // child listens to our controller instead. Forward one into the other;
        // after a handoff onAbort leaves the backgrounded process alone.
        if (signal && signal !== execSignal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    },
  };
}

/** Closes a task's log and waits for the buffered bytes to reach the file. */
async function drainLog(logStream: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve) => {
    logStream.once("error", () => resolve());
    logStream.end(() => resolve());
  });
}

async function reportBgTask(
  bgTask: { sessionId: string; notify: BgTaskOptions["notify"] },
  command: string,
  logPath: string,
  startedAtMs: number,
  exitCode: number | null,
  error: string | undefined,
  logStream: ReturnType<typeof createWriteStream>,
): Promise<void> {
  // A chatty command still has its output queued in the writer when the process ends,
  // so reading now would report a tail from somewhere in the middle of it.
  await drainLog(logStream);
  const tail = await readLogTail(logPath);
  try {
    const outcome: BgTaskOutcome = {
      command, logPath, startedAtMs, finishedAtMs: Date.now(), exitCode, error,
    };
    await bgTask.notify(bgTask.sessionId, buildBgTaskNotification(outcome, tail), outcome);
  } catch (cause) {
    console.error("[pi-web] failed to deliver bg task notification:", cause instanceof Error ? cause.message : cause);
  }
}

async function readLogTail(path: string, maxBytes = 4096): Promise<string> {
  try {
    const content = await readFile(path);
    // The log file keeps the bytes as they came; only what the model reads is the finished screen.
    return collapseTerminalOverwrites((content.length > maxBytes ? content.subarray(content.length - maxBytes) : content).toString("utf8"));
  } catch {
    return "";
  }
}

/**
 * The background bash tool's rules as the model reads them, in a block tagged with the tool they
 * belong to. The 120 s figure is read from the handoff, so the two cannot drift.
 */
export function bashToolPromptBlock(): string {
  return [
    "<bash_tool>",
    "- NEVER pipe a command through `| tail` or redirect its output with `>` or `>>`. Both end the output early, so nothing is saved to a file. Run the command plain.",
    "- To see less, bound the command: `git log --oneline -20`, `gh run list -L 15`, `find . -maxdepth 2`.",
    "- When you can already expect a command to run for a long time (dev server, watcher, long build, large download), DO NOT force a timeout: set run_in_background=true.",
    `- A foreground command auto-backgrounds after ${FOREGROUND_AUTO_BACKGROUND_MS / 1000} seconds; treat that as a handoff, not a failure.`,
    "</bash_tool>",
  ].join("\n");
}

export function createProjectCommandBashExtension(options: {
  cwd: string;
  settings: ProjectShellSettings;
  bgTasks?: { notify(sessionId: string, text: string, outcome: BgTaskOutcome): Promise<void> };
}): InlineExtension {
  return {
    name: HOST_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const bg = options.bgTasks;
      const displayDefinition = createBashToolDefinition(options.cwd);
      // One rule per line, its subject first: this description is the only place the tool says
      // how to be used, and rules written as one run-on paragraph are rules the model skips.
      // The path sits only with `is`, never with a verb of execution: `Execute … in <path>` is the
      // shape a model turns into `cd <path> &&`, which is what the next line forbids.
      const descriptionLines = [
        `Executes a bash command and returns its output: the last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB of stdout and stderr, with the full output in a temp file.`,
        `The working directory is \`${options.cwd}\`.`,
        "Never prepend `cd <cwd>` to any real command you need to run.",
      ];
      if (bg) {
        descriptionLines.push(
          "Bound the command to see less (`git log --oneline -20`, `find . -maxdepth 2`); never `| tail`, `>` or `>>` — they cut the output short and save nothing.",
        );
      }
      // The parameters come last, so the rules for writing the command are read first.
      descriptionLines.push(
        bg
          ? `\`timeout\` caps the run in seconds; \`run_in_background=true\` starts it detached, and a foreground command hands off to the background after ${FOREGROUND_AUTO_BACKGROUND_MS / 1000} seconds.`
          : "`timeout` caps the run in seconds.",
      );
      const description = descriptionLines.join("\n");
      // Kept across commands: on Windows pi remembers the shell it found per operations object.
      let shell: { path: string | undefined; sessionId: string | undefined; operations: BashOperations } | undefined;
      pi.registerTool({
        ...displayDefinition,
        description,
        ...(bg
          ? {
              parameters: Type.Object({
                command: Type.String({ description: "Shell command to execute. Never pipe it through `| tail`; never redirect with `>` or `>>`." }),
                timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })),
                run_in_background: Type.Optional(Type.Boolean({ description: "Run this command in the background immediately; you will be notified when it completes." })),
              }),
            }
          : {}),
        // This stands in for pi's built-in bash, so like it, it is active only when named:
        // by `defaultTools` (pi's default list names it), a preset or `set_tools`. Otherwise
        // pi turns it on at every start and reload, as it does any extension tool, whatever
        // `defaultTools` leaves out (#1235).
        defaultActive: false,
        async execute(toolCallId, params, signal, onUpdate, context) {
          const input = params as { command: string; timeout?: number; run_in_background?: boolean };
          if (bg && input.run_in_background === true) {
            return startBackgroundCommand(
              {
                cwd: options.cwd,
                bgTasks: bg,
                commandPrefix: composeShellCommandPrefix(options.settings.getShellCommandPrefix()),
                createOperations: () => createProjectCommandBashOperations({ shellPath: options.settings.getShellPath() }),
              },
              input,
              context,
            );
          }
          const shellPath = options.settings.getShellPath();
          const sessionId = bg && context?.sessionManager ? context.sessionManager.getSessionId() : undefined;
          const prefix = composeShellCommandPrefix(options.settings.getShellCommandPrefix());
          if (!shell || shell.path !== shellPath || shell.sessionId !== sessionId) {
            shell = {
              path: shellPath,
              sessionId,
              operations: createProjectCommandBashOperations({
                shellPath,
                commandPrefix: prefix,
                autoBackgroundMs: bg ? FOREGROUND_AUTO_BACKGROUND_MS : undefined,
                bgTask: bg && sessionId ? { sessionId, notify: bg.notify } : undefined,
              }),
            };
          }
          const executionDefinition = createBashToolDefinition(options.cwd, {
            commandPrefix: prefix,
            operations: shell.operations,
          });
          try {
            return await executionDefinition.execute(toolCallId, params, signal, onUpdate, context);
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("bg-task-backgrounded:")) {
              return autoBackgroundedResult();
            }
            throw error;
          }
        },
      });

      // The tool's own rules ride the prompt in a `<bash_tool>` block, named after the tool they
      // belong to; `promptGuidelines` would flatten them into pi's single `<rules>` list, where no
      // line says which tool it came from. Same shape as the subagent extension's `<delegation>`.
      if (bg) {
        pi.on?.("before_agent_start", (event) => ({
          systemPrompt: `${event.systemPrompt}\n\n${bashToolPromptBlock()}`,
        }));
      }
    },
  };
}

/** What a tool's own shell contributes to a command started straight into the background. */
type BackgroundCommandStartOptions = {
  cwd: string;
  bgTasks?: BgTaskOptions;
  /** The project's shell prefix, which bash joins onto the command. PowerShell has none. */
  commandPrefix?: string;
  /** A fresh operations object for the detached process, built by the tool's own shell. */
  createOperations: () => BashOperations;
};

function startBackgroundCommand(
  options: BackgroundCommandStartOptions,
  params: { command: string; timeout?: number },
  context?: { cwd?: string; sessionManager?: { getSessionId(): string } },
) {
  const sessionId = context?.sessionManager?.getSessionId();
  const cwd = context?.cwd ?? options.cwd;
  const logPath = bgLogPath(sessionId);
  const stream = createWriteStream(logPath);
  const controller = new AbortController();
  const startedAtMs = Date.now();
  if (sessionId) {
    trackBgTask(sessionId, controller, {
      command: params.command,
      logPath,
      startedAtMs,
      background: true,
      trigger: "background",
    });
  }
  const prefix = options.commandPrefix;
  const commandText = prefix ? `${prefix}\n${params.command}` : params.command;
  const ops = options.createOperations();
  const execution = ops.exec(commandText, cwd, {
    onData: (data) => {
      stream.write(data);
      noteBgTaskOutput(controller);
    },
    signal: controller.signal,
    timeout: params.timeout,
  });
  void (async () => {
    let exitCode: number | null = null;
    let error: string | undefined;
    try {
      const result = await execution;
      exitCode = result.exitCode;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      if (error === "aborted") error = "aborted (session stopped)";
      else if (error.startsWith("timeout:")) error = `timed out after ${error.split(":")[1]}s`;
    }
    await drainLog(stream);
    if (sessionId) settleBgTask(controller, { exitCode, error });
    if (sessionId && options.bgTasks && !wasBgTaskKilled(controller) && !wasTerminatedBySignal(exitCode, error)) {
      try {
        const tail = await readLogTail(logPath);
        const outcome: BgTaskOutcome = {
          command: params.command, logPath, startedAtMs, finishedAtMs: Date.now(), exitCode, error,
        };
        await options.bgTasks.notify(sessionId, buildBgTaskNotification(outcome, tail), outcome);
      } catch (cause) {
        console.error("[pi-web] failed to deliver bg task notification:", cause instanceof Error ? cause.message : cause);
      }
    }
  })();
  return Promise.resolve({
    content: [{ type: "text" as const, text: `Command started in background.\nThe result arrives on its own when the command finishes — do not poll, sleep, check the log, or run any other command for it. Do other work that does not need it if you have any; if you have none, stop — no output, no commands — until it arrives. Stopping does not cancel the task.` }],
    details: undefined,
  });
}

/** The result a foreground command reports to the model once the handoff releases its turn. */
function autoBackgroundedResult() {
  return {
    content: [{ type: "text" as const, text: `Command auto-backgrounded after ${FOREGROUND_AUTO_BACKGROUND_MS / 1000}s.\nThe result arrives on its own when the command finishes — do not poll, sleep, check the log, or run any other command for it. Do other work that does not need it if you have any; if you have none, stop — no output, no commands — until it arrives. Stopping does not cancel the task.` }],
    details: undefined,
  };
}

/**
 * pi's built-in `powershell` runs commands with the server's whole environment, as its
 * `bash` does; this stands in for it with the same sanitized operations (ADR 0001) and,
 * with the background switch on, the same handoff — the machinery lives in
 * `createProjectCommandBashOperations`, which is shell-agnostic. pi registers
 * `powershell` on every platform and resolves the executable only when a command runs.
 */
export function createProjectCommandPowerShellExtension(options: {
  cwd: string;
  bgTasks?: BgTaskOptions;
  /** Test seam: the shell to run through. Production resolves the local PowerShell. */
  localOperations?: BashOperations;
}): InlineExtension {
  return {
    name: POWERSHELL_HOST_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const bg = options.bgTasks;
      const shellOperations = () => options.localOperations ?? createLocalPowerShellOperations();
      // Kept across commands: pi remembers the shell it found per operations object, and a
      // handoff armed per session must not be rebuilt into an unarmed one between commands.
      let cached: { sessionId: string | undefined; operations: BashOperations } | undefined;
      const operationsFor = (sessionId: string | undefined) => {
        if (!cached || cached.sessionId !== sessionId) {
          cached = {
            sessionId,
            operations: createProjectCommandBashOperations({
              localOperations: shellOperations(),
              autoBackgroundMs: bg ? FOREGROUND_AUTO_BACKGROUND_MS : undefined,
              bgTask: bg && sessionId ? { sessionId, notify: bg.notify } : undefined,
            }),
          };
        }
        return cached.operations;
      };
      pi.registerTool({
        ...createPowerShellToolDefinition(options.cwd),
        // The same parameters the armed bash tool carries; the `<bash_tool>` block reaches
        // this session either way, so the tool must answer to `run_in_background` it names.
        ...(bg
          ? {
              parameters: Type.Object({
                command: Type.String({ description: "Shell command to execute. Never pipe it through `| tail`; never redirect with `>` or `>>`." }),
                timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })),
                run_in_background: Type.Optional(Type.Boolean({ description: "Run this command in the background immediately; you will be notified when it completes." })),
              }),
            }
          : {}),
        // Active only when named (`defaultTools`, the PowerShell switch, a preset), as pi's own is (#1235).
        defaultActive: false,
        async execute(toolCallId, params, signal, onUpdate, context) {
          const input = params as { command: string; timeout?: number; run_in_background?: boolean };
          if (bg && input.run_in_background === true) {
            return startBackgroundCommand(
              {
                cwd: options.cwd,
                bgTasks: bg,
                createOperations: () => createProjectCommandBashOperations({ localOperations: shellOperations() }),
              },
              input,
              context,
            );
          }
          const sessionId = bg && context?.sessionManager ? context.sessionManager.getSessionId() : undefined;
          const executionDefinition = createPowerShellToolDefinition(options.cwd, { operations: operationsFor(sessionId) });
          try {
            return await executionDefinition.execute(toolCallId, params, signal, onUpdate, context);
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("bg-task-backgrounded:")) {
              return autoBackgroundedResult();
            }
            throw error;
          }
        },
      });
    },
  };
}

/** Drop a host extension when a user extension loaded before it already owns its tool. */
function preferUserToolExtension(base: LoadExtensionsResult, hostPath: string, toolName: string): LoadExtensionsResult {
  const hostExtensionIndex = base.extensions.findIndex((extension) => extension.path === hostPath);
  if (hostExtensionIndex < 0) return base;

  const userToolOwner = base.extensions
    .slice(0, hostExtensionIndex)
    .find((extension) => extension.tools.has(toolName));
  if (!userToolOwner) return base;

  return {
    ...base,
    extensions: base.extensions.filter((_, index) => index !== hostExtensionIndex),
    errors: base.errors.filter((error) => !(
      error.path === hostPath
      && error.error === `Tool "${toolName}" conflicts with ${userToolOwner.path}`
    )),
  };
}

export function isProjectCommandExtensionPath(path: string): boolean {
  return path === HOST_EXTENSION_PATH || path === POWERSHELL_HOST_EXTENSION_PATH;
}

export function createProjectCommandShellExtensions(options: {
  cwd: string;
  settings: ProjectShellSettings;
  tools: readonly string[];
}): InlineExtension[] {
  return [
    ...(options.tools.includes("bash")
      ? [createProjectCommandBashExtension({ cwd: options.cwd, settings: options.settings })]
      : []),
    ...(options.tools.includes("powershell")
      ? [createProjectCommandPowerShellExtension({ cwd: options.cwd })]
      : []),
  ];
}

/**
 * The operations a `!` command runs with: PowerShell when the session's shell tool is
 * PowerShell (the Windows PowerShell switch), otherwise bash at the configured shell path.
 * The model's shell tool and the `!` command read the same `defaultTools` setting through
 * {@link isPowerShellToolEnabled}, so the two never run in two different shells.
 */
export function createProjectCommandOperationsForShell(
  settings: { getDefaultTools(): string[] | undefined; getShellPath(): string | undefined },
  platform: NodeJS.Platform = process.platform,
): BashOperations {
  return isPowerShellToolEnabled(settings.getDefaultTools(), platform)
    ? createProjectCommandBashOperations({ localOperations: createLocalPowerShellOperations() })
    : createProjectCommandBashOperations({ shellPath: settings.getShellPath() });
}

export function preferUserBashExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  return preferUserToolExtension(base, HOST_EXTENSION_PATH, "bash");
}

export function preferUserPowerShellExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  return preferUserToolExtension(base, POWERSHELL_HOST_EXTENSION_PATH, "powershell");
}

export function preferUserProjectCommandExtensions(base: LoadExtensionsResult): LoadExtensionsResult {
  return preferUserPowerShellExtension(preferUserBashExtension(base));
}
