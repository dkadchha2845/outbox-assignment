# Repository Audit

Audit date: 2026-10-06 · Task 0.1 · Performed before any application code was written.

## Findings

| Item | Finding |
| --- | --- |
| Repository structure | Empty directory. No files, no subfolders. |
| Git | Not a git repository. `git init` is part of Task 1.1. |
| Existing frontend / backend | None. |
| Existing dependencies / lockfile | None. |
| Environment files | None. |
| Docker configuration | None. |
| Database configuration | None. |
| Tests / linting / TypeScript config | None. |
| Existing instructions to preserve | None in the repo. The assignment brief and the operating prompt are the only inputs. |

Nothing exists that could be overwritten, so scaffolding in Task 1.1 is non-destructive.

## Local toolchain

| Tool | Version | Note |
| --- | --- | --- |
| Node.js | v24.15.0 | Target `engines.node >= 22`. |
| npm | 11.12.1 | Only package manager installed, so the monorepo uses **npm workspaces**. |
| pnpm / yarn / bun | not installed | Not required. |
| Docker CLI | 29.7.2 | Context is `colima`. |
| Docker Compose | 5.5.0 | |
| Docker daemon | **not running** | `~/.colima/default/docker.sock` is missing. Colima must be started before Task 1.4. |
| git | 2.54.0 | |
| psql / redis-cli | not installed | Not required; we use `docker compose exec` for both. |
| Machine | arm64, 16 GB RAM | Elasticsearch needs roughly 1–2 GB; Colima's default 2 GB VM is too small. |
| Ports 3000, 4000, 5173, 5432, 6379, 9200 | free | |

## Figma access

- File: `kOTwGlESjijCYnMgtHfvfU`, starting node `59:4050`.
- The Figma MCP server rejects every call on this file with "you don't have edit access". The file is view-only and carries a note asking candidates not to request edit access.
- The file is publicly viewable in a browser. All seven frames were read that way on 2026-10-06 and are inventoried in [PRD.md](PRD.md#8-ui-inventory-from-figma).
- Consequence: exact tokens (hex values, pixel spacing, font names) cannot be pulled through the API. See the blocker below.

## Blockers and prerequisites

| # | Item | Needed by | Who |
| --- | --- | --- | --- |
| 1 | Start Docker: `colima start --cpu 4 --memory 6` | Task 1.4 | User |
| 2 | Google OAuth client ID and secret (redirect `http://localhost:4000/auth/google/callback`) | Task 4.1 live verification | User |
| 3 | Slack app client ID and secret, plus an HTTPS redirect URL (tunnel or local certificate) | Task 10.1 live verification | User |
| 4 | Exact Figma tokens: duplicate the file into your own drafts and share that link, which gives the MCP server edit access to the copy without requesting access to the original | Phase 13 | User (optional; the fallback is measuring from the browser view) |
| 5 | Ethereal account | Task 7.1 | Nobody; provisioned through Nodemailer's `createTestAccount()` |
