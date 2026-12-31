import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runInNewContext as runVm } from "node:vm";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { createTerminal, getTerminalCwd, hasTerminal, killTerminal, shellEnvironment, subscribeTerminal, terminalChecks, terminalShell, writeTerminal, TerminalOutputQueue, TERMINAL_RECONNECT_MS } = await jiti.import("./terminal-manager.ts");
const { GET } = await jiti.import("../app/api/terminal/events/route.ts");
const projectEnvironment = await jiti.import("./project-environment.ts");
const terminalInputOrder = await jiti.import("./terminal-input-order.ts");
// The vm harnesses below run the whole module where a test needs module-wide fakes: a node-pty that
// fails to load or records its kills, Windows as the platform, the timers and the clock. They
// require() terminal-manager's imports; the SDK is ESM-only, so they get this stub.
const piSdkStub = { getPowerShellConfig() { throw new Error("No PowerShell executable found."); } };

// terminal-manager.ts imports its Bun PTY backend at module scope. Node's require cannot load
// that sibling .ts file, so the harnesses below answer the import with this stub as they answer
// ./home-dir.
const bunBackendStub = { spawnBunPty: () => ({ pid: 0, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }) };

function runInNewContext(code, sandbox) {
  const require = sandbox.require;
  sandbox.require = (id) => id === "node:module" ? { createRequire: () => require } : require(id);
  return runVm(code.replaceAll("import.meta.url", JSON.stringify(import.meta.url)), sandbox);
}

/**
 * Waits until `done` holds, driven by `setImmediate` so a test that mocked `setTimeout` cannot
 * stall its own teardown. Bounded by the wall clock, which the mock timers leave alone.
 */
async function waitUntil(done, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setImmediate(resolve));
  return done();
}

/**
 * A real terminal for one test, with a teardown that ends its shell no matter what the test did
 * to the registry or the timers: an interactive shell ignores SIGTERM, and a test that mocks the
 * timers never runs `killTerminal`'s escalation, so either path can leave a shell holding the
 * PTY open past the test file's end — the Node runner's child then never exits and CI hangs on
 * the job's timeout instead of reporting. A teardown that cannot confirm the exit fails the test.
 */
function useTerminal(t, cols = 80, rows = 24) {
  const id = createTerminal(process.cwd(), cols, rows);
  const record = globalThis.__piWebTerminals.get(id);
  t.after(async () => {
    killTerminal(id, true);
    if (record.exited) return;
    try { record.pty.kill("SIGKILL"); } catch { /* the shell is already gone */ }
    assert.ok(await waitUntil(() => record.exited), `terminal ${id}'s shell exits when the test ends`);
  });
  return { id, record };
}

/**
 * The Bun PTY backend driven by a fake `Bun` and a fake `process.kill`, so its
 * resize clamp and the signal it sends can be observed without a live terminal.
 */
function runBunBackend(onKill) {
  const resizes = [];
  const signals = [];
  const childSignals = [];
  const source = readFileSync(new URL("./terminal-bun-pty.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const subprocess = {
    pid: 4242,
    exited: new Promise(() => {}),
    exitCode: null,
    kill: (signal) => childSignals.push(signal),
    terminal: {
      closed: false,
      ref() {}, unref() {}, close() {}, setRawMode() {},
      write: () => 0,
      resize: (cols, rows) => resizes.push([cols, rows]),
    },
  };
  const exports = {};
  runInNewContext(outputText, {
    exports,
    Bun: { spawn: () => subprocess },
    process: { kill: (target, signal) => { signals.push([target, signal]); onKill?.(target, signal); } },
    TextDecoder,
  });
  const pty = exports.spawnBunPty("/bin/sh", ["-l"], { name: "xterm-256color", cols: 80, rows: 24, cwd: "/", env: {} });
  return { pty, resizes, signals, childSignals };
}

test("native module load failures are deferred until creation and include repair instructions", async () => {
  const require = createRequire(import.meta.url);
  const paths = await jiti.import("./paths.ts");
  const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  const sandboxRequire = (id) => {
    if (id === "node-pty") throw new Error("Cannot find module pty.node");
    if (id === "@earendil-works/pi-coding-agent") return piSdkStub;
    if (id === "./terminal-bun-pty.ts") return bunBackendStub;
    if (id === "./project-environment.ts") return projectEnvironment;
    if (id === "./terminal-input-order.ts") return terminalInputOrder;
    return id === "./paths.ts" ? paths : id === "./home-dir.ts" ? { homeDir: () => "/home/terminal" } : require(id);
  };
  runInNewContext(outputText, { exports, process, require: sandboxRequire });
  assert.equal(exports.hasTerminal("missing"), false);
  assert.throws(() => exports.createTerminal(process.cwd(), 80, 24), (error) => {
    assert.match(error.message, /native terminal module/);
    assert.match(error.message, /npm rebuild node-pty --build-from-source --ignore-scripts=false --foreground-scripts/);
    assert.match(error.message, /Cannot find module pty.node/);
    return true;
  });
});

test("shell environment defaults to UTF-8 locale when the host has none", () => {
  const envWithoutLocale = Object.fromEntries(Object.entries(process.env).filter(([k]) => !["LANG", "LC_ALL", "LC_CTYPE"].includes(k)));
  assert.equal(shellEnvironment(envWithoutLocale, process.platform).LANG, "C.UTF-8");
});

test("shell environment preserves a case-insensitive Windows locale", () => {
  const rawEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["lang", "lc_all", "lc_ctype"].includes(key.toLowerCase())));
  rawEnv.lang = "zh_CN.UTF-8";
  const envWithLocale = new Proxy(rawEnv, {
    get(target, key) {
      if (typeof key !== "string") return Reflect.get(target, key);
      const match = Object.keys(target).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
      return match ? target[match] : undefined;
    },
  });
  const env = shellEnvironment(envWithLocale, process.platform);
  assert.equal(env.lang, "zh_CN.UTF-8");
  assert.equal("LANG" in env, false);
});

