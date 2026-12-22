import { Agent, callable, type Connection } from "agents";
import { draftRule, MODEL, type ChatMessage, type RunModel } from "./draft";
import { openFailures, review, rolloutOrder } from "./gate";
import { SimulatedPlatform, type Account, type Share } from "./platform";
import { asksAboutResult, draftedReply, resultReply, sameRuleReply } from "./replies";
import type { Outcome, ShareStatus } from "./rollout";
import { toExpression, toReading, type Rule } from "./rule";
import { examples, seedPlatform } from "./seed";
import { isBusy, type Change, type Session } from "./session";
import type { Traffic } from "./traffic";
import type { RolloutParams } from "./workflow";

export class PolicyAgent extends Agent<Env, Session> {
  initialState: Session = { messages: [], thinking: false, platform: seedPlatform(), change: null, log: [] };

  /** Browsers can send state updates over the socket. Only the server may write. */
  validateStateChange(_next: Session, source: Connection | "server") {
    if (source !== "server") throw new Error("Session state is read-only in the browser");
  }

  // Buttons and chat

  @callable()
  async chat(text: string) {
    const message = String(text).trim().slice(0, 500);
    if (!message) return;
    if (this.state.thinking) throw new Error("Still working on your last message");
    this.update((session) => {
      session.messages.push({ role: "user", text: message });
      session.thinking = true;
    });

    let reply: ChatMessage;
    try {
      reply = asksAboutResult(message, this.state.change)
        ? { role: "gate", text: resultReply(message, this.state.change) }
        : await this.askModel(message);
    } catch (error) {
      console.error("Chat failed", error);
      reply = {
        role: "gate",
        text: "I can't reach the model. Chat needs `npm run dev:ai` and a Cloudflare login. The example rules work without it.",
      };
    }
    this.update((session) => {
      session.messages.push(reply);
      session.thinking = false;
    });
  }

  @callable()
  async tryExample(exampleId: string) {
    const example = examples.find(({ id }) => id === exampleId);
    if (!example) throw new Error("Unknown example");
    await this.startReview(example.rule);
  }

  @callable()
  async reviewAgain() {
    if (!this.state.change) throw new Error("There is no rule to review");
    await this.startReview(this.state.change.rule);
  }

  @callable()
  async approve(changeId: string, reasons: Record<string, string>) {
    const change = this.current(changeId);
    if (change.status !== "reviewed" || !change.workflowId) throw new Error("This change is not waiting for approval");

    const overrides: Record<string, string> = {};
    for (const { id, level, overridable } of change.review.findings) {
      const reason = String(reasons[id] ?? "").trim().slice(0, 500);
      if (level === "fail" && overridable && reason) overrides[id] = reason;
    }
    const open = openFailures(change.review.findings, overrides);
    if (open.length > 0) throw new Error(`Fix this or give a reason first: ${open[0].message}`);

    this.update((session) => {
      session.change!.overrides = overrides;
      session.change!.status = "rolling_out";
      for (const { id } of rolloutOrder(change.review)) session.change!.shares[id] = "waiting";
    });
    for (const { id, message } of change.review.findings) {
      if (overrides[id]) this.record(`${changeId}:override:${id}`, `Override: ${message} Reason: "${overrides[id]}"`);
    }
    this.record(`${changeId}:approved`, `Approved: ${change.reading}`, { expression: change.expression });
    try {
      await this.approveWorkflow(change.workflowId);
    } catch (error) {
      this.update((session) => {
        session.change!.status = "reviewed";
        session.change!.shares = {};
      });
      this.record(`${changeId}:not-started:${crypto.randomUUID()}`, "The rollout did not start, so nothing was shared.");
      throw error;
    }
  }

  @callable()
  async retryRemoval(changeId: string) {
    const change = this.current(changeId);
    if (change.status !== "needs_attention") throw new Error("There is nothing left to remove");
    const accounts = change.review.accounts
      .filter(({ id }) => change.shares[id] === "stuck")
      .map(({ id, name }) => ({ id, name }));
    this.update((session) => {
      session.change!.status = "removing";
    });
    this.record(`${changeId}:retry:${crypto.randomUUID()}`, "Trying the removal again.");
    try {
      await this.startWorkflow({ kind: "remove", changeId, attempt: crypto.randomUUID(), accounts });
    } catch (error) {
      this.update((session) => {
        session.change!.status = "needs_attention";
      });
      throw error;
    }
  }

  @callable()
  addLocalRule(accountId: string) {
    this.update((session) => {
      const platform = new SimulatedPlatform(session.platform);
      platform.addLocalRule(accountId, { id: crypto.randomUUID(), description: "Rule added by the local team" });
    });
    const { name } = new SimulatedPlatform(this.state.platform).account(accountId);
    this.record(crypto.randomUUID(), `${name}'s own team added an account-level rule, outside this gate.`);
  }

  @callable()
  setRemovalsFail(fail: boolean) {
    this.update((session) => {
      session.platform.removalsFail = Boolean(fail);
    });
  }

  // Called by the Workflow. Without @callable, browsers cannot reach these.

  platformAccount(accountId: string): Account {
    return new SimulatedPlatform(this.state.platform).account(accountId);
  }

  platformShare(accountId: string, share: Share) {
    this.update((session) => new SimulatedPlatform(session.platform).share(accountId, share));
  }

  platformIsApplied(accountId: string, shareId: string): boolean {
    return new SimulatedPlatform(this.state.platform).isApplied(accountId, shareId);
  }

