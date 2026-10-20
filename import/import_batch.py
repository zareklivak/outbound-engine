#!/usr/bin/env python
"""CLI entrypoint for the lead import pipeline.

Usage:
    python import/import_batch.py inbox/<file>.csv [--dry-run]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

# allow running as `python import/import_batch.py ...` from the repo root
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from outbound.config import load_config
from outbound.pipeline import run


def main() -> None:
    parser = argparse.ArgumentParser(description="Import a CSV of leads into Supabase and push to Instantly.")
    parser.add_argument("csv_path", help="Path to the CSV file, e.g. inbox/leads.csv")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Do everything except the real Instantly API write; print what would happen instead.",
    )
    parser.add_argument(
        "--region",
        default=None,
        help=(
            "Override the region used in the list name ({region}-{date}-batch{n}). "
            "Use this when the CSV has no 'region' column (e.g. a single statewide "
            "scrape) -- without it, those rows fall back to 'unknown'."
        ),
    )
    args = parser.parse_args()

    cfg = load_config()
    run(args.csv_path, dry_run=args.dry_run, cfg=cfg, region_override=args.region)


if __name__ == "__main__":
    main()
