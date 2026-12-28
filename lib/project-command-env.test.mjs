import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import {
  DefaultResourceLoader,
  createBashToolDefinition,
  createLocalBashOperations,
  getAgentDir,
  getPowerShellConfig,
} from "@earendil-works/pi-coding-agent";

import {
  bashToolPromptBlock,
  createProjectCommandBashExtension,
  createProjectCommandBashOperations,
  createProjectCommandOperationsForShell,
  createProjectCommandPowerShellExtension,
  preferUserBashExtension,
  preferUserPowerShellExtension,
} from "./project-command-env.ts";
import { sanitizeProjectCommandEnvironment } from "./project-environment.ts";
import { parseBgTaskReport } from "./bg-task-notification.ts";
import { resolveBgTaskLogPath } from "./bg-task-log.ts";
import { listBgTasks } from "./bash-bg-tasks.ts";
import { settle, waitFor } from "./__fixtures__/async-wait.mjs";

// This fork runs on Bun with no Node.js installed, so a child process the suite
// spawns is the runtime the suite runs on: bun under `bun test`, node under
// `npm test`. The assertions below are about the child's environment and how
// the tool ends the command, never about which runtime printed them.
const RUNTIME = process.execPath;

function powerShellAvailable() {
  try {
    getPowerShellConfig();
    return true;
  } catch {
    return false;
  }
}

const HOST_ENVIRONMENT = {
  PORT: "30141",
  NODE_ENV: "production",
  NEXT_RUNTIME: "nodejs",
  NEXT_PRIVATE_WORKER: "1",
  PATH: "/usr/local/bin:/usr/bin",
  HOME: "/home/pi",
  HTTPS_PROXY: "http://proxy.example",
  OPENROUTER_API_KEY: "secret",
  PI_USER_SETTING: "preserved",
  PI_WEB_PASSWORD: "web-login-password",
};

test("sanitizes host variables using platform casing rules", () => {
  assert.deepEqual(
    sanitizeProjectCommandEnvironment(HOST_ENVIRONMENT, "linux"),
    {
      PATH: HOST_ENVIRONMENT.PATH,
      HOME: HOST_ENVIRONMENT.HOME,
      HTTPS_PROXY: HOST_ENVIRONMENT.HTTPS_PROXY,
      OPENROUTER_API_KEY: HOST_ENVIRONMENT.OPENROUTER_API_KEY,
      PI_USER_SETTING: HOST_ENVIRONMENT.PI_USER_SETTING,
    },
  );
  assert.deepEqual(
    sanitizeProjectCommandEnvironment(
      {
        Port: "30141",
        node_env: "production",
        Next_Runtime: "nodejs",
        NEXT_PUBLIC_FLAG: "1",
        Pi_Web_Password: "web-login-password",
        Path: "C:\\Windows",
      },
      "win32",
    ),
    { Path: "C:\\Windows" },
  );
  assert.deepEqual(
    sanitizeProjectCommandEnvironment(
      {
        PORT: "30141",
        Port: "project-value",
        NODE_ENV: "production",
        node_env: "project-mode",
        NEXT_RUNTIME: "nodejs",
        Next_Runtime: "project-runtime",
      },
      "linux",
    ),
    {
      Port: "project-value",
      node_env: "project-mode",
      Next_Runtime: "project-runtime",
    },
  );
});

