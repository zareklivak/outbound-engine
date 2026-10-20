"""Tolerant CSV reading: matches columns by header name (any order, extra or
missing columns are fine), normalizes domains, and separates rows that have no
email (which get skipped entirely, never inserted)."""

from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field
from typing import Any

# canonical field -> accepted header aliases (matched case-insensitively, trimmed)
COLUMN_ALIASES: dict[str, list[str]] = {
    "email": ["email", "email address", "e-mail", "contact_email", "contact email"],
    "first_name": ["first_name", "first name", "firstname", "first"],
    "last_name": ["last_name", "last name", "lastname", "last"],
    "company": ["company", "shop", "name", "business", "business_name", "business name"],
    "domain": ["domain", "website domain"],
    "website": ["website", "url", "site"],
    "region": ["region"],
    "city": ["city"],
    "phone": ["phone", "phone_number", "phone number"],
}

# fields we expect to commonly exist; anything else is fine to be absent silently
EXPECTED_COLUMNS = ["email", "company", "domain", "region"]


def _normalize_header(h: str) -> str:
    return h.strip().lower()


def _build_header_map(fieldnames: list[str]) -> dict[str, str]:
    """Returns {canonical_field: actual_csv_header} for whatever matched."""
    normalized = {_normalize_header(h): h for h in fieldnames if h}
    mapping: dict[str, str] = {}
    for canonical, aliases in COLUMN_ALIASES.items():
        for alias in aliases:
            if alias in normalized:
                mapping[canonical] = normalized[alias]
                break
    return mapping


def normalize_domain(raw: str) -> str:
    """Lowercase, strip protocol, strip leading www., strip path/query/port."""
    if not raw:
        return ""
    d = raw.strip().lower()
    d = re.sub(r"^[a-z]+://", "", d)  # strip http(s):// or any scheme
    d = d.split("/")[0]  # strip path
    d = d.split("?")[0]
    d = d.split(":")[0]  # strip port
    d = d.removeprefix("www.")
    return d


@dataclass
class ParsedRow:
    email: str
    domain: str
    first_name: str | None = None
    last_name: str | None = None
    company: str | None = None
    region: str | None = None
    city: str | None = None
    phone: str | None = None
    website: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class ParseResult:
    rows: list[ParsedRow]
    warnings: list[str]
    skipped_no_email: int
    total_rows_read: int


def parse_csv(raw_bytes: bytes) -> ParseResult:
    text = raw_bytes.decode("utf-8-sig")  # tolerate BOM from Excel exports
    reader = csv.DictReader(io.StringIO(text))
    fieldnames = reader.fieldnames or []

    warnings: list[str] = []
    header_map = _build_header_map(fieldnames)

    for expected in EXPECTED_COLUMNS:
        if expected not in header_map:
            warnings.append(
                f"expected column '{expected}' not found in CSV — continuing without it"
            )

    rows: list[ParsedRow] = []
    skipped_no_email = 0
    total_rows_read = 0

    for raw_row in reader:
        total_rows_read += 1

        # Ruff (B023) flags closures over a loop variable as a bug pattern,
        # but this one is redefined and fully consumed within the same
        # iteration (never stored/deferred past it), so it always sees the
        # current raw_row. Safe -- suppressed below rather than restructured.
        def get(field_name: str) -> str:
            header = header_map.get(field_name)
            if not header:
                return ""
            return (raw_row.get(header) or "").strip()  # noqa: B023

        email = get("email").lower()
        if not email:
            skipped_no_email += 1
            continue

        domain_source = get("domain") or get("website") or email.split("@")[-1]
        domain = normalize_domain(domain_source)

        rows.append(
            ParsedRow(
                email=email,
                domain=domain,
                first_name=get("first_name") or None,
                last_name=get("last_name") or None,
                company=get("company") or None,
                region=get("region") or None,
                city=get("city") or None,
                phone=get("phone") or None,
                website=get("website") or None,
                raw=dict(raw_row),
            )
        )

    return ParseResult(
        rows=rows,
        warnings=warnings,
        skipped_no_email=skipped_no_email,
        total_rows_read=total_rows_read,
    )