test("Windows terminals close without a signal or a SIGKILL fallback (#1560)", async () => {
  const require = createRequire(import.meta.url);
  const paths = await jiti.import("./paths.ts");
  const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const killCalls = [];
  // node-pty's WindowsTerminal throws "Signals not supported on windows." for any signal.
  const makePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill(...args) { if (args[0]) throw new Error("Signals not supported on windows."); killCalls.push(args); } });
  const fakeRequire = (id) => {
    if (id === "node-pty") return { spawn: () => makePty() };
    if (id === "@earendil-works/pi-coding-agent") return piSdkStub;
    if (id === "./paths.ts") return paths;
    // Node's require cannot load these sibling `.ts` files by their extensionless names, which
    // is why the harnesses stub them; Bun's require resolves them, so a missing line here is
    // green locally and fails in CI (docs/agents/tests.md).
    if (id === "./home-dir.ts") return { homeDir: () => "/home/terminal" };
    if (id === "./terminal-bun-pty.ts") return bunBackendStub;
    if (id === "./project-environment.ts") return projectEnvironment;
    if (id === "./terminal-input-order.ts") return terminalInputOrder;
    return require(id);
  };
  const timers = [];
  const fakeSetTimeout = (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; };
  const exports = {};
  runInNewContext(outputText, { exports, process: { ...process, env: { ComSpec: "cmd.exe" }, once() {}, platform: "win32" }, require: fakeRequire, setTimeout: fakeSetTimeout, clearTimeout() {}, console });
  const forced = exports.createTerminal(process.cwd(), 80, 24);
  const plain = exports.createTerminal(process.cwd(), 80, 24);
  timers.length = 0;
  assert.equal(exports.killTerminal(forced, true), true);
  assert.equal(exports.killTerminal(plain), true);
  assert.deepEqual(killCalls, [[], []]);
  assert.equal(timers.length, 0);
});

test("shell environment omits the web login password", () => {
  const env = { ...process.env, PI_WEB_PASSWORD: "web-login-password", PI_USER_SETTING: "preserved" };
  const shellEnv = shellEnvironment(env, process.platform);
  assert.equal("PI_WEB_PASSWORD" in shellEnv, false);
  assert.equal(shellEnv.PI_USER_SETTING, "preserved");
});

test("shell environment strips the host runtime variables agent bash strips (#2181)", () => {
  const env = {
    ...process.env,
    PORT: "30141",
    NODE_ENV: "production",
    NEXT_RUNTIME: "nodejs",
    PI_WEB_PASSWORD: "web-login-password",
    PI_USER_SETTING: "preserved",
  };
  const shellEnv = shellEnvironment(env, process.platform);
  assert.equal("PORT" in shellEnv, false);
  assert.equal("NODE_ENV" in shellEnv, false);
  assert.equal("NEXT_RUNTIME" in shellEnv, false);
  assert.equal("PI_WEB_PASSWORD" in shellEnv, false);
  assert.equal(shellEnv.PI_USER_SETTING, "preserved");
});

test("Windows terminal environment strips PORT whatever its casing", () => {
  const shellEnv = shellEnvironment({ Path: "C:\\Windows", Port: "30141" }, "win32");
  assert.equal("Port" in shellEnv, false);
});

/** The file and args a new terminal starts, on a given platform, with pi's PowerShell resolution faked. */
function spawnedShell({ platform, env, powerShell }) {
  let powerShellLookups = 0;
  const shell = terminalShell(platform, env, () => {
    powerShellLookups++;
    if (!powerShell) throw new Error("No PowerShell executable found.");
    return { shell: powerShell, args: ["-NoProfile", "-Command"] };
  });
  return { ...shell, powerShellLookups };
}

