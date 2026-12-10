/**
 * Rules behind `lib/doc-inventory.test.mjs`: how a line of `docs/inventory.md` is
 * read, and what the route files say about themselves. The inventory is a listing
 * rather than prose, so a fenced line is a claim here, unlike in `lib/doc-claims.ts`.
 */

/** One listing line: a path and the words after it. */
export interface InventoryRow {
  path: string;
  gloss: string;
  line: number;
}

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

/** Every line that opens with a repository path, fence or no fence. */
export function inventoryRows(markdown: string): InventoryRow[] {
  const out: InventoryRow[] = [];
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)((?:app|lib|components|hooks|bin)\/\S+)\s*(.*)$/.exec(lines[i]!);
    if (!match) continue;
    out.push({ path: match[2]!, gloss: match[3]!, line: i + 1 });
  }
  return out;
}

/** The HTTP methods a route module exports, in the order the file declares them. */
export function routeMethods(source: string): HttpMethod[] {
  const out: HttpMethod[] = [];
  for (const match of source.matchAll(/^export async function (GET|POST|PUT|PATCH|DELETE)\b/gm)) {
    const method = match[1] as HttpMethod;
    if (!out.includes(method)) out.push(method);
  }
  return out;
}

/**
 * The methods a gloss claims, as a set: `GET/PATCH/DELETE a session`, and
 * `GET state … | POST any command` both count, wherever the word sits in the line.
 */
export function methodsClaimed(gloss: string): HttpMethod[] {
  return HTTP_METHODS.filter((method) => new RegExp(`(^|[|/\\s])${method}(?=$|[\\s|/,/-])`).test(gloss));
}
