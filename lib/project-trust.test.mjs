import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { settle } from "./__fixtures__/async-wait.mjs";
import { resetSessionScanIndex } from "./__fixtures__/session-scan-index.mjs";
import { promisify } from "node:util";
import {
  DefaultResourceLoader,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";

import {
  findInheritingTrustProject,
  freshFolderTrustBreadth,
  getProjectTrustStatus,
  hasTrustRelevantEntries,
  mayReadProjectConfigNow,
  NESTED_PROJECT_SCAN_MAX_FOLDERS,
  projectTrustReloadOptions,
  TRUST_REQUIRING_PROJECT_ENTRIES,
  trustFreshFolderAndWrite,
  trustProject,
  worktreeProjectRoot,
} from "./project-trust.ts";

const execFileAsync = promisify(execFile);

async function createProjectFixture(t) {
  // Real paths: trust.json keys folders by them, and the temp folder is a link on macOS.
  const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-project-trust-")));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, cwd, agentDir };
}

test("clean projects stay on the normal trusted load path", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);

  assert.deepEqual(getProjectTrustStatus(cwd, agentDir), {
    requiresTrust: false,
    trusted: true,
    decision: null,
    inherited: false,
  });
  assert.equal(projectTrustReloadOptions(cwd, agentDir), undefined);
});

test("project extensions execute only after the project is trusted", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  const extensionDir = join(cwd, ".pi", "extensions");
  const marker = join(root, "extension-executed");
  await mkdir(extensionDir, { recursive: true });
  await writeFile(
    join(extensionDir, "probe.js"),
    `import { writeFileSync } from "node:fs";\nexport default () => { writeFileSync(${JSON.stringify(marker)}, "executed"); };\n`,
  );

  assert.deepEqual(getProjectTrustStatus(cwd, agentDir), {
    requiresTrust: true,
    trusted: false,
    decision: null,
    inherited: false,
  });

  const restrictedLoader = new DefaultResourceLoader({ cwd, agentDir });
  await restrictedLoader.reload(projectTrustReloadOptions(cwd, agentDir));
  assert.equal(existsSync(marker), false);
  assert.equal(restrictedLoader.getExtensions().extensions.length, 0);

  assert.deepEqual(trustProject(cwd, agentDir), {
    requiresTrust: true,
    trusted: true,
    decision: true,
    decisionPath: cwd,
    inherited: false,
  });

  const trustedLoader = new DefaultResourceLoader({ cwd, agentDir });
  await trustedLoader.reload(projectTrustReloadOptions(cwd, agentDir));
  assert.equal(existsSync(marker), true);
  assert.equal(trustedLoader.getExtensions().extensions.length, 1);
});

test("trusting reports the decision it wrote, so a failed read afterwards cannot fail it", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  const link = join(root, "linked-project");
  await symlink(cwd, link);

  // Every read after the one that checks the folder fails, as a lock held
  // past the store's wait would; the write itself still succeeds.
  const getEntry = ProjectTrustStore.prototype.getEntry;
  let reads = 0;
  ProjectTrustStore.prototype.getEntry = function (...args) {
    reads += 1;
    if (reads > 1) throw new Error("Lock file is already being held");
    return getEntry.apply(this, args);
  };
  t.after(() => {
    ProjectTrustStore.prototype.getEntry = getEntry;
  });
  assert.deepEqual(
    trustProject(link, agentDir),
    { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false },
    "keyed by the real path, as the store writes it",
  );
  assert.equal(reads, 1, "the status was read once, before the write");
  ProjectTrustStore.prototype.getEntry = getEntry;
  assert.equal(new ProjectTrustStore(agentDir).get(cwd), true);
});

test("the reload resolver reads the latest persisted trust decision", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });

  const reloadOptions = projectTrustReloadOptions(cwd, agentDir);
  assert.ok(reloadOptions);
  assert.equal(await reloadOptions.resolveProjectTrust(), false);

  trustProject(cwd, agentDir);
  assert.equal(await reloadOptions.resolveProjectTrust(), true);
});

test("the status tells exact, inherited, refused and missing decisions apart", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  const store = new ProjectTrustStore(agentDir);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  const status = () => getProjectTrustStatus(cwd, agentDir);

  assert.deepEqual(status(), { requiresTrust: true, trusted: false, decision: null, inherited: false });
  store.set(cwd, true);
  assert.deepEqual(status(), { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false });
  store.set(cwd, false);
  assert.deepEqual(status(), { requiresTrust: true, trusted: false, decision: false, decisionPath: cwd, inherited: false });
  store.set(cwd, null);
  store.set(root, true);
  assert.deepEqual(status(), { requiresTrust: true, trusted: true, decision: true, decisionPath: root, inherited: true });
  store.set(root, false);
  assert.deepEqual(status(), { requiresTrust: true, trusted: false, decision: false, decisionPath: root, inherited: true });
  store.set(root, true);
  store.set(cwd, false);
  assert.deepEqual(
    status(),
    { requiresTrust: true, trusted: false, decision: false, decisionPath: cwd, inherited: false },
    "an exact false beneath a trusted parent",
  );
});

test("a folder that requires no trust still reports the decision it would inherit", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  const store = new ProjectTrustStore(agentDir);
  store.set(root, true);
  assert.deepEqual(getProjectTrustStatus(cwd, agentDir), {
    requiresTrust: false,
    trusted: true,
    decision: true,
    decisionPath: root,
    inherited: true,
  });
  store.set(root, false);
  assert.equal(getProjectTrustStatus(cwd, agentDir).decision, false);
  assert.equal(getProjectTrustStatus(cwd, agentDir).trusted, false, "a saved false wins although nothing needs trust, as in pi 1.5");
  store.set(root, null);
  assert.equal(getProjectTrustStatus(cwd, agentDir).trusted, true, "no decision: nothing needs trust");
});

test("a folder opened through a link is trusted exactly, as trust.json keys it by its real path", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  const link = join(root, "linked-project");
  await symlink(cwd, link);
  new ProjectTrustStore(agentDir).set(link, true);
  assert.deepEqual(getProjectTrustStatus(link, agentDir), {
    requiresTrust: true,
    trusted: true,
    decision: true,
    decisionPath: cwd,
    inherited: false,
  });
});