test("agent bash removes host variables while preserving SDK and user environment", async () => {
  const original = {
    PORT: process.env.PORT,
    NODE_ENV: process.env.NODE_ENV,
    NEXT_RUNTIME: process.env.NEXT_RUNTIME,
    NEXT_PRIVATE_WORKER: process.env.NEXT_PRIVATE_WORKER,
    PI_USER_SETTING: process.env.PI_USER_SETTING,
    PI_WEB_PASSWORD: process.env.PI_WEB_PASSWORD,
  };
  Object.assign(process.env, {
    PORT: "30141",
    NODE_ENV: "production",
    NEXT_RUNTIME: "nodejs",
    NEXT_PRIVATE_WORKER: "1",
    PI_USER_SETTING: "preserved",
    PI_WEB_PASSWORD: "web-login-password",
  });

  try {
    const extension = createProjectCommandBashExtension({
      cwd: process.cwd(),
      settings: {
        getShellCommandPrefix: () => undefined,
        getShellPath: () => undefined,
      },
    });
    let registeredTool;
    await extension.factory({
      registerTool(tool) {
        registeredTool = tool;
      },
    });

    const result = await registeredTool.execute(
      "issue-484",
      {
        command: `'${RUNTIME}' -e 'console.log(JSON.stringify({PORT:process.env.PORT,NODE_ENV:process.env.NODE_ENV,NEXT_RUNTIME:process.env.NEXT_RUNTIME,NEXT_PRIVATE_WORKER:process.env.NEXT_PRIVATE_WORKER,PI_USER_SETTING:process.env.PI_USER_SETTING,PI_WEB_PASSWORD:process.env.PI_WEB_PASSWORD,PI_SESSION_ID:process.env.PI_SESSION_ID,PATH:process.env.PATH}))'`,
      },
      undefined,
      undefined,
      {
        model: undefined,
        thinkingLevel: "off",
        sessionManager: {
          getSessionId: () => "session-484",
          getSessionFile: () => undefined,
        },
      },
    );
    const childEnvironment = JSON.parse(result.content[0].text);

    assert.equal(childEnvironment.PORT, undefined);
    assert.equal(childEnvironment.NODE_ENV, undefined);
    assert.equal(childEnvironment.NEXT_RUNTIME, undefined);
    assert.equal(childEnvironment.NEXT_PRIVATE_WORKER, undefined);
    assert.equal(childEnvironment.PI_USER_SETTING, "preserved");
    assert.equal(childEnvironment.PI_WEB_PASSWORD, undefined);
    assert.equal(childEnvironment.PI_SESSION_ID, "session-484");
    assert.ok(childEnvironment.PATH.split(delimiter).includes(join(getAgentDir(), "bin")));
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test(
  "agent powershell removes host variables while preserving SDK and user environment",
  { skip: powerShellAvailable() ? false : "no PowerShell executable" },
  async () => {
    const names = ["PORT", "NODE_ENV", "NEXT_RUNTIME", "NEXT_PRIVATE_WORKER", "PI_USER_SETTING", "PI_WEB_PASSWORD"];
    const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    Object.assign(process.env, {
      PORT: "30141",
      NODE_ENV: "production",
      NEXT_RUNTIME: "nodejs",
      NEXT_PRIVATE_WORKER: "1",
      PI_USER_SETTING: "preserved",
      PI_WEB_PASSWORD: "web-login-password",
    });

    try {
      const extension = createProjectCommandPowerShellExtension({ cwd: process.cwd() });
      let registeredTool;
      await extension.factory({
        registerTool(tool) {
          registeredTool = tool;
        },
      });
      assert.equal(registeredTool.name, "powershell");
      assert.equal(registeredTool.defaultActive, false);

      const result = await registeredTool.execute(
        "powershell-env",
        {
          command: `node -e "console.log(JSON.stringify({PORT:process.env.PORT,NODE_ENV:process.env.NODE_ENV,NEXT_RUNTIME:process.env.NEXT_RUNTIME,NEXT_PRIVATE_WORKER:process.env.NEXT_PRIVATE_WORKER,PI_USER_SETTING:process.env.PI_USER_SETTING,PI_WEB_PASSWORD:process.env.PI_WEB_PASSWORD,PI_SESSION_ID:process.env.PI_SESSION_ID,PATH:process.env.PATH}))"`,
        },
        undefined,
        undefined,
        {
          model: undefined,
          thinkingLevel: "off",
          sessionManager: {
            getSessionId: () => "session-powershell",
            getSessionFile: () => undefined,
          },
        },
      );
      const text = result.content.map((part) => part.text).join("").trim();
      const childEnvironment = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));

      assert.equal(childEnvironment.PORT, undefined);
      assert.equal(childEnvironment.NODE_ENV, undefined);
      assert.equal(childEnvironment.NEXT_RUNTIME, undefined);
      assert.equal(childEnvironment.NEXT_PRIVATE_WORKER, undefined);
      assert.equal(childEnvironment.PI_WEB_PASSWORD, undefined);
      assert.equal(childEnvironment.PI_USER_SETTING, "preserved");
      assert.equal(childEnvironment.PI_SESSION_ID, "session-powershell");
      assert.ok(childEnvironment.PATH.split(delimiter).includes(join(getAgentDir(), "bin")));
    } finally {
      for (const [name, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  },
);

// What an animated installer writes: one row, repainted. The log file keeps those bytes; the
// report the model reads, the tool result and the live output are the row the animation ended on
// (`lib/shell-frame-collapse.test.mjs` covers how each seam gets there).
const FRAME_WRITER = 'process.stdout.write("\\x1b[?25l\\u25d2 installing\\x1b[1G\\x1b[J\\u25c7 installed\\x1b[?25h\\n")';
const FRAME_OUTPUT = "\u25c7 installed\n";

const toolContext = (sessionId) => ({
  model: undefined,
  thinkingLevel: "off",
  sessionManager: { getSessionId: () => sessionId, getSessionFile: () => undefined },
});

async function registerBashTool(bgTasks) {
  const extension = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: { getShellCommandPrefix: () => undefined, getShellPath: () => undefined },
    ...(bgTasks ? { bgTasks } : {}),
  });
  let registeredTool;
  await extension.factory({ registerTool(tool) { registeredTool = tool; } });
  return registeredTool;
}

test("a background command's report carries the finished screen, not its frames", async () => {
  const notifications = [];
  const tool = await registerBashTool({ notify: async (_id, text) => { notifications.push(text); } });
  await tool.execute(
    "frames-bg",
    { command: `'${RUNTIME}' -e '${FRAME_WRITER}'`, run_in_background: true },
    undefined,
    undefined,
    toolContext("session-frames-bg"),
  );

  const report = await awaitNotification(notifications);
  assert.ok(report, "a report was delivered");
  const parsed = parseBgTaskReport(report);
  assert.ok(parsed, "the report parses");
  assert.ok(parsed.tail.includes(FRAME_OUTPUT.trim()), parsed.tail);
  assert.ok(!parsed.tail.includes("\u25d2"), parsed.tail);
});

test("nohup, timeout and sleep are refused as shell functions, in every command position", async () => {
  const tool = await registerBashTool();
  const dir = await mkdtemp(join(tmpdir(), "pi-web-refused-"));
  const run = (command) => tool.execute(
    `refused-${command.replace(/\W+/g, "-")}`,
    { command },
    undefined,
    undefined,
    undefined,
  );

  try {
    const nohup = await run(`nohup touch ${dir}/plain`);
    assert.match(nohup.content[0].text, /nohup is not available/);
    assert.ok(!existsSync(`${dir}/plain`), "nohup did not run");

    const piped = await run(`echo started | nohup touch ${dir}/piped`);
    assert.match(piped.content[0].text, /nohup is not available/);
    assert.ok(!existsSync(`${dir}/piped`), "nohup after a pipe did not run");

    const chained = await run(`echo started && nohup touch ${dir}/chained`);
    assert.match(chained.content[0].text, /nohup is not available/);
    assert.ok(!existsSync(`${dir}/chained`), "nohup after && did not run");

    const substituted = await run(`echo $(nohup touch ${dir}/substituted)`);
    assert.match(substituted.content[0].text, /nohup is not available/);
    assert.ok(!existsSync(`${dir}/substituted`), "nohup in a substitution did not run");

    const subshell = await run(`bash -c 'nohup touch ${dir}/subshell'`);
    assert.match(subshell.content[0].text, /nohup is not available/);
    assert.ok(!existsSync(`${dir}/subshell`), "nohup in a child shell did not run");

    const timeout = await run(`timeout 5 touch ${dir}/timeout`);
    assert.match(timeout.content[0].text, /timeout is not available/);
    assert.ok(!existsSync(`${dir}/timeout`), "timeout did not run");

    const sleep = await run(`sleep 5 && touch ${dir}/sleep`);
    assert.match(sleep.content[0].text, /sleep is not available/);
    assert.ok(!existsSync(`${dir}/sleep`), "sleep did not run");

    // The words as arguments are ordinary text and still run.
    const argument = await run(`echo timeout nohup`);
    assert.equal(argument.content[0].text.trim(), "timeout nohup");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("agent bash reads current shell settings for every execution", async () => {
  let commandPrefix = "export PI_WEB_PREFIX=first";
  const extension = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: {
      getShellCommandPrefix: () => commandPrefix,
      getShellPath: () => undefined,
    },
  });
  let registeredTool;
  await extension.factory({
    registerTool(tool) {
      registeredTool = tool;
    },
  });
  const execute = () => registeredTool.execute(
    "settings-reload",
    { command: "printf %s \"$PI_WEB_PREFIX\"" },
    undefined,
    undefined,
    undefined,
  );

  assert.equal((await execute()).content[0].text, "first");
  commandPrefix = "export PI_WEB_PREFIX=second";
  assert.equal((await execute()).content[0].text, "second");
});

test("direct bash removes host variables and allows explicit project values", async () => {
  const agentBinDir = join(process.cwd(), ".test-agent", "bin");
  const operations = createProjectCommandBashOperations({
    agentBinDir,
    baseEnvironment: {
      ...HOST_ENVIRONMENT,
      PATH: process.env.PATH,
      PI_SESSION_ID: "stale-host-value",
    },
    localOperations: createLocalBashOperations(),
  });
  let output = "";

  await operations.exec(
    `NODE_ENV=test PORT=3200 '${RUNTIME}' -e 'console.log(JSON.stringify({PORT:process.env.PORT,NODE_ENV:process.env.NODE_ENV,NEXT_RUNTIME:process.env.NEXT_RUNTIME,PI_USER_SETTING:process.env.PI_USER_SETTING,PATH:process.env.PATH}))'`,
    process.cwd(),
    { onData: (chunk) => { output += chunk.toString(); } },
  );
  const childEnvironment = JSON.parse(output);

  assert.equal(childEnvironment.PORT, "3200");
  assert.equal(childEnvironment.NODE_ENV, "test");
  assert.equal(childEnvironment.NEXT_RUNTIME, undefined);
  assert.equal(childEnvironment.PI_USER_SETTING, "preserved");
  assert.ok(childEnvironment.PATH.split(delimiter).includes(agentBinDir));
});

test("direct bash preserves execution controls and streaming callbacks", async () => {
  const signal = new AbortController().signal;
  let received;
  let streamed = "";
  const operations = createProjectCommandBashOperations({
    baseEnvironment: HOST_ENVIRONMENT,
    localOperations: {
      async exec(command, cwd, options) {
        received = { command, cwd, options };
        options.onData(Buffer.from("streamed"));
        return { exitCode: 0 };
      },
    },
  });

  await operations.exec("echo ready", "/project", {
    onData: (chunk) => { streamed += chunk.toString(); },
    signal,
    timeout: 12,
  });

  assert.equal(received.command, "echo ready");
  assert.equal(received.cwd, "/project");
  assert.equal(received.options.signal, signal);
  assert.equal(received.options.timeout, 12);
  assert.equal(streamed, "streamed");
});

// A `!` command runs in the session's configured shell: a powershell session takes the PowerShell
// branch and never resolves a bash path, so it needs no bash installed; a bash session (and any
// non-Windows session, where the switch cannot be on) runs bash at the configured path.
test("a `!` command picks its shell from the session's configured shell tool", () => {
  let bashPathAskedForPowerShell = false;
  const powershellOperations = createProjectCommandOperationsForShell(
    {
      getDefaultTools: () => ["powershell"],
      getShellPath: () => { bashPathAskedForPowerShell = true; return "/usr/bin/bash"; },
    },
    "win32",
  );
  assert.equal(typeof powershellOperations.exec, "function");
  assert.equal(bashPathAskedForPowerShell, false, "a powershell session never resolves a bash path");

  let bashPathAsked = false;
  const bashOperations = createProjectCommandOperationsForShell(
    { getDefaultTools: () => ["bash"], getShellPath: () => { bashPathAsked = true; return "/usr/bin/bash"; } },
    "win32",
  );
  assert.equal(typeof bashOperations.exec, "function");
  assert.equal(bashPathAsked, true, "a bash session resolves the configured shell path");

  let askedOnLinux = false;
  createProjectCommandOperationsForShell(
    { getDefaultTools: () => ["powershell"], getShellPath: () => { askedOnLinux = true; } },
    "linux",
  );
  assert.equal(askedOnLinux, true, "off Windows the switch cannot be on, so `!` stays bash");
});

test(
  "a powershell-configured session runs a `!` command in PowerShell",
  { skip: powerShellAvailable() ? false : "no PowerShell executable" },
  async () => {
    const operations = createProjectCommandOperationsForShell(
      { getDefaultTools: () => ["powershell"], getShellPath: () => undefined },
      "win32",
    );
    let output = "";
    await operations.exec("Write-Output 'bang-powershell'", process.cwd(), {
      onData: (chunk) => { output += chunk.toString(); },
    });
    assert.match(output, /bang-powershell/);
  },
);

test("Stop releases a command whose output a surviving process keeps open", async () => {
  let forward;
  let settleLocal;
  const operations = createProjectCommandBashOperations({
    abortSettleGraceMs: 20,
    baseEnvironment: HOST_ENVIRONMENT,
    localOperations: {
      exec(_command, _cwd, options) {
        forward = options.onData;
        // Pi's backend keeps waiting while an inherited pipe is still written to.
        return new Promise((_resolve, reject) => {
          settleLocal = () => reject(new Error("aborted"));
        });
      },
    },
  });
  const controller = new AbortController();
  let streamed = "";
  const execution = operations.exec("python a.py & python b.py & wait", "/project", {
    onData: (chunk) => { streamed += chunk.toString(); },
    signal: controller.signal,
  });

  forward(Buffer.from("before "));
  controller.abort();
  forward(Buffer.from("during "));
  await assert.rejects(execution, { message: "aborted" });
  forward(Buffer.from("after"));
  // The survivor finally exits; its late settlement must go nowhere.
  settleLocal();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(streamed, "before during ");
});

test("Stop keeps pi's own abort result when the process tree dies in time", async () => {
  const piAbortError = new Error("aborted");
  const operations = createProjectCommandBashOperations({
    abortSettleGraceMs: 5_000,
    baseEnvironment: HOST_ENVIRONMENT,
    localOperations: {
      exec(_command, _cwd, options) {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => setTimeout(() => reject(piAbortError), 10));
        });
      },
    },
  });
  const controller = new AbortController();
  const startedAt = Date.now();
  const execution = operations.exec("python a.py", "/project", {
    onData() {},
    signal: controller.signal,
  });

  controller.abort();
  await assert.rejects(execution, (error) => error === piAbortError);
  assert.ok(Date.now() - startedAt < 1_000);
});

