import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  phoneAccessProblem,
  resolveEasytierCore,
  pickStringsLanguage,
  phoneAccessEnv,
} = require("../bin/phone-access-launch.cjs");
const cliPath = fileURLToPath(new URL("../bin/pi-web.cjs", import.meta.url));

const pkgDir = fileURLToPath(new URL("..", import.meta.url));

test("a phone tunnel without a password, or without a known port, is refused", () => {
  assert.match(
    phoneAccessProblem({ phoneAccess: true, passwordEnabled: false, port: "30141" }),
    /needs a password/,
  );
  assert.match(
    phoneAccessProblem({ phoneAccess: true, passwordEnabled: true, port: "0" }),
    /--port 0/,
  );
  assert.equal(phoneAccessProblem({ phoneAccess: true, passwordEnabled: true, port: "30141" }), null);
  assert.equal(phoneAccessProblem({ phoneAccess: false, passwordEnabled: false, port: "0" }), null);
});

test("the CLI refuses --phone-access before starting anything", () => {
  // Port 0 keeps the check off any real port: the password answer comes first.
  const run = spawnSync(process.execPath, [cliPath, "--phone-access", "-p", "0"], {
    encoding: "utf8",
    env: { ...process.env, PI_WEB_PASSWORD: "" },
    timeout: 15_000,
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /needs a password/);
});

test("easytier-core: the named file, then the package's fetched copy, then PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "phone-core-"));
  try {
    const fakePkg = join(dir, "pkg");
    const easytierDir = join(fakePkg, "packaging", "easytier");
    mkdirSync(easytierDir, { recursive: true });
    const named = join(dir, "named-core");
    writeFileSync(named, "");
    const pathDir = join(dir, "bin");
    mkdirSync(pathDir);
    const onPath = join(pathDir, "easytier-core");
    writeFileSync(onPath, "");
    // A named file that is not there is an error, not a silent PATH lookup.
    assert.equal(
      resolveEasytierCore({ env: { PI_WEB_PHONE_CORE: join(dir, "gone"), PATH: pathDir }, pkgDir: fakePkg }),
      null,
    );
    assert.equal(
      resolveEasytierCore({ env: { PI_WEB_PHONE_CORE: named, PATH: pathDir }, pkgDir: fakePkg }),
      named,
    );
    assert.equal(
      resolveEasytierCore({ env: { PATH: `${dir}${require("node:path").delimiter}${pathDir}` }, pkgDir: fakePkg }),
      onPath,
    );
    // The package's own fetched copy wins over PATH.
    const fetched = join(easytierDir, "easytier-core");
    writeFileSync(fetched, "");
    assert.equal(
      resolveEasytierCore({ env: { PATH: `${dir}${require("node:path").delimiter}${pathDir}` }, pkgDir: fakePkg }),
      fetched,
    );
    // Windows names the exe.
    assert.equal(
      resolveEasytierCore({ env: { PATH: pathDir }, pkgDir: fakePkg, platform: "win32" }),
      null, // "easytier-core.exe" is not in the fixture folder.
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the page language follows Chinese systems and defaults to English", () => {
  assert.equal(pickStringsLanguage({ LANG: "en_US.UTF-8" }), "en");
  assert.equal(pickStringsLanguage({}), "en");
  assert.equal(pickStringsLanguage({ LANG: "zh_CN.UTF-8" }), "zh-Hans");
  assert.equal(pickStringsLanguage({ LC_ALL: "zh_CN.UTF-8", LANG: "en_US.UTF-8" }), "zh-Hans");
  assert.equal(pickStringsLanguage({ LANG: "zh_TW.UTF-8" }), "zh-Hant");
  assert.equal(pickStringsLanguage({ LANG: "zh_Hant_HK" }), "zh-Hant");
  assert.equal(pickStringsLanguage({ PI_WEB_PHONE_LANG: "zh-Hant", LANG: "zh_CN.UTF-8" }), "zh-Hant");
  assert.equal(pickStringsLanguage({ PI_WEB_PHONE_LANG: "en", LANG: "zh_CN.UTF-8" }), "en");
  assert.equal(pickStringsLanguage({ PI_WEB_PHONE_LANG: "zh-CN", LANG: "en_US.UTF-8" }), "zh-Hans");
});

test("the helper gets the password, the port and state under the agent directory", () => {
  const env = phoneAccessEnv({
    env: { PI_WEB_PASSWORD: "pw", PI_WEB_PHONE_LANG: "zh-Hans", PI_CODING_AGENT_DIR: "/agent" },
    pkgDir: "/app",
    port: "30141",
    core: "/opt/easytier-core",
  });
  assert.equal(env.PI_WEB_PHONE_PORT, "30141");
  assert.equal(env.PI_WEB_PHONE_PASSWORD, "pw");
  assert.equal(env.PI_WEB_PHONE_NETWORK, join("/agent", "pi-web", "phone-access", "network.json"));
  assert.equal(env.PI_WEB_PHONE_LOG, join("/agent", "pi-web", "phone-access", "phone-access.log"));
  assert.equal(env.PI_WEB_PHONE_STRINGS, join("/app", "packaging", "locales", "zh-Hans.lproj", "Localizable.strings"));
  assert.equal(env.PI_WEB_PHONE_CORE, "/opt/easytier-core");
});

test("every setup-page language holds exactly the keys the page asks for", async () => {
  const { checkTables, readLauncherSources, readTables, usedKeys } = await import(
    "../packaging/locales/strings.mjs"
  );
  assert.deepEqual(checkTables(readTables(), usedKeys(readLauncherSources(join(pkgDir, "packaging")))), []);
});
