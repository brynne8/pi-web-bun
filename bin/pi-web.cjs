#!/usr/bin/env node
"use strict";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getUnsupportedNodeVersionMessage, isNodeVersionSupported } = require("./node-version.cjs");

if (!isNodeVersionSupported(process.versions.node)) {
  console.error(getUnsupportedNodeVersionMessage(process.versions.node));
  process.exit(1);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { spawn } = require("child_process");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getHelpText, parseCommandLine } = require("./pi-web-options.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getServerNodeArgs } = require("./pi-web-node-args.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ignoreClosedOutput, wireChildProcessLifecycle } = require("./process-lifecycle.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { stripPrerenderSecret, getStripWarning } = require("./vinext-secrets.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { findVinextCli } = require("./vinext-cli.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { openWhenServing } = require("./browser-opener.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRunRecordTracker, getOpenUrl, getRunDir, isServerAnswering } = require("./run-records.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { checkStartPort, getPackageVersion, runCommand } = require("./pi-web-commands.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { formatReachableAddresses } = require("./network-addresses.cjs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { phoneAccessProblem, resolveEasytierCore, phoneAccessEnv } = require("./phone-access-launch.cjs");

const READY_POLL_MS = 200;

let launchOptions;
try {
  launchOptions = parseCommandLine();
} catch (error) {
  fs.writeSync(
    process.stderr.fd,
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

if (launchOptions.help) {
  fs.writeSync(process.stdout.fd, getHelpText());
  process.exit(0);
}

if (launchOptions.command === "start") {
  ignoreClosedOutput();
  // A check that fails leaves the port to the server, as before it existed.
  checkStartPort(launchOptions).catch(() => null).then((code) => {
    if (code === null) startServer(launchOptions);
    else exitWhenIdle(code);
  });
} else {
  runCommand(launchOptions).then(
    exitWhenIdle,
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      exitWhenIdle(1);
    },
  );
}

// Leave once the event loop drains instead of calling process.exit() right
// after a fetch(): on Windows, Node.js 23 up to 24.19 / 26.6 can then abort
// with a libuv assertion (UV_HANDLE_CLOSING, win/async.c) while background
// work from the fetch is still winding down (#1174, nodejs/node#56645). The
// unref'd timer only fires if something still holds the loop open.
function exitWhenIdle(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 2_000).unref();
}

function startServer({ port, hostname, openBrowser, phoneAccess }) {
  const pkgDir = path.join(__dirname, "..");
  const distDir = path.join(pkgDir, "dist");

  const vinextBin = findVinextCli(pkgDir);
  if (!vinextBin) {
    console.error("Could not find vinext. Please report this issue.");
    process.exit(1);
  }

  const loopbackHostnames = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
  const passwordEnabled = Boolean(process.env.PI_WEB_PASSWORD);

  // Phone access answers before the server starts: a refused switch should
  // cost nothing, and half a phone tunnel is worse than none.
  const phoneProblem = phoneAccessProblem({ phoneAccess, passwordEnabled, port });
  if (phoneProblem) {
    console.error(phoneProblem);
    process.exit(1);
  }
  const easytierCore = phoneAccess ? resolveEasytierCore({ pkgDir }) : null;
  if (phoneAccess && !easytierCore) {
    console.error(
      "Phone access needs easytier-core: install EasyTier, name the program with PI_WEB_PHONE_CORE, or fetch it into packaging/easytier with packaging/easytier/fetch.sh.",
    );
    process.exit(1);
  }

  if (!fs.existsSync(path.join(distDir, "server", "index.js"))) {
    console.error("Build artifacts not found. Please report this issue.");
    process.exit(1);
  }

  // vinext writes its prerender secret into the build output, which the npm
  // tarball would publish. Remove it before the server reads the manifest.
  const strip = stripPrerenderSecret(distDir);
  if (!strip.ok) {
    console.warn(getStripWarning(strip.reason));
  }

  if (!loopbackHostnames.has(hostname)) {
    if (passwordEnabled) {
      console.warn(
        `Warning: pi-web is listening on ${hostname} with password authentication over HTTP. Use HTTPS or a trusted VPN to protect the password in transit.`,
      );
    } else {
      console.warn(
        `Warning: pi-web is listening on ${hostname} without authentication. Only use this on a trusted network.`,
      );
    }
  }

  // Always run vinext's JS entry with node directly — avoids .bin symlink issues
  // and path-with-spaces problems on Windows when shell: true is used.
  // The IPC channel carries no messages: its closure tells the server that its
  // launcher is gone, even when the launcher was killed without running handlers.
  // windowsHide: a launcher without a console (pm2, a Scheduled Task) would
  // otherwise give the server a visible console window of its own, and closing
  // it kills the server. Started from a terminal, the server still shares it.
  const child = spawn(process.execPath, getServerNodeArgs(vinextBin, ["start", "-p", port, "-H", hostname]), {
    cwd: pkgDir,
    stdio: ["inherit", "pipe", "inherit", "ipc"],
    env: { ...process.env, PI_WEB_HOSTNAME: hostname, PI_WEB_LAUNCHER_IPC: "1", PI_WEB_LAUNCHER_PID: String(process.pid) },
    windowsHide: true,
  });
  wireChildProcessLifecycle(child);

  // Port 0 lets the OS pick a port we never learn, so such a server gets no record.
  const runRecord = createRunRecordTracker({
    dir: getRunDir,
    record: {
      pid: process.pid,
      serverPid: child.pid,
      port: Number(port),
      hostname,
      url: getOpenUrl(hostname, port),
      version: getPackageVersion(pkgDir),
      startedAt: new Date().toISOString(),
    },
  });

  child.stdout.on("data", (chunk) => process.stdout.write(chunk));

  if (phoneAccess) startPhoneAccess({ pkgDir, port, core: easytierCore, serverChild: child });

  // vinext repeats no `-H` value of its own, but a wildcard bind still routes
  // nowhere: name the interfaces and their addresses instead.
  const reachable = formatReachableAddresses(hostname, port);

  // `vinext start` has no "Ready" line, so readiness is the server answering.
  // A browser on this machine reaches a wildcard bind through loopback.
  if (port !== "0") {
    const url = getOpenUrl(hostname, port);
    let serverReady = false;
    const readyTimer = setInterval(async () => {
      if (serverReady || child.exitCode !== null) return;
      if (!(await isServerAnswering(url))) return;
      serverReady = true;
      clearInterval(readyTimer);
      runRecord.markReady();
      if (reachable) process.stdout.write(`${reachable}\n`);
      if (openBrowser) openWhenServing({ hostname, port, url });
    }, READY_POLL_MS);
    readyTimer.unref();
    child.once("exit", () => clearInterval(readyTimer));
  }
}

// The phone access helper: packaging/phone-access/main.mjs, next to this
// server and ended with it. Its stdout line `setup <url>` names the page the
// phone scans; its stderr lines are for the terminal, as upstream's launchers
// showed them.
function startPhoneAccess({ pkgDir, port, core, serverChild }) {
  const helper = spawn(
    process.execPath,
    [path.join(pkgDir, "packaging", "phone-access", "main.mjs")],
    {
      cwd: pkgDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...phoneAccessEnv({ pkgDir, port, core }) },
      windowsHide: true,
    },
  );
  let pending = "";
  helper.stdout.on("data", (chunk) => {
    pending += String(chunk);
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (line.startsWith("setup ")) {
        process.stdout.write(`Phone access setup page: ${line.slice("setup ".length)}\n`);
      }
    }
  });
  // What ends the helper the launcher did not ask for is worth the terminal:
  // the key file, easytier-core and the password all fail loudly through it.
  helper.stderr.on("data", (chunk) => process.stderr.write(chunk));
  helper.on("error", (error) => {
    process.stderr.write(`[pi-web] phone access could not start: ${error.message}\n`);
  });
  let askedToStop = false;
  const stopHelper = () => {
    askedToStop = true;
    helper.kill("SIGTERM");
  };
  helper.once("exit", (code, signal) => {
    if (!askedToStop && serverChild.exitCode === null) {
      process.stderr.write(`[pi-web] phone access ended: ${signal ?? `exit code ${code}`}\n`);
    }
  });
  serverChild.once("exit", stopHelper);
  process.once("exit", stopHelper);
}