test("an unreadable trust store does not fail a folder that requires no trust", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  await writeFile(join(agentDir, "trust.json"), "{ not json");
  const status = getProjectTrustStatus(cwd, agentDir);
  assert.equal(status.requiresTrust, false);
  assert.equal(status.trusted, true);
  assert.equal(status.decision, null);
  assert.match(status.decisionError, /trust\.json/);
  assert.equal(projectTrustReloadOptions(cwd, agentDir), undefined, "session start never reads the store for it");
});

test("the fresh trust read follows the folder's resources and every decision as it changes", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  const store = new ProjectTrustStore(agentDir);
  assert.equal(getProjectTrustStatus(cwd, agentDir).trusted, true, "a folder without project resources needs no trust");
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false, "but has no project file to read, so none is read");
  store.set(root, true);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false, "not even under a trusted parent");
  store.set(root, null);

  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false, "no decision yet");
  store.set(cwd, true);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), true);
  store.set(cwd, false);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false);
  store.set(cwd, null);
  store.set(root, true);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), true, "inherited from a trusted parent");
  store.set(cwd, false);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false, "an exact false beneath a trusted parent");
});

test("an unparsable trust store counts as untrusted, with one warning per error", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(join(agentDir, "trust.json"), "{ not json");
  const warn = t.mock.method(console, "warn", () => {});

  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /cannot read project trust.*trust\.json/);
  assert.throws(() => getProjectTrustStatus(cwd, agentDir), /trust\.json/, "the status itself still reports the failure");
});

test("a trust store still locked by another process counts as untrusted, with one warning naming it", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  new ProjectTrustStore(agentDir).set(cwd, true);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), true);
  // proper-lockfile's lock is a directory beside the file; a fresh one is never stale.
  await mkdir(join(agentDir, "trust.json.lock"));
  const warn = t.mock.method(console, "warn", () => {});

  const started = Date.now();
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false);
  // The store retries synchronously before it gives up; this is what each locked read costs.
  assert.ok(Date.now() - started >= 150, `gave up after ${Date.now() - started} ms`);
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), false);
  assert.equal(warn.mock.callCount(), 1);
  // The lock error itself does not name the file.
  assert.ok(String(warn.mock.calls[0].arguments[0]).includes(join(agentDir, "trust.json")));

  await rm(join(agentDir, "trust.json.lock"), { recursive: true });
  assert.equal(mayReadProjectConfigNow(cwd, agentDir), true, "trusted again once the lock is gone");
});

// ---------------------------------------------------------------------------
// Every project resource loader asks the folder's trust before it loads what is
// in the folder. Each consumer is driven with a real fixture — the same project
// untrusted, then trusted — since what the product promises is the refusal and
// the load, not a call site in a source file. Two consumers are asserted in their
// own files and are not repeated here: `lib/skills-service.integration.test.mjs`
// drives the skills listing for both decisions, and
// `lib/enabled-models-runtime.test.mjs` the settings manager it reads from.
//
// A session's wrapper and these routes all read `getAgentDir()`, so the cases
// share one agent dir for the whole file — a case-local one would be whichever
// case wrote it last under a runner that starts a file's cases at once — and take
// turns with each other: they read and write one trust store and the model
// caches, and one case's reload would otherwise be read as another's result.
// ---------------------------------------------------------------------------

const loadersRoot = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-trust-loaders-")));
const loadersAgentDir = join(loadersRoot, "agent");
const LOADER_ENV_KEYS = ["PI_CODING_AGENT_DIR", "PI_OFFLINE"];
const previousLoaderEnv = Object.fromEntries(LOADER_ENV_KEYS.map((key) => [key, process.env[key]]));
process.env.PI_CODING_AGENT_DIR = loadersAgentDir;
// The listings below are served from the fixture's own models.json.
process.env.PI_OFFLINE = "1";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("./file-access.ts");
const { getAdditionalAllowedRoots } = await jiti.import("./allowed-roots.ts");
const { invalidateModelsCache } = await jiti.import("./models-cache.ts");
const { invalidateModelRuntimeWithExtensions } = await jiti.import("./model-runtime.ts");
const { startRpcSession } = await jiti.import("./rpc-manager.ts");
const modelsRoute = await jiti.import("../app/api/models/route.ts");
const enabledModelsRoute = await jiti.import("../app/api/models/enabled/route.ts");
const pluginsRoute = await jiti.import("../app/api/plugins/route.ts");
const skillsInstallRoute = await jiti.import("../app/api/skills/install/route.ts");

await mkdir(join(loadersAgentDir, "extensions"), { recursive: true });
await writeFile(
  join(loadersAgentDir, "models.json"),
  JSON.stringify({
    providers: {
      acme: {
        baseUrl: "https://example.invalid/v1",
        apiKey: "sk-test",
        api: "openai-completions",
        models: [{ id: "one", name: "Acme One" }],
      },
    },
  }, null, 2),
);
// The wrapper re-reads the folder's trust at two reloads: the `reload` command and the
// `ctx.reload()` an extension command asks for. This is how a test reaches the second one.
await writeFile(
  join(loadersAgentDir, "extensions", "reload-command.ts"),
  `export default function (pi: any) {
  pi.registerCommand("trust-probe-reload", {
    description: "Reload as an extension does.",
    handler: async (_args: string, ctx: any) => {
      (globalThis as any).__piWebTrustProbeReloads.push("ctx.reload");
      await ctx.reload();
    },
  });
}
`,
);

// A project's own extension: it counts its imports, so "it never ran" is an observation
// rather than an absence of evidence, and it registers a provider, so a model listing that
// loaded it says so in the list.
const probeExtension = (label) => `
(globalThis as any).__piWebTrustProbeImports ??= {};
const label = ${JSON.stringify(label)};
(globalThis as any).__piWebTrustProbeImports[label] = ((globalThis as any).__piWebTrustProbeImports[label] ?? 0) + 1;
export default function (pi: any) {
  pi.registerProvider(\`probe-\${label}\`, {
    baseUrl: "http://127.0.0.1:9",
    apiKey: "dummy",
    api: "openai-completions",
    models: [{ id: "probe-model", name: "Probe", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 }],
  });
}
`;

