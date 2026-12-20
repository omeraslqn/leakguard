# LeakGuard – Codegeist 2026

## Phase 2 status: Production v2.0.0 deployed · All P0s closed · live E2E verified
- **Production (2026-12-19):** v2.0.0 deployed with `forge deploy -e production`; `forge eligibility -e production` passed — **eligible for Runs on Atlassian**.
- **Core engine & HOLD lifecycle (`app/`):** Built on Atlassian Forge (`nodejs22.x`, UI Kit 2) with fail-closed link parsing, bounded Jira audience discovery, encrypted 24h HOLD review queue, and content-free UUID audit records.
- **Live E2E on `development` (no audience override):** ALLOW (public page, 1 comment), BLOCK (restricted page, 0 comments), HOLD (missing page, 0 comments, appears under *Needs review*), long-response BLOCK (restricted link at the very end, 0 comments), Admin UI (*Needs review*, *Recheck & Publish*, *Activity*, audit-key Copy), and Rovo explain (`leakguard-explain` returns `decision`, `reasonCode`, `event`, `recommendedAction`) all verified live.
- **Verification:** unit tests `node --test test/*.test.js` **77/77 pass**; `forge lint` 0 errors, 0 warnings; `forge eligibility -e production` passed (Runs on Atlassian).
- **Documentation:** [Installation Guide](docs/INSTALL.md) · [Devpost Overview](docs/DEVPOST.md) · [Demo Video Script](docs/VIDEO-SCRIPT.md) · [Privacy Policy](PRIVACY.md).

## Key decisions
- **Categories:** Apps for Software Teams + Best Agents (`rovo:agent` + `leakguard-explain`, which also returns a plain-English `recommendedAction`).
- **Permission check:** Path 1 only (`POST /wiki/rest/api/content/{id}/permission/check` via `asApp()`) against bounded company-managed Jira Software issue audience (`<1,000` directory, max 25 viewers, 5 pages, 50 checks, 5 concurrent, 18s budget).
- **Link-level enforcement:** Only Confluence URLs in the response are checked. Copied plain text or summaries without a Confluence URL are out of scope.
- **Fail-closed:** Unsupported/foreign/ambiguous Confluence links, unrendered smart values, missing/unverified permissions, or unverifiable audiences halt the rule (`BLOCK` or `HOLD`).
- **HOLD queue & audit:** Content-free UUID audit records (`audit:<ISO>:<issueKey>:<UUID>`); held text isolated in `kvs.setSecret()` with 24h TTL + `expiresAt`, atomic `hold-claim:` locks, `PUBLISH_UNKNOWN` state (surfaced in the Admin UI), and HOLD approval in two steps: the permission re-check runs via `asApp()` (the same Confluence permission-check pipeline as the original evaluation, re-run from scratch), then the approved comment is published as plain-text ADF under the approving admin's identity (`asUser()`). Automatic retries are disabled when publish status is unconfirmed (`PUBLISH_UNKNOWN`).
- **8 scoped permissions:** `storage:app`, `read:jira-work`, `read:jira-user`, `write:jira-work`, `read:project:jira`, `read:permission-scheme:jira`, `read:confluence-content.permission`, `read:confluence-content.all`. No `rovo:mcp`, no dev webtriggers, no `audience` override.
