import { describe, expect, it } from "vitest";
import { review, rolloutOrder } from "../src/gate";
import { SimulatedPlatform } from "../src/platform";
import { removeShares, rollOut, type RolloutPlatform, type Steps } from "../src/rollout";
import type { Rule } from "../src/rule";
import { seedPlatform } from "../src/seed";
import type { Traffic } from "../src/traffic";

const rule: Rule = {
  action: "block",
  host: null,
  path: { op: "starts_with", value: "/wp-admin" },
  method: null,
  country: null,
};

/** Reviews the rule against the seeded accounts. `onPause` runs after each share. */
function setUp({ onPause, after = {} }: { onPause?: (name: string, state: ReturnType<typeof seedPlatform>) => void; after?: Record<string, Traffic[]> } = {}) {
  const state = seedPlatform();
  const simulated = new SimulatedPlatform(state);
  const reviewed = review(rule, state.accounts.map((account) => ({ account, traffic: simulated.recentTraffic(account.id) })));
  const plan = { shareId: "change-1", rule, accounts: rolloutOrder(reviewed) };
  const calls: string[] = [];
  const log: string[] = [];

  const platform: RolloutPlatform = {
    account: async (id) => structuredClone(simulated.account(id)),
    share: async (id, share) => {
      calls.push(`share ${id}`);
      simulated.share(id, share);
    },
    isApplied: async (id, shareId) => simulated.isApplied(id, shareId),
    removeShare: async (id, shareId) => {
      calls.push(`remove ${id}`);
      simulated.removeShare(id, shareId);
    },
    trafficAfterSharing: async (id) => after[id] ?? simulated.recentTraffic(id),
  };
  const steps: Steps = {
    async run(_name, attempts, work) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await work();
        } catch (error) {
          if (attempt === attempts) throw error;
        }
      }
    },
    pause: async (name) => onPause?.(name, state),
  };
  const report = async (_key: string, message: string) => void log.push(message);
  const holding = () => state.accounts.filter(({ shares }) => shares.length > 0).map(({ id }) => id);
  return { state, plan, platform, steps, report, calls, log, holding, start: () => rollOut(plan, platform, steps, report) };
}

const localRule = { id: "new", description: "Added after review" };

describe("rollout", () => {
  it("shares with the account with least traffic first and leaves out accounts that cannot receive it", async () => {
    const test = setUp();
    expect(await test.start()).toMatchObject({ status: "live", stuck: [] });
    expect(test.calls).toEqual(["share careers", "share wholesale", "share support", "share store"]);
  });
});

describe("drift", () => {
  it("shares nothing when an account changed before the rollout, even the last one in line", async () => {
    const test = setUp();
    test.state.accounts.find(({ id }) => id === "store")!.localRules.push(localRule);
    const outcome = await test.start();
    expect(outcome.status).toBe("rolled_back");
    expect(outcome.reason).toContain("Online store changed after the review");
    expect(test.calls).toEqual([]);
  });

  it("removes earlier shares when an account changes partway through", async () => {
    const test = setUp({
      onPause: (name, state) => {
        if (name.includes("Careers")) new SimulatedPlatform(state).addLocalRule("support", localRule);
      },
    });
    const outcome = await test.start();
    expect(outcome.status).toBe("rolled_back");
    expect(outcome.reason).toContain("Customer support changed after the review");
    expect(test.calls).toEqual(["share careers", "share wholesale", "remove careers", "remove wholesale"]);
    expect(test.holding()).toEqual([]);
  });

  it("rolls back when the platform accepts a share but does not apply it", async () => {
    const test = setUp({
      onPause: (name, state) => {
        // Set directly, because the platform refuses local rules while a share is active.
        if (name.includes("Careers")) state.accounts.find(({ id }) => id === "careers")!.localRules.push(localRule);
      },
    });
    const outcome = await test.start();
    expect(outcome).toMatchObject({ status: "rolled_back" });
    expect(outcome.reason).toContain("did not apply it");
  });
});

describe("rollback", () => {
  const newTraffic: Traffic[] = [
    { host: "trade.example", method: "GET", path: "/", country: "US", count: 100_000, served: true },
    { host: "trade.example", method: "GET", path: "/wp-admin/report", country: "US", count: 2, served: true },
  ];

  it("triggers on one low-traffic path", async () => {
    const test = setUp({ after: { wholesale: newTraffic } });
    const outcome = await test.start();
    expect(outcome.status).toBe("rolled_back");
    expect(outcome.reason).toContain("trade.example/wp-admin/report");
    expect(test.holding()).toEqual([]);
  });

  it("names every account that still has the rule, and a retry clears them", async () => {
    const test = setUp({ after: { wholesale: newTraffic } });
    test.state.removalsFail = true;
    const outcome = await test.start();
    expect(outcome).toMatchObject({ status: "needs_attention", stuck: ["careers", "wholesale"] });
    expect(test.calls.filter((call) => call === "remove careers")).toHaveLength(3);
    expect(test.calls.filter((call) => call === "remove wholesale")).toHaveLength(3);
    expect(test.log).toContain("Could not remove the rule from Careers after 3 tries.");

    test.state.removalsFail = false;
    const stuck = await removeShares("change-1", test.plan.accounts.slice(0, 2), test.platform, test.steps, test.report);
    expect(stuck).toEqual([]);
    expect(test.holding()).toEqual([]);
  });
});
