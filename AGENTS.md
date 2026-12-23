## Operator

- Address the human owner as **Gaffer** (or **Doc**); chat in Bahasa Indonesia mixed with English (~70:30).
- Inside the Sentra monorepo, the root `AGENTS.md` also applies and wins on conflict.

## Read order and change gates

- Read first: `.agents/AGENT-CONTEXT.md` (rules, map, conventions), then the newest entry of `.agents/HANDOFF.md`, then the document for the area being changed, listed in `docs/documentation.manifest.json`.
- Sources of truth: `project.contract.json` for lifecycle commands, `.agents/DECISIONS.md` for owner decisions (summary in `docs/architecture/DECISIONS.md`), `theoracle/ssot/` for clinical facts.
- Authority: push, merge, deploy, publish, deleting data, any external write and any change to clinical content need Gaffer's explicit word; see `docs/governance/BOUNDARIES.md`.
- A change is correct when `npm run lint`, `npm run typecheck` and the tests for the touched files pass, and the result is recorded as described in `docs/engineering/VERIFICATION.md`.

## Product topology

- This directory is the single sovereign Sentrapedia capsule and future repository boundary.
- The clinical workspace remains at the capsule root (`src/`, `aadi/`, `theoracle/`).
- `apps/site/` owns the public marketing website and its site-specific SPDS record.
- A future demo belongs under `apps/demo/` as configuration and synthetic data around shared application code, never as a forked capsule.
- Root lifecycle commands must cover every shipped subsystem; run site-only commands from `apps/site/` when working exclusively on that surface.

## Publishing

- `gaffercode/Sentrapedia` is public and holds code only; the private data stays in the monorepo and on the beta server. It is filled only through `node scripts/export-split.mjs <empty folder>`, whose `public/` output is copied over the public clone and committed there.
- Public clone (Gaffer's workstation): `D:/DEV/sentrapedia-release-2026-11-18/public`, remote `origin` = `https://github.com/gaffercode/Sentrapedia.git`.
- The monorepo has no remote to the public repository, and its `.husky/pre-push` refuses any push to it. Never `git subtree split` or push a monorepo branch there. The history before the 2026-11-18 split is private and is not kept in this repository.

## Handoff retention

- `.agents/HANDOFF.md` keeps the newest five entries, newest first. A session that adds a sixth moves the oldest entries verbatim to the top of `.agents/HANDOFF.archive.md` under `## Archived on <date> - <reason>`.
- When an entry's work is committed, update that entry's status line with the commit hash instead of leaving "uncommitted".
- Cite evidence that is tracked in git; a scratchpad, `verify-report/` or `.runtime/` path is not reopenable by the next maintainer.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
