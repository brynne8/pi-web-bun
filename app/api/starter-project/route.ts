import { NextResponse } from "vinext/shims/server";
import { ensureStarterProject } from "@/lib/starter-project";

// POST /api/starter-project
// Creates the agent workspace starter folder with its sample files if it does
// not exist and returns the path. As for /api/default-cwd, the client then
// selects it through /api/cwd/validate like any other directory.
export async function POST() {
  try {
    return NextResponse.json({ cwd: ensureStarterProject() });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
