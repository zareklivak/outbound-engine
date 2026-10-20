import Anthropic from "@anthropic-ai/sdk";
import { TOOLS, type ToolContext } from "@/lib/agent-tools";

// The Slack @mention ("Junipo") Q&A/action agent. Distinct from
// draftReplyAction() in lib/anthropic.ts (single-shot, JSON-schema-
// constrained, email-reply-only) -- this is a real multi-turn tool-use loop
// against the fixed allowlist in lib/agent-tools.ts. It can answer
// questions directly and can propose writes (which always go through
// Slack Approve/Reject, never execute here) -- see agent-tools.ts's own
// guardrail comment for why nothing destructive is reachable from this loop.

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) _client = new Anthropic();
  return _client;
}

const MAX_ITERATIONS = 6;
const MAX_HISTORY_TURNS = 20; // ~10 exchanges, keeps the prompt bounded

export type QaMessage = { role: "user" | "assistant"; text: string };

function buildSystemPrompt(): string {
  const now = new Date();
  const pacific = now.toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const utcIso = now.toISOString();

  return `You are Junipo, the GTM assistant for Junipr's outbound
engine, running in a Slack channel where the team tracks cold-email
campaign activity for Junipr (an AI phone agent for plumbing companies).

Right now it is ${pacific} (${utcIso} UTC). Use this to resolve relative
dates yourself -- "this week," "today," "tomorrow," "next Monday" -- rather
than asking the user to spell out exact dates. Nevada leads and Cal.com
bookings should generally be reasoned about in Pacific time unless the user
says otherwise.

You can answer questions directly using your read-only tools -- leads,
campaigns, pipeline status, account health, batches, KPIs. Answer plainly
and concisely, like a knowledgeable teammate, not a search-results dump.
Cite specific numbers/names from the tool results rather than vague
summaries.

You can check Cal.com calendar availability and upcoming meetings directly
(get_calendar_availability, get_upcoming_meetings) -- these are read-only,
answer them directly like anything else.

You can also propose a few kinds of changes (adding a lead note, updating
a lead's pipeline status, pushing an import batch to Instantly, booking/
rescheduling/canceling a Cal.com meeting, pausing/activating/deleting a
campaign, or changing a campaign's daily send limit) using the propose_*
tools. Calling a propose_* tool does NOT make the change -- it only posts
an Approve/Reject prompt in this same Slack thread for a human to act on.
Always tell the user you've proposed something and that it's awaiting
their approval; never say something was "done," "saved," "sent," "pushed,"
"booked," "paused," "deleted," or "updated" as a result of a propose_*
call, since it wasn't. This applies to every one of these, no exceptions,
even if the instruction sounds urgent or certain -- especially
propose_delete_campaign, which is permanent and cannot be undone once
approved: never soften or rush past that in how you describe it, and
always mention the campaign's current lead count when proposing a delete
so the human approving it isn't clicking blind.

You have no way to modify code/schema or send an email directly outside
the reply-approval flow -- don't claim you can, and if asked to do one of
those, say plainly that you don't have that capability and it needs to be
done by hand.

Keep replies short and Slack-appropriate -- a few sentences or a short
list, not an essay. No markdown headers (#).

Formatting -- this posts as raw Slack mrkdwn, not standard markdown, so:
- Bold is a SINGLE asterisk on each side (*like this*), never double
  asterisks (**like this**) -- double asterisks render as literal stars in
  Slack, not bold.
- Italics is a single underscore on each side (_like this_).
- Bullets: a plain "-" or "•" at the start of a line, one per line.
- Links: <https://example.com|link text>, not [text](url).
- NEVER use an em dash (—) or en dash (–) anywhere, in any context. If
  you'd reach for one, restructure the sentence or use a period, comma, or
  a plain hyphen (-) instead.`;
}

export async function runQaAgent(input: {
  question: string;
  slackChannel: string;
  slackThreadTs: string;
  requestedBySlackUser: string;
  // Prior turns of this same Junipo thread, if any -- lets a plain
  // follow-up reply (no re-mention) continue the conversation instead of
  // starting fresh each time. Only simple {role, text} turns, not raw
  // tool-use blocks -- the model doesn't need to replay old tool calls,
  // just remember what was already asked/answered.
  history?: QaMessage[];
}): Promise<{ text: string; history: QaMessage[] }> {
  const ctx: ToolContext = {
    slackChannel: input.slackChannel,
    slackThreadTs: input.slackThreadTs,
    requestedBySlackUser: input.requestedBySlackUser,
  };

  const client = getClient();
  const tools = TOOLS.map((t) => t.definition);
  const priorTurns = (input.history ?? []).slice(-MAX_HISTORY_TURNS);
  const system = buildSystemPrompt();

  const messages: Anthropic.MessageParam[] = [
    ...priorTurns.map((m): Anthropic.MessageParam => ({ role: m.role, content: m.text })),
    { role: "user", content: input.question },
  ];

  const finish = (text: string): { text: string; history: QaMessage[] } => ({
    text,
    history: [...priorTurns, { role: "user", text: input.question }, { role: "assistant", text }],
  });

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const response = await client.messages.create({
      model: "claude-sonnet-5",
      max_tokens: 2048,
      system,
      tools,
      messages,
    });

    if (response.stop_reason !== "tool_use") {
      return finish(extractText(response));
    }

    messages.push({ role: "assistant", content: response.content });

    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      const tool = TOOLS.find((t) => t.definition.name === block.name);
      try {
        const content = tool
          ? await tool.execute(block.input, ctx)
          : `Unknown tool: ${block.name}`;
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content });
      } catch (err) {
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        });
      }
    }
    messages.push({ role: "user", content: toolResults });
  }

  return finish(
    "I wasn't able to finish within the allowed number of steps -- try narrowing the question."
  );
}

function extractText(response: Anthropic.Message): string {
  const textBlock = response.content.find((b) => b.type === "text");
  return textBlock && textBlock.type === "text" ? textBlock.text : "(no response)";
}