test("a Windows terminal starts PowerShell as pi resolves it, then ComSpec, then cmd.exe", () => {
  const comSpec = "C:\\Windows\\system32\\cmd.exe";
  // pi's getPowerShellConfig() prefers PowerShell 7 and returns where's WindowsApps alias as is.
  const pwsh = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe";
  assert.deepEqual(
    spawnedShell({ platform: "win32", env: { ComSpec: comSpec }, powerShell: pwsh }),
    { file: pwsh, args: [], powerShellLookups: 1 },
    "interactive: none of the powershell tool's -Command arguments",
  );
  assert.deepEqual(
    spawnedShell({ platform: "win32", env: { ComSpec: comSpec }, powerShell: null }),
    { file: comSpec, args: [], powerShellLookups: 1 },
  );
  assert.deepEqual(
    spawnedShell({ platform: "win32", env: {}, powerShell: null }),
    { file: "cmd.exe", args: [], powerShellLookups: 1 },
  );
});

test("a non-Windows terminal starts $SHELL as a login shell and never looks for PowerShell", () => {
  assert.deepEqual(
    spawnedShell({ platform: "linux", env: { SHELL: "/usr/bin/zsh" }, powerShell: "pwsh" }),
    { file: "/usr/bin/zsh", args: ["-l"], powerShellLookups: 0 },
  );
  assert.deepEqual(
    spawnedShell({ platform: "darwin", env: {}, powerShell: "pwsh" }),
    { file: "/bin/sh", args: ["-l"], powerShellLookups: 0 },
  );
});

test("native PTY starts after install and repeated creation reuses the same workspace process", (t) => {
  const { id, record } = useTerminal(t);
  assert.ok(record.pty.pid > 0);
  assert.equal(getTerminalCwd(id), process.cwd());
  assert.equal(createTerminal(process.cwd(), 100, 30, id), id);
  assert.strictEqual(globalThis.__piWebTerminals.get(id), record);
  assert.throws(() => createTerminal(process.cwd() + "/other", 80, 24, id), /different workspace/);
  assert.ok(record.cleanupTimer, "unclaimed creations have a lease");
});

