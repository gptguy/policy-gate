import type { Account } from "./platform";
import { matches, type Rule } from "./rule";
import { describeImpact, measureImpact, overLimit, type PathImpact, type Traffic } from "./traffic";

export type Finding = {
  id: string;
  level: "fail" | "warn";
  overridable: boolean;
  accountId: string | null;
  message: string;
  /** What an override of this finding does. */
  overrideEffect?: string;
};

export type ReviewedAccount = {
  id: string;
  name: string;
  /** False when a share would not apply, so the rollout leaves this account out. */
  eligible: boolean;
  /** The account state this review relied on. */
  fingerprint: string;
  requests: number;
  impact: PathImpact[];
};

export type Review = { accounts: ReviewedAccount[]; findings: Finding[] };

/** The account state that decides whether a share applies. */
export function fingerprint(account: Account): string {
  return JSON.stringify({ entitled: account.entitled, localRules: account.localRules.map(({ id }) => id).sort() });
}

export function review(rule: Rule, accounts: { account: Account; traffic: Traffic[] }[]): Review {
  const findings: Finding[] = [];
  const reviewed: ReviewedAccount[] = [];
  let matched = 0;

  if (rule.host && !accounts.some(({ account }) => account.hosts.includes(rule.host!))) {
    findings.push({
      id: "unknown-host",
      level: "fail",
      overridable: false,
      accountId: null,
      message: `No account serves ${rule.host}.`,
    });
  }

  for (const { account, traffic } of accounts) {
    const blockers: { id: string; message: string }[] = [];
    if (!account.entitled) {
      blockers.push({
        id: "entitlement",
        message: `${account.name} would not get this rule. It lacks the Enterprise WAF entitlement that sharing needs.`,
      });
    }
    if (account.localRules.length > 0) {
      const names = account.localRules.map(({ description }) => `"${description}"`).join(", ");
      blockers.push({
        id: "local-rules",
        message: `${account.name} would not get this rule. Cloudflare does not apply a share while the account has its own account-level rules: ${names}.`,
      });
    }
    for (const blocker of blockers) {
      findings.push({
        id: `${account.id}:${blocker.id}`,
        level: "fail",
        overridable: true,
        accountId: account.id,
        message: blocker.message,
        overrideEffect: `Leaves ${account.name} out. It will not be covered.`,
      });
    }

    const eligible = blockers.length === 0;
    const impact = eligible ? measureImpact(rule, traffic) : [];
    reviewed.push({
      id: account.id,
      name: account.name,
      eligible,
      fingerprint: fingerprint(account),
      requests: traffic.reduce((sum, { count }) => sum + count, 0),
      impact,
    });
    if (!eligible) continue;

    matched += traffic.filter((group) => matches(rule, group)).length;
    const touched = impact.filter(({ affected }) => affected > 0);
    if (touched.length === 0) continue;

    const over = rule.action === "block" ? touched.filter(overLimit) : [];
    const verb = rule.action === "block" ? "block" : "challenge";
    const paths = over.length > 0 ? over : touched;
    findings.push({
      id: `${account.id}:traffic`,
      level: over.length > 0 ? "fail" : "warn",
      overridable: over.length > 0,
      accountId: account.id,
      message: `${account.name}: this would ${verb} ${paths.map(describeImpact).join("; ")}.`,
      ...(over.length > 0 && { overrideEffect: "Accepts this impact. The rollout still stops if it turns out worse." }),
    });
  }

  if (!reviewed.some(({ eligible }) => eligible)) {
    findings.push({
      id: "no-eligible-account",
      level: "fail",
      overridable: false,
      accountId: null,
      message: "No account can receive this rule.",
    });
  } else if (matched === 0) {
    findings.push({
      id: "no-match",
      level: "warn",
      overridable: false,
      accountId: null,
      message: "This rule matches no recent traffic in any account that would receive it. Check it for a mistake.",
    });
  }

  return { accounts: reviewed, findings };
}

/** Failures that still need a fix or a written reason. Approval needs this to be empty. */
export function openFailures(findings: Finding[], overrides: Record<string, string>): Finding[] {
  return findings.filter(({ id, level, overridable }) => level === "fail" && !(overridable && overrides[id]?.trim()));
}

/** Eligible accounts, least traffic first, so the first share risks the least. */
export function rolloutOrder({ accounts }: Review): ReviewedAccount[] {
  return accounts.filter(({ eligible }) => eligible).sort((a, b) => a.requests - b.requests);
}