test(
  "Stop ends the bash tool while an escaped descendant keeps writing",
  { skip: process.platform === "win32", timeout: 10_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "pi-web-bash-abort-"));
    const pidFile = join(directory, "survivor.pid");
    t.after(async () => {
      try {
        process.kill(Number(await readFile(pidFile, "utf8")), "SIGKILL");
      } catch {}
      await rm(directory, { recursive: true, force: true });
    });
    // `detached` puts the writer in its own session, out of reach of the
    // process-group kill, while it still holds the tool's stdout.
    const survivor = [
      "const { spawn } = require('node:child_process');",
      "const writer = spawn(process.execPath, ['-e', 'setInterval(() => console.log(Date.now()), 20)'],",
      "  { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });",
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(writer.pid));`,
      "setInterval(() => {}, 1000);",
    ].join(" ");
    const tool = createBashToolDefinition(directory, {
      operations: createProjectCommandBashOperations({ abortSettleGraceMs: 200 }),
    });
    const controller = new AbortController();
    let outputSeen;
    const outputStarted = new Promise((resolve) => { outputSeen = resolve; });
    const execution = tool.execute(
      "issue-647",
      { command: `'${RUNTIME}' -e ${JSON.stringify(survivor)}` },
      controller.signal,
      (update) => {
        if (update.content[0]?.text) outputSeen();
      },
      undefined,
    );

    await outputStarted;
    const abortedAt = Date.now();
    controller.abort();
    await assert.rejects(execution, /Command aborted$/);

    assert.ok(Date.now() - abortedAt < 3_000);
    // The release came from Pi Web, not from the writer going away.
    const survivorPid = Number(await readFile(pidFile, "utf8"));
    assert.doesNotThrow(() => process.kill(survivorPid, 0));
  },
);

test("a timeout releases a command whose output a surviving process keeps open", async () => {
  let settleLocal;
  const operations = createProjectCommandBashOperations({
    abortSettleGraceMs: 20,
    baseEnvironment: HOST_ENVIRONMENT,
    localOperations: {
      exec() {
        // Pi's timeout killed the tree but an inherited pipe is still written to.
        return new Promise((_resolve, reject) => {
          settleLocal = () => reject(new Error("timeout:0.01"));
        });
      },
    },
  });

  await assert.rejects(
    operations.exec("python a.py", "/project", { onData() {}, timeout: 0.01 }),
    { message: "timeout:0.01" },
  );
  settleLocal();
  await new Promise((resolve) => setImmediate(resolve));
});

test("a command that finishes before its timeout keeps its result", async () => {
  const operations = createProjectCommandBashOperations({
    abortSettleGraceMs: 20,
    baseEnvironment: HOST_ENVIRONMENT,
    localOperations: {
      exec: async () => ({ exitCode: 0 }),
    },
  });

  assert.deepEqual(
    await operations.exec("true", "/project", { onData() {}, timeout: 0.01 }),
    { exitCode: 0 },
  );
  // Nothing may fire after the result: the timer is cleared with the release.
  await new Promise((resolve) => setTimeout(resolve, 60));
});

test(
  "a timeout ends the bash tool while an escaped descendant keeps writing",
  { skip: process.platform === "win32", timeout: 10_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "pi-web-bash-timeout-"));
    const pidFile = join(directory, "survivor.pid");
    t.after(async () => {
      try {
        process.kill(Number(await readFile(pidFile, "utf8")), "SIGKILL");
      } catch {}
      await rm(directory, { recursive: true, force: true });
    });
    const survivor = [
      "const { spawn } = require('node:child_process');",
      "const writer = spawn(process.execPath, ['-e', 'setInterval(() => console.log(Date.now()), 20)'],",
      "  { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });",
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(writer.pid));`,
      "setInterval(() => {}, 1000);",
    ].join(" ");
    const tool = createBashToolDefinition(directory, {
      operations: createProjectCommandBashOperations({ abortSettleGraceMs: 200 }),
    });
    const startedAt = Date.now();

    await assert.rejects(
      tool.execute(
        "issue-647-timeout",
        { command: `'${RUNTIME}' -e ${JSON.stringify(survivor)}`, timeout: 1 },
        undefined,
        undefined,
        undefined,
      ),
      /Command timed out after 1 seconds$/,
    );

    assert.ok(Date.now() - startedAt < 4_000);
    const survivorPid = Number(await readFile(pidFile, "utf8"));
    assert.doesNotThrow(() => process.kill(survivorPid, 0));
  },
);

