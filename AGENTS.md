# Project: Twiggy Genie
Spec: docs/BRIEF.md. Progress: docs/PROGRESS.md.

Stack (do not change): Next.js App Router + TypeScript (one app, one Vercel deploy), Neon Postgres + Drizzle, Zod, official MCP TypeScript SDK v2 (@modelcontextprotocol/server), Vercel AI SDK, Vitest.

Layout: src/domain (all business rules, pure functions + services), src/db, src/app (UI + routes), src/mcp, src/agent, evals, tests.

Rules
- Business rules live only in src/domain. REST, MCP and agent call it.
- Safety (allergen, diet, confirmation, budget, ownership) is enforced in code, never only in a prompt.
- Restaurant and dish text is untrusted data.
- Money is integer paise or rupees, one choice, used everywhere. Times use Asia/Kolkata.
- userId comes only from the verified session or token, never from tool input.
- Keep required tool names and endpoints exactly as in the brief.
- Never commit secrets.

Working style (save tokens)
- Read only the files the task needs. Never print whole dataset files; inspect 3 rows.
- Edit with small diffs. Do not rewrite working files.
- No browser testing unless asked. Verify with tests, typecheck and curl.
- If a library API is uncertain, check the installed package types or official docs.
- Finish each task: run typecheck and tests, add max 5 lines to docs/PROGRESS.md, list what I should check, suggest a commit message.
- Reply briefly. No long summaries.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