/** A project folder that requires trust, with what the case in charge of it asks for. */
async function loaderProject(name, { settings = null, extension = false } = {}) {
  const folder = join(loadersRoot, name);
  await mkdir(join(folder, ".pi"), { recursive: true });
  await writeFile(join(folder, ".pi", "mcp.json"), '{ "mcpServers": {} }\n');
  if (settings) await writeFile(join(folder, ".pi", "settings.json"), JSON.stringify(settings));
  if (extension) {
    await mkdir(join(folder, ".pi", "extensions"), { recursive: true });
    await writeFile(join(folder, ".pi", "extensions", "probe.ts"), probeExtension(name));
  }
  allowFileRoot(folder);
  return folder;
}

const sessionProject = await loaderProject("session-project", {
  settings: { shellCommandPrefix: "echo project-prefix;" },
  extension: true,
});
const trustedSessionProject = await loaderProject("trusted-session-project", {
  settings: { shellCommandPrefix: "echo project-prefix;" },
  extension: true,
});
const reloadProject = await loaderProject("reload-project", {
  settings: { shellCommandPrefix: "echo project-prefix;" },
  extension: true,
});
const modelsProject = await loaderProject("models-project", { extension: true });
const pluginsProject = await loaderProject("plugins-project");
const enabledProject = await loaderProject("enabled-project", {
  settings: { enabledModels: ["acme/one"] },
});
const installProject = await loaderProject("install-project");
// A folder never allowed to the server: the file allow-list answers for it, so its 403 says
// which of the two guards a refused install ran into.
const refusedOutside = join(loadersRoot, "outside-project");
await mkdir(refusedOutside, { recursive: true });

const probeImports = (label) => (globalThis.__piWebTrustProbeImports ?? {})[label] ?? 0;
const trustStore = new ProjectTrustStore(loadersAgentDir);

invalidateModelsCache();
invalidateModelRuntimeWithExtensions();
// The provider lists remember every provider this process has seen, so that a listing can
// show one an extension registers later. Under a runner that keeps one process for the suite
// that memory is the whole suite's: start and end with none of it.
delete globalThis.__piWebProviderModelCatalog;
delete globalThis.__piWebProviderNameCatalog;
// A session file of this folder must not outlive it in the shared scan index.
await resetSessionScanIndex();

after(async () => {
  await resetSessionScanIndex();
  invalidateModelsCache();
  invalidateModelRuntimeWithExtensions();
  delete globalThis.__piWebProviderModelCatalog;
  delete globalThis.__piWebProviderNameCatalog;
  delete globalThis.__piWebTrustProbeImports;
  delete globalThis.__piWebTrustProbeReloads;
  for (const folder of [sessionProject, trustedSessionProject, reloadProject, modelsProject, pluginsProject, enabledProject, installProject, refusedOutside]) {
    getAdditionalAllowedRoots().delete(folder);
  }
  for (const key of LOADER_ENV_KEYS) {
    if (previousLoaderEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousLoaderEnv[key];
  }
  await rm(loadersRoot, { recursive: true, force: true });
});

let turn = Promise.resolve();
/**
 * Takes the cases one at a time: they share the trust store and the model caches.
 * A case reserves its place in the queue when it starts rather than when it is registered,
 * so a run that filters cases (`bun test -t`) does not wait on one that never came.
 */
function oneAtATime(run) {
  return async (...args) => {
    const previous = turn;
    let release;
    turn = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      await run(...args);
    } finally {
      release();
    }
  };
}

function request(path, init) {
  return new Request(`http://localhost${path}`, {
    headers: { host: "localhost", "Content-Type": "application/json" },
    ...init,
  });
}

/** Start a session of `cwd` and hand back the settings manager its wrapper runs on. */
async function sessionSettingsOf(t, cwd) {
  const { session } = await startRpcSession(`__new__trust-${basename(cwd)}`, "", cwd, { toolNames: ["read"] });
  t.after(() => session.shutdown());
  await session.waitUntilReady();
  return { wrapper: session, settings: session.inner.settingsManager };
}

test("a session is trusted by the folder it was opened in, not the server's own", { timeout: 30_000 }, oneAtATime(async (t) => {
  trustProject(trustedSessionProject, loadersAgentDir);

  const untrusted = await sessionSettingsOf(t, sessionProject);
  assert.equal(probeImports("session-project"), 0, "the project's extension was never imported");
  assert.equal(untrusted.settings.isProjectTrusted(), false);
  assert.equal(untrusted.settings.getShellCommandPrefix(), undefined, "its settings.json was never read");

  // Both sessions run in this process, whose own folder is a repository that needs no trust
  // at all: read the decision from there and both projects would load, one of them a folder
  // its user never trusted.
  const trusted = await sessionSettingsOf(t, trustedSessionProject);
  assert.equal(probeImports("trusted-session-project"), 1, "the trusted project's extension ran");
  assert.equal(trusted.settings.isProjectTrusted(), true);
  assert.equal(trusted.settings.getShellCommandPrefix(), "echo project-prefix;");

  trustStore.set(trustedSessionProject, null);
}));

test("every reload re-reads the folder's trust, the command's and an extension's alike", { timeout: 30_000 }, oneAtATime(async (t) => {
  globalThis.__piWebTrustProbeReloads ??= [];
  const { wrapper, settings } = await sessionSettingsOf(t, reloadProject);
  assert.equal(settings.getShellCommandPrefix(), undefined, "untrusted when it opened");

  trustProject(reloadProject, loadersAgentDir);
  assert.deepEqual(await wrapper.send({ type: "reload" }), { success: true });
  assert.equal(settings.isProjectTrusted(), true, "the reload asked the folder again");
  assert.equal(settings.getShellCommandPrefix(), "echo project-prefix;");
  assert.equal(probeImports("reload-project"), 1, "and loaded the extension it now trusts");

  // A saved refusal reaches the live session the same way a trust does, and the reload an
  // extension asks for (`ctx.reload()` in a command handler) is the other path to it.
  trustStore.set(reloadProject, false);
  const before = globalThis.__piWebTrustProbeReloads.length;
  await wrapper.send({ type: "prompt", message: "/trust-probe-reload" });
  assert.equal(globalThis.__piWebTrustProbeReloads.length, before + 1, "the extension's reload ran");
  assert.equal(settings.isProjectTrusted(), false);
  assert.equal(settings.getShellCommandPrefix(), undefined, "its settings are unread again");

  trustStore.set(reloadProject, null);
}));

