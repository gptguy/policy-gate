# Policy Gate design

Status: approved.

Policy Gate reviews a new Web Application Firewall (WAF) rule before it is shared across a company's Cloudflare accounts. It shows which accounts would never receive the rule and what working traffic it would stop. Code decides. The model only drafts the rule and answers general questions.

The organization, accounts and traffic are simulated. The app runs locally and is not deployed.

## Flow

1. The admin describes a rule in chat. Llama 3.3 returns a draft, and code validates it.
2. The gate checks every account and replays its recent traffic.
3. The admin changes the draft, or overrides each failure with a written reason, then approves.
4. A Workflow shares the rule with the eligible account that has the least traffic, then the others one at a time. It checks each before moving on.

A rule has one action, `block` or `managed_challenge`, and at least one condition on host, path, method or country. All conditions must match. Code turns it into a Cloudflare expression and a plain-English reading, and the admin approves that reading.

## Gate

| Finding | Result |
| --- | --- |
| Invalid draft, unknown host, or no eligible account | Fail, no override |
| Account has its own account-level custom rules, so [the share would not apply](https://developers.cloudflare.com/fundamentals/organizations/policy-sharing/) | Fail |
| Account lacks the Enterprise WAF entitlement that sharing needs | Fail |
| `block` would stop more than 1% of the working requests to any one path | Fail |
| `block` would stop some, but no more than 1% on every path | Warn |
| `managed_challenge` would challenge any working requests | Warn |
| Rule matches no recent traffic in any account that would receive it | Warn |

"Working" means the request was served before the rule existed. That is a stand-in for legitimate traffic, and it can include attacks nobody caught.

The 1% is measured separately for each path on each host. A rule that stops every webhook from a payment provider fails, even if webhooks are a tiny part of the account's traffic. On a path with fewer than 100 requests, one stopped request is enough to fail.

Overriding an account failure leaves that account out and lists it as not covered. Overriding a traffic failure accepts the measured impact. The log keeps the rule, findings, reasons, approval and every rollout step. It is only ever added to. Resetting the demo starts a new session with an empty log.

## Rollout

- **Drift:** approval is tied to the exact rule and the account state that was reviewed. Every approved account is read again when the rollout starts, and each one again just before its share. If it changed, the rollout stops, removes any shares already made, and needs a new review. A button adds a local rule to any account, so this can be seen happening before approval or partway through a rollout.
- **Confirmation:** after sharing, the rollout reads the account back to confirm the rule applied. If it did not, the rollout rolls back.
- **Rollback trigger:** on any one path, the rule affects a share of working requests more than 1 percentage point above what the replay showed for that path. A path the replay never saw counts as 0%.
- **Failed rollback:** each removal is tried three times, and one failure does not stop the others. If a share remains, the change is marked "needs attention", the affected accounts are named, and new changes are refused until a retry succeeds.

A change ends as live, rolled back or needs attention. Sharing and removing are safe to repeat, because Workflows can retry a step.

## Where the model can be wrong

- **Malformed or invented values:** code checks every field and allows one retry, then asks the admin to rephrase.
- **A valid rule that means something else:** the code-written reading and the replay expose it.
- **False claims in chat:** the model cannot approve, override or share. Those are buttons handled by code. Code also writes the message that confirms a draft, and answers questions about a result by repeating the gate's findings. The model never sees those findings.

## Parts

- **Agent:** one Durable Object per browser session, using the Agents SDK. It holds the chat, simulated organization, changes and log.
- **Gate:** plain functions with no model or network access.
- **Simulated platform:** a separate module that applies Cloudflare's sharing limits itself. It has two demo controls: a button that adds a local rule to an account, and a switch that makes removing a share fail.
- **Workflow:** waits up to 24 hours for approval, then runs the rollout.
- **Page:** React chat beside the account results, with three example rules that work without the model or a Cloudflare login.

## Tests

- **Gate:** every row in the table, both sides of the 1% limit, and a low-traffic path that is blocked completely.
- **Drift:** before the first share and partway through the rollout.
- **Rollback trigger:** one low-traffic path is enough.
- **Failed rollback:** a share remains, new changes are refused, and a retry clears it.

## Limits and exclusions

- There are no logins, so the log cannot prove who acted. One admin can approve their own change, in line with Cloudflare's single organization role.
- Edits to shared rulesets are excluded because they reach every account at once and cannot be staged.
- Every zone in an eligible account is assumed to be on an Enterprise plan. Real account-level rulesets skip other zones.
- Gateway policies, IP and network conditions, regular expressions, `skip` rules, MCP and charts are left out.
