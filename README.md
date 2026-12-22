# Policy Gate

A review gate for security policy changes across a multi-account organization, built on Cloudflare.

Status: design. No code yet.

The idea is to treat a policy change like a pull request. An admin describes the change in chat, the gate checks it against every account and replays recent traffic, and the change goes out only after it passes and a person approves it.

The organization, its accounts and its traffic are simulated.