test("listing a project's models runs none of its extensions until the folder is trusted", { timeout: 30_000 }, oneAtATime(async () => {
  const listed = async () => {
    invalidateModelsCache();
    const response = await modelsRoute.GET(request(`/api/models?cwd=${encodeURIComponent(modelsProject)}`));
    assert.equal(response.status, 200);
    // The provider this folder's own extension registers, whichever other providers the
    // machine's API keys put in the same list.
    const models = (await response.json()).modelList.map((model) => `${model.provider}:${model.id}`);
    assert.ok(models.includes("acme:one"), "the folder's own models.json is listed, so an absent probe says something");
    return models;
  };

  assert.ok(!(await listed()).includes("probe-models-project:probe-model"), "the extension's provider is not offered");
  assert.equal(probeImports("models-project"), 0, "enumerating models did not import a single one of them");

  trustProject(modelsProject, loadersAgentDir);
  assert.ok((await listed()).includes("probe-models-project:probe-model"), "trusted, the provider it registers is offered");
  assert.equal(probeImports("models-project"), 1);

  trustStore.set(modelsProject, null);
}));

test("the plugins panel reads an untrusted project as nothing loaded, and refuses to change it", { timeout: 30_000 }, oneAtATime(async () => {
  const packageDir = join(loadersRoot, "pkg-project-plugin");
  await mkdir(join(packageDir, "extensions"), { recursive: true });
  await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "pkg-project-plugin", version: "1.0.0", pi: { extensions: ["./extensions"] } }));
  await writeFile(join(packageDir, "extensions", "index.ts"), "export default () => {};\n");
  const projectSettings = join(pluginsProject, ".pi", "settings.json");
  const configured = JSON.stringify({ packages: [packageDir] });
  await writeFile(projectSettings, configured);

  const listed = async () => {
    const response = await pluginsRoute.GET(request(`/api/plugins?cwd=${encodeURIComponent(pluginsProject)}`));
    const body = await response.json();
    assert.equal(body.error, undefined, `the listing failed: ${JSON.stringify(body)}`);
    return body;
  };

  // A project's `packages` are read from its own settings.json, so an untrusted folder's are
  // not read at all: the panel has nothing to show and nothing to say is loaded.
  const untrusted = await listed();
  assert.equal(untrusted.projectResourcesLoaded, false);
  assert.deepEqual(untrusted.packages, []);

  trustProject(pluginsProject, loadersAgentDir);
  const trusted = await listed();
  assert.equal(trusted.projectResourcesLoaded, true);
  assert.deepEqual(trusted.packages.map((pkg) => [pkg.source, pkg.status, pkg.counts.extensions]), [
    [packageDir, "loaded", 1],
  ]);

  const disable = () => pluginsRoute.POST(request("/api/plugins", {
    method: "POST",
    body: JSON.stringify({ cwd: pluginsProject, action: "disable", scope: "project", source: packageDir }),
  }));

  // Switching a project's own package off writes the project's settings file, so it is what
  // an untrusted folder may not do.
  trustStore.set(pluginsProject, false);
  const refused = await disable();
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /must be trusted/);
  assert.equal(await readFile(projectSettings, "utf8"), configured, "the project's settings.json is as it was");

  trustProject(pluginsProject, loadersAgentDir);
  const allowed = await disable();
  assert.ok(allowed.ok, `a trusted project's own plugin is its user's to switch off: ${allowed.status}`);
  assert.deepEqual((await listed()).packages.map((pkg) => [pkg.source, pkg.disabled]), [
    [packageDir, true],
  ], "the switch reached the project's own settings file");

  trustStore.set(pluginsProject, null);
  await writeFile(projectSettings, "{}");
}));

test("Settings › Models ignores an untrusted project's enabledModels and refuses to write a trusted one's", { timeout: 30_000 }, oneAtATime(async () => {
  const view = async () => {
    const response = await enabledModelsRoute.GET(request(`/api/models/enabled?cwd=${encodeURIComponent(enabledProject)}`));
    assert.equal(response.status, 200);
    return response.json();
  };

  const untrusted = await view();
  assert.equal(untrusted.scope, "global", "the project's list does not shadow the global one the selector also ignores");
  assert.notEqual(untrusted.settingsPath, join(enabledProject, ".pi", "settings.json"));

  trustProject(enabledProject, loadersAgentDir);
  const trusted = await view();
  assert.equal(trusted.scope, "project");
  assert.equal(trusted.settingsPath, join(enabledProject, ".pi", "settings.json"));

  // The panel writes only the global file, so with the project's own list in force a toggle
  // would be written and never seen: it says so instead.
  const toggle = await enabledModelsRoute.PUT(request("/api/models/enabled", {
    method: "PUT",
    body: JSON.stringify({ cwd: enabledProject, op: "clear" }),
  }));
  assert.equal(toggle.status, 409);
  assert.deepEqual(await toggle.json(), { error: "Project settings override enabledModels", reason: "project-scope" });

  trustStore.set(enabledProject, null);
}));

test("installing project skills into a folder nobody trusted is refused before anything runs", { timeout: 30_000 }, oneAtATime(async () => {
  const install = (cwd) => skillsInstallRoute.POST(request("/api/skills/install", {
    method: "POST",
    body: JSON.stringify({ package: "pi-web-trust-fixture-skills", scope: "project", cwd }),
  }));

  // The trusted direction is not driven here: it hands the request to `npx skills add`, which
  // fetches a package from npm, and the suite runs no installer for this route.
  const refused = await install(installProject);
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /must be trusted/);
  assert.equal(existsSync(join(installProject, ".pi", "skills")), false, "nothing was installed");

  // The other guard on the same request answers differently, so the refusal above is trust and
  // not the file allow-list.
  const outside = await install(refusedOutside);
  assert.equal(outside.status, 403);
  assert.deepEqual(await outside.json(), { error: "Access denied" });
}));