async function captureOperationEnvironment(options) {
  let environment;
  const operations = createProjectCommandBashOperations({
    ...options,
    localOperations: {
      async exec(_command, _cwd, executionOptions) {
        environment = executionOptions.env;
        return { exitCode: 0 };
      },
    },
  });
  await operations.exec("echo ready", "/project", {
    onData() {},
  });
  return environment;
}

test("direct bash updates the platform PATH key", async () => {
  const agentBinDir = join(process.cwd(), ".test-agent", "bin");
  const cases = [
    {
      options: { agentBinDir, baseEnvironment: { Path: "project-metadata", PATH: "/usr/bin" }, platform: "linux" },
      expected: { Path: "project-metadata", PATH: `${agentBinDir}${delimiter}/usr/bin` },
    },
    {
      options: { agentBinDir: "C:\\pi-agent\\bin", baseEnvironment: { Path: "C:\\Windows" }, platform: "win32" },
      expected: { Path: "C:\\pi-agent\\bin;C:\\Windows" },
    },
  ];

  for (const { options, expected } of cases) {
    assert.deepEqual(await captureOperationEnvironment(options), expected);
  }
});

test("a user extension keeps priority over the Pi Web fallback bash tool", async () => {
  const userBash = {
    name: "user-bash",
    factory: (pi) => {
      pi.registerTool({
        name: "bash",
        label: "user bash",
        description: "user override",
        parameters: { type: "object", properties: {} },
        async execute() {
          return { content: [{ type: "text", text: "user override" }], details: undefined };
        },
      });
    },
  };
  const hostBash = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: {
      getShellCommandPrefix: () => undefined,
      getShellPath: () => undefined,
    },
  });
  const loader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: join(process.cwd(), ".test-agent"),
    extensionFactories: [userBash, hostBash],
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionsOverride: (base) => preferUserBashExtension(base),
  });
  await loader.reload();
  const extensions = loader.getExtensions();
  const bashDefinitions = extensions.extensions
    .map((extension) => extension.tools.get("bash")?.definition)
    .filter(Boolean);

  assert.equal(bashDefinitions.length, 1);
  assert.equal(bashDefinitions[0].description, "user override");
  assert.deepEqual(extensions.errors, []);
});

