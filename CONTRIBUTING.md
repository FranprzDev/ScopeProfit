# Contributing to ScopeProfit

Thanks for taking the time to improve ScopeProfit. This guide covers the local setup, the checks a change must pass and the review expectations. Read [AGENTS.md](AGENTS.md) first: it documents the repository conventions and the security invariants that every pull request must preserve.

## Before you start

- Open an issue for an idea, a bug or a design change before writing a large patch, so the approach can be agreed first.
- Keep one concern per pull request. Do not mix a security fix with a refactor, a migration or copy changes.
- Write code, repository documentation and commit messages in English.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- Report security problems privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Local setup

ScopeProfit needs Node 22, pnpm and PostgreSQL. The [README](README.md) walks through the full quick start. From a fresh clone:

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# Set DATABASE_URL to a disposable PostgreSQL database and generate ENCRYPTION_KEY.
pnpm --filter @scopeprofit/contracts run build
pnpm run db:migrate
```

Use a disposable database for the checks below. Never point local tests at production data or a shared database. `pnpm install` also installs a Husky `pre-commit` hook that formats staged files with Prettier and lints them with ESLint for the workspace they belong to.

## Checks before opening a pull request

Run the checks that match the packages you touched:

```bash
pnpm run check
pnpm --filter @scopeprofit/contracts run build
pnpm --filter @scopeprofit/contracts run lint
pnpm --filter @scopeprofit/api run lint
pnpm --filter @scopeprofit/api run typecheck
pnpm --filter @scopeprofit/api run test:unit
pnpm --filter @scopeprofit/api run test:integration
pnpm --filter @scopeprofit/api run test:mcp
pnpm --filter @scopeprofit/api run test:e2e
pnpm --filter @scopeprofit/landing run lint
pnpm --filter @scopeprofit/landing run typecheck
pnpm --filter @scopeprofit/landing run test:unit
pnpm --filter @scopeprofit/landing run build
pnpm --filter @scopeprofit/landing run test:smoke
pnpm --filter @scopeprofit/mcp-worker run lint
pnpm --filter @scopeprofit/mcp-worker run typecheck
pnpm --filter @scopeprofit/mcp-worker run build
pnpm --filter @scopeprofit/mcp-worker run test
```

`pnpm run check` runs `format:check`, `docs:check`, `lint` and `typecheck` across the workspace. The two CI pipelines run the same checks in a fast `quality` job before the slower test job.

The integration, MCP and end-to-end tests need `DATABASE_URL` pointing at a disposable PostgreSQL database; when it is missing they are skipped. They use only local fakes and loopback servers: do not call paid AI providers or scan third-party deployments while reviewing. Look at the rendered PDF, DOCX or DOCX-wrapped quote output when you change document rendering.

## What reviewers look for

- Reuse the existing services, validators, Prisma enums and contracts. Domain validation belongs in backend services so the MCP, HTTP, CLI and background paths enforce the same rules.
- Keep tool descriptions and annotations accurate: a tool that can persist a document is not purely read-only, and approval is separate from delivery.
- Preserve optimistic locking, project lifecycle locks (approved, delivered and archived), source-quote validation and SSRF protections for image URLs.
- Quote failures must name the exact problem and must not leave partial writes behind.
- Tests should prove behavior deterministically without LLM mocks. Prefer concrete checks of the rule you changed.
- Update the README, `docs/mcp.md` or the landing docs when user-visible behavior or limits change.

## Commits and pull requests

Make small commits with clear English messages, preserve a linear history and describe in the pull request what changed, why, its impact and the checks you ran. State any check you could not run and why instead of presenting a skipped check as passing.
