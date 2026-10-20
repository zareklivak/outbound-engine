"""One-off/manual sync: pulls email account + warmup health from Instantly and
records a snapshot row per account in Supabase's email_account_health table.

Run manually for now:
    python -m outbound.sync_account_health

No automatic scheduling yet -- that's a later, non-blocking decision (cron /
Windows Task Scheduler / GitHub Action, whichever fits once this is trusted).
"""

from __future__ import annotations

from . import supabase_client as db
from .config import load_config
from .instantly_client import InstantlyClient


def run() -> None:
    cfg = load_config()
    client = db.make_client(cfg)
    instantly = InstantlyClient(cfg.instantly_api_key)

    accounts_resp = instantly.list_accounts()
    accounts = accounts_resp.get("items", accounts_resp) if isinstance(accounts_resp, dict) else accounts_resp
    if not isinstance(accounts, list):
        print(f"Unexpected /accounts response shape: {type(accounts_resp)} — nothing synced.")
        return

    # /accounts/warmup-analytics and /accounts/daily-analytics both 404 with
    # no query params (verified 2026-08-16) and their required params aren't
    # documented anywhere findable. Skipping them for now -- the one signal
    # that actually matters (stat_warmup_score) is already on the plain
    # /accounts list, verified against a live response. daily_sent_count and
    # bounce_rate stay null until those endpoints' real shape is confirmed;
    # full raw payload is still recorded so nothing is lost in the meantime.

    rows = []
    for account in accounts:
        email = account.get("email")
        if not email:
            continue
        rows.append(
            {
                "email": email,
                "warmup_score": account.get("stat_warmup_score"),
                "daily_sent_count": None,
                "daily_limit": account.get("daily_limit"),
                "bounce_rate": None,
                "status": "active" if account.get("status") == 1 else str(account.get("status")),
                "raw": account,
            }
        )

    db.record_account_health(client, rows)
    print(f"Recorded health snapshot for {len(rows)} account(s).")


if __name__ == "__main__":
    run()