  /** Returns the platform's error instead of throwing, so a refused removal does not fill the terminal with stack traces. */
  platformRemoveShare(accountId: string, shareId: string): string | null {
    try {
      this.update((session) => new SimulatedPlatform(session.platform).removeShare(accountId, shareId));
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  platformTrafficAfterSharing(accountId: string): Traffic[] {
    return new SimulatedPlatform(this.state.platform).trafficAfterSharing(accountId);
  }

  reportStep(changeId: string, key: string, message: string, share?: { accountId: string; status: ShareStatus }) {
    if (share) {
      this.current(changeId);
      this.update((session) => {
        session.change!.shares[share.accountId] = share.status;
      });
    }
    this.record(`${changeId}:${key}`, message);
  }

  finish(changeId: string, { status, reason, stuck }: Outcome, attempt = "") {
    const change = this.current(changeId);
    const names = change.review.accounts.filter(({ id }) => stuck.includes(id)).map(({ name }) => name);
    this.update((session) => {
      session.change!.status = status;
      session.change!.reason = reason;
    });
    const result = {
      live: "Live in every approved account.",
      rolled_back: "Rolled back. No account has the rule.",
      needs_attention: `Needs attention. These accounts still have the rule: ${names.join(", ")}.`,
    }[status];
    this.record(`${changeId}:finished:${attempt}`, result);
  }

  expire(changeId: string) {
    if (this.state.change?.id !== changeId || this.state.change.status !== "reviewed") return;
    this.update((session) => {
      session.change!.status = "expired";
    });
    this.record(`${changeId}:expired`, "Nobody approved this within 24 hours, so it expired.");
  }

  /** The Workflow itself died, so what is still shared is read from the platform. */
  async onWorkflowError(_name: string, workflowId: string, error: string) {
    const { change, platform } = this.state;
    if (change?.workflowId !== workflowId || (change.status !== "rolling_out" && change.status !== "removing")) return;
    const stuck = platform.accounts.filter(({ shares }) => shares.some(({ id }) => id === change.id)).map(({ id }) => id);
    this.update((session) => {
      for (const id of stuck) session.change!.shares[id] = "stuck";
    });
    this.finish(change.id, {
      status: stuck.length > 0 ? "needs_attention" : "rolled_back",
      reason: `The rollout stopped unexpectedly: ${error}`,
      stuck,
    }, workflowId);
  }

  // Internals

  /** Only an "answer" shows the model's own words. Everything about a rule or its result is written by code. */
  private async askModel(message: string): Promise<ChatMessage> {
    const run: RunModel = (input) => this.env.AI.run(MODEL, input as never);
    const answer = await draftRule(run, {
      history: this.state.messages,
      hosts: this.state.platform.accounts.flatMap(({ hosts }) => hosts),
      rule: this.state.change?.rule ?? null,
    });
    if (answer.kind === "answer") return { role: "assistant", text: answer.text };
    if (answer.kind === "explain") return { role: "gate", text: resultReply(message, this.state.change) };
    if (answer.kind === "invalid") {
      return {
        role: "gate",
        text: "That didn't become a valid rule. Try naming a site, path, method or country, and whether to block or challenge.",
      };
    }

    const { change } = this.state;
    if (isBusy(change)) return { role: "gate", text: "A new rule can't start until the current rollout is finished." };
    if (change?.status === "reviewed" && JSON.stringify(change.rule) === JSON.stringify(answer.rule)) {
      return { role: "gate", text: sameRuleReply(answer.rule) };
    }
    await this.startReview(answer.rule);
    return { role: "gate", text: draftedReply(this.state.change!) };
  }

  private async startReview(rule: Rule) {
    const previous = this.state.change;
    if (isBusy(previous)) throw new Error("Finish the current rollout before starting another change");

    const platform = new SimulatedPlatform(this.state.platform);
    const result = review(
      rule,
      this.state.platform.accounts.map((account) => ({ account, traffic: platform.recentTraffic(account.id) })),
    );
    const change: Change = {
      id: crypto.randomUUID(),
      rule,
      reading: toReading(rule),
      expression: toExpression(rule),
      review: result,
      overrides: {},
      status: "reviewed",
      reason: null,
      shares: {},
      workflowId: null,
    };
    this.update((session) => {
      session.change = change;
    });
    const failures = result.findings.filter(({ level }) => level === "fail").length;
    this.record(
      `${change.id}:reviewed`,
      `Reviewed: ${change.reading} ${failures === 0 ? "Passed." : `Failed ${failures} ${failures === 1 ? "check" : "checks"}.`}`,
      { rule, findings: result.findings },
    );

    if (previous?.status === "reviewed" && previous.workflowId) {
      await this.rejectWorkflow(previous.workflowId, { reason: "Replaced by a newer review" });
    }
    if (result.findings.some(({ level, overridable }) => level === "fail" && !overridable)) return;
    await this.startWorkflow({
      kind: "roll-out",
      changeId: change.id,
      plan: { shareId: change.id, rule, accounts: rolloutOrder(result) },
    });
  }

  private async startWorkflow(params: RolloutParams) {
    const workflowId = await this.runWorkflow("ROLLOUT", params);
    if (this.state.change?.id !== params.changeId) return;
    this.update((session) => {
      session.change!.workflowId = workflowId;
    });
  }

  private current(changeId: string): Change {
    const { change } = this.state;
    if (change?.id !== changeId) throw new Error("This change was replaced by a newer one");
    return change;
  }

  private update(edit: (session: Session) => void) {
    const next = structuredClone(this.state);
    edit(next);
    this.setState(next);
  }

  /** The only code that writes the log. It never edits an entry, and a retried step adds nothing. */
  private record(key: string, message: string, details?: unknown) {
    if (this.state.log.some((entry) => entry.key === key)) return;
    this.update((session) => {
      session.log.push({ key, at: new Date().toISOString(), message, ...(details !== undefined && { details }) });
    });
  }
}