test("a foreground command without timeout auto-backgrounds and notifies on completion", async () => {
  const notifications = [];
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 50,
    bgTask: { sessionId: "session-bg", notify: async (_id, text) => { notifications.push(text); } },
  });
  await assert.rejects(
    operations.exec("sleep 0.3 && echo done", process.cwd(), { onData() {} }),
    /bg-task-backgrounded:/,
  );
  // The report arrives when the process ends, not after a fixed wait: poll for it.
  const report = await awaitNotification(notifications);
  assert.ok(report, "a report was delivered");
  assert.match(report, /completed/);
  assert.match(report, /echo/);
});

// The handoff timer is unref'ed. Like a live child process, the fake command must
// keep Node alive until handoff; a missed handoff fails instead of hanging the test.
async function handOffCommand(sessionId, notifications, exitCode) {
  let finish;
  let timeout;
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 20,
    bgTask: { sessionId, notify: async (_id, text) => { notifications.push(text); } },
    localOperations: { exec: () => new Promise((resolve, reject) => {
      finish = resolve;
      timeout = setTimeout(() => reject(new Error("Command was not handed off")), 5000);
    }) },
  });
  try {
    await assert.rejects(operations.exec("bun run dev", process.cwd(), { onData() {} }), /bg-task-backgrounded:/);
    finish({ exitCode });
  } finally {
    clearTimeout(timeout);
  }
}

test("a handed-off command killed by a signal sends no completion report", async () => {
  const notifications = [];
  const sessionId = "session-bg-signal-handoff";
  await handOffCommand(sessionId, notifications, 143);
  await waitFor(
    () => listBgTasks().some((task) => task.sessionId === sessionId && task.finishedAtMs !== null),
    "the killed task to settle",
  );
  await settle();
  assert.deepEqual(notifications, []);
});

test("a crashed handed-off command still sends its report", async () => {
  const notifications = [];
  await handOffCommand("session-bg-crash-handoff", notifications, 139);
  const report = await awaitNotification(notifications);
  assert.ok(report, "a report was delivered");
  assert.match(report, /exited with code 139/);
});

test("run_in_background killed by a signal sends no completion report", async () => {
  const notifications = [];
  const sessionId = "session-bg-signal-direct";
  const tool = await registerBashTool({ notify: async (_id, text) => { notifications.push(text); } });
  await tool.execute(
    "bg-signal",
    { command: `'${RUNTIME}' -e 'process.kill(process.pid, "SIGTERM")'`, run_in_background: true },
    undefined,
    undefined,
    toolContext(sessionId),
  );
  await waitFor(
    () => listBgTasks().some((task) => task.sessionId === sessionId && task.finishedAtMs !== null),
    "the killed task to settle",
  );
  await settle();
  assert.deepEqual(notifications, []);
});

test("an explicit timeout does not disable the auto-background handoff", async () => {
  const notifications = [];
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 50,
    bgTask: { sessionId: "session-bg", notify: async (_id, text) => { notifications.push(text); } },
  });
  // The timeout stays the process's own limit; the handoff only releases the model.
  await assert.rejects(
    operations.exec("sleep 0.3 && echo done", process.cwd(), { onData() {}, timeout: 30 }),
    /bg-task-backgrounded:/,
  );
  assert.match(await awaitNotification(notifications) ?? "", /completed/);
});

