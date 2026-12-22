import { fingerprint, type ReviewedAccount } from "./gate";
import type { Account, Share } from "./platform";
import type { Rule } from "./rule";
import { describeImpact, measureImpact, worseThanReviewed, type Traffic } from "./traffic";

export type Plan = { shareId: string; rule: Rule; accounts: ReviewedAccount[] };

/** What the rollout needs from the platform. */
export type RolloutPlatform = {
  account(accountId: string): Promise<Account>;
  share(accountId: string, share: Share): Promise<void>;
  isApplied(accountId: string, shareId: string): Promise<boolean>;
  removeShare(accountId: string, shareId: string): Promise<void>;
  trafficAfterSharing(accountId: string): Promise<Traffic[]>;
};

/** Durable steps. The Workflow backs this with step.do and step.sleep. */
export type Steps = {
  run<T>(name: string, attempts: number, work: () => Promise<T>): Promise<T>;
  pause(name: string): Promise<void>;
};

export type ShareStatus = "waiting" | "shared" | "removed" | "stuck";
export type Report = (key: string, message: string, share?: { accountId: string; status: ShareStatus }) => Promise<void>;

export type Outcome = { status: "live" | "rolled_back" | "needs_attention"; reason: string; stuck: string[] };

const ATTEMPTS = 3;

export async function rollOut(plan: Plan, platform: RolloutPlatform, steps: Steps, report: Report): Promise<Outcome> {
  const attempted: ReviewedAccount[] = [];
  let problem = await steps.run("check every account for drift", ATTEMPTS, async () => {
    for (const reviewed of plan.accounts) {
      const drift = await findDrift(reviewed, platform);
      if (drift) return drift;
    }
    return null;
  });

  try {
    for (const reviewed of plan.accounts) {
      if (problem) break;
      problem = await steps.run(`check ${reviewed.name} for drift`, ATTEMPTS, () => findDrift(reviewed, platform));
      if (problem) break;

      // Recorded first, so a share that fails halfway is still removed.
      attempted.push(reviewed);
      await steps.run(`share with ${reviewed.name}`, ATTEMPTS, async () => {
        await platform.share(reviewed.id, { id: plan.shareId, rule: plan.rule });
        await report(`shared:${reviewed.id}`, `Shared with ${reviewed.name}.`, { accountId: reviewed.id, status: "shared" });
      });
      await steps.pause(`let traffic reach ${reviewed.name}`);
      problem = await steps.run(`check ${reviewed.name} after sharing`, ATTEMPTS, () => checkLive(plan, reviewed, platform, report));
    }
  } catch (error) {
    problem = `The rollout hit an error: ${error instanceof Error ? error.message : String(error)}`;
  }

  if (!problem) return { status: "live", reason: "The rule is live in every approved account.", stuck: [] };

  const reason = problem;
  await steps.run("record why the rollout stopped", ATTEMPTS, () => report("stopped", reason));
  const stuck = await removeShares(plan.shareId, attempted, platform, steps, report);
  return { status: stuck.length > 0 ? "needs_attention" : "rolled_back", reason, stuck };
}

/** Removes the share from every account given and returns the ids where it is still there. */
export async function removeShares(
  shareId: string,
  accounts: { id: string; name: string }[],
  platform: RolloutPlatform,
  steps: Steps,
  report: Report,
): Promise<string[]> {
  const stuck: string[] = [];
  for (const { id, name } of accounts) {
    try {
      await steps.run(`remove from ${name}`, ATTEMPTS, async () => {
        await platform.removeShare(id, shareId);
        const { shares } = await platform.account(id);
        if (shares.some((share) => share.id === shareId)) throw new Error(`The share is still in ${name}`);
        await report(`removed:${id}`, `Removed from ${name}.`, { accountId: id, status: "removed" });
      });
    } catch {
      stuck.push(id);
      await steps.run(`record failed removal from ${name}`, ATTEMPTS, () =>
        report(`stuck:${id}`, `Could not remove the rule from ${name} after ${ATTEMPTS} tries.`, { accountId: id, status: "stuck" }),
      );
    }
  }
  return stuck;
}

async function findDrift(reviewed: ReviewedAccount, platform: RolloutPlatform): Promise<string | null> {
  const now = await platform.account(reviewed.id);
  if (fingerprint(now) === reviewed.fingerprint) return null;
  return `${reviewed.name} changed after the review, so the approval no longer covers it. Review the rule again.`;
}

async function checkLive(plan: Plan, reviewed: ReviewedAccount, platform: RolloutPlatform, report: Report): Promise<string | null> {
  if (!(await platform.isApplied(reviewed.id, plan.shareId))) {
    return `Cloudflare accepted the share for ${reviewed.name} but did not apply it.`;
  }
  const live = measureImpact(plan.rule, await platform.trafficAfterSharing(reviewed.id));
  const worse = worseThanReviewed(live, reviewed.impact);
  if (worse.length > 0) {
    return `${reviewed.name}: the rule affects more working traffic than the review showed. ${worse.map(describeImpact).join("; ")}.`;
  }
  await report(`healthy:${reviewed.id}`, `${reviewed.name} matches the review.`);
  return null;
}
