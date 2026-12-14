import { NextResponse } from "vinext/shims/server";
import { ensureDefaultCwd } from "@/lib/default-cwd";

// POST /api/default-cwd
export async function POST() {
  try {
    const cwd = await ensureDefaultCwd();
    return NextResponse.json({ cwd });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