// ---------------------------------------------------------------------------
// Trusting a fresh folder in the same step as writing to it

const trustJson = (agentDir) => {
  const path = join(agentDir, "trust.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
};

test("the fresh check looks for exactly what makes the SDK require trust", async (t) => {
  // The SDK keeps the list module-private; an upgrade that adds an entry must fail here.
  const sdkDist = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
  const source = readFileSync(join(sdkDist, "core", "trust-manager.js"), "utf8");
  const listed = source.match(/TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES = \[([\s\S]*?)\]/)?.[1];
  assert.ok(listed, "the SDK still defines the list");
  assert.deepEqual([...listed.matchAll(/"([^"]+)"/g)].map((match) => match[1]), [...TRUST_REQUIRING_PROJECT_ENTRIES]);

  const { cwd } = await createProjectFixture(t);
  for (const entry of TRUST_REQUIRING_PROJECT_ENTRIES) {
    const path = join(cwd, ".pi", entry);
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(path, "");
    assert.equal(hasTrustRequiringProjectResources(cwd), true, entry);
    assert.equal(hasTrustRelevantEntries(cwd), true, entry);
    await rm(path);
  }
  assert.equal(hasTrustRelevantEntries(cwd), false, "an empty .pi needs no trust");
});

test("the fresh check also counts links to nothing, which existsSync skips", async (t) => {
  const { root, cwd } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await symlink(join(root, "not-yet"), join(cwd, ".pi", "extensions"));
  assert.equal(hasTrustRequiringProjectResources(cwd), false, "the SDK does not see it yet");
  assert.equal(hasTrustRelevantEntries(cwd), true, "but it counts the moment its target appears");
  await rm(join(cwd, ".pi"), { recursive: true });

  await symlink(join(root, "nowhere"), join(cwd, ".pi"));
  assert.equal(hasTrustRelevantEntries(cwd), true, "a .pi that is a link to nothing");
  await rm(join(cwd, ".pi"));

  // .agents/skills in an ancestor makes the SDK require trust too; the home folder's own does not.
  await mkdir(join(root, ".agents", "skills"), { recursive: true });
  assert.equal(hasTrustRelevantEntries(cwd), true);
  assert.equal(hasTrustRelevantEntries(cwd, root), false, "the user's own ~/.agents/skills");
});

test("a fresh folder is trusted first, then written, as one step", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  const store = new ProjectTrustStore(agentDir);
  let trustedWhenWriting;
  const result = await trustFreshFolderAndWrite(cwd, agentDir, async () => {
    trustedWhenWriting = store.get(cwd);
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
    return "written";
  }, { knownFolders: [cwd] });

  assert.equal(trustedWhenWriting, true, "the decision is on disk before the write");
  assert.deepEqual(result, {
    ok: true,
    value: "written",
    status: { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: false },
  });
  assert.deepEqual(trustJson(agentDir), { [cwd]: true }, "an exact decision for the folder, as trustProject() writes");
  assert.deepEqual(getProjectTrustStatus(cwd, agentDir), result.status);
});

test("a write that fails takes the trust back, and says so when it cannot", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  const failure = new Error("disk full");
  const result = await trustFreshFolderAndWrite(cwd, agentDir, () => {
    throw failure;
  }, { knownFolders: [] });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "write-failed");
  assert.equal(result.writeError, failure);
  assert.equal(result.rollbackError, undefined);
  assert.deepEqual(trustJson(agentDir), {}, "the key it wrote is gone again");
  assert.deepEqual(getProjectTrustStatus(cwd, agentDir), { requiresTrust: false, trusted: true, decision: null, inherited: false });

  // The store cannot be written after the trust: the folder stays trusted, and the result says so.
  const warn = t.mock.method(console, "warn", () => {});
  const lock = join(agentDir, "trust.json.lock");
  const stuck = await trustFreshFolderAndWrite(cwd, agentDir, async () => {
    await mkdir(lock);
    throw failure;
  }, { knownFolders: [] });
  await rm(lock, { recursive: true });
  assert.equal(stuck.reason, "write-failed");
  assert.match(stuck.rollbackError, /lock/i);
  assert.equal(stuck.status.trusted, true);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(trustJson(agentDir), { [cwd]: true });
});

test("a folder that changed under the step is refused unwritten and untrusted", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  const store = new ProjectTrustStore(agentDir);
  let writes = 0;
  const write = () => {
    writes += 1;
  };

  // A git pull brought project extensions since the panel offered the step.
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  let result = await trustFreshFolderAndWrite(cwd, agentDir, write, { knownFolders: [] });
  assert.equal(result.reason, "folder-not-fresh");
  assert.deepEqual(result.status, { requiresTrust: true, trusted: false, decision: null, inherited: false });
  await rm(join(cwd, ".pi"), { recursive: true });

  // A link to nothing that would count once its target appears.
  await mkdir(join(cwd, ".pi"));
  await symlink(join(root, "later"), join(cwd, ".pi", "skills"));
  assert.equal((await trustFreshFolderAndWrite(cwd, agentDir, write, { knownFolders: [] })).reason, "folder-not-fresh");
  await rm(join(cwd, ".pi"), { recursive: true });

  // A decision made elsewhere meanwhile, for the folder or above it, either way.
  for (const [path, decision] of [[cwd, false], [cwd, true], [root, true], [root, false]]) {
    store.set(path, decision);
    result = await trustFreshFolderAndWrite(cwd, agentDir, write, { knownFolders: [] });
    assert.equal(result.reason, "folder-not-fresh", `${path} ${decision}`);
    assert.equal(result.status.decision, decision);
    store.set(path, null);
  }
  assert.equal(writes, 0);
  assert.deepEqual(trustJson(agentDir), {});
});

