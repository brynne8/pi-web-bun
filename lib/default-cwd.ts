import { homeDir } from "./home-dir.ts";
import path from "path";
import { mkdir, mkdtemp } from "node:fs/promises";

// "Use default directory" opens a fresh folder per day, ~/pi-cwd/<YYYYMMDD>.
// The date keeps a first-time user from landing in a folder that already holds
// their own data, and doubles as a daily scratch cwd.
const DEFAULT_CWD_PARENT = "pi-cwd";

/** Local calendar date as YYYYMMDD, so the folder matches the user's "today". */
export function localDateStamp(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

export function defaultCwdPath(now = new Date(), home = homeDir()): string {
  return path.join(home, DEFAULT_CWD_PARENT, localDateStamp(now));
}

export async function ensureDefaultCwd(scratch = false, now = new Date(), home = homeDir()): Promise<string> {
  const dir = defaultCwdPath(now, home);
  await mkdir(dir, { recursive: true });
  return scratch ? mkdtemp(path.join(dir, "scratch-")) : dir;
}
