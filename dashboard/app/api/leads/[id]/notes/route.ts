import { NextRequest, NextResponse } from "next/server";
import { addLeadNote, getLeadNotes } from "@/lib/queries";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const notes = await getLeadNotes(id);
  return NextResponse.json({ notes });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { note } = await req.json().catch(() => ({ note: "" }));
  if (!note || typeof note !== "string" || !note.trim()) {
    return NextResponse.json({ error: "note is required" }, { status: 400 });
  }
  try {
    await addLeadNote(id, note.trim());
  } catch (err) {
    // Most likely cause: the lead_notes table hasn't been created yet (see
    // db/schema.sql -- it's a manual Supabase SQL-editor step, same as every
    // other schema change here). Surface that as JSON instead of letting it
    // fall through to Next's generic HTML 500 page, which the client's
    // `res.ok` check would otherwise swallow silently.
    console.error("addLeadNote failed (has the lead_notes migration run?)", err);
    return NextResponse.json(
      { error: "Couldn't save note -- has the lead_notes table been created in Supabase yet?" },
      { status: 500 }
    );
  }
  const notes = await getLeadNotes(id);
  return NextResponse.json({ notes });
}
