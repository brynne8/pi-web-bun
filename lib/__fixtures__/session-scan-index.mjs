// `lib/session-list-scanner.ts` keeps its incremental scan index on `globalThis`, so a
// listing a later test of this file makes sees the entries this one left: they point at
// session files in a temp folder that test deleted. Reset it through the module's own
// helper, and let a persist still queued land first — it resolves the destination when it
// runs, so it has to run while `PI_CODING_AGENT_DIR` still points at that test's folder.
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { resetSessionScanIndexForTests } = await jiti.import("../session-list-scanner.ts");

export async function resetSessionScanIndex() {
  await new Promise((resolve) => setImmediate(resolve));
  resetSessionScanIndexForTests();
}