test("PTY output keeps flowing after idling, on either terminal backend", async (t) => {
  const { id } = useTerminal(t);
  const chunks = [];
  const subscription = subscribeTerminal(id, (event) => {
    if (event.type === "output") chunks.push(event.data);
  });
  // The terminal driver echoes typed input back, so a marker has to be something
  // only the shell prints, and it has to survive an idle gap: a backend that
  // loses the pty master fd after an idle read still echoes keystrokes but
  // never answers a second command.
  const waitFor = async (needle) => {
    for (let attempt = 0; attempt < 100 && !chunks.join("").includes(needle); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return chunks.join("").includes(needle);
  };
  writeTerminal(id, "printf 'pi-web-first:%s\\n' \"$((20+22))\"\r");
  assert.ok(await waitFor("pi-web-first:42"), "expected the first command's output");
  await new Promise((resolve) => setTimeout(resolve, 500));
  writeTerminal(id, "printf 'pi-web-second:%s\\n' \"$((1+1))\"\r");
  assert.ok(await waitFor("pi-web-second:2"), "expected output after idling");
  subscription.unsubscribe();
});

test("Bun's native PTY backend drives an interactive shell like node-pty", { skip: typeof Bun === "undefined" }, async (t) => {
  // node-pty covers this path on Node; the Bun backend only exists under Bun.
  const { spawnBunPty } = await import("./terminal-bun-pty.ts");
  const pty = spawnBunPty("/bin/sh", ["-l"], {
    name: "xterm-256color",
    cols: 80,
    rows: 24,
    cwd: process.cwd(),
    env: { ...process.env, TERM: "xterm-256color" },
  });
  t.after(() => pty.kill("SIGKILL"));
  const chunks = [];
  pty.onData((data) => chunks.push(data));
  const waitFor = async (needle) => {
    for (let attempt = 0; attempt < 100 && !chunks.join("").includes(needle); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return chunks.join("").includes(needle);
  };
  pty.write("printf 'pi-web-bun:%s\\n' \"$((20+22))\"\r");
  assert.ok(await waitFor("pi-web-bun:42"), "expected command output over Bun's pty");
  pty.resize(100, 30);
  pty.write("exit 7\r");
  const exit = await new Promise((resolve) => pty.onExit(resolve));
  assert.equal(exit.exitCode, 7);
});

test("Bun's PTY backend clamps a resize before it reallocates the terminal buffer", () => {
  const { pty, resizes } = runBunBackend();
  pty.resize(1e9, 1e9);
  pty.resize(0, 1);
  pty.resize(Number.NaN, 24);
  assert.deepEqual(resizes, [[1000, 1000], [2, 2]]);
});

test("Bun's PTY backend signals the shell's process group", () => {
  const { pty, signals, childSignals } = runBunBackend();
  pty.kill();
  pty.kill("SIGKILL");
  assert.deepEqual(signals, [[-4242, "SIGHUP"], [-4242, "SIGKILL"]]);
  assert.deepEqual(childSignals, []);
});

test("Bun's PTY backend tolerates a group that is already gone, and falls back when it cannot signal one", () => {
  const gone = runBunBackend(() => { throw Object.assign(new Error("no such process group"), { code: "ESRCH" }); });
  gone.pty.kill();
  assert.deepEqual(gone.childSignals, []);

  const unsupported = runBunBackend(() => { throw Object.assign(new Error("unsupported signal"), { code: "ERR_UNKNOWN_SIGNAL" }); });
  unsupported.pty.kill("SIGTERM");
  assert.deepEqual(unsupported.childSignals, ["SIGTERM"]);
});

test("terminal output is merged into frames and released at the cap", () => {
  const queue = new TerminalOutputQueue(8);
  assert.equal(queue.push("one"), "");
  assert.equal(queue.push("two"), "");
  assert.equal(queue.flush(), "onetwo");
  assert.equal(queue.flush(), "");
  assert.equal(queue.push("abcd"), "");
  assert.equal(queue.push("efgh"), "abcd");
  assert.equal(queue.flush(), "efgh");
});

test("a firehose of output reaches the client as merged, bounded frames", async (t) => {
  const { id } = useTerminal(t, 100, 30);
  const frames = [];
  const subscription = subscribeTerminal(id, (event) => {
    if (event.type === "output") frames.push(event.data);
  });
  writeTerminal(id, "yes\r");
  // The evidence is the amount of output, not how long it took to arrive.
  const readSoFar = () => frames.reduce((total, frame) => total + frame.length, 0);
  for (let attempt = 0; attempt < 100 && readSoFar() <= 50_000; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  killTerminal(id, true);
  subscription.unsubscribe();
  const bytes = readSoFar();
  assert.ok(bytes > 50_000, `expected a firehose of output, saw ${bytes} bytes`);
  assert.ok(frames.every((frame) => frame.length <= 64 * 1024), "expected no frame past the cap");
  assert.ok(frames.length < bytes / 2048, `expected merged frames, saw ${frames.length} for ${bytes} bytes`);
});

test("connected terminals outlive the grace period; only the last disconnect starts expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // A shell at its prompt runs no program, so the grace period closes it.
  t.mock.method(terminalChecks, "runsForegroundProgram", async () => false);
  const { id } = useTerminal(t);
  const first = subscribeTerminal(id, () => {});
  const second = subscribeTerminal(id, () => {});
  first.unsubscribe();
  t.mock.timers.tick(TERMINAL_RECONNECT_MS * 2);
  assert.ok(hasTerminal(id));
  second.unsubscribe();
  t.mock.timers.tick(TERMINAL_RECONNECT_MS - 1);
  assert.ok(hasTerminal(id));
  const resumed = subscribeTerminal(id, () => {});
  t.mock.timers.tick(TERMINAL_RECONNECT_MS);
  assert.ok(hasTerminal(id));
  resumed.unsubscribe();
  t.mock.timers.tick(TERMINAL_RECONNECT_MS);
  assert.ok(await waitUntil(() => !hasTerminal(id)), "the terminal closes once the check answers");
});

test("unclaimed creations expire without requiring a browser cleanup request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(terminalChecks, "runsForegroundProgram", async () => false);
  const { id } = useTerminal(t);
  t.mock.timers.tick(TERMINAL_RECONNECT_MS);
  assert.ok(await waitUntil(() => !hasTerminal(id)), "the terminal closes once the check answers");
});

test("one stream resumes each terminal from its offset and cancellation releases the connection lease", async (t) => {
  const { id, record } = useTerminal(t);
  record.backlog = "old\r\nnew\r\n";
  record.offset = record.backlog.length;
  const response = await GET(new Request(`http://localhost/events?t=${id}:5&t=gone`));
  const reader = response.body.getReader();
  // The stream's heartbeat is an interval that would keep this file's process alive; canceling
  // is what clears it, so it happens even when an assertion above throws first.
  t.after(() => reader.cancel().catch(() => {}));
  await reader.read();
  const replay = new TextDecoder().decode((await reader.read()).value);
  assert.deepEqual(JSON.parse(replay.split("data: ")[1]), { type: "output", data: "new\r\n", offset: 10, reset: false, id });
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6)), { type: "missing", id: "gone" });
  await reader.cancel();
  assert.equal(record.listeners.size, 0);
  assert.ok(record.cleanupTimer);
});

test("expired output cursors reset bounded history, and a closed terminal leaves the stream to the others", async (t) => {
  const { id, record } = useTerminal(t);
  record.backlog = "tail";
  record.offset = 100;
  const subscription = subscribeTerminal(id, () => {}, 10);
  assert.deepEqual(subscription.output, { type: "output", data: "tail", offset: 100, reset: true });
  subscription.unsubscribe();
  const other = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(other));
  const response = await GET(new Request(`http://localhost/events?t=${id}&t=${other}`));
  const reader = response.body.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  for (let i = 0; i < 3; i++) await reader.read();
  killTerminal(id);
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"closed"/);
  assert.equal(record.listeners.size, 0);
  assert.equal(hasTerminal(id), false);
  assert.equal(globalThis.__piWebTerminals.get(other).listeners.size, 1);
  await reader.cancel();
  assert.equal(globalThis.__piWebTerminals.get(other).listeners.size, 0);
});

