// Slack Incoming Webhook formatting for Instantly events. Kept separate
// from route.ts so the message shape can be iterated on without touching
// the receiver's actual processing logic.

// Colors match the dashboard's own status-pill palette (see globals.css)
// so an event reads the same way in Slack as it does on the Pipeline board:
// green = positive, red = negative, blue = neutral/needs-a-look.
const EVENT_META: Record<string, { emoji: string; label: string; color: string }> = {
  reply_received: { emoji: "💬", label: "New reply", color: "#5b9dff" },
  auto_reply_received: { emoji: "🤖", label: "Auto-reply received", color: "#8a919c" },
  lead_interested: { emoji: "🌟", label: "Lead interested", color: "#3ecf8e" },
  lead_meeting_booked: { emoji: "📅", label: "Meeting booked", color: "#3ecf8e" },
  lead_meeting_completed: { emoji: "✅", label: "Meeting completed", color: "#3ecf8e" },
  email_bounced: { emoji: "⚠️", label: "Email bounced", color: "#e5605a" },
  account_error: { emoji: "🚨", label: "Account error", color: "#e5605a" },
};
const DEFAULT_META = { emoji: "🔔", color: "#8a919c" };

export type SlackAlertInput = {
  eventType: string;
  leadEmail: string | null;
  company: string | null;
  campaignName: string | null;
  replySnippet: string | null;
  leadDetailUrl: string | null;
};

export function buildSlackAlert(input: SlackAlertInput): {
  text: string;
  attachments: unknown[];
} {
  const known = EVENT_META[input.eventType];
  const meta = known ?? { ...DEFAULT_META, label: input.eventType };

  const fallbackText = [
    `${meta.emoji} ${meta.label}`,
    input.leadEmail ? `— ${input.leadEmail}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const blocks: unknown[] = [
    {
      type: "header",
      text: { type: "plain_text", text: `${meta.emoji} ${meta.label}`, emoji: true },
    },
  ];

  const fields = [
    input.leadEmail ? { type: "mrkdwn", text: `*Lead*\n${input.leadEmail}` } : null,
    input.company ? { type: "mrkdwn", text: `*Company*\n${input.company}` } : null,
    input.campaignName ? { type: "mrkdwn", text: `*Campaign*\n${input.campaignName}` } : null,
  ].filter(Boolean);

  if (fields.length > 0) {
    blocks.push({ type: "section", fields });
  }

  if (input.replySnippet) {
    // Slack mrkdwn blockquote: prefix each line with "> ".
    const quoted = input.replySnippet
      .trim()
      .split("\n")
      .slice(0, 6) // keep alert-sized, full text is always in the dashboard
      .map((line) => `> ${line}`)
      .join("\n");
    blocks.push({ type: "section", text: { type: "mrkdwn", text: quoted } });
  }

  if (input.leadDetailUrl) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `<${input.leadDetailUrl}|View lead in dashboard →>` }],
    });
  }

  // The colored side-bar is only available via the legacy `attachments`
  // wrapper -- top-level `blocks` alone can't carry a color. Blocks still
  // work fine nested inside an attachment.
  return { text: fallbackText, attachments: [{ color: meta.color, blocks }] };
}

export async function postToSlack(
  webhookUrl: string,
  alert: { text: string; attachments: unknown[] }
) {
  const resp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(alert),
  });
  if (!resp.ok) {
    throw new Error(`Slack webhook returned ${resp.status}: ${await resp.text()}`);
  }
}

// -- Bot API posting (needed for threaded replies) --------------------------
// An Incoming Webhook can't tell us the posted message's channel+ts, so it
// can't support threading. chat.postMessage (bot token, scope chat:write)
// can, and returns exactly that -- which is what lets a Slack reply get
// resolved back to the lead/email it's about. See dashboard/lib/supabase.ts
// callers that record the result into `slack_threads`.

export async function postMessageViaBot(
  botToken: string,
  channel: string,
  alert: { text: string; attachments?: unknown[]; blocks?: unknown[] },
  threadTs?: string
): Promise<{ channel: string; ts: string }> {
  const resp = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ channel, thread_ts: threadTs, ...alert }),
  });
  const data = await resp.json();
  if (!data.ok) {
    throw new Error(`Slack chat.postMessage failed: ${data.error}`);
  }
  return { channel: data.channel, ts: data.ts };
}

// Approval-gated proposal message: drafted action + Approve/Reject buttons.
// `actionId` is the agent_actions row id, echoed back in the button payload
// so the interaction handler knows what to execute. Reply to this thread
// again with feedback ("shorter", "don't mention the price") to revise --
// no separate button, a plain reply supersedes this draft with a new one.
export function buildApprovalPrompt(
  actionId: string,
  summary: string,
  replyBody: string,
  isRevision = false
) {
  const preview = replyBody.replace(/<[^>]+>/g, " ").trim().slice(0, 500);
  const label = isRevision ? "*Revised:*" : "*Proposed:*";
  return {
    text: `${isRevision ? "Revised" : "Proposed"} action: ${summary}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `${label} ${summary}` } },
      { type: "section", text: { type: "mrkdwn", text: `>${preview}` } },
      {
        type: "context",
        elements: [
          { type: "mrkdwn", text: "Reply in this thread with feedback to revise instead of rejecting." },
        ],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "Approve & send" },
            style: "primary",
            action_id: "approve_action",
            value: actionId,
          },
          {
            type: "button",
            text: { type: "plain_text", text: "Reject" },
            style: "danger",
            action_id: "reject_action",
            value: actionId,
          },
        ],
      },
    ],
  };
}

