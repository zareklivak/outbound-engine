"""Loads and validates environment configuration for the outbound engine."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass

from dotenv import load_dotenv

REQUIRED_VARS = ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "INSTANTLY_API_KEY"]


@dataclass
class Config:
    supabase_url: str
    supabase_secret_key: str
    instantly_api_key: str
    instantly_webhook_secret: str | None = None


def load_config() -> Config:
    """Load .env and validate required vars are present. Exits with a clear
    message on failure rather than raising a raw KeyError deep in the pipeline."""
    load_dotenv()

    missing = [name for name in REQUIRED_VARS if not os.environ.get(name)]
    if missing:
        print(
            "Missing required environment variable(s): "
            + ", ".join(missing)
            + "\nCopy .env.example to .env and fill in real values.",
            file=sys.stderr,
        )
        sys.exit(1)

    return Config(
        supabase_url=os.environ["SUPABASE_URL"],
        supabase_secret_key=os.environ["SUPABASE_SECRET_KEY"],
        instantly_api_key=os.environ["INSTANTLY_API_KEY"],
        instantly_webhook_secret=os.environ.get("INSTANTLY_WEBHOOK_SECRET") or None,
    )