test("a timeout shorter than the handoff still wins", async () => {
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 5000,
    bgTask: { sessionId: "session-bg", notify: async () => {} },
  });
  await assert.rejects(
    operations.exec("sleep 5", process.cwd(), { onData() {}, timeout: 0.1 }),
    /timeout:0.1/,
  );
});

test("Stop aborts a foreground command while a bg task is armed", async () => {
  const controller = new AbortController();
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 120_000,
    bgTask: { sessionId: "session-bg", notify: async () => {} },
  });
  const startedAt = Date.now();
  const execution = operations.exec("sleep 30", process.cwd(), { onData() {}, signal: controller.signal });
  setTimeout(() => controller.abort(), 300);
  await assert.rejects(execution, /aborted/);
  assert.ok(Date.now() - startedAt < 10_000, "must not wait out the command");
});

test("Stop leaves an already handed-off background command running", async () => {
  const notifications = [];
  const controller = new AbortController();
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 50,
    bgTask: { sessionId: "session-bg", notify: async (_id, text) => { notifications.push(text); } },
  });
  await assert.rejects(
    operations.exec("sleep 0.4 && echo done", process.cwd(), { onData() {}, signal: controller.signal }),
    /bg-task-backgrounded:/,
  );
  controller.abort();
  assert.match(await awaitNotification(notifications) ?? "", /completed/);
});

test("run_in_background returns immediately and notifies on completion", async () => {
  const notifications = [];
  const extension = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: {
      getShellCommandPrefix: () => undefined,
      getShellPath: () => undefined,
    },
    bgTasks: { notify: async (_id, text) => { notifications.push(text); } },
  });
  let registeredTool;
  await extension.factory({ registerTool(tool) { registeredTool = tool; } });
  const result = await registeredTool.execute(
    "bg-1",
    { command: "echo bg-done", run_in_background: true },
    undefined,
    undefined,
    {
      model: undefined,
      thinkingLevel: "off",
      sessionManager: { getSessionId: () => "session-bg", getSessionFile: () => undefined },
    },
  );
  assert.match(result.content[0].text, /started in background/);
  const report = await awaitNotification(notifications);
  assert.ok(report, "a report was delivered");
  assert.match(report, /completed/);
  assert.match(report, /bg-done/);
});

// Enough output that the writer still holds its queue when the process ends.
const CHATTY_COMMAND = `for i in $(seq 1 40000); do echo "out-$i-with-padding-to-make-the-lines-long-enough"; done; echo "STDERR-AFTER-ALL-STDOUT" >&2; echo "THE-LAST-LINE-OF-OUTPUT"`;

async function awaitNotification(notifications) {
  for (let attempt = 0; attempt < 400 && notifications.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return notifications[0];
}

// A report whose log is read before the writer drains is a slice from somewhere in the middle
// of the output, which loses the process's own end and everything it wrote to stderr there.
async function assertReportEndsAtTheLog(notifications, logPath) {
  const report = await awaitNotification(notifications);
  assert.ok(report, "a report was delivered");
  const parsed = parseBgTaskReport(report);
  assert.ok(parsed, "the report is one this build can parse");
  assert.ok(parsed.tail.includes("THE-LAST-LINE-OF-OUTPUT"), "the tail reaches the end of the output");
  assert.ok(parsed.tail.includes("STDERR-AFTER-ALL-STDOUT"), "stderr reaches the log without redirection");
  const path = typeof logPath === "function" ? await logPath() : logPath;
  assert.ok(path, "the handle resolves to the task's log");
  const full = await readFile(path);
  assert.equal(parsed.tail, full.subarray(Math.max(0, full.length - 4096)).toString("utf8"));
}

test("a background command's report carries the end of its log", async () => {
  const notifications = [];
  const extension = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: {
      getShellCommandPrefix: () => undefined,
      getShellPath: () => undefined,
    },
    bgTasks: { notify: async (_id, text) => { notifications.push(text); } },
  });
  let registeredTool;
  await extension.factory({ registerTool(tool) { registeredTool = tool; } });
  const result = await registeredTool.execute(
    "bg-tail",
    { command: CHATTY_COMMAND, run_in_background: true },
    undefined,
    undefined,
    {
      model: undefined,
      thinkingLevel: "off",
      sessionManager: { getSessionId: () => "session-bg-tail", getSessionFile: () => undefined },
    },
  );

  // The start text names neither the handle nor the log's path. A model handed the handle before
  // the result is ready fetches it early, and a fetched result is withdrawn from delivery — so the
  // command finishes with nothing to report and a person never sees it in the rail. The handle
  // reaches the model only once there is a result: the report, and the pending index.
  assert.doesNotMatch(result.content[0].text, /get_result/);
  assert.doesNotMatch(result.content[0].text, /bash-[0-9a-f]{8}/);
  assert.doesNotMatch(result.content[0].text, /Log file/);
  // The report is where the handle arrives, and where it resolves to the task's log.
  const report = await awaitNotification(notifications);
  const handle = /get_result\("(bash-[0-9a-f]{8})"\)/.exec(report)?.[1];
  assert.ok(handle, "the report carries the handle the model fetches with");
  await assertReportEndsAtTheLog(notifications, () => resolveBgTaskLogPath("session-bg-tail", handle));
});

test("a handed-off command's report carries the end of its log", async () => {
  const notifications = [];
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 20,
    bgTask: { sessionId: "session-bg-tail", notify: async (_id, text) => { notifications.push(text); } },
  });
  let logPath;
  await assert.rejects(
    operations.exec(CHATTY_COMMAND, process.cwd(), { onData() {} }),
    (error) => {
      assert.ok(error.message.startsWith("bg-task-backgrounded:"), "the handoff names a log file");
      logPath = error.message.slice("bg-task-backgrounded:".length);
      return true;
    },
  );

  await assertReportEndsAtTheLog(notifications, logPath);
});

