"""Orchestrates a single import run: parse -> dedup -> insert -> push."""

from __future__ import annotations

import hashlib
import re
from datetime import date
from pathlib import Path

from . import supabase_client as db
from .config import Config
from .csv_reader import ParsedRow, parse_csv
from .instantly_client import InstantlyClient


def _slugify_region(region: str | None) -> str:
    if not region:
        return "unknown"
    s = region.strip().lower().replace(" ", "-")
    s = re.sub(r"[^a-z0-9-]", "", s)
    return s or "unknown"


def _determine_region(rows: list[ParsedRow]) -> str:
    regions = {_slugify_region(r.region) for r in rows if r.region}
    if len(regions) == 1:
        return next(iter(regions))
    if len(regions) == 0:
        return "unknown"
    return "mixed"


def run(csv_path: str, dry_run: bool, cfg: Config, region_override: str | None = None) -> None:
    path = Path(csv_path)
    if not path.exists():
        print(f"File not found: {csv_path}")
        raise SystemExit(1)

    raw_bytes = path.read_bytes()
    file_hash = hashlib.sha256(raw_bytes).hexdigest()

    client = db.make_client(cfg)

    existing_batch = db.find_batch_by_hash(client, file_hash)

    if existing_batch and existing_batch["instantly_pushed"]:
        pushed_date = existing_batch["created_at"]
        print(
            f"Already imported as batch {existing_batch['batch_number']} "
            f"({existing_batch['list_name']}) on {pushed_date}, "
            "and already pushed to Instantly. Nothing to do."
        )
        return

    if existing_batch:
        # Previous run inserted the leads (likely a --dry-run) but never pushed.
        # Reuse the batch + leads, skip straight to the push step.
        print(
            f"Found existing unpushed batch {existing_batch['batch_number']} "
            f"({existing_batch['list_name']}) for this exact file — "
            "reusing it instead of re-inserting."
        )
        batch = existing_batch
        leads = db.leads_for_batch(client, batch["id"])
    else:
        batch, leads = _import_new_batch(path, raw_bytes, file_hash, dry_run, client, region_override)
        if batch is None:
            return  # nothing to import (e.g. every row had no email)

    _push_to_instantly(client, cfg, batch, leads, dry_run)


