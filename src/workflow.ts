import { AgentWorkflow, type AgentWorkflowEvent, type AgentWorkflowStep } from "agents/workflows";
import type { PolicyAgent } from "./agent";
import { removeShares, rollOut, type Plan, type Report, type RolloutPlatform, type Steps } from "./rollout";

export type RolloutParams =
  | { kind: "roll-out"; changeId: string; plan: Plan }
  | { kind: "remove"; changeId: string; attempt: string; accounts: { id: string; name: string }[] };

export class RolloutWorkflow extends AgentWorkflow<PolicyAgent, RolloutParams> {
  async run(event: AgentWorkflowEvent<RolloutParams>, step: AgentWorkflowStep) {
    const params = event.payload;
    const { changeId } = params;
    const agent = this.agent;

    const platform: RolloutPlatform = {
      account: async (id) => agent.platformAccount(id),
      share: async (id, share) => agent.platformShare(id, share),
      isApplied: async (id, shareId) => agent.platformIsApplied(id, shareId),
      removeShare: async (id, shareId) => {
        const problem = await agent.platformRemoveShare(id, shareId);
        if (problem) throw new Error(problem);
      },
      trafficAfterSharing: async (id) => agent.platformTrafficAfterSharing(id),
    };
    const steps: Steps = {
      run: (name, attempts, work) =>
        step.do(name, { retries: { limit: attempts - 1, delay: "1 second", backoff: "constant" } }, work as never) as never,
      // Long enough to watch each account, and to add a local rule partway through.
      pause: (name) => step.sleep(name, "4 seconds"),
    };

    if (params.kind === "remove") {
      const report: Report = async (key, message, share) =>
        agent.reportStep(changeId, `${key}:${params.attempt}`, message, share);
      const stuck = await removeShares(changeId, params.accounts, platform, steps, report);
      await step.do("record the result", async () => {
        const reason = stuck.length > 0 ? "The removal failed again." : "The remaining shares were removed.";
        await agent.finish(changeId, { status: stuck.length > 0 ? "needs_attention" : "rolled_back", reason, stuck }, params.attempt);
      });
      return;
    }

    try {
      await this.waitForApproval(step, { timeout: "24 hours" });
    } catch {
      // Rejected because a newer review replaced it, or nobody approved it in time.
      await step.do("expire", async () => {
        await agent.expire(changeId);
      });
      return;
    }

    const report: Report = async (key, message, share) => agent.reportStep(changeId, key, message, share);
    const outcome = await rollOut(params.plan, platform, steps, report);
    await step.do("record the result", async () => {
      await agent.finish(changeId, outcome);
    });
  }
}
