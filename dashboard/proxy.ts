import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, sessionToken } from "@/lib/auth";

export async function proxy(req: NextRequest) {
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;

  let expected: string;
  try {
    expected = await sessionToken();
  } catch {
    // DASHBOARD_PASSWORD not set -- fail closed rather than open.
    return new NextResponse("DASHBOARD_PASSWORD is not configured", { status: 500 });
  }

  if (cookie === expected) {
    return NextResponse.next();
  }

  const loginUrl = new URL("/login", req.url);
  loginUrl.searchParams.set("next", req.nextUrl.pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Everything except: the login page/API, the webhook/Slack receivers
  // (each has its own signature/shared-secret check, need to stay
  // reachable by Instantly/Slack unattended), the cron sync route (its own
  // CRON_SECRET check, needs to stay reachable by Vercel Cron unattended --
  // same class of bug as the Slack routes hitting this gate on 2026-08-16,
  // fixed proactively here instead of discovered live), and Next's static
  // assets.
  matcher: [
    "/((?!login|api/login|api/webhooks|api/slack|api/cron|_next/static|_next/image|favicon.ico).*)",
  ],
};
