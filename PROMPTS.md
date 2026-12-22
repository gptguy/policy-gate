# Prompts

The main prompts I gave Claude Code to build this, word for word and in order. A few small late fixes, to the chat prompt and these files, are not included.

## 1. Opening brief

````text
Use the grilling skill to grill me on the design of Policy Gate. Don't write any code until I confirm we've settled the design.

(I drafted this brief with Claude in an earlier planning chat. Treat it as a starting point and challenge any of it.)

## What this is
The optional assignment for a Cloudflare job application: build a small AI-powered app on Cloudflare and share the GitHub repo plus the prompt history. AI-assisted coding is encouraged. It must include:
- an LLM (they recommend Llama 3.3 on Workers AI)
- workflow or coordination (they recommend Workflows, Workers or Durable Objects)
- user input by chat or voice
- memory or state

The role is on the team behind Cloudflare Organizations, which is also building a policies platform. The reader will be a senior engineer, so I want something small and sharp that I can defend in an interview.

## The idea
A review gate for security policy changes across a company with many Cloudflare accounts. A policy change is treated like a pull request:
1. An admin describes the change in chat, and the agent drafts a structured policy.
2. The gate checks it against every account for conflicts and replays recent traffic to show what it would have blocked.
3. It returns pass or fail with reasons. Ordinary code decides; the model only drafts and explains.
4. The admin fixes it or approves it. It goes to one account first, then the rest, and rolls back if it blocks too much.

One real limit behind it: Cloudflare's docs say a shared WAF custom ruleset isn't applied to a destination account that already has its own account-level custom rules, until those rules are removed. Check this yourself: https://developers.cloudflare.com/fundamentals/organizations/policy-sharing/

## Starting assumptions, all open to challenge
- TypeScript, the Agents SDK with a React chat, Cloudflare Workflows for approval and rollout, Durable Object storage for state, and Llama 3.3 on Workers AI.
- The organization, accounts and traffic are simulated, and the README says so plainly.
- No logins and no changes to real firewall settings. The demo is public, so model usage needs a cap.

## Branches I want pressed hard
- what fails a policy outright and what only warns
- who can override a failed check, and what gets recorded
- what triggers a rollback, and what happens if the rollback fails
- what happens if account state changes between review and rollout
- where the model can be wrong, and how the code catches it
- what to leave out so this stays small

## Ground rules
- Look facts up in the current Cloudflare docs instead of asking me or relying on memory. The decisions are mine.
- Keep my prompts and answers exactly as I wrote them. They'll be submitted as the prompt history, so don't tidy or rewrite them.
- If I bring up my employer's internal details, pay or other job applications, warn me, because this thread will be shared.
- When the design is settled, write it up briefly in DESIGN.md for me to approve before you start building.
- Ask me before you deploy anything, make the repo public, or change anything else in my Cloudflare account.

Start with round one.
````

## 2. Answers to the first round of design questions

````text
Yes to Q1, Q2, Q3, Q5 and Q8. Changes:

Q4: keep the typed form, but only host, path, method and country. Drop ASN and IP ranges.
Q6: one admin, no role switch. Cloudflare only has Super Administrator today, so I won't invent an approver. An override needs a written reason.
Q7: yes, a separate module, but keep it small. One switch to make removing a share fail is enough.

Keep it small: no logins, Gateway policies, edits to shared rulesets, MCP or charts. Test the gate, drift and the failed rollback.

Only ask me another question if something here contradicts itself or blocks the build. Otherwise write a one-page DESIGN.md for me to approve.
````

## 3. Design approval and two changes

````text
looks good, approved. two things to change first:

the 1% should be per path, not the whole account. if a rule kills every webhook from our payment provider that's a fail, even if it's barely any traffic. same for rollback

also give me a button to add a local rule to an account after review, i want to see the drift check actually catch it

update the design doc and start building. show me it running locally before we talk deploy
````

## 4. Change of plan, sent during the build

````text
change of plan, we're not deploying this. they only ask for the github repo so it just needs to run locally

 drop the usage caps, both of them. they were only there for a public demo

in the readme give me setup steps someone can follow in a couple of minutes, and say which parts work without a cloudflare login. leave a spot for a short screen recording, i'll record it myself

when it's running, walk me through these three:
1. a rule that fails because it kills the payment webhook
2. me adding a local rule after review and drift stopping the rollout
3. a rollback that fails and tells me which account still has the rule

don't add anything that's not in the design doc. if something's taking too long, tell me what you'd cut
````

## 5. Chat fixes and publishing

````text
rules mostly come out right but two things are off:

- block logins from outside the US and Canada asks me for a hostname instead of drafting. host is optional, and logins just means POST /login
- why did Payments fail? gets a made up reason. it should repeat what the gate found, nothing else

also when it drafts a rule, show a message from code, not the model. it says "our rule is set" before i've approved anything

then add PROMPTS.md with the opening brief and all my messages word for word, and put this in the readme: The "opening brief and some of my messages were drafted with Claude in a separate planning chat, which also reviewed the build"

rerun the tests, commit and push. keep the repo private for now
````