/** terminal-manager.ts in a context of its own, with a fake node-pty and the timers and clock the test drives. */
async function sandboxedTerminalManager({ platform = process.platform, modules = {} } = {}) {
  const require = createRequire(import.meta.url);
  const paths = await jiti.import("./paths.ts");
  const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const clock = { now: 1_000 };
  const timers = new Set();
  const processHandlers = [];
  const exits = [];
  const kills = [];
  const outputs = [];
  const fakePty = () => ({ pid: 4242, onData(handler) { outputs.push(handler); }, onExit(handler) { exits.push(handler); }, write() {}, resize() {}, kill(...args) { kills.push(args[0]); } });
  const sandboxRequire = (id) => {
    if (id === "node-pty") return { spawn: fakePty };
    if (id === "@earendil-works/pi-coding-agent") return piSdkStub;
    if (id === "./home-dir.ts") return { homeDir: () => "/home/terminal" };
    if (id === "./terminal-bun-pty.ts") return bunBackendStub;
    if (id === "./project-environment.ts") return projectEnvironment;
    if (modules[id]) return modules[id];
    return id === "./paths.ts" ? paths : require(id);
  };
  const sandbox = {
    exports: {},
    process: { ...process, env: process.env, platform, once: (event) => processHandlers.push(event) },
    require: sandboxRequire,
    setTimeout: (callback, ms) => {
      const timer = { callback, ms, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
    Date: { now: () => clock.now },
    console,
  };
  runInNewContext(outputText, sandbox);
  // Copied out of the sandbox's realm, so deepEqual compares plain objects.
  const stats = (now) => ({ ...sandbox.exports.getTerminalStats(now) });
  return { exports: sandbox.exports, sandbox, stats, clock, timers, processHandlers, exits, kills, outputs };
}

/** One turn of the event loop, enough for an expiry that awaits its foreground check. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Fires the next armed cleanup timer, as the two-minute grace period would. */
async function runCleanupTimer(manager) {
  const [timer] = manager.timers;
  manager.timers.delete(timer);
  manager.clock.now += timer.ms;
  timer.callback();
  await settle();
}

test("a new stream replays the newest 128 KiB however the output was chunked", async () => {
  const { exports, sandbox, outputs, timers } = await sandboxedTerminalManager();
  const id = exports.createTerminal(process.cwd(), 80, 24);
  const record = sandbox.__piWebTerminals.get(id);
  const limit = 128 * 1024;
  let written = "";
  // Short lines, a chunk of nearly the limit, and one past twice the limit.
  const chunks = [...Array.from({ length: 6000 }, (_, i) => `line ${i} of a long build log\r\n`), "y".repeat(limit - 1), "z".repeat(2 * limit + 5), "$ "];
  for (const [index, chunk] of chunks.entries()) {
    outputs[0](chunk);
    // The output queue releases a frame on its 16 ms timer or at the frame cap.
    for (const timer of [...timers]) {
      if (timer.ms !== 16) continue;
      timers.delete(timer);
      timer.callback();
    }
    written += chunk;
    assert.ok(record.backlog.length <= 2 * limit);
    if (index % 500 !== 0 && index < 6000) continue;
    const kept = written.slice(-limit);
    const start = written.length - kept.length;
    const replay = (after) => {
      const { output, unsubscribe } = exports.subscribeTerminal(id, () => {}, after);
      unsubscribe();
      return { ...output };
    };
    assert.deepEqual(replay(), { type: "output", data: kept, offset: written.length, reset: true });
    assert.deepEqual(replay(start), { type: "output", data: kept, offset: written.length, reset: false });
    assert.deepEqual(replay(written.length - 1), { type: "output", data: written.slice(-1), offset: written.length, reset: false });
    // Output before the replay is gone, even while the record still holds some of it.
    if (start > 0) assert.deepEqual(replay(start - 1), { type: "output", data: kept, offset: written.length, reset: true });
  }
});

test("replay cuts never split a UTF-16 surrogate pair at the 128 KiB window, 256 KiB trim, or cursor", async (t) => {
  const { exports, sandbox, outputs, timers } = await sandboxedTerminalManager();
  const flushOutput = () => {
    for (const timer of [...timers]) {
      if (timer.ms !== 16) continue;
      timers.delete(timer);
      timer.callback();
    }
  };
  const limit = 128 * 1024;
  const nerdIcon = "\uDB80\uDEA2"; // U+F02A2 (Nerd Fonts v3 prompt glyph)
  const replayOf = (id, after) => {
    const { output, unsubscribe } = exports.subscribeTerminal(id, () => {}, after);
    unsubscribe();
    assert.equal(output.data.isWellFormed(), true);
    return { ...output };
  };

  // 1. Cut at -MAX_BACKLOG lands on the trailing low surrogate of 🚀: drop the split pair whole.
  const splitWindow = exports.createTerminal(process.cwd(), 80, 24);
  outputs[0](`x🚀${"a".repeat(limit - 1)}`);
  flushOutput();
  const tailAfterRocket = "a".repeat(limit - 1);
  assert.deepEqual(replayOf(splitWindow), { type: "output", data: tailAfterRocket, offset: limit + 2, reset: true });
  // Offset 2 pointed at the dropped low surrogate (before start = 3), so it resets; offset 3 resumes cleanly.
  assert.deepEqual(replayOf(splitWindow, 2), { type: "output", data: tailAfterRocket, offset: limit + 2, reset: true });
  assert.deepEqual(replayOf(splitWindow, 3), { type: "output", data: tailAfterRocket, offset: limit + 2, reset: false });

  // 2. Cut at -MAX_BACKLOG lands on the leading high surrogate of 🚀: the whole character fits and stays.
  const intactWindow = exports.createTerminal(process.cwd(), 80, 24);
  const wholeTail = `🚀${"b".repeat(limit - 2)}`;
  outputs[1](`xy${wholeTail}`);
  flushOutput();
  assert.deepEqual(replayOf(intactWindow), { type: "output", data: wholeTail, offset: limit + 2, reset: true });

  // 3. Cut past 2 * MAX_BACKLOG trims record.backlog itself across a surrogate pair, plus mid-pair delta cursors.
  const trimmed = exports.createTerminal(process.cwd(), 80, 24);
  const trimmedRecord = sandbox.__piWebTerminals.get(trimmed);
  outputs[2](`${"p".repeat(limit + 1)}${nerdIcon}${"q".repeat(limit - 1)}`);
  flushOutput();
  const trimmedOffset = 2 * limit + 2;
  const trimmedTail = "q".repeat(limit - 1);
  assert.equal(trimmedRecord.backlog, trimmedTail);
  assert.equal(trimmedRecord.backlog.isWellFormed(), true);
  assert.deepEqual(replayOf(trimmed), { type: "output", data: trimmedTail, offset: trimmedOffset, reset: true });
  assert.deepEqual(replayOf(trimmed, trimmedOffset - trimmedTail.length), { type: "output", data: trimmedTail, offset: trimmedOffset, reset: false });

  // 4. Delta replay cursor (after - start) before vs inside a surrogate pair, and over /api/terminal/events SSE.
  outputs[2](` ${nerdIcon}🚀$ `);
  flushOutput();
  const promptOffset = trimmedRecord.offset;
  assert.deepEqual(replayOf(trimmed, promptOffset - 4), { type: "output", data: "🚀$ ", offset: promptOffset, reset: false });
  assert.deepEqual(replayOf(trimmed, promptOffset - 3), { type: "output", data: "$ ", offset: promptOffset, reset: false });

  const live = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(live));
  const liveRecord = globalThis.__piWebTerminals.get(live);
  liveRecord.backlog = `x🚀${"z".repeat(limit - 1)}`;
  liveRecord.offset = liveRecord.backlog.length;
  const response = await GET(new Request(`http://localhost/events?t=${live}`));
  const reader = response.body.getReader();
  await reader.read();
  const frame = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  const event = JSON.parse(frame.split("data: ")[1]);
  assert.equal(event.data.isWellFormed(), true);
  assert.equal(event.data, "z".repeat(limit - 1));
});

test("terminal stats read a missing registry as empty without creating it or its process handlers", async () => {
  const { sandbox, stats, processHandlers } = await sandboxedTerminalManager();
  assert.deepEqual(stats(), { count: 0, listeners: 0, detached: 0, exited: 0, nextCleanupAt: null });
  assert.equal(sandbox.__piWebTerminals, undefined);
  assert.deepEqual(processHandlers, []);
});

test("terminal stats follow the cleanup deadline, which a reattached stream clears, and touch no timer", async () => {
  const { exports, sandbox, stats, clock, timers, exits } = await sandboxedTerminalManager();
  const id = exports.createTerminal(process.cwd(), 80, 24);
  const record = sandbox.__piWebTerminals.get(id);
  assert.deepEqual(stats(), { count: 1, listeners: 0, detached: 1, exited: 0, nextCleanupAt: 1_000 + TERMINAL_RECONNECT_MS });
  const [unclaimed] = timers;
  assert.deepEqual([...timers], [unclaimed], "reading armed nothing");

  clock.now = 5_000;
  const first = exports.subscribeTerminal(id, () => {});
  assert.equal(record.cleanupAt, null);
  assert.equal(timers.size, 0);
  assert.deepEqual(stats(), { count: 1, listeners: 1, detached: 0, exited: 0, nextCleanupAt: null });
  first.unsubscribe();
  assert.equal(stats().nextCleanupAt, 5_000 + TERMINAL_RECONNECT_MS);

  clock.now = 6_000;
  const second = exports.subscribeTerminal(id, () => {});
  assert.equal(stats().nextCleanupAt, null, "a reattach cancels the cleanup");
  exits[0]({ exitCode: 0 });
  assert.deepEqual(stats(), { count: 1, listeners: 1, detached: 0, exited: 1, nextCleanupAt: null });
  second.unsubscribe();
  assert.equal(stats().nextCleanupAt, 6_000 + TERMINAL_RECONNECT_MS);
  // An overdue deadline reads as now: the timer fires on the next turn of the loop.
  assert.equal(stats(6_000 + TERMINAL_RECONNECT_MS + 500).nextCleanupAt, 6_000 + TERMINAL_RECONNECT_MS + 500);

  // A record created before a hot reload has no cleanupAt.
  sandbox.__piWebTerminals.set("older", { listeners: new Set([() => {}]), exited: false, exitCode: null, cleanupTimer: null });
  assert.deepEqual(stats(), { count: 2, listeners: 1, detached: 1, exited: 1, nextCleanupAt: 6_000 + TERMINAL_RECONNECT_MS });
  assert.equal(timers.size, 1);

  exports.killTerminal(id);
  assert.equal(record.cleanupAt, null);
  assert.deepEqual(stats(), { count: 1, listeners: 1, detached: 0, exited: 0, nextCleanupAt: null });
});

test("a shell that ends answers the input it holds, and at once what is typed after", async () => {
  const { exports, exits } = await sandboxedTerminalManager();
  const id = exports.createTerminal(process.cwd(), 80, 24);
  assert.equal(await exports.writeTerminalInOrder(id, "page", 1, "exit\r"), true);
  const held = exports.writeTerminalInOrder(id, "page", 3, "b");
  exits[0]({ exitCode: 0 });
  assert.equal(await Promise.race([held, settle()]), null, "at once, not when its time is up");
  // Not held as the first input of a new writer would be.
  assert.equal(await Promise.race([exports.writeTerminalInOrder(id, "page", 4, "c"), settle()]), null);
  assert.equal(await exports.writeTerminalInOrder("missing", "page", 1, "a"), null);
});

test("a terminal with no stream is kept while a program runs in it, and closed once nothing does", async () => {
  const manager = await sandboxedTerminalManager();
  const { exports, stats, clock } = manager;
  let running = true;
  const checked = [];
  exports.terminalChecks.runsForegroundProgram = async (pid) => { checked.push(pid); return running; };
  const id = exports.createTerminal(process.cwd(), 80, 24);
  exports.subscribeTerminal(id, () => {}).unsubscribe();
  for (let check = 0; check < 30; check += 1) await runCleanupTimer(manager);
  assert.ok(exports.hasTerminal(id), "kept for an hour");
  assert.equal(checked.length, 30);
  assert.equal(checked[0], 4242, "the shell's process is checked");
  assert.equal(stats().nextCleanupAt, clock.now + TERMINAL_RECONNECT_MS, "looked at again after the same time");
  running = false;
  await runCleanupTimer(manager);
  assert.equal(exports.hasTerminal(id), false);
  assert.deepEqual(manager.kills, ["SIGTERM"], "closed as a tab's Close asks, the SIGHUP following `TERMINAL_HANGUP_MS` later");
});

test("a stream that comes back while the check runs keeps the terminal and its fresh state", async () => {
  const manager = await sandboxedTerminalManager();
  const { exports, timers, clock } = manager;
  let answer;
  exports.terminalChecks.runsForegroundProgram = () => new Promise((resolve) => { answer = resolve; });
  const id = exports.createTerminal(process.cwd(), 80, 24);
  const [timer] = timers;
  timers.delete(timer);
  clock.now += timer.ms;
  timer.callback();
  const subscription = exports.subscribeTerminal(id, () => {});
  answer(false);
  await settle();
  assert.ok(exports.hasTerminal(id), "not closed under the returning page");
  assert.equal(timers.size, 0, "no expiry while a stream is attached");
  subscription.unsubscribe();
  assert.equal(timers.size, 1, "the next disconnect starts a fresh grace period");
});

test("a terminal whose shell has exited is closed without looking for programs", async () => {
  const manager = await sandboxedTerminalManager();
  const { exports, exits } = manager;
  let checks = 0;
  exports.terminalChecks.runsForegroundProgram = async () => { checks += 1; return true; };
  const id = exports.createTerminal(process.cwd(), 80, 24);
  exits[0]({ exitCode: 0 });
  await runCleanupTimer(manager);
  assert.equal(exports.hasTerminal(id), false);
  assert.equal(checks, 0);
});

test("on Windows a terminal with no stream is closed after the grace period, as before", async () => {
  const manager = await sandboxedTerminalManager({ platform: "win32" });
  const { exports } = manager;
  assert.equal(await exports.terminalChecks.runsForegroundProgram(process.pid), false, "no check is run");
  const id = exports.createTerminal(process.cwd(), 80, 24);
  await runCleanupTimer(manager);
  assert.equal(exports.hasTerminal(id), false);
});

/** The check as macOS runs it: the module with no /proc to read, so it asks `ps`. */
async function foregroundCheckWithoutProc() {
  const noProc = { readFile: async () => { throw Object.assign(new Error("no /proc"), { code: "ENOENT" }); } };
  const { exports } = await sandboxedTerminalManager({ modules: { "fs/promises": noProc } });
  return exports.terminalChecks.runsForegroundProgram;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

/** A real shell in a pty, once it has run its profile, and `until(check, wanted)` to read its state. */
async function startedShell(t) {
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id, true));
  const { pty } = globalThis.__piWebTerminals.get(id);
  let output = "";
  const stream = subscribeTerminal(id, (event) => { if (event.type === "output") output += event.data; });
  t.after(() => stream.unsubscribe());
  // A login shell runs its profile first, which may run programs of its own (it does on GitHub's
  // runners). The shell reads this line only once the profile is done; the arithmetic keeps the
  // echoed command line from matching.
  pty.write("echo READY_$((40 + 2))\r");
  for (let tries = 0; tries < 100 && !output.includes("READY_42"); tries += 1) await pause();
  assert.match(output, /READY_42/, "the shell started");
  // The answer it waited for, seen three times in a row, so a program starting or ending just then
  // is not mistaken for the shell's state.
  const until = async (check, wanted) => {
    let seen = 0;
    for (let tries = 0; tries < 100 && seen < 3; tries += 1) {
      seen = await check(pty.pid) === wanted ? seen + 1 : 0;
      if (seen < 3) await pause();
    }
    return seen === 3 ? wanted : !wanted;
  };
  return { pty, until };
}

