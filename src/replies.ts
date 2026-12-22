import type { Rule } from "./rule";
import { toReading } from "./rule";
import type { Change } from "./session";

/** Chat messages about a rule or its result. Code writes these, so they can only repeat what the gate recorded. */

export function draftedReply(change: Change): string {
  const count = (level: "fail" | "warn", word: string) => {
    const total = change.review.findings.filter((finding) => finding.level === level).length;
    return `${total} ${word}${total === 1 ? "" : "s"}`;
  };
  return `Draft: ${change.reading} The gate found ${count("fail", "failure")} and ${count("warn", "warning")}. Nothing is shared until you approve it.`;
}

export function sameRuleReply(rule: Rule): string {
  return `That is the rule already under review: ${toReading(rule)}`;
}

/** Catches "why did Payments fail?" before the model sees it. The model sorts out other wordings. */
export function asksAboutResult(text: string, change: Change | null): boolean {
  if (!change || !/^\s*(why|how come)\b/i.test(text)) return false;
  return (
    accountsNamed(text, change).length > 0 ||
    /\b(fail|warn|pass|stop|block|cover|reject|refus|remov|roll|share|still)/i.test(text)
  );
}

/** The gate's findings word for word, for the accounts named in the question or for all of them. */
export function resultReply(text: string, change: Change | null): string {
  if (!change) return "There is no review yet. Describe a rule first.";
  const named = accountsNamed(text, change);
  const { findings } = change.review;
  const lines = [
    ...(change.reason && (named.length === 0 || named.some(({ name }) => change.reason!.includes(name))) ? [change.reason] : []),
    ...(named.length === 0
      ? findings.map(({ message }) => message)
      : named.flatMap(({ id, name }) => {
          const own = findings.filter(({ accountId }) => accountId === id).map(({ message }) => message);
          return own.length > 0 ? own : [`The gate found no problem with ${name}.`];
        })),
  ];
  return lines.length > 0 ? lines.join("\n") : "The gate found no problems.";
}

function accountsNamed(text: string, change: Change) {
  const words = text.toLowerCase();
  return change.review.accounts.filter(({ id, name }) => new RegExp(`\\b${id}\\b`).test(words) || words.includes(name.toLowerCase()));
}
