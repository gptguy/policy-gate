import { z } from "zod";
import { METHODS, ruleSchema, type Rule } from "./rule";

export const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** "assistant" is the model's own text. "gate" is text written by code. */
export type ChatMessage = { role: "user" | "assistant" | "gate"; text: string };

export type ModelReply = { kind: "draft"; rule: Rule } | { kind: "explain" } | { kind: "answer"; text: string } | { kind: "invalid" };

type ModelInput = {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  response_format: { type: "json_schema"; json_schema: object };
  max_tokens: number;
  temperature: number;
};
export type RunModel = (input: ModelInput) => Promise<unknown>;

const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });

const responseSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["draft", "explain", "answer"] },
    rule: nullable({
      type: "object",
      properties: {
        action: { type: "string", enum: ["block", "managed_challenge"] },
        host: nullable({ type: "string" }),
        path: nullable({
          type: "object",
          properties: { op: { type: "string", enum: ["is", "starts_with"] }, value: { type: "string" } },
          required: ["op", "value"],
        }),
        method: nullable({ type: "string", enum: METHODS }),
        country: nullable({
          type: "object",
          properties: {
            op: { type: "string", enum: ["in", "not_in"] },
            codes: { type: "array", items: { type: "string" } },
          },
          required: ["op", "codes"],
        }),
      },
      required: ["action", "host", "path", "method", "country"],
    }),
    reply: { type: "string" },
  },
  required: ["kind", "rule", "reply"],
};

const SYSTEM = `You turn an administrator's request into one web firewall rule for all of a company's Cloudflare accounts.
Answer with JSON holding "kind", "rule" and "reply".

"kind" is one of:
- "draft": they describe or change a rule. Fill in "rule" and leave "reply" empty.
- "explain": they ask about the review or rollout, such as why an account failed. Set "rule" to null and leave "reply" empty. Separate code answers.
- "answer": anything else. Set "rule" to null and answer in one or two short sentences in "reply".

"rule" fields. All conditions must match. Every condition is optional. Use null for each one they did not mention.
- action: "block" or "managed_challenge". Use "block" unless they ask for a challenge.
- host: null means every host, which is the normal case. Set it only when they name a site from the list below.
- path: {"op": "is" or "starts_with", "value": "/..."}
- method: an HTTP method
- country: {"op": "in" or "not_in", "codes": [ISO 3166-1 two-letter codes]}. "From X" means "in". "From outside X" or "except X" means "not_in". The United Kingdom is GB.

"Logins" or "sign-ins" means method POST and path is /login.
Never ask for a missing condition. If they give at least one condition, draft the rule. When changing a rule, keep its other conditions.
Never say that a rule is set, passed, approved or shared.
You cannot approve, share or remove a rule, and you cannot see its status. If they ask you to, or ask for its status, use "answer" and tell them to use the buttons on the page.
IP addresses, ASNs and other conditions are not supported in this demo. If they ask for one, use "answer" and say this demo only supports host, path, method and country.

Example request: Block logins from outside Germany
Example answer: {"kind":"draft","rule":{"action":"block","host":null,"path":{"op":"is","value":"/login"},"method":"POST","country":{"op":"not_in","codes":["DE"]}},"reply":""}

Example request: Block logins from Brazil
Example answer: {"kind":"draft","rule":{"action":"block","host":null,"path":{"op":"is","value":"/login"},"method":"POST","country":{"op":"in","codes":["BR"]}},"reply":""}

Example request: Why did that account fail?
Example answer: {"kind":"explain","rule":null,"reply":""}`;

const replySchema = z.object({ kind: z.enum(["draft", "explain", "answer"]), rule: z.unknown(), reply: z.string() });

/** Asks the model what the admin wants. An invalid answer gets one retry. */
export async function draftRule(
  run: RunModel,
  context: { history: ChatMessage[]; hosts: string[]; rule: Rule | null },
): Promise<ModelReply> {
  const messages: ModelInput["messages"] = [
    { role: "system", content: `${SYSTEM}\n\nSites: ${context.hosts.join(", ")}\nCurrent rule: ${JSON.stringify(context.rule)}` },
    ...context.history.slice(-8).map(({ role, text }) => ({
      role: role === "user" ? ("user" as const) : ("assistant" as const),
      content: text,
    })),
  ];

  for (let attempt = 0; attempt < 2; attempt++) {
    const output = await run({
      messages,
      response_format: { type: "json_schema", json_schema: responseSchema },
      max_tokens: 400,
      temperature: 0.1,
    });
    const parsed = parseDraft(output);
    if ("value" in parsed) return parsed.value;
    messages.push(
      { role: "assistant", content: parsed.raw },
      { role: "user", content: `That was not valid: ${parsed.problem}. Send the corrected JSON.` },
    );
  }
  return { kind: "invalid" };
}

function parseDraft(output: unknown): { value: ModelReply } | { problem: string; raw: string } {
  const response = (output as { response?: unknown } | null)?.response;
  const raw = typeof response === "string" ? response : (JSON.stringify(response) ?? "");
  let json = response;
  if (typeof response === "string") {
    try {
      json = JSON.parse(response);
    } catch {
      return { problem: "it was not JSON", raw };
    }
  }
  const reply = replySchema.safeParse(json);
  if (!reply.success) return { problem: describe(reply.error), raw };
  const { kind, reply: text } = reply.data;
  if (reply.data.rule == null) {
    if (kind === "draft") return { problem: 'kind is "draft" but rule is null. Draft it, using null for conditions they did not mention', raw };
    return { value: kind === "explain" ? { kind } : { kind, text } };
  }
  const rule = ruleSchema.safeParse(reply.data.rule);
  if (!rule.success) return { problem: describe(rule.error), raw };
  return { value: { kind: "draft", rule: rule.data } };
}

function describe(error: z.ZodError): string {
  return error.issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(": ")).join("; ");
}