// Replaces the approval prompt after a click -- unambiguous confirmation
// that the email actually went out (or clearly didn't), not just a bare
// "done" that leaves it unclear whether anything really happened.
export function buildSentConfirmation(
  leadEmail: string | null,
  leadDetailUrl: string | null,
  approverId: string | undefined
) {
  const blocks: unknown[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `✅ *Sent*${leadEmail ? ` to ${leadEmail}` : ""}${approverId ? ` -- approved by <@${approverId}>` : ""}.`,
      },
    },
  ];
  if (leadDetailUrl) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `<${leadDetailUrl}|View lead in the CRM →>` }],
    });
  }
  return { text: "✅ Sent", attachments: [{ color: "#3ecf8e", blocks }] };
}

// Generic success confirmation for non-email action types (note added,
// status updated, batch pushed) -- buildSentConfirmation hardcodes
// "Sent to {email}" phrasing that's wrong for these.
export function buildGenericConfirmation(message: string, leadDetailUrl: string | null) {
  const blocks: unknown[] = [
    { type: "section", text: { type: "mrkdwn", text: `✅ *${message}*` } },
  ];
  if (leadDetailUrl) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `<${leadDetailUrl}|View lead in the CRM →>` }],
    });
  }
  return { text: `✅ ${message}`, attachments: [{ color: "#3ecf8e", blocks }] };
}

export function buildFailureConfirmation(errorMessage: string, leadDetailUrl: string | null) {
  const blocks: unknown[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `❌ *Failed to send* -- this shouldn't normally happen. Error:\n\`\`\`${errorMessage}\`\`\``,
      },
    },
  ];
  if (leadDetailUrl) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `<${leadDetailUrl}|View lead in the CRM →>` }],
    });
  }
  return { text: "❌ Failed to send", attachments: [{ color: "#e5605a", blocks }] };
}

// -- Request signature verification ------------------------------------------
// Slack signs every Events API / Interactivity delivery with an HMAC-SHA256
// over "v0:{timestamp}:{raw body}", keyed by the app's Signing Secret. Must
// verify against the RAW body bytes (before any JSON parsing) or the HMAC
// won't match -- same lesson as the Instantly webhook secret, different
// mechanism (this one's real HMAC, not just a shared-secret header).
export async function verifySlackSignature(
  signingSecret: string,
  timestamp: string,
  rawBody: string,
  signature: string
): Promise<boolean> {
  // Reject requests older than 5 minutes (replay protection), per Slack's docs.
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 60 * 5) return false;

  const base = `v0:${timestamp}:${rawBody}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(base));
  const computed =
    "v0=" +
    Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

  // Constant-time-ish compare (lengths already known/fixed for a real HMAC).
  if (computed.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}
