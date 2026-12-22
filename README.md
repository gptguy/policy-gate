# Policy Gate

Policy Gate reviews a firewall rule before it is shared across a company's Cloudflare accounts. You describe a rule in chat. The gate then shows which accounts would never receive it and which working traffic it would block. Once you approve it, the rule goes to one account at a time and is removed again if something goes wrong.

Llama 3.3 drafts the rule and answers general questions. Ordinary code makes every pass or fail decision, and answers questions about a result by repeating what the gate found.

**The organization, its accounts and its traffic are simulated.** Nothing here changes real firewall settings. The sharing limits it applies come from [Cloudflare's policy sharing docs](https://developers.cloudflare.com/fundamentals/organizations/policy-sharing/).

## Demo

![A login rule drafted in chat, then a rollout that stops and rolls back when an account changes](docs/demo.gif)

## Run it

You need Node.js 22.19 or later.

```sh
npm install
npm run dev
```

Open the address it prints, usually http://localhost:5173. This needs no Cloudflare login.

To use the chat as well, stop the server, sign in once and start it with the model connected:

```sh
npx cf auth login
npm run dev:ai
```

| | Without a login | With a login |
| --- | --- | --- |
| Three example rules | Yes | Yes |
| Gate, overrides, rollout, drift and rollback | Yes | Yes |
| Tests | Yes | Yes |
| Asking in chat why an account failed | Yes | Yes |
| Drafting rules and other questions in chat | No | Yes |

Workers AI has no local version, so chat messages go to your Cloudflare account and count toward its [Workers AI usage](https://developers.cloudflare.com/workers-ai/platform/pricing/). Everything else runs on your machine.

## Three things to try

Every review fails for two accounts: Payments has its own rules, and Outlet lacks the entitlement that sharing needs. To continue past a failure, type a reason under it. Select **Reset demo** before each one.

1. **A rule that would break payments.** Select **Block every POST from outside the US and Canada**. It fails because it would block all 38 of the payment provider's webhooks, out of more than 50,000 requests to the store.
2. **An account that changes after review.** Select **Block WordPress admin probes**, give the two reasons and approve. While it rolls out, select **Add local rule** next to Online store. The rollout stops before that account and removes the rule from the others.
3. **A rollback that fails.** Tick **Make removing a share fail**. Select **Block foreign calls to the orders API**, give the two reasons and approve. A new partner's orders get blocked, the rollback fails, and the page names the accounts that still have the rule. Untick the box and select **Try the removal again** to clear them.

## How it works

| Part | File |
| --- | --- |
| Rule format, Cloudflare expression and plain-English reading | `src/rule.ts` |
| Pass, fail and warn decisions | `src/gate.ts`, `src/traffic.ts` |
| Rollout, drift checks and rollback | `src/rollout.ts` |
| Simulated Cloudflare accounts | `src/platform.ts`, `src/seed.ts` |
| Model prompt and draft checks | `src/draft.ts` |
| Chat messages written by code | `src/replies.ts` |
| Session state, stored in a Durable Object with the Agents SDK | `src/agent.ts` |
| Approval wait and durable rollout steps, using Cloudflare Workflows | `src/workflow.ts` |
| React page | `src/client/` |

[DESIGN.md](DESIGN.md) explains the decisions and what was left out.

## Tests

```sh
npm test
npm run typecheck
```

The failed-rollback test makes the simulated platform refuse a removal, so error traces in its output are expected.

## Prompts

[PROMPTS.md](PROMPTS.md) has the main prompts used to build this, word for word. The opening brief and some of my messages were drafted with Claude in a separate planning chat, which also reviewed the build and made the last small fixes.
