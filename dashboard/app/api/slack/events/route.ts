import { NextRequest, NextResponse } from "next/server";
import { verifySlackSignature, postMessageViaBot, buildApprovalPrompt } from "@/lib/slack";
import {
  findSlackThread,
  getShortcuts,
  createAgentAction,
  hasRecentDuplicateAction,
  getLatestActionForThread,
  updateAgentActionStatus,
  getQaThread,
  saveQaThread,
} from "@/lib/agent-db";
import { draftReplyAction } from "@/lib/anthropic";
import { runQaAgent } from "@/lib/qa-agent";

// Slack Events API receiver. Handles two things:
// 1. The one-time `url_verification` handshake Slack requires before you
//    can save this URL in the app's Event Subscriptions settings.
// 2. `app_mention` events (@Junipo anywhere in the channel) -- the ONLY
//    thing Junipo ever reacts to, as of 2026-08-27. Routes to one of two
//    flows depending on whether the mention landed inside a tracked
//    Instantly-alert thread (revise/draft a reply) or anywhere else
//    (general Q&A/action agent), and always replies inside a thread, never
//    bare in the channel.
//
// Mention-required, no exceptions (changed 2026-08-27): earlier versions
// also responded to a plain, unmentioned follow-up inside a thread Junipo
// was already tracking (both for general Q&A continuation and for
// reply-draft revision -- "make it shorter" without re-tagging). the operator
// asked for this to be removed: with other people potentially typing in
// the channel/threads, an unmentioned reply being treated as an
// instruction to Junipo risked confusing false triggers. Every Junipo
// response now requires an explicit @Junipo tag on every message, full
// stop -- this is a deliberate reversal of two earlier UX conveniences
// (see the internal build log 2026-08-16 entries for what those looked like), not an
// oversight.

async function handleReplyRevision(
  event: any,
  threadTs: string,
  instruction: string,
  thread: any
) {
  const lead = thread.leads;

  // Belt-and-suspenders against Slack's retry behavior: if the header
  // check below didn't catch it (e.g. the original request's response
  // never made it back to Slack even though our processing did finish),
  // don't draft a second time for what's almost certainly the same
  // message.
  if (await hasRecentDuplicateAction(event.channel, threadTs, instruction)) {
    return;
  }

  try {
    // A follow-up in this thread revises the most recent draft (whatever
    // its status -- reject doesn't mean "start over from nothing") rather
    // than drafting independently from scratch each time.
    const previous = await getLatestActionForThread(event.channel, threadTs);
    const previousDraft = (previous?.proposed as { reply_body?: string } | null)?.reply_body ?? null;

    const shortcuts = await getShortcuts();
    const drafted = await draftReplyAction({
      instruction,
      leadEmail: lead?.email ?? "unknown",
      leadCompany: lead?.company ?? null,
      lastReplyText: lead?.last_reply_text ?? null,
      campaignName: null,
      shortcuts,
      previousDraft,
    });

    // Only one draft should be live for approval at a time -- supersede
    // the prior one unless it already sent (nothing to supersede there).
    if (previous && previous.status !== "executed" && previous.status !== "superseded") {
      await updateAgentActionStatus(previous.id, "superseded");
    }

    const action = await createAgentAction({
      leadId: thread.lead_id,
      slackChannel: event.channel,
      slackThreadTs: threadTs,
      requestedBySlackUser: event.user ?? "unknown",
      instruction,
      proposed: {
        ...drafted,
        instantly_email_id: thread.instantly_email_id,
        instantly_eaccount: thread.instantly_eaccount,
        original_subject: thread.original_subject,
      },
    });

    const botToken = process.env.SLACK_BOT_TOKEN;
    if (botToken) {
      const prompt = buildApprovalPrompt(
        action.id,
        drafted.summary_for_user,
        drafted.reply_body,
        previousDraft !== null
      );
      await postMessageViaBot(botToken, event.channel, prompt, threadTs);
    }
  } catch (err) {
    console.error("failed to draft/post agent action", err);
  }
}

async function handleQa(event: any, threadTs: string, question: string) {
  const botToken = process.env.SLACK_BOT_TOKEN;
  if (!botToken || !question) return;

  try {
    // A mention inside an existing Junipo thread continues that
    // conversation with its prior turns as context; a mention starting a
    // new thread (or one Junipo hasn't seen before) starts fresh.
    const priorHistory = await getQaThread(event.channel, threadTs);
    const { text, history } = await runQaAgent({
      question,
      slackChannel: event.channel,
      slackThreadTs: threadTs,
      requestedBySlackUser: event.user ?? "unknown",
      history: priorHistory ?? undefined,
    });
    await postMessageViaBot(botToken, event.channel, { text }, threadTs);
    await saveQaThread(event.channel, threadTs, history);
  } catch (err) {
    console.error("qa agent failed", err);
    await postMessageViaBot(
      botToken,
      event.channel,
      { text: "Something went wrong answering that -- try again in a bit." },
      threadTs
    ).catch(() => {});
  }
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();

  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (signingSecret) {
    const timestamp = req.headers.get("x-slack-request-timestamp") ?? "";
    const signature = req.headers.get("x-slack-signature") ?? "";
    const valid = await verifySlackSignature(signingSecret, timestamp, rawBody, signature);
    if (!valid) {
      return NextResponse.json({ error: "invalid signature" }, { status: 401 });
    }
  }

  const payload = JSON.parse(rawBody);

  // One-time handshake when the Events API Request URL is first configured.
  if (payload.type === "url_verification") {
    return NextResponse.json({ challenge: payload.challenge });
  }

  // Slack retries an event delivery (with this header set) if it doesn't
  // get an ack within ~3s -- easy to blow through once this handler does a
  // Claude call plus a couple of DB round trips. Observed live 2026-08-16:
  // the same reply produced two separate drafted actions. Bail immediately
  // on any retry; the original request is trusted to have gone through (or
  // hasRecentDuplicateAction catches it if it didn't quite finish).
  if (req.headers.get("x-slack-retry-num")) {
    return NextResponse.json({ ok: true });
  }

  if (payload.type !== "event_callback") {
    return NextResponse.json({ ok: true });
  }

  const event = payload.event;

  // The ONLY event type Junipo reacts to. Everything else (plain messages,
  // our own bot's posts, etc.) is ignored, full stop -- no unmentioned
  // follow-up ever triggers a response, in any thread, for any reason.
  if (event?.type !== "app_mention") {
    return NextResponse.json({ ok: true });
  }

  const threadTs = event.thread_ts ?? event.ts;
  const text = String(event.text ?? "").replace(/^<@[^>]+>\s*/, "").trim();

  // A mention inside a thread Junipo is tracking as a reply-drafting
  // alert (not one it started itself for Q&A) means "revise/draft using
  // this instruction" -- route there instead of the general Q&A agent.
  // Everywhere else (a fresh mention, or a mention inside a Junipo-started
  // Q&A thread) goes to the general agent.
  const alertThread = await findSlackThread(event.channel, threadTs);
  if (alertThread) {
    await handleReplyRevision(event, threadTs, text, alertThread);
  } else {
    await handleQa(event, threadTs, text);
  }

  return NextResponse.json({ ok: true });
}
