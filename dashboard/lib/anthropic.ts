import Anthropic from "@anthropic-ai/sdk";

// Drafts a proposed reply-email action from a Slack instruction + lead
// context. This never sends anything itself -- it only proposes; the Slack
// interaction handler executes on explicit Approve.

let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) _client = new Anthropic(); // reads ANTHROPIC_API_KEY from env
  return _client;
}

export type DraftActionInput = {
  instruction: string; // the user's raw Slack message
  leadEmail: string;
  leadCompany: string | null;
  lastReplyText: string | null;
  campaignName: string | null;
  shortcuts: Record<string, string>; // e.g. { calendar_link: "https://cal.com/junipr/30min" }
  previousDraft: string | null; // set when this is a revision of an earlier proposal in the same thread
};

export type DraftedAction = {
  reply_body: string;
  cc: string[];
  summary_for_user: string;
};

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    reply_body: {
      type: "string",
      description:
        "The email reply body as HTML using <p> tags for paragraphs. Do NOT use <br/> tags -- known to be silently stripped by Instantly's sanitizer. Natural, human-sounding business email, not a template.",
    },
    cc: {
      type: "array",
      items: { type: "string" },
      description: "Email addresses to CC. Empty array if the instruction doesn't ask for one.",
    },
    summary_for_user: {
      type: "string",
      description:
        "One plain-English sentence describing what this action will do, shown to the user in Slack before they approve it.",
    },
  },
  required: ["reply_body", "cc", "summary_for_user"],
  additionalProperties: false,
} as const;

export async function draftReplyAction(input: DraftActionInput): Promise<DraftedAction> {
  const shortcutLines = Object.entries(input.shortcuts)
    .map(([key, value]) => `- ${key}: ${value}`)
    .join("\n");

  const revisionBlock = input.previousDraft
    ? `\nThis is a REVISION, not a fresh draft. Here is the draft you're revising --
change it according to the new instruction below, keep everything else about
it that the instruction doesn't ask you to change:
"""
${input.previousDraft}
"""
`
    : "";

  const system = `You draft email replies for Jonah, VP of Sales at Junipr, from
a Slack instruction. You are never the one who decides to send -- your output
is always reviewed and approved by a human before anything goes out.

Context about the lead you're replying to:
- Email: ${input.leadEmail}
- Company: ${input.leadCompany ?? "unknown"}
- Campaign: ${input.campaignName ?? "unknown"}
- Their most recent message to us: ${input.lastReplyText ?? "(no prior reply on file)"}

Saved shortcuts the operator may reference by name (use the exact value, don't
paraphrase a link or address):
${shortcutLines || "(none saved yet)"}
${revisionBlock}
Voice and formatting -- follow these exactly:
- Write like Jonah actually typing this, not a template. Some personality and
  warmth is good; stay professional, never stiff or corporate. No "I hope this
  email finds you well" or similar boilerplate opens.
- Structure as short paragraphs, each its own <p> tag: a one-line greeting
  ("Hey Name,") as its own paragraph, then one idea per paragraph after that,
  then a brief sign-off as its own paragraph. Don't cram multiple ideas into
  one paragraph. Do NOT use <br/> tags -- known to be silently stripped by
  Instantly's sanitizer.
- NEVER use an em dash (—) or en dash (–) anywhere, in any context. If you'd
  reach for one, restructure the sentence or use a period, comma, or a plain
  hyphen (-) instead. This is a hard rule, not a style preference -- check
  your output for the character before finishing.
- Sign off as Jonah.`;

  const client = getClient();
  const response = await client.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 2048,
    output_config: {
      effort: "medium",
      format: { type: "json_schema", schema: OUTPUT_SCHEMA },
    },
    system,
    messages: [{ role: "user", content: input.instruction }],
  });

  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("No text block in Claude response");
  }
  return JSON.parse(textBlock.text) as DraftedAction;
}