def _import_new_batch(
    path: Path, raw_bytes: bytes, file_hash: str, dry_run: bool, client, region_override: str | None = None
):
    parsed = parse_csv(raw_bytes)

    for w in parsed.warnings:
        print(f"warning: {w}")

    if parsed.skipped_no_email:
        print(f"skipped {parsed.skipped_no_email} row(s) with no email — not inserted")

    # in-file dedup by email (keep first occurrence)
    seen_emails: set[str] = set()
    deduped_in_file: list[ParsedRow] = []
    in_file_dupes = 0
    for row in parsed.rows:
        if row.email in seen_emails:
            in_file_dupes += 1
            continue
        seen_emails.add(row.email)
        deduped_in_file.append(row)

    if in_file_dupes:
        print(f"skipped {in_file_dupes} duplicate row(s) within the file (same email)")

    candidate_emails = [r.email for r in deduped_in_file]
    already_in_db = db.existing_emails(client, candidate_emails)

    candidate_domains = [r.domain for r in deduped_in_file]
    domains_in_db = db.existing_domains(client, candidate_domains)

    clean_rows: list[ParsedRow] = []
    db_dupes = 0
    soft_dupes = 0
    for row in deduped_in_file:
        if row.email in already_in_db:
            db_dupes += 1
            print(f"skipped {row.email} — email already exists in leads")
            continue
        is_soft_dup = row.domain in domains_in_db
        if is_soft_dup:
            soft_dupes += 1
            print(f"soft duplicate: {row.email} — domain '{row.domain}' already has a lead")
        clean_rows.append(row)

    if db_dupes:
        print(f"skipped {db_dupes} row(s) already in the database (exact email match)")

    if not clean_rows:
        print("No new leads to import after dedup. Nothing to do.")
        return None, []

    # Scraper output doesn't always carry a region column (e.g. a single
    # statewide scrape has no natural sub-region to infer) -- an explicit
    # --region flag takes priority over whatever's in the CSV in that case.
    region = _slugify_region(region_override) if region_override else _determine_region(clean_rows)
    batch_number = db.count_batches_for_region(client, region) + 1
    list_name = f"{region}-{date.today().isoformat()}-batch{batch_number}"  # noqa: DTZ011 -- just a naming date, server-local is fine

    batch_row = {
        "source_file": str(path.name),
        "file_hash": file_hash,
        "region": region,
        "batch_number": batch_number,
        "list_name": list_name,
        "dry_run": dry_run,
        "row_count": len(clean_rows),
        "skipped_no_email": parsed.skipped_no_email,
        "skipped_exact_duplicate": in_file_dupes + db_dupes,
        "soft_duplicate_count": soft_dupes,
    }
    batch = db.insert_batch(client, batch_row)

    lead_rows = [
        {
            "email": r.email,
            "domain": r.domain,
            "first_name": r.first_name,
            "last_name": r.last_name,
            "company": r.company,
            "region": r.region,
            "city": r.city,
            "phone": r.phone,
            "website": r.website,
            "raw": r.raw,
            "batch_id": batch["id"],
            "is_soft_duplicate": r.domain in domains_in_db,
        }
        for r in clean_rows
    ]
    leads = db.insert_leads(client, lead_rows)

    print(
        f"\nBatch {batch_number} ({region}): read {parsed.total_rows_read} row(s), "
        f"inserted {len(leads)}, skipped {parsed.skipped_no_email} (no email), "
        f"skipped {in_file_dupes + db_dupes} (duplicate email), "
        f"{soft_dupes} soft duplicate(s)."
    )

    return batch, leads


def _push_to_instantly(client, cfg: Config, batch: dict, leads: list[dict], dry_run: bool):
    """Creates (or reuses) an Instantly lead list and adds new leads to it.

    Deliberately does NOT create or configure a campaign — campaign creation,
    writing, sending, and scheduling are all done by hand in the Instantly
    dashboard. This pipeline's job ends at "clean list exists in Instantly."
    """
    unpushed = [l for l in leads if not l.get("pushed_to_instantly")]

    if not unpushed:
        print("No new leads to push to Instantly. Nothing to do.")
        return

    list_name = batch["list_name"]

    if dry_run:
        print(f"\n[dry-run] would create Instantly lead list '{list_name}'")
        print(f"[dry-run] would push {len(unpushed)} lead(s):")
        for l in unpushed:
            print(f"  - {l['email']} ({l.get('company') or 'n/a'})")
        print("[dry-run] no Instantly API calls made.")
        return

    instantly = InstantlyClient(cfg.instantly_api_key)

    list_id = batch.get("instantly_list_id")
    if not list_id:
        print(f"Creating Instantly lead list '{list_name}'...")
        lead_list = instantly.create_lead_list(list_name)
        list_id = lead_list["id"]
        # Record the list id immediately, before any leads are pushed, so a
        # partial-failure retry reuses this list instead of creating another.
        db.set_batch_list_id(client, batch["id"], list_id)

    print(f"Pushing {len(unpushed)} lead(s) to list {list_id}...")
    failed_emails = instantly.push_leads(list_id, unpushed)

    pushed = [l for l in unpushed if l["email"] not in failed_emails]
    db.mark_leads_pushed(client, [l["id"] for l in pushed], list_id)

    if failed_emails:
        print(
            f"{len(failed_emails)} lead(s) failed to push — batch not marked fully "
            "pushed; re-run the same command to retry just those."
        )
    else:
        db.mark_batch_pushed(client, batch["id"], list_id)
        print(f"Done. {len(pushed)} lead(s) pushed to list '{list_name}'.")
