import { describe, expect, it } from "vitest";
import { draftRule } from "../src/draft";
import { openFailures, review } from "../src/gate";
import { SimulatedPlatform, type Account } from "../src/platform";
import { ruleSchema, toExpression, toReading, type Rule } from "../src/rule";
import { examples, seedPlatform } from "../src/seed";
import type { Traffic } from "../src/traffic";

const blockForeignPosts: Rule = {
  action: "block",
  host: null,
  path: null,
  method: "POST",
  country: { op: "not_in", codes: ["US", "CA"] },
};

const account = (changes: Partial<Account> = {}): Account => ({
  id: "a",
  name: "Account A",
  hosts: ["a.example"],
  entitled: true,
  localRules: [],
  shares: [],
  ...changes,
});

const post = (path: string, country: string, count: number, served = true): Traffic => ({
  host: "a.example",
  path,
  method: "POST",
  country,
  count,
  served,
});

const levels = (rule: Rule, traffic: Traffic[], changes?: Partial<Account>) =>
  review(rule, [{ account: account(changes), traffic }]).findings.map(({ id, level, overridable }) => [id, level, overridable]);

describe("traffic", () => {
  it("fails when a low-traffic path is blocked completely", () => {
    const traffic = [post("/", "US", 1_000_000), post("/webhooks/payments", "IE", 3)];
    expect(levels(blockForeignPosts, traffic)).toEqual([["a:traffic", "fail", true]]);
  });

  it("warns at exactly 1% of a path and fails just above it", () => {
    expect(levels(blockForeignPosts, [post("/login", "US", 9900), post("/login", "PH", 100)])).toEqual([["a:traffic", "warn", false]]);
    expect(levels(blockForeignPosts, [post("/login", "US", 9899), post("/login", "PH", 101)])).toEqual([["a:traffic", "fail", true]]);
  });

  it("does not let one path's traffic hide another's", () => {
    const { findings } = review(blockForeignPosts, [
      { account: account(), traffic: [post("/busy", "US", 50_000), post("/busy", "FR", 1), post("/quiet", "FR", 5)] },
    ]);
    expect(findings[0].message).toContain("/quiet");
    expect(findings[0].message).not.toContain("/busy");
  });

  it("only warns for a challenge", () => {
    expect(levels({ ...blockForeignPosts, action: "managed_challenge" }, [post("/login", "PH", 50)])).toEqual([["a:traffic", "warn", false]]);
  });

  it("ignores requests that were not working anyway", () => {
    expect(levels(blockForeignPosts, [post("/login", "RU", 500, false), post("/login", "US", 10)])).toEqual([]);
  });

  it("warns when the rule matches nothing", () => {
    expect(levels(blockForeignPosts, [post("/login", "US", 10)])).toEqual([["no-match", "warn", false]]);
  });
});

describe("accounts", () => {
  it("fails an account with its own rules and one without the entitlement", () => {
    const eligible = { account: account({ id: "b", name: "Account B" }), traffic: [post("/", "FR", 1, false)] };
    const ids = (changes: Partial<Account>) =>
      review(blockForeignPosts, [{ account: account(changes), traffic: [] }, eligible]).findings.map(({ id, level }) => [id, level]);
    expect(ids({ localRules: [{ id: "1", description: "Local" }] })).toEqual([["a:local-rules", "fail"]]);
    expect(ids({ entitled: false })).toEqual([["a:entitlement", "fail"]]);
  });

  it("cannot be overridden when no account is eligible or the host is unknown", () => {
    const none = review(blockForeignPosts, [{ account: account({ entitled: false }), traffic: [] }]).findings;
    expect(openFailures(none, { "a:entitlement": "ok", "no-eligible-account": "ok" }).map(({ id }) => id)).toEqual(["no-eligible-account"]);
    const unknown = review({ ...blockForeignPosts, host: "typo.example" }, [{ account: account(), traffic: [] }]).findings;
    expect(openFailures(unknown, { "unknown-host": "ok" }).map(({ id }) => id)).toEqual(["unknown-host"]);
  });

  it("needs a real reason for an override", () => {
    const { findings } = review(blockForeignPosts, [{ account: account(), traffic: [post("/login", "PH", 5)] }]);
    expect(openFailures(findings, {})).toHaveLength(1);
    expect(openFailures(findings, { "a:traffic": "   " })).toHaveLength(1);
    expect(openFailures(findings, { "a:traffic": "We are closing that office" })).toHaveLength(0);
  });
});

describe("drafts", () => {
  const valid = { action: "block", host: null, path: { op: "is", value: "/login" }, method: "POST", country: null };

  it("rejects invalid and invented values", () => {
    expect(ruleSchema.safeParse(valid).success).toBe(true);
    for (const bad of [
      { action: "skip" },
      { path: { op: "matches", value: "/login" } },
      { path: { op: "is", value: '/x") or (true' } },
      { country: { op: "in", codes: ["UK"] } },
      { asn: 13335 },
      { path: null, method: null },
    ]) {
      expect(ruleSchema.safeParse({ ...valid, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("retries a bad draft once, then gives up", async () => {
    const answers = (...replies: unknown[]) => {
      let calls = 0;
      return { run: async () => ({ response: replies[calls++] }), calls: () => calls };
    };
    const context = { history: [{ role: "user" as const, text: "block /login" }], hosts: [], rule: null };
    const fixed = answers({ kind: "draft", reply: "", rule: null }, { kind: "draft", reply: "Our rule is set", rule: valid });
    expect(await draftRule(fixed.run, context)).toEqual({ kind: "draft", rule: valid });
    const broken = answers("not json", { kind: "draft", reply: "", rule: { ...valid, action: "deny" } }, { kind: "draft", reply: "", rule: valid });
    expect(await draftRule(broken.run, context)).toEqual({ kind: "invalid" });
    expect(broken.calls()).toBe(2);
  });

  it("writes the expression and the reading from the same rule", () => {
    const rule: Rule = { ...blockForeignPosts, path: { op: "starts_with", value: "/login" } };
    expect(toExpression(rule)).toBe(
      '(starts_with(http.request.uri.path, "/login")) and (http.request.method eq "POST") and (not ip.src.country in {"US" "CA"})',
    );
    expect(toReading(rule)).toBe(
      "Block POST requests to paths starting with /login on every host, from every country except United States (US) and Canada (CA).",
    );
  });
});

describe("examples", () => {
  it("fails on the payment webhook, which is a tiny share of the store's traffic", () => {
    const state = seedPlatform();
    const platform = new SimulatedPlatform(state);
    const accounts = state.accounts.map((item) => ({ account: item, traffic: platform.recentTraffic(item.id) }));
    const { findings } = review(examples.find(({ id }) => id === "posts")!.rule, accounts);
    expect(findings.find(({ id }) => id === "store:traffic")).toMatchObject({
      level: "fail",
      message: "Online store: this would block 38 of 38 working requests to shop.example/webhooks/payments (100%).",
    });
  });
});
