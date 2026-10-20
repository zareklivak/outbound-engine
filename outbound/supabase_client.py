"""Thin wrapper around the Supabase client for the queries/writes this pipeline
needs: batch lookup by file hash, lead dedup checks, and inserts."""

from __future__ import annotations

from typing import Any

from supabase import Client, create_client

from .config import Config


def make_client(cfg: Config) -> Client:
    return create_client(cfg.supabase_url, cfg.supabase_secret_key)


def find_batch_by_hash(client: Client, file_hash: str) -> dict[str, Any] | None:
    res = client.table("batches").select("*").eq("file_hash", file_hash).limit(1).execute()
    return res.data[0] if res.data else None


def count_batches_for_region(client: Client, region: str) -> int:
    res = client.table("batches").select("id", count="exact").eq("region", region).execute()
    return res.count or 0


def existing_emails(client: Client, emails: list[str]) -> set[str]:
    """Batched IN-query (Postgrest URL length safe) for exact-email dedup."""
    if not emails:
        return set()
    found: set[str] = set()
    chunk_size = 200
    for i in range(0, len(emails), chunk_size):
        chunk = emails[i : i + chunk_size]
        res = client.table("leads").select("email").in_("email", chunk).execute()
        found.update(row["email"] for row in res.data)
    return found


def existing_domains(client: Client, domains: list[str]) -> set[str]:
    """Domains already present in leads (any email) — for soft-duplicate detection."""
    if not domains:
        return set()
    found: set[str] = set()
    chunk_size = 200
    unique_domains = list(dict.fromkeys(d for d in domains if d))
    for i in range(0, len(unique_domains), chunk_size):
        chunk = unique_domains[i : i + chunk_size]
        res = client.table("leads").select("domain").in_("domain", chunk).execute()
        found.update(row["domain"] for row in res.data)
    return found


def insert_batch(client: Client, batch: dict[str, Any]) -> dict[str, Any]:
    res = client.table("batches").insert(batch).execute()
    return res.data[0]


def insert_leads(client: Client, leads: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not leads:
        return []
    res = client.table("leads").insert(leads).execute()
    return res.data


def leads_for_batch(client: Client, batch_id: str) -> list[dict[str, Any]]:
    res = client.table("leads").select("*").eq("batch_id", batch_id).execute()
    return res.data


def set_batch_list_id(client: Client, batch_id: str, instantly_list_id: str) -> None:
    """Records the Instantly list id as soon as the list is created, independent
    of whether the push of leads into it fully succeeds. Without this, a batch
    that creates a list but then fails to push every lead has no record of that
    list id, so a retry can't find it and creates a duplicate list instead."""
    client.table("batches").update(
        {"instantly_list_id": instantly_list_id}
    ).eq("id", batch_id).execute()


def mark_batch_pushed(client: Client, batch_id: str, instantly_list_id: str) -> None:
    client.table("batches").update(
        {"instantly_pushed": True, "instantly_list_id": instantly_list_id}
    ).eq("id", batch_id).execute()


def mark_leads_pushed(client: Client, lead_ids: list[str], instantly_list_id: str) -> None:
    if not lead_ids:
        return
    chunk_size = 200
    for i in range(0, len(lead_ids), chunk_size):
        chunk = lead_ids[i : i + chunk_size]
        client.table("leads").update(
            {"pushed_to_instantly": True, "instantly_list_id": instantly_list_id}
        ).in_("id", chunk).execute()


def record_account_health(client: Client, rows: list[dict[str, Any]]) -> None:
    """Inserts one snapshot row per email account into email_account_health.
    This is an append-only history table (each sync call adds new rows rather
    than replacing old ones) — querying the latest snapshot per account is
    the caller's job (e.g. `distinct on (email) ... order by synced_at desc`)."""
    if not rows:
        return
    client.table("email_account_health").insert(rows).execute()
