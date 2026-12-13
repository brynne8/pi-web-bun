import { NextResponse } from "vinext/shims/server";
import { ensureDefaultCwd } from "@/lib/default-cwd";

// POST /api/default-cwd
export async function POST(request: Request) {
  try {
    const cwd = await ensureDefaultCwd(new URL(request.url).searchParams.get("scope") === "session");
    return NextResponse.json({ cwd });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
