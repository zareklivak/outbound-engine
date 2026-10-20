export const SESSION_COOKIE = "dashboard_session";

// Lightweight shared-password gate for a single-user internal tool -- not
// full auth. The cookie value is a deterministic hash of the password plus
// a fixed salt string, so the plaintext password is never stored in the
// cookie and there's nothing to look up server-side (no session table).
//
// Uses the Web Crypto API (globalThis.crypto.subtle), not Node's `crypto`
// module -- middleware.ts runs on the Edge runtime, which supports the
// former but not the latter.
export async function sessionToken(): Promise<string> {
  const password = process.env.DASHBOARD_PASSWORD;
  if (!password) {
    throw new Error("DASHBOARD_PASSWORD env var is not set");
  }
  const data = new TextEncoder().encode(`${password}:junipr-dashboard-session`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