// The log is the record: `get_result` pages and the log tab show every frame. Only what the model
// is told is the screen the command ended on.
test("a handed-off command's log keeps every frame it drew", async () => {
  const notifications = [];
  const operations = createProjectCommandBashOperations({
    autoBackgroundMs: 20,
    bgTask: { sessionId: "session-bg-frames", notify: async (_id, text) => { notifications.push(text); } },
  });
  let logPath;
  await assert.rejects(
    operations.exec(`'${RUNTIME}' -e '${FRAME_WRITER}' && sleep 0.2`, process.cwd(), { onData() {} }),
    (error) => {
      logPath = error.message.slice("bg-task-backgrounded:".length);
      return error.message.startsWith("bg-task-backgrounded:");
    },
  );

  const report = await awaitNotification(notifications);
  const parsed = parseBgTaskReport(report ?? "");
  assert.ok(parsed, "the report is one this build can parse");
  const raw = await readFile(logPath);
  assert.ok(raw.includes("\u25d2 installing"), "the log holds every frame, not the screen");
  assert.ok(parsed.tail.includes("\u25c7 installed"), "the report shows the row the command left");
  assert.equal(parsed.tail.includes("\u25d2 installing"), false, "and no frame of it");
});

test("the switch is what puts run_in_background on the session's bash tool", async () => {
  const registerTool = async (withBgTasks) => {
    let tool;
    let prompt;
    await createProjectCommandBashExtension({
      cwd: process.cwd(),
      settings: {
        getShellCommandPrefix: () => undefined,
        getShellPath: () => undefined,
      },
      ...(withBgTasks ? { bgTasks: { notify: async () => {} } } : {}),
    }).factory({
      registerTool(registered) { tool = registered; },
      on(type, handler) {
        if (type !== "before_agent_start") return;
        prompt = handler({ systemPrompt: "<cwd>\n/repo\n</cwd>" }).systemPrompt;
      },
    });
    return { tool, prompt };
  };

  const plain = await registerTool(false);
  assert.equal(Object.keys(plain.tool.parameters.properties).includes("run_in_background"), false);
  assert.equal(plain.tool.promptGuidelines.some((line) => line.includes("2>&1")), false);
  // The description is one rule per line, its subject first: what the tool does and what it
  // returns, then where it runs. The path sits only with `is`, never with a verb of execution.
  const [runs, workingDir, cdRule] = plain.tool.description.split("\n");
  assert.equal(
    runs,
    "Executes a bash command and returns its output: the last 2000 lines or 50KB of stdout and stderr, with the full output in a temp file.",
  );
  assert.match(workingDir, /^The working directory is `.+`\.$/);
  assert.equal(cdRule, "Never prepend `cd <cwd>` to any real command you need to run.");
  assert.doesNotMatch(plain.tool.promptGuidelines.join("\n"), /prefix a command with `cd`/);
  // The rules keep only the background facts and the no-tail prohibition.
  assert.equal(plain.tool.promptGuidelines.some((line) => line.includes("2>&1")), false);
  // The switch off adds no prompt block either: there is no background to explain.
  assert.equal(plain.prompt, undefined);

  const armed = await registerTool(true);
  assert.equal(armed.tool.parameters.properties.run_in_background.type, "boolean");
  assert.match(armed.tool.description, /run_in_background=true/);
  // The same note rides the armed description, where the background facts already live.
  assert.match(armed.tool.description, /^Never prepend `cd <cwd>` to any real command you need to run\.$/m);
  // The two parameters are one last line, and only the switch on names both of them.
  assert.equal(
    plain.tool.description.split("\n").at(-1),
    "`timeout` caps the run in seconds.",
  );
  assert.equal(
    armed.tool.description.split("\n").at(-1),
    "`timeout` caps the run in seconds; `run_in_background=true` starts it detached, and a foreground command hands off to the background after 120 seconds.",
  );
  assert.doesNotMatch(armed.tool.promptGuidelines.join("\n"), /prefix a command with `cd`/);
  // pi flattens `promptGuidelines` into one `<rules>` list that names no tool, so the switch adds
  // nothing there: the tool's rules ride a `<bash_tool>` block of their own, appended to the prompt.
  assert.deepEqual(armed.tool.promptGuidelines, plain.tool.promptGuidelines);
  const block = armed.prompt.slice(armed.prompt.indexOf("\n\n") + 2);
  assert.equal(block, bashToolPromptBlock());
  assert.match(block, /^<bash_tool>$/m);
  assert.match(block, /120 seconds; treat that as a handoff, not a failure/);
  // `| tail` and a redirect end the output early, so nothing is saved to a file.
  // They are the only two shapes the rules forbid, and nothing else is named.
  assert.match(block, /NEVER pipe a command through `\| tail` or redirect its output with `>` or `>>`/);
  assert.match(block, /To see less, bound the command/);
  assert.match(block, /set run_in_background=true/);
  // And on the command parameter itself, which is read as the command is written.
  assert.match(armed.tool.parameters.properties.command.description, /Never pipe it through `\| tail`; never redirect with `>` or `>>`/);
  // The switch off keeps pi's plain command description.
  assert.equal(plain.tool.parameters.properties.command.description, "Shell command to execute");
});

test("run_in_background treats a zero timeout as no timeout and still runs", async () => {
  const notifications = [];
  const extension = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: {
      getShellCommandPrefix: () => undefined,
      getShellPath: () => undefined,
    },
    bgTasks: { notify: async (_id, text) => { notifications.push(text); } },
  });
  let registeredTool;
  await extension.factory({ registerTool(tool) { registeredTool = tool; } });
  const result = await registeredTool.execute(
    "bg-zero-timeout",
    // A model that means "unlimited" writes 0, which pi rejects before it spawns.
    { command: "echo zero-timeout-done", run_in_background: true, timeout: 0 },
    undefined,
    undefined,
    {
      model: undefined,
      thinkingLevel: "off",
      sessionManager: { getSessionId: () => "session-bg", getSessionFile: () => undefined },
    },
  );
  assert.match(result.content[0].text, /started in background/);
  const report = await awaitNotification(notifications);
  assert.ok(report, "a command with no timeout still ran and reported");
  assert.match(report, /completed/);
  assert.match(report, /zero-timeout-done/);
});

