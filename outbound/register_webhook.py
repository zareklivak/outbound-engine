"""One-time setup script: registers the deployed dashboard's webhook receiver
with Instantly so it starts receiving reply/status/health events.

Usage:
    python -m outbound.register_webhook https://<your-vercel-app>.vercel.app

Requires INSTANTLY_API_KEY (already in .env) and INSTANTLY_WEBHOOK_SECRET
(new -- add it to .env AND to the Vercel project's env vars before running
this, so the receiver can verify the shared secret matches).

Registers a single "all_events" webhook rather than one per event type --
Instantly's API takes one event_type per webhook registration, and
subscribing to everything is simpler to manage than ~13 separate webhooks
for a workspace at this volume. The receiver decides what to act on.
"""

from __future__ import annotations

import sys

from .config import load_config
from .instantly_client import InstantlyClient


def run(target_url: str) -> None:
    cfg = load_config()
    if not cfg.instantly_webhook_secret:
        print(
            "INSTANTLY_WEBHOOK_SECRET is not set in .env -- refusing to register an "
            "unauthenticated webhook. Set it (any random string) in both .env and "
            "the Vercel project's env vars, then re-run."
        )
        sys.exit(1)

    instantly = InstantlyClient(cfg.instantly_api_key)
    hook_url = f"{target_url.rstrip('/')}/api/webhooks/instantly"

    webhook = instantly.create_webhook(
        target_url=hook_url,
        secret=cfg.instantly_webhook_secret,
        event_type="all_events",
        name="junipr-outbound-engine",
    )
    print(f"Registered webhook {webhook.get('id')} -> {hook_url}")

    test_result = instantly.test_webhook(webhook["id"])
    print(f"Sent test event: {test_result}")
    print("Check the dashboard's webhook_events table / /app/webhooks page for the test row.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python -m outbound.register_webhook <deployed-dashboard-url>")
        sys.exit(1)
    run(sys.argv[1])
