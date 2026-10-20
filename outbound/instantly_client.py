"""Instantly API v2 client: create a lead list and push leads into it.

This intentionally does NOT create or configure campaigns — campaign
creation/sending is done by hand in the Instantly dashboard for full manual
control. This client only builds the lead list and adds leads to it.

Endpoint/payload shapes verified against https://developer.instantly.ai/
(POST /lead-lists, POST /leads with list_id) on 2026-08-15.
"""

from __future__ import annotations

from typing import Any

import requests

BASE_URL = "https://api.instantly.ai/api/v2"


class InstantlyClient:
    def __init__(self, api_key: str):
        self._session = requests.Session()
        self._session.headers.update(
            {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
        )

    def create_lead_list(self, name: str) -> dict[str, Any]:
        payload = {"name": name}
        resp = self._session.post(f"{BASE_URL}/lead-lists", json=payload, timeout=30)
        resp.raise_for_status()
        return resp.json()

    def add_lead(self, list_id: str, lead: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "list_id": list_id,
            "email": lead["email"],
            "first_name": lead.get("first_name") or "",
            "last_name": lead.get("last_name") or "",
            "company_name": lead.get("company") or "",
            "website": lead.get("website") or "",
            "phone": lead.get("phone") or "",
            "skip_if_in_list": True,
        }
        resp = self._session.post(f"{BASE_URL}/leads", json=payload, timeout=30)
        resp.raise_for_status()
        return resp.json()

    def push_leads(self, list_id: str, leads: list[dict[str, Any]]) -> list[str]:
        """Adds each lead to the list. Returns emails that failed to push
        (caller decides how to handle partial failures)."""
        failed: list[str] = []
        for lead in leads:
            try:
                self.add_lead(list_id, lead)
            except requests.HTTPError as e:
                print(f"  ! failed to push {lead['email']}: {e}")
                failed.append(lead["email"])
        return failed

    # -- Webhooks -------------------------------------------------------
    # Endpoint/payload shapes verified against
    # https://developer.instantly.ai/api-reference/webhook/create-webhook
    # on 2026-08-15. Instantly's `POST /webhooks` registers ONE event_type
    # per webhook (or "all_events" for everything) — it is not a list. There
    # is no built-in request-signing scheme, so verification relies on a
    # shared secret we attach ourselves via the `headers` field and check
    # for on receipt (see dashboard/app/api/webhooks/instantly/route.ts).

    def create_webhook(
        self,
        target_url: str,
        secret: str | None = None,
        event_type: str = "all_events",
        name: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "target_hook_url": target_url,
            "event_type": event_type,
        }
        if name:
            payload["name"] = name
        if secret:
            payload["headers"] = {"x-instantly-webhook-secret": secret}
        resp = self._session.post(f"{BASE_URL}/webhooks", json=payload, timeout=30)
        resp.raise_for_status()
        return resp.json()

    def list_webhooks(self) -> dict[str, Any]:
        resp = self._session.get(f"{BASE_URL}/webhooks", timeout=30)
        resp.raise_for_status()
        return resp.json()

    def list_webhook_event_types(self) -> dict[str, Any]:
        resp = self._session.get(f"{BASE_URL}/webhooks/event-types", timeout=30)
        resp.raise_for_status()
        return resp.json()

    def test_webhook(self, webhook_id: str) -> dict[str, Any]:
        resp = self._session.post(f"{BASE_URL}/webhooks/{webhook_id}/test", timeout=30)
        resp.raise_for_status()
        return resp.json()

    # -- Email account health --------------------------------------------
    # Read-only polling: Instantly doesn't push account-health events over
    # webhooks, so this is called periodically by outbound/sync_account_health.py.

    def list_accounts(self) -> dict[str, Any]:
        """The one endpoint outbound/sync_account_health.py actually uses --
        verified live 2026-08-16, includes stat_warmup_score, warmup_status,
        status, daily_limit per account."""
        resp = self._session.get(f"{BASE_URL}/accounts", timeout=30)
        resp.raise_for_status()
        return resp.json()

    # -- Campaign creation (added 2026-08-17) -----------------------------
    # Previously this client deliberately did NOT create/configure campaigns
    # -- that stayed 100% manual in the Instantly dashboard. the operator explicitly
    # asked for that boundary to shift: build/configure a campaign via API,
    # but leave it unlaunched so he's still the one who presses go. This is
    # safe by construction -- POST /campaigns creates in Draft status (0) by
    # default (confirmed via developer.instantly.ai docs 2026-08-17), and
    # nothing in this client calls the separate activate/resume endpoint.

    def create_campaign(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Creates a campaign in Draft status. Caller builds the full payload
        (name, campaign_schedule, sequences, email_list, daily_limit, etc.)
        -- see developer.instantly.ai's campaign schema. Never calls the
        activate endpoint; launching stays a manual action in the dashboard."""
        resp = self._session.post(f"{BASE_URL}/campaigns", json=payload, timeout=30)
        resp.raise_for_status()
        return resp.json()

    def delete_campaign(self, campaign_id: str) -> dict[str, Any]:
        # Bodyless call -- must NOT use self._session (its default
        # Content-Type: application/json header on an empty body 400s with
        # FST_ERR_CTP_EMPTY_JSON_BODY, verified live 2026-08-17/19, see
        # INSTANTLY_API_LEARNINGS.md). Use a header-only request instead.
        resp = requests.delete(
            f"{BASE_URL}/campaigns/{campaign_id}",
            headers={"Authorization": self._session.headers["Authorization"]},
            timeout=30,
        )
        resp.raise_for_status()
        return resp.json()

    def find_lead_by_email(self, email: str) -> dict[str, Any] | None:
        """Looks up a lead's Instantly-side record (including its `id`,
        needed for delete_lead()) by exact email match via the /leads/list
        search param. Client-side exact-match filter -- don't trust the
        search endpoint's own matching to be exact (same caution as the
        campaign_id filter leak documented in INSTANTLY_API_LEARNINGS.md)."""
        resp = self._session.post(f"{BASE_URL}/leads/list", json={"search": email}, timeout=30)
        resp.raise_for_status()
        items = resp.json().get("items", [])
        for item in items:
            if str(item.get("email", "")).lower() == email.lower():
                return item
        return None

    def delete_lead(self, lead_id: str) -> dict[str, Any]:
        """Permanently removes a lead from Instantly (out of whatever
        campaign/list it's in). Bodyless call -- same Content-Type gotcha as
        delete_campaign() above, verified live 2026-08-25 removing 11
        scraper-junk leads (vendor support addresses, not real prospects)
        from the live campaign."""
        resp = requests.delete(
            f"{BASE_URL}/leads/{lead_id}",
            headers={"Authorization": self._session.headers["Authorization"]},
            timeout=30,
        )
        resp.raise_for_status()
        return resp.json()

    def add_lead_to_campaign(self, campaign_id: str, lead: dict[str, Any]) -> dict[str, Any]:
        """POST /leads with a `campaign` field assigns a lead straight into a
        campaign, independent of any lead list (verified against
        developer.instantly.ai's create-lead schema 2026-08-17). Used for
        leads that already exist in our own DB and just need pushing into a
        freshly created campaign -- no intermediate list required."""
        payload = {
            "campaign": campaign_id,
            "email": lead["email"],
            "first_name": lead.get("first_name") or "",
            "last_name": lead.get("last_name") or "",
            "company_name": lead.get("company") or "",
            "website": lead.get("website") or "",
            "phone": lead.get("phone") or "",
            "skip_if_in_campaign": True,
        }
        resp = self._session.post(f"{BASE_URL}/leads", json=payload, timeout=30)
        resp.raise_for_status()
        return resp.json()

    def warmup_analytics(self) -> dict[str, Any]:
        """404s with no query params (verified 2026-08-16); required params
        aren't documented anywhere findable. Not currently called -- kept in
        case a future need justifies digging up the right params."""
        resp = self._session.get(f"{BASE_URL}/accounts/warmup-analytics", timeout=30)
        resp.raise_for_status()
        return resp.json()

    def daily_analytics(self) -> dict[str, Any]:
        """Same caveat as warmup_analytics() -- 404s with no query params,
        not currently called."""
        resp = self._session.get(f"{BASE_URL}/accounts/daily-analytics", timeout=30)
        resp.raise_for_status()
        return resp.json()