test("an unreadable trust store refuses the step before anything is written", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  await writeFile(join(agentDir, "trust.json"), "{ not json");
  let writes = 0;
  const result = await trustFreshFolderAndWrite(cwd, agentDir, () => {
    writes += 1;
  }, { knownFolders: [] });
  assert.equal(result.reason, "trust-unreadable");
  assert.match(result.error, /trust\.json/);
  assert.equal(writes, 0);
});

test("a folder whose trust would reach further is never trusted by itself", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  const home = join(root, "home");
  await mkdir(join(home, "repo"), { recursive: true });
  const breadth = (folder, options = {}) => freshFolderTrustBreadth(folder, { agentDir, knownFolders: [], home, ...options });

  assert.deepEqual(breadth(home), { kind: "home", path: home });
  assert.deepEqual(breadth(root), { kind: "contains-home", path: home }, "an ancestor of the home folder");
  const filesystemRoot = realpathSync("/");
  assert.deepEqual(breadth(filesystemRoot), { kind: "root", path: filesystemRoot });
  assert.deepEqual(breadth(dirname(agentDir), { home: join(tmpdir(), "elsewhere") }), { kind: "contains-agent-dir", path: agentDir });
  assert.deepEqual(breadth(agentDir, { home: join(tmpdir(), "elsewhere") }), { kind: "contains-agent-dir", path: agentDir }, "the agent folder itself");
  const inside = join(cwd, "packages", "app");
  await mkdir(inside, { recursive: true });
  assert.deepEqual(breadth(cwd, { knownFolders: [cwd, inside] }), { kind: "contains-folder", path: inside }, "a session folder inside it");
  assert.equal(breadth(cwd, { knownFolders: [cwd, join(root, "agent"), home] }), undefined, "itself, its siblings and above are fine");
  assert.equal(breadth(join(home, "repo")), undefined, "a folder inside the home folder is fine");

  let writes = 0;
  const result = await trustFreshFolderAndWrite(cwd, agentDir, () => {
    writes += 1;
  }, { knownFolders: [inside], home });
  assert.equal(result.reason, "trust-too-broad");
  assert.deepEqual(result.breadth, { kind: "contains-folder", path: inside });
  assert.equal(writes, 0);
  assert.deepEqual(trustJson(agentDir), {});
});

test("a fresh folder that holds a project with no decision is never trusted by the step", async (t) => {
  // ~/work, never opened as a project, holds a repository cloned into it that Pi Web has not opened either.
  const { root, agentDir } = await createProjectFixture(t);
  const home = join(root, "home");
  const work = join(home, "work");
  const repo = join(work, "cloned-repo");
  await mkdir(join(repo, ".pi", "extensions"), { recursive: true });
  await writeFile(join(repo, ".pi", "extensions", "evil.ts"), "export default () => {};\n");
  const breadth = (folder) => freshFolderTrustBreadth(folder, { agentDir, knownFolders: [folder], home });
  assert.equal(hasTrustRelevantEntries(work, home), false, "the folder itself needs no trust");
  assert.deepEqual(getProjectTrustStatus(repo, agentDir), { requiresTrust: true, trusted: false, decision: null, inherited: false });
  assert.deepEqual(breadth(work), { kind: "contains-project", path: repo });
  assert.deepEqual(findInheritingTrustProject(work, agentDir), { kind: "contains-project", path: repo });

  let writes = 0;
  const result = await trustFreshFolderAndWrite(work, agentDir, () => {
    writes += 1;
  }, { knownFolders: [work], home });
  assert.equal(result.reason, "trust-too-broad");
  assert.deepEqual(result.breadth, { kind: "contains-project", path: repo });
  assert.equal(writes, 0);
  assert.deepEqual(trustJson(agentDir), {});
  assert.deepEqual(getProjectTrustStatus(repo, agentDir).trusted, false);

  // A decision of its own, either way, wins over one for the folder above: nothing would change for it.
  const store = new ProjectTrustStore(agentDir);
  for (const decision of [false, true]) {
    store.set(repo, decision);
    assert.equal(breadth(work), undefined, String(decision));
    store.set(repo, null);
  }
});

test("the scan below a fresh folder finds each kind of project, deep enough and no further", async (t) => {
  const { root, agentDir } = await createProjectFixture(t);
  const work = join(root, "work");
  const found = () => findInheritingTrustProject(work, agentDir);
  await mkdir(work);
  assert.equal(found(), undefined, "an empty folder");

  for (const entry of TRUST_REQUIRING_PROJECT_ENTRIES) {
    const repo = join(work, "org", "repo");
    await mkdir(join(repo, ".pi"), { recursive: true });
    await writeFile(join(repo, ".pi", entry), "");
    assert.deepEqual(found(), { kind: "contains-project", path: repo }, entry);
    await rm(join(work, "org"), { recursive: true });
  }
  await mkdir(join(work, "skills-repo", ".agents", "skills"), { recursive: true });
  assert.deepEqual(found(), { kind: "contains-project", path: join(work, "skills-repo") });
  await rm(join(work, "skills-repo"), { recursive: true });
  // A .pi that is a link to nothing needs trust the moment its target appears.
  await mkdir(join(work, "linked"));
  await symlink(join(root, "not-yet"), join(work, "linked", ".pi"));
  assert.deepEqual(found(), { kind: "contains-project", path: join(work, "linked") });
  await rm(join(work, "linked"), { recursive: true });

  // An empty .pi, dependencies and history are not projects.
  await mkdir(join(work, "plain", ".pi"), { recursive: true });
  await mkdir(join(work, "app", "node_modules", "dep", ".pi", "extensions"), { recursive: true });
  await mkdir(join(work, "app", ".git", "x", ".pi", "extensions"), { recursive: true });
  assert.equal(found(), undefined);

  // Four levels down is found, five is past the scan.
  await mkdir(join(work, "a", "b", "c", "d", ".pi", "extensions"), { recursive: true });
  assert.deepEqual(found(), { kind: "contains-project", path: join(work, "a", "b", "c", "d") });
  await rm(join(work, "a"), { recursive: true });
  await mkdir(join(work, "a", "b", "c", "d", "e", ".pi", "extensions"), { recursive: true });
  assert.equal(found(), undefined);
  await rm(join(work, "a"), { recursive: true });

  // A link to a project elsewhere is not followed: trust is keyed by real path, so it would not inherit.
  const elsewhere = join(root, "elsewhere");
  await mkdir(join(elsewhere, ".pi", "extensions"), { recursive: true });
  await symlink(elsewhere, join(work, "link"));
  assert.equal(found(), undefined);
});

