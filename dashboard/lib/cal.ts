// Minimal server-side Cal.com API v2 client for the hello@junipr.info
// Cal.com account (separate from any personal Cal.com account -- its own
// API key, own username/event type). Auth: `Authorization: Bearer
// ${CAL_API_KEY}`. Cal.com versions each endpoint independently via a
// `cal-api-version` header -- NOT a single global API version, so each
// function below sends the exact version its own endpoint documents.
// Verified against Cal.com's own docs (api-reference/v2/{slots,bookings})
// before writing this, same standard as instantly.ts -- update this comment
// if a live call ever disagrees with what's here.

const BASE_URL = "https://api.cal.com/v2";

function authHeaders(apiVersion: string): Record<string, string> {
  const apiKey = process.env.CAL_API_KEY;
  if (!apiKey) throw new Error("CAL_API_KEY not set");
  return {
    Authorization: `Bearer ${apiKey}`,
    "cal-api-version": apiVersion,
    "Content-Type": "application/json",
  };
}

// GET /v2/slots -- open booking slots for the configured event type over a
// date range. `start`/`end` are ISO 8601 dates (YYYY-MM-DD is fine).
export async function getAvailableSlots(
  start: string,
  end: string,
  timeZone = "America/Los_Angeles"
): Promise<unknown> {
  const username = process.env.CAL_USERNAME;
  const eventTypeSlug = process.env.CAL_EVENT_TYPE_SLUG;
  if (!username || !eventTypeSlug) throw new Error("CAL_USERNAME / CAL_EVENT_TYPE_SLUG not set");

  const params = new URLSearchParams({ start, end, timeZone, username, eventTypeSlug });
  const resp = await fetch(`${BASE_URL}/slots?${params}`, {
    headers: authHeaders("2024-09-04"),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Cal.com get slots failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

// GET /v2/bookings -- list bookings, optionally filtered.
export async function getBookings(
  filters: { status?: "upcoming" | "past" | "cancelled" | "recurring" | "unconfirmed"; attendeeEmail?: string } = {}
): Promise<unknown> {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.attendeeEmail) params.set("attendeeEmail", filters.attendeeEmail);

  const resp = await fetch(`${BASE_URL}/bookings?${params}`, {
    headers: authHeaders("2026-05-01"),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Cal.com list bookings failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

// POST /v2/bookings -- create a booking against the configured event type.
// `start` must be ISO 8601 UTC (e.g. "2026-08-20T17:00:00Z").
export async function createBooking(input: {
  start: string;
  attendeeName: string;
  attendeeEmail: string;
  attendeeTimeZone: string;
}): Promise<{ uid: string; raw: unknown }> {
  const username = process.env.CAL_USERNAME;
  const eventTypeSlug = process.env.CAL_EVENT_TYPE_SLUG;
  if (!username || !eventTypeSlug) throw new Error("CAL_USERNAME / CAL_EVENT_TYPE_SLUG not set");

  const resp = await fetch(`${BASE_URL}/bookings`, {
    method: "POST",
    headers: authHeaders("2026-02-25"),
    body: JSON.stringify({
      start: input.start,
      username,
      eventTypeSlug,
      attendee: {
        name: input.attendeeName,
        email: input.attendeeEmail,
        timeZone: input.attendeeTimeZone,
      },
    }),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Cal.com create booking failed (${resp.status}): ${JSON.stringify(raw)}`);
  const uid = (raw as any)?.data?.uid ?? (raw as any)?.uid;
  if (!uid) throw new Error(`Cal.com create booking returned no uid: ${JSON.stringify(raw)}`);
  return { uid, raw };
}

// POST /v2/bookings/{uid}/reschedule
export async function rescheduleBooking(bookingUid: string, newStart: string): Promise<unknown> {
  const resp = await fetch(`${BASE_URL}/bookings/${bookingUid}/reschedule`, {
    method: "POST",
    headers: authHeaders("2026-02-25"),
    body: JSON.stringify({ start: newStart }),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Cal.com reschedule failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}

// POST /v2/bookings/{uid}/cancel
export async function cancelBooking(bookingUid: string, reason?: string): Promise<unknown> {
  const resp = await fetch(`${BASE_URL}/bookings/${bookingUid}/cancel`, {
    method: "POST",
    headers: authHeaders("2026-02-25"),
    body: JSON.stringify(reason ? { cancellationReason: reason } : {}),
  });
  const raw = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(`Cal.com cancel failed (${resp.status}): ${JSON.stringify(raw)}`);
  return raw;
}
