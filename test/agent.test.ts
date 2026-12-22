import { introspectWorkflow, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { expect, it, vi } from "vitest";
import type { PolicyAgent } from "../src/agent";
import type { Session } from "../src/session";

// Runs the real agent and Workflow together. The other files cover each decision on its own.

async function open(name: string) {
  const agent = await getAgentByName(env.PolicyAgent as unknown as DurableObjectNamespace<PolicyAgent>, name);
  const session = async () => (await agent.state) as Session;
  const status = async (expected: string) =>
    vi.waitFor(async () => expect((await session()).change?.status).toBe(expected), { timeout: 20_000, interval: 100 });
  const approve = async () => {
    const change = await vi.waitFor(async () => {
      const { change } = await session();
      expect(change?.workflowId).toBeTruthy();
      return change!;
    });
    const reasons = Object.fromEntries(change.review.findings.map(({ id }) => [id, "Accepted for the test"]));
    await agent.approve(change.id, reasons);
    return change.id;
  };
  return { agent, session, status, approve };
}

it("goes live and logs the overrides", async () => {
  await using workflows = await introspectWorkflow(env.ROLLOUT);
  await workflows.modifyAll((modifier) => modifier.disableSleeps());
  const { agent, session, status, approve } = await open("live");
  await agent.tryExample("wp-admin");
  await approve();
  await status("live");
  const { platform, log } = await session();
  expect(platform.accounts.filter(({ shares }) => shares.length > 0).map(({ id }) => id)).toEqual(["store", "support", "wholesale", "careers"]);
  expect(log.filter(({ message }) => message.includes('Reason: "Accepted for the test"'))).toHaveLength(2);
}, 30_000);

it("stops on drift after review", async () => {
  await using workflows = await introspectWorkflow(env.ROLLOUT);
  await workflows.modifyAll((modifier) => modifier.disableSleeps());
  const { agent, session, status, approve } = await open("drift");
  await agent.tryExample("wp-admin");
  await agent.addLocalRule("support");
  await approve();
  await status("rolled_back");
  expect((await session()).change?.reason).toContain("Customer support changed after the review");
}, 30_000);

it("refuses new changes after a failed rollback until a retry succeeds", async () => {
  await using workflows = await introspectWorkflow(env.ROLLOUT);
  await workflows.modifyAll((modifier) => modifier.disableSleeps());
  const { agent, session, status, approve } = await open("stuck");
  await agent.setRemovalsFail(true);
  await agent.tryExample("orders");
  const changeId = await approve();
  await status("needs_attention");
  expect((await session()).log.at(-1)?.message).toBe("Needs attention. These accounts still have the rule: Wholesale, Careers.");
  // Workers RPC promises report an unhandled rejection under expect().rejects, so the error is caught here.
  const refusal = await agent.tryExample("wp-admin").then(() => "accepted", String);
  expect(refusal).toContain("Finish the current rollout");
  expect((await session()).change?.id).toBe(changeId);

  await agent.setRemovalsFail(false);
  await agent.retryRemoval(changeId);
  await status("rolled_back");
  expect((await session()).platform.accounts.every(({ shares }) => shares.length === 0)).toBe(true);
}, 30_000);

it("writes every chat message about a rule or its result in code", async () => {
  await using workflows = await introspectWorkflow(env.ROLLOUT);
  await workflows.modifyAll((modifier) => modifier.disableSleeps());
  const { agent, session } = await open("chat");
  const last = async () => (await session()).messages.at(-1);
  const modelSays = (response: object) =>
    runInDurableObject(agent as never, (instance) => {
      Object.assign(instance, { env: { ...env, AI: { run: async () => ({ response }) } } });
    });

  await modelSays({
    kind: "draft",
    reply: "Our rule is set!",
    rule: {
      action: "block",
      host: null,
      path: { op: "is", value: "/login" },
      method: "POST",
      country: { op: "not_in", codes: ["US", "CA"] },
    },
  });
  await agent.chat("block logins from outside the US and Canada");
  expect(await last()).toEqual({
    role: "gate",
    text: "Draft: Block POST requests to exactly /login on every host, from every country except United States (US) and Canada (CA). The gate found 3 failures and 0 warnings. Nothing is shared until you approve it.",
  });

  const payments = (await session()).change!.review.findings.filter(({ accountId }) => accountId === "payments");
  const found = { role: "gate", text: payments[0].message };
  expect(payments).toHaveLength(1);
  await modelSays({ kind: "answer", reply: "Payments uses an old plan.", rule: null });
  await agent.chat("why did Payments fail?");
  expect(await last()).toEqual(found);
  await modelSays({ kind: "explain", reply: "Payments uses an old plan.", rule: null });
  await agent.chat("what's wrong with payments");
  expect(await last()).toEqual(found);
  await agent.chat("why did Careers fail?");
  expect((await last())?.text).toBe("The gate found no problem with Careers.");
}, 30_000);