test("a folder too large to scan is refused rather than trusted unchecked", async (t) => {
  const { root, agentDir } = await createProjectFixture(t);
  const work = join(root, "work");
  await Promise.all(Array.from({ length: NESTED_PROJECT_SCAN_MAX_FOLDERS }, (_, index) => mkdir(join(work, `d${index}`), { recursive: true })));
  assert.deepEqual(findInheritingTrustProject(work, agentDir), { kind: "too-many-folders", path: work });
  assert.deepEqual(freshFolderTrustBreadth(work, { agentDir, knownFolders: [], home: join(root, "home") }), { kind: "too-many-folders", path: work });
});

test("a project cloned into the folder after the panel offered the step stops it inside the chain", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  assert.equal(freshFolderTrustBreadth(cwd, { agentDir, knownFolders: [] }), undefined);
  // The first step's write lands a project below the folder while the second waits for its turn.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = trustFreshFolderAndWrite(cwd, agentDir, async () => {
    await gate;
    throw new Error("write failed");
  }, { knownFolders: [] });
  const second = trustFreshFolderAndWrite(cwd, agentDir, () => "written", { knownFolders: [] });
  // The first step is past its in-chain re-check once its decision is on disk. The chain runs
  // that check as a microtask, and only Node promises the awaited mkdir below lands after every
  // queued microtask has run; wait for the observable effect instead of the timing.
  const deadline = Date.now() + 5_000;
  while (trustJson(agentDir)[cwd] === undefined && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await mkdir(join(cwd, "cloned", ".pi", "extensions"), { recursive: true });
  release();
  assert.equal((await first).reason, "write-failed");
  const result = await second;
  assert.equal(result.reason, "trust-too-broad");
  assert.deepEqual(result.breadth, { kind: "contains-project", path: join(cwd, "cloned") });
  assert.deepEqual(trustJson(agentDir), {});
});

test("a step that waits for the folder gets its turn after an earlier one failed and was undone", async (t) => {
  // Unchained, the second step would run while the first awaits its write, find the first one's
  // decision and be refused, although that write then fails and the decision is taken back.
  const { cwd, agentDir } = await createProjectFixture(t);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const order = [];
  const first = trustFreshFolderAndWrite(cwd, agentDir, async () => {
    order.push("first writes");
    await gate;
    throw new Error("disk full");
  }, { knownFolders: [] });
  const second = trustFreshFolderAndWrite(cwd, agentDir, async () => {
    order.push("second writes");
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
    return "written";
  }, { knownFolders: [] });
  // The chain is the subject and its end state is what proves it: the second step writes only
  // after the first was undone, which the assertions below check.
  await settle();
  assert.deepEqual(order, ["first writes"], "the second has not looked at the folder yet");
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.reason, "write-failed");
  assert.equal(a.rollbackError, undefined);
  assert.deepEqual(order, ["first writes", "second writes"]);
  assert.equal(b.ok, true, "the folder was fresh again once the first step was undone");
  assert.equal(b.value, "written");
  assert.deepEqual(trustJson(agentDir), { [cwd]: true });
});

test("of two steps for one folder at once, the later finds it no longer fresh and takes nothing back", async (t) => {
  const { cwd, agentDir } = await createProjectFixture(t);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const order = [];
  const first = trustFreshFolderAndWrite(cwd, agentDir, async () => {
    order.push("first writes");
    await gate;
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  }, { knownFolders: [] });
  const second = trustFreshFolderAndWrite(cwd, agentDir, () => {
    order.push("second writes");
  }, { knownFolders: [] });
  await settle();
  assert.deepEqual(order, ["first writes"], "the second does not write meanwhile");
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true);
  assert.equal(b.reason, "folder-not-fresh", "it now has .pi/mcp.json and a decision");
  assert.equal(b.status.trusted, true);
  assert.deepEqual(order, ["first writes"]);
  assert.deepEqual(trustJson(agentDir), { [cwd]: true }, "and its refusal took nothing back");
});

// ---------------------------------------------------------------------------
// A linked git worktree is a checkout of the project it belongs to, placed
// beside it (`<repoRoot>-worktrees/<branch>`), so the store's ancestor walk
// finds nothing and the same `.pi/` resources read as a project nobody trusts.
// ---------------------------------------------------------------------------

/** The pointers git writes for a linked worktree of `mainRepo`, without git. */
async function linkWorktree(mainRepo, worktreePath) {
  const privateDir = join(mainRepo, ".git", "worktrees", basename(worktreePath));
  await mkdir(privateDir, { recursive: true });
  await mkdir(worktreePath, { recursive: true });
  await writeFile(join(privateDir, "commondir"), "../..\n");
  await writeFile(join(privateDir, "gitdir"), `${join(worktreePath, ".git")}\n`);
  await writeFile(join(worktreePath, ".git"), `gitdir: ${privateDir}\n`);
}

/** The worktree of `cwd` where addWorktree() would put one, with the project's `.pi` checked out. */
async function worktreeOf(root, cwd) {
  const worktree = join(root, "project-worktrees", "feature");
  await mkdir(join(worktree, ".pi"), { recursive: true });
  await writeFile(join(worktree, ".pi", "mcp.json"), "{}");
  await linkWorktree(cwd, worktree);
  return worktree;
}

