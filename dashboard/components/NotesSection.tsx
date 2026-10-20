"use client";

import { useState } from "react";

type LeadNote = { id: string; note: string; created_at: string };

function fmt(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function NotesSection({
  leadId,
  initialNotes,
}: {
  leadId: string;
  initialNotes: LeadNote[];
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/leads/${leadId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotes(data.notes);
        setDraft("");
      } else {
        setError(data.error ?? "Couldn't save note -- try again.");
      }
    } catch {
      setError("Couldn't save note -- check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="notes-section">
      <form onSubmit={submit} className="notes-form">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add a note -- call back Tuesday, mentioned budget concerns, etc."
          rows={2}
        />
        <button type="submit" disabled={saving || !draft.trim()}>
          {saving ? "Saving..." : "Add note"}
        </button>
      </form>
      {error && (
        <div className="note-error" style={{ color: "var(--red)", fontSize: "0.82rem", marginBottom: "0.75rem" }}>
          {error}
        </div>
      )}
      {notes.length === 0 ? (
        <div className="empty-state">No notes yet.</div>
      ) : (
        <div className="notes-list">
          {notes.map((n) => (
            <div className="note-item" key={n.id}>
              <div className="note-text">{n.note}</div>
              <div className="note-time">{fmt(n.created_at)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