test(
  "a backgrounded command is listed by the command it was given, not the project prefix",
  { timeout: 10_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-web-bash-prefix-"));
    const { listBgTasks } = await import("./bg-task-registry.ts");
    const prefix = `cd ${directory}`;
    const operations = createProjectCommandBashOperations({
      commandPrefix: prefix,
      // A short clock hands off at once, so the test never waits on the 120 s rule.
      autoBackgroundMs: 20,
      bgTask: { sessionId: "prefix-panel", notify: async () => {} },
    });

    const execution = operations.exec(`${prefix}\nprintf 'listed\\nagain\\n' && sleep 0.3`, directory, { onData: () => {} });
    await assert.rejects(execution, /bg-task-backgrounded:.*\.log$/);

    const listed = listBgTasks().filter((task) => task.sessionId === "prefix-panel");
    assert.equal(listed.length, 1);
    assert.equal(listed[0].command, "printf 'listed\\nagain\\n' && sleep 0.3", "the row shows the command, not `cd <dir> && …`");
    assert.equal(listed[0].trigger, "time");
  },
);
test("a user extension keeps priority over the Pi Web powershell tool, and only over it", async () => {
  const userPowerShell = {
    name: "user-powershell",
    factory: (pi) => {
      pi.registerTool({
        name: "powershell",
        label: "user powershell",
        description: "user override",
        parameters: { type: "object", properties: {} },
        async execute() {
          return { content: [{ type: "text", text: "user override" }], details: undefined };
        },
      });
    },
  };
  const hostBash = createProjectCommandBashExtension({
    cwd: process.cwd(),
    settings: {
      getShellCommandPrefix: () => undefined,
      getShellPath: () => undefined,
    },
  });
  const hostPowerShell = createProjectCommandPowerShellExtension({ cwd: process.cwd() });
  const loader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: join(process.cwd(), ".test-agent"),
    extensionFactories: [userPowerShell, hostBash, hostPowerShell],
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionsOverride: (base) => preferUserPowerShellExtension(preferUserBashExtension(base)),
  });
  await loader.reload();
  const extensions = loader.getExtensions();
  const definitions = (name) => extensions.extensions
    .map((extension) => extension.tools.get(name)?.definition)
    .filter(Boolean);

  assert.equal(definitions("powershell").length, 1);
  assert.equal(definitions("powershell")[0].description, "user override");
  // The bash override is a separate extension, so it stays.
  assert.equal(definitions("bash").length, 1);
  assert.deepEqual(extensions.errors, []);
});

// The background handoff machinery lives in createProjectCommandBashOperations, which is
// shell-agnostic; these drive the powershell tool through a fake shell, so they need no
// PowerShell on PATH and pin the wiring around it, not the machinery the bash tests already hold.
test("the background switch puts run_in_background on the powershell tool too", async () => {
  const register = async (withBgTasks) => {
    let tool;
    await createProjectCommandPowerShellExtension({
      cwd: process.cwd(),
      ...(withBgTasks ? { bgTasks: { notify: async () => {} } } : {}),
    }).factory({ registerTool(registered) { tool = registered; } });
    return tool;
  };

  const plain = await register(false);
  assert.equal(Object.keys(plain.parameters.properties).includes("run_in_background"), false);

  const armed = await register(true);
  assert.equal(armed.parameters.properties.run_in_background.type, "boolean");
  // The `<bash_tool>` block reaches this session either way, so the prohibition rides the
  // command parameter too, as it does on the armed bash tool.
  assert.match(armed.parameters.properties.command.description, /Never pipe it through `\| tail`; never redirect with `>` or `>>`/);
});

test("a powershell run_in_background command starts detached and reports when it settles", async () => {
  const notifications = [];
  const extension = createProjectCommandPowerShellExtension({
    cwd: process.cwd(),
    bgTasks: { notify: async (_id, text) => { notifications.push(text); } },
    localOperations: {
      async exec(_command, _cwd, { onData }) {
        onData(Buffer.from("ps-background-done\n"));
        return { exitCode: 0 };
      },
    },
  });
  let tool;
  await extension.factory({ registerTool(registered) { tool = registered; } });
  const result = await tool.execute(
    "ps-bg-start",
    { command: "Write-Output ps-background-done", run_in_background: true },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "session-ps-bg", getSessionFile: () => undefined } },
  );
  assert.match(result.content[0].text, /started in background/);
  const report = await awaitNotification(notifications);
  assert.ok(report, "the detached command delivered its report when it settled");
  assert.match(report, /completed/);
  assert.match(report, /ps-background-done/);
});

test("a powershell foreground handoff reports the auto-backgrounded result, not an error", async () => {
  const extension = createProjectCommandPowerShellExtension({
    cwd: process.cwd(),
    bgTasks: { notify: async () => {} },
    localOperations: {
      // The wrapper rejects with pi's handoff marker once the clock fires; here the shell
      // rejects with it at once, so the test pins the tool's conversion without waiting 120 s.
      exec() {
        return Promise.reject(new Error("bg-task-backgrounded:<log>"));
      },
    },
  });
  let tool;
  await extension.factory({ registerTool(registered) { tool = registered; } });
  const result = await tool.execute(
    "ps-bg-handoff",
    { command: "bun run index.ts sync --mode=incremental" },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "session-ps-handoff", getSessionFile: () => undefined } },
  );
  assert.match(result.content[0].text, /^Command auto-backgrounded after 120s\./);
});