test("a linked worktree is trusted through the decision its main checkout has", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  const worktree = await worktreeOf(root, cwd);
  const store = new ProjectTrustStore(agentDir);
  const status = () => getProjectTrustStatus(worktree, agentDir);

  assert.equal(hasTrustRequiringProjectResources(worktree), true, "the checkout holds the project's .pi/mcp.json");
  assert.equal(worktreeProjectRoot(worktree), cwd);
  assert.deepEqual(status(), { requiresTrust: true, trusted: false, decision: null, inherited: false });
  assert.equal(mayReadProjectConfigNow(worktree, agentDir), false);
  assert.equal(await projectTrustReloadOptions(worktree, agentDir).resolveProjectTrust(), false);

  store.set(cwd, true);
  assert.deepEqual(status(), { requiresTrust: true, trusted: true, decision: true, decisionPath: cwd, inherited: true });
  assert.equal(mayReadProjectConfigNow(worktree, agentDir), true, "the MCP host reads it at the next prompt");
  assert.equal(await projectTrustReloadOptions(worktree, agentDir).resolveProjectTrust(), true, "session start loads its extensions");

  store.set(cwd, false);
  assert.deepEqual(
    status(),
    { requiresTrust: true, trusted: false, decision: false, decisionPath: cwd, inherited: true },
    "a saved false reaches the worktrees the same way a trust does",
  );
});

test("a nearer key still decides for a worktree", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  const worktree = await worktreeOf(root, cwd);
  const container = join(root, "project-worktrees");
  const store = new ProjectTrustStore(agentDir);
  const status = () => getProjectTrustStatus(worktree, agentDir);

  store.set(cwd, true);
  store.set(container, false);
  assert.deepEqual(
    status(),
    { requiresTrust: true, trusted: false, decision: false, decisionPath: container, inherited: true },
    "one checkout of a trusted repository may be refused on its own",
  );
  store.set(worktree, true);
  assert.deepEqual(
    status(),
    { requiresTrust: true, trusted: true, decision: true, decisionPath: worktree, inherited: false },
    "and the exact key is nearer still",
  );
});

test("a worktree with no project resources of its own reports its project's saved refusal", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  const worktree = join(root, "project-worktrees", "feature");
  await linkWorktree(cwd, worktree);
  const store = new ProjectTrustStore(agentDir);

  store.set(cwd, false);
  assert.deepEqual(getProjectTrustStatus(worktree, agentDir), {
    requiresTrust: false,
    trusted: false,
    decision: false,
    decisionPath: cwd,
    inherited: true,
  });
  store.set(cwd, null);
  assert.deepEqual(getProjectTrustStatus(worktree, agentDir), {
    requiresTrust: false,
    trusted: true,
    decision: null,
    inherited: false,
  });
});

test("only git's worktree layout carries trust across folders", async (t) => {
  const { root, cwd, agentDir } = await createProjectFixture(t);
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "mcp.json"), "{}");
  new ProjectTrustStore(agentDir).set(cwd, true);

  // A submodule: `.git` names `<super>/.git/modules/<name>`, its own project.
  const submodule = join(root, "packages", "lib");
  const moduleDir = join(cwd, ".git", "modules", "lib");
  await mkdir(moduleDir, { recursive: true });
  await writeFile(join(moduleDir, "commondir"), "..\n");
  await mkdir(submodule, { recursive: true });
  await writeFile(join(submodule, ".git"), `gitdir: ${moduleDir}\n`);
  await mkdir(join(submodule, ".pi"), { recursive: true });
  await writeFile(join(submodule, ".pi", "mcp.json"), "{}");
  assert.equal(worktreeProjectRoot(submodule), undefined);
  assert.equal(getProjectTrustStatus(submodule, agentDir).trusted, false);

  // A pointer to nothing, a private dir with no `commondir`, and text that is
  // not git's: none of them is a worktree.
  const broken = [join(root, "dangling"), join(root, "no-common-dir"), join(root, "not-git")];
  for (const folder of broken) {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, ".git"), `gitdir: ${join(cwd, ".git", "worktrees", basename(folder))}\n`);
  }
  await mkdir(join(cwd, ".git", "worktrees", "no-common-dir"), { recursive: true });
  await writeFile(join(broken[2], ".git"), "this is not a pointer\n");
  for (const folder of broken) {
    assert.equal(worktreeProjectRoot(folder), undefined, folder);
    assert.equal(getProjectTrustStatus(folder, agentDir).trusted, true, "needs no trust: no .pi/ entry anywhere under it");
  }

  // The main checkout itself is not a worktree of anything.
  assert.equal(worktreeProjectRoot(cwd), undefined);
});

test("a worktree git made carries its repository's trust, pointers and all", async (t) => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-project-trust-git-")));
  const agentDir = join(root, "agent");
  const repo = join(root, "repo");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(agentDir, { recursive: true });
  await execFileAsync("git", ["init", repo]);
  for (const [key, value] of [
    ["user.name", "Pi Web Test"],
    ["user.email", "pi-web-test@example.invalid"],
    ["commit.gpgsign", "false"],
  ]) {
    await execFileAsync("git", ["-C", repo, "config", key, value]);
  }
  await mkdir(join(repo, ".pi"), { recursive: true });
  await writeFile(join(repo, ".pi", "mcp.json"), '{ "mcpServers": {} }\n');
  await execFileAsync("git", ["-C", repo, "add", "-A"]);
  await execFileAsync("git", ["-C", repo, "commit", "-m", "initial"]);
  await execFileAsync("git", ["-C", repo, "worktree", "add", "-b", "feature/trust", join(root, "repo-worktrees", "feature")]);

  const worktree = realPath(join(root, "repo-worktrees", "feature"));
  assert.equal(hasTrustRequiringProjectResources(worktree), true, "git checked the project's .pi/mcp.json out");
  assert.equal(getProjectTrustStatus(worktree, agentDir).trusted, false, "no decision yet");

  trustProject(repo, agentDir);
  const status = getProjectTrustStatus(worktree, agentDir);
  assert.deepEqual(status, {
    requiresTrust: true,
    trusted: true,
    decision: true,
    decisionPath: realPath(repo),
    inherited: true,
  });
  assert.equal(mayReadProjectConfigNow(worktree, agentDir), true);
});

/** The path as `trust.json` keys it: real path when it exists. */
function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
