"use strict";

// Phone access from the CLI: how `pi-web --phone-access` finds easytier-core,
// picks the setup page's language, and lays out the helper's state. The helper
// itself is packaging/phone-access/main.mjs; docs/agents/phone-access.md owns
// the design and ADR 0010 the security model.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getAgentDir } = require("./run-records.cjs");

/** Why --phone-access cannot run, or null when it can. */
function phoneAccessProblem({ phoneAccess, passwordEnabled, port }) {
  if (!phoneAccess) return null;
  // A tunnel connection arrives from 127.0.0.1 like any local one: without a
  // password the server could not tell the phone from the owner's browser.
  if (!passwordEnabled) {
    return "--phone-access needs a password: set PI_WEB_PASSWORD so phones cannot reach an open server through the tunnel.";
  }
  if (port === "0") {
    return "--phone-access cannot run with --port 0: the tunnel forwards to a port the phone has to know.";
  }
  return null;
}

/** easytier-core: the named file, this checkout's fetched copy, then PATH; null when none. */
function resolveEasytierCore({
  env = process.env,
  pkgDir,
  platform = process.platform,
  exists = fs.existsSync,
} = {}) {
  const name = `easytier-core${platform === "win32" ? ".exe" : ""}`;
  if (env.PI_WEB_PHONE_CORE) {
    return exists(env.PI_WEB_PHONE_CORE) ? env.PI_WEB_PHONE_CORE : null;
  }
  const bundled = path.join(pkgDir, "packaging", "easytier", name);
  if (exists(bundled)) return bundled;
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const found = path.join(dir, name);
    if (exists(found)) return found;
  }
  return null;
}

/** The setup page's language: zh-Hans and zh-Hant where the system speaks them, else English. */
function pickStringsLanguage(env = process.env) {
  const explicit = String(env.PI_WEB_PHONE_LANG ?? "").trim().toLowerCase();
  if (explicit) {
    if (explicit.includes("hant") || explicit.includes("tw") || explicit.includes("hk") || explicit.includes("mo")) return "zh-Hant";
    if (explicit.includes("hans") || explicit.includes("cn") || explicit.includes("sg") || explicit.startsWith("zh")) return "zh-Hans";
    return "en";
  }
  const text = [env.LC_ALL, env.LC_MESSAGES, env.LANG, env.LANGUAGE].filter(Boolean).join(" ");
  if (/zh[-_ ]?(hans|cn|sg)/i.test(text)) return "zh-Hans";
  if (/zh[-_ ]?(hant|tw|hk|mo)/i.test(text)) return "zh-Hant";
  return "en";
}

/** The helper's environment: port, password, and state under pi's agent directory. */
function phoneAccessEnv({ env = process.env, pkgDir, port, core } = {}) {
  const dir = path.join(getAgentDir(env), "pi-web", "phone-access");
  return {
    PI_WEB_PHONE_PORT: port,
    PI_WEB_PHONE_PASSWORD: env.PI_WEB_PASSWORD,
    PI_WEB_PHONE_NETWORK: path.join(dir, "network.json"),
    PI_WEB_PHONE_LOG: path.join(dir, "phone-access.log"),
    PI_WEB_PHONE_STRINGS: path.join(
      pkgDir, "packaging", "locales", `${pickStringsLanguage(env)}.lproj`, "Localizable.strings",
    ),
    ...(core ? { PI_WEB_PHONE_CORE: core } : {}),
  };
}

module.exports = { phoneAccessProblem, resolveEasytierCore, pickStringsLanguage, phoneAccessEnv };