/** The pids of a process's children. */
function childPids(pid) {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number);
  } catch {
    return []; // pgrep exits with 1 when it finds none
  }
}

const foregroundChecks = [
  ["/proc where there is one", async () => terminalChecks.runsForegroundProgram],
  ["ps, as on macOS", foregroundCheckWithoutProc],
];

for (const [name, load] of foregroundChecks) {
  test(`a real shell counts as busy only while a program runs in its foreground (${name})`, async (t) => {
    if (process.platform === "win32") return t.skip("Windows has no foreground check");
    const check = await load();
    const { pty, until } = await startedShell(t);
    assert.equal(await until(check, false), false, "an idle prompt");
    pty.write("sleep 30\r");
    assert.equal(await until(check, true), true, "a command in the foreground");
    pty.write("\x03");
    assert.equal(await until(check, false), false, "after Ctrl+C");
    pty.write("sleep 30 | cat\r");
    assert.equal(await until(check, true), true, "a pipeline in the foreground");
    pty.write("\x03");
    assert.equal(await until(check, false), false, "after Ctrl+C ended the pipeline");
    pty.write("sleep 30 &\r");
    for (let tries = 0; tries < 100 && !childPids(pty.pid).length; tries += 1) await pause();
    assert.equal(childPids(pty.pid).length, 1, "the background job runs");
    assert.equal(await until(check, false), false, "a background job does not keep the terminal");
    pty.write("kill %1\r");
    for (let tries = 0; tries < 100 && childPids(pty.pid).length; tries += 1) await pause();
    assert.deepEqual(childPids(pty.pid), [], "the job ended, so the test leaves nothing running");
  });

  test(`a helper the shell's profile left running does not make an idle prompt busy (${name})`, async (t) => {
    if (process.platform === "win32") return t.skip("Windows has no foreground check");
    // What a prompt theme does (powerlevel10k's gitstatusd, zsh-async workers): the profile starts
    // a process, takes it out of the job table, and it stays the shell's child at every prompt.
    const disowned = { zsh: "sleep 100000 &!", bash: "sleep 100000 & disown" }[basename(terminalShell().file)];
    if (!disowned) return t.skip(`no scratch profile written for ${terminalShell().file}`);
    const home = mkdtempSync(join(tmpdir(), "pi-web-terminal-profile-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    for (const profile of [".zshrc", ".bash_profile"]) writeFileSync(join(home, profile), `${disowned}\n`);
    const saved = { HOME: process.env.HOME, ZDOTDIR: process.env.ZDOTDIR };
    Object.assign(process.env, { HOME: home, ZDOTDIR: home });
    t.after(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const check = await load();
    const { pty, until } = await startedShell(t);
    const helpers = childPids(pty.pid);
    t.after(() => { for (const pid of helpers) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
    assert.equal(helpers.length, 1, "the helper is the shell's child at the prompt");
    assert.equal(await until(check, false), false, "an idle prompt, whatever the helper");
    pty.write("sleep 30\r");
    assert.equal(await until(check, true), true, "a command in the foreground");
    pty.write("\x03");
    assert.equal(await until(check, false), false, "after Ctrl+C, with the helper still running");
    assert.deepEqual(childPids(pty.pid), helpers);
  });
}
