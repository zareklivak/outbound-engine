import { NextRequest, NextResponse } from "next/server";
import { searchAll } from "@/lib/queries";

// Backs the global search bar (components/SearchBar.tsx). Sits behind the
// same password-gate proxy as every other page (not exempted like the
// webhook/Slack routes), so no separate auth check needed here.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  try {
    const results = await searchAll(q);
    return NextResponse.json({ results });
  } catch (err) {
    console.error("search failed", err);
    return NextResponse.json({ results: [] }, { status: 500 });
  }
}
