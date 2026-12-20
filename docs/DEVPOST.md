# LeakGuard

**Pre-publish link-level permission firewall for Jira Automation & Rovo AI responses.**

- **Category:** Apps for Software Teams
- **Bonus Prize:** Best Agents (`rovo:agent` + `leakguard-explain`, returning `decision`, `reasonCode`, `event`, and a plain-English `recommendedAction`)
- **Platform:** Atlassian Forge (`nodejs22.x`, UI Kit 2, Runs on Atlassian — zero external servers, zero external LLMs)
- **Status:** v2.0.0 deployed to the Forge `production` environment; `forge eligibility -e production` passes for Runs on Atlassian. 77/77 unit tests pass.

---

## Inspiration

When a Jira Automation rule triggers a Rovo Agent (`Use agent`) and posts `{{agentResponse}}` to a Jira issue, the agent runs in its own context. If the agent cites a restricted Confluence page—such as an incident post-mortem, security runbook, or executive note—anyone who can browse that Jira issue suddenly sees links to pages they were never meant to access.

This indirect permission escalation pattern in Atlassian Rovo makes teams hesitant to automate AI replies on customer-facing or cross-functional Jira projects. We built **LeakGuard** so teams can automate confidently with a deterministic, fail-closed link-level gate between `Use agent` and `Comment on work item`.

---

## What it does

LeakGuard inserts a single **`LeakGuard check`** action into Jira Automation rules right before `Comment on work item`:

1. **Pre-publish ALLOW / BLOCK / HOLD gate**
   - **`ALLOW` (`NO_LINKS` / `ALL_VISIBLE`):** Every extracted Confluence page on the site is verified readable by every active Atlassian user in the Jira issue's `BROWSE_PROJECTS` audience. The rule proceeds and posts the comment.
   - **`BLOCK` (`AUDIENCE_CANNOT_VIEW`):** At least one audience member lacks Confluence `read` permission on at least one linked page. LeakGuard returns a Forge `{ errors }` payload so the Automation rule stops immediately—zero comment posted.
   - **`HOLD` (Fail-closed uncertainty):** Any ambiguity—empty or unrendered `{{…}}` smart values (`EMPTY_AGENT_RESPONSE`, `UNRENDERED_SMART_VALUE`), oversized responses (`> 20,000` chars, `RESPONSE_TOO_LARGE`), unsupported Confluence URL formats (e.g., `/wiki/x/…` short links or `/l/` share links, `UNSUPPORTED_CONFLUENCE_URL`), foreign-host Confluence links (`FOREIGN_CONFLUENCE_URL`), unproven/incomplete issue audiences (`AUDIENCE_UNVERIFIED`), Confluence API errors/404s (`PERMISSION_UNVERIFIED`), or check budget limits (`CHECK_BUDGET_EXCEEDED`)—halts publication cleanly.

2. **Content-free UUID Audit Trail**
   - Each evaluation attempts to write a content-free record (`audit:<ISO-ms>:<issueKey>:<UUID>`) using `kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' })` and read-back deep verification (if the audit write or verification fails on `ALLOW`, LeakGuard flips the decision to `HOLD` with `AUDIT_FAILED`).
   - Audit records store only timestamps, issue keys, event types, decisions, reason codes, and numeric page IDs. By design they hold no agent text, page titles, or user emails.

3. **Encrypted HOLD Queue with Re-verification (Never Override)**
   - Holdable stops (`PERMISSION_UNVERIFIED`, `AUDIENCE_UNVERIFIED`, `CHECK_BUDGET_EXCEEDED`, `AUDIT_FAILED`, `INTERNAL_ERROR`) store the pending response in Forge's encrypted secret storage (`kvs.setSecret` with a 24-hour TTL) and metadata in `hold-meta:<holdId>`, protected by an atomic `hold-claim:<holdId>` lock (`FAIL_IF_EXISTS`). Input/format stops such as `UNSUPPORTED_CONFLUENCE_URL` and `FOREIGN_CONFLUENCE_URL` halt the rule immediately without queuing.
   - In the **`LeakGuard`** Jira Admin Page, administrators see held drafts under **Needs review** (never the raw agent text) and click **Recheck & Publish** or **Reject**. An **Activity** table lists recent decisions with shortened audit keys and one-click **Copy**; any `PUBLISH_UNKNOWN` hold is surfaced for manual reconciliation.
   - **Recheck & Publish never overrides a `BLOCK`:** it re-runs the full evaluation pipeline from scratch, verifies expiry immediately before publication, writes a `HOLD_PUBLISH_AUTHORIZED` audit record *before* posting, and publishes the exact evaluated text as plain-text ADF paragraphs via `asUser()`. Ambiguous publish failures (uncertain POSTs) enter `PUBLISH_UNKNOWN`: automatic retries are disabled when publish status is unconfirmed, and an admin reconciles manually.

4. **Rovo `LeakGuard` Explainer (`rovo:agent`)**
   - Users with access to the Jira issue can paste an audit key from a LeakGuard stop message into the **`LeakGuard`** Rovo Agent (`leakguard-explain` action).
   - After verifying `asUser()` issue visibility (and that the returned issue key matches the audit key's issue), LeakGuard returns the recorded `decision`, `reasonCode`, and `event` for `BLOCK`/`HOLD` stops, plus a new **`recommendedAction`**: a plain-English safe next step (e.g., "Replace the unsupported Confluence URL with a standard `/wiki/spaces/<KEY>/pages/<ID>` link" or "Open LeakGuard → Needs review to Recheck & Publish or Reject"). Unauthorized callers get a generic "unavailable" reply.

---

## Five hard questions, answered

**1. What if the agent leaks restricted text without a link?**
Not covered, by design. LeakGuard enforces at the **link level**: it checks every Confluence URL in the response. A paraphrase or pasted excerpt with no URL passes through. Detecting that would need content classification of restricted pages, which we chose not to do (no page text is read, stored, or sent anywhere). We state this boundary in the app, the install guide, and the video.

**2. How do you know who can see the Jira issue?**
We only accept an audience we can prove is complete; otherwise `HOLD` (`AUDIENCE_UNVERIFIED`):
- `user/permission/search` for `BROWSE_PROJECTS` on the issue must return fewer than 1,000 users. Inactive and app accounts are skipped; the rest must be unique `atlassian` accounts — any `customer` account → `HOLD`.
- The site directory must be under 1,000 accounts, and **every audience account must be in that directory Set** — any mismatch fails closed.
- The project's permission scheme must grant `BROWSE_PROJECTS` only to enumerable holders (groups, roles, users, …). `anyone`, `authenticated`, or `sd.customer.portal.only` grants → `HOLD`.
- More than 25 viewers → `HOLD` (`CHECK_BUDGET_EXCEEDED`).

**3. Why isn't built-in Automation enough?**
A `Use agent` step runs with the rule creator's permissions (Atlassian tracks this as **ROVO-837**), so the agent can cite pages the rule creator can read but issue viewers can't. Built-in rules have no step that checks a cited Confluence page against each Jira issue viewer. LeakGuard is that step: one action between `Use agent` and `Comment on work item`.

**4. What if permissions change between the check and the publish?**
`ALLOW`/`BLOCK` run immediately before the comment step, in the same rule execution. For `HOLD`, **Recheck & Publish** discards the old verdict and re-runs the full audience + page evaluation from scratch; it can never turn a `BLOCK` into a publish. An atomic `FAIL_IF_EXISTS` claim prevents double-publishing, expiry is checked again right before posting, and the comment is posted via `asUser()` as the approving admin. A permission change in the seconds between a check and its POST is not covered; we don't claim it is.

**5. What does Rovo actually add?**
The `LeakGuard` agent (`leakguard-agent`) and its `leakguard-explain` action turn a stopped rule into an answer: paste the audit key, get `decision`, `reasonCode`, `event`, and a **deterministic `recommendedAction`** — a fixed mapping keyed by `reasonCode`, not generated text. It checks `asUser()` that you can see the issue first, and never sees agent text or page content. The gate itself uses no LLM.

---

## How we built it

- **Forge Automation Action (`automation:actionProvider` + `action`):** `leakguard-check` accepts `issueKey` and `agentText` via a native UI Kit 2 configuration form (`AutomationConfigForm.jsx`) and outputs `{ decision, reasonCode }` on `ALLOW` or `{ errors }` on `BLOCK`/`HOLD`.
- **Fail-closed Confluence & Jira Permission Engine (`asApp()`):**
  - Resolves the install site host via `/rest/api/3/serverInfo` and parses links with a strict 2-format allowlist (`/wiki/spaces/<KEY>/pages/<id>` and `/wiki/pages/viewpage.action?pageId=<id>`).
  - Verifies bounded company-managed Jira Software issue audiences using `/rest/api/3/user/permission/search` (`maxResults=1000`), `/rest/api/3/users/search` (`maxResults=1000`), and project permission-scheme grants (`BROWSE_PROJECTS`), refusing `anyone` or `sd.customer.portal.only` holders and `customer` accounts.
  - Checks every `(page, user)` pair via `POST /wiki/rest/api/content/{id}/permission/check` within strict runtime guardrails: max **20,000** characters, max **5** Confluence pages, max **25** audience viewers, max **50** permission checks, max **5** concurrent requests, and an **18-second** evaluation deadline.
- **Jira Admin UI (`jira:adminPage` + `@forge/resolver`):** Built with `@forge/react` UI Kit 2 (`AdminPage.jsx`), gated server-side by `asUser()` `ADMINISTER`, `BROWSE_PROJECTS`, and `ADD_COMMENTS` checks.
- **Rovo Agent (`rovo:agent`):** `leakguard-agent` wired to `leakguard-explain` with `asUser()` issue-visibility enforcement.

---

## Challenges we ran into

- **Proving audience completeness:** Jira's permission search API filters candidates within a page window, so a short result list alone does not prove no other users can browse an issue. We combined directory bounds checks (`< 1,000` users), permission-scheme grant inspection, and explicit non-customer account checks—failing closed to `HOLD` (`AUDIENCE_UNVERIFIED`) whenever completeness cannot be proven.
- **Eliminating HOLD race conditions:** Naive read-check-write approval flows risk double-publishing or publishing after expiry. We added an atomic `FAIL_IF_EXISTS` claim key, pre-POST `HOLD_PUBLISH_AUTHORIZED` audit verification, immediate pre-POST expiry rechecks, and a `PUBLISH_UNKNOWN` state for ambiguous transport failures.
- **Mixed-link & smart-value edge cases:** Comma-joined URLs, unrendered `{{agentResponse.x}}` smart values, and short/share Confluence links required strict tokenization and fail-closed `HOLD` precedence even when valid public links appear in the same response.

---

## Best Agents Bonus

LeakGuard's Rovo integration is small on purpose: one agent, one action, one job — explain a stop.

- **`rovo:agent` (`leakguard-agent`, shown as "LeakGuard"):** a Rovo agent that takes an audit key from a LeakGuard stop message and explains it in plain English.
- **`leakguard-explain` action:** looks up the content-free audit record and returns `decision`, `reasonCode`, `event`, and `recommendedAction` for `BLOCK`/`HOLD` stops only.
- **Deterministic `recommendedAction`:** the safe next step comes from a fixed mapping keyed by `reasonCode` — no LLM, no guessing, nothing generated from page or agent content.
- **`asUser()` issue-visibility gating:** before answering, the action checks that the calling user can see the referenced Jira issue (`asUser()`) and that the issue key matches the one in the audit key. Anyone else gets a generic "unavailable" reply.
- **Why it fits:** the agent turns an opaque automation failure into an actionable answer, grounded only in the audit record, and does not expose restricted Confluence content or agent text.

---

## Accomplishments that we're proud of

- **Runs on Atlassian:** Pure Forge `nodejs22.x` + UI Kit 2 + Forge KVS/Secret storage with **8 scoped permissions** (`storage:app`, `read:jira-work`, `read:jira-user`, `write:jira-work`, `read:project:jira`, `read:permission-scheme:jira`, `read:confluence-content.permission`, `read:confluence-content.all`) and zero external servers or external AI calls.
- **Strict Fail-Closed Design:** Any error, missing scope, unverified audience, or ambiguous state halts the rule before the comment step; if a publish POST's outcome is uncertain, the hold enters `PUBLISH_UNKNOWN` rather than retrying.
- **Content-free audit & isolated HOLD drafts:** Audit records, logs, and the Admin UI are designed to contain no agent text; a held draft lives only in TTL-backed `kvs.setSecret` storage until it is published, rejected, or expired.
- **An explainer that tells you what to do next:** The Rovo agent doesn't just say *why* a rule stopped — it returns a plain-English `recommendedAction`.

---

## Scope & Honest Limitations

- **Company-managed Jira Software projects with bounded directories:** Designed for company-managed Jira Software projects with bounded user directories (`< 1,000` directory users, `<= 25` issue viewers) and explicit `BROWSE_PROJECTS` grants; Jira Service Management customer portals and `anyone` grants fail closed to `HOLD`.
- **Link-level enforcement only:** LeakGuard verifies Confluence page URLs in the response (up to 5 pages / 50 checks / 5 concurrent / 18s budget). Copied plain text or summaries of a restricted page that contain no Confluence URL are out of scope and are not detected.
- **Exact limits:** 20,000-character responses, 5 pages, 25 issue viewers, 50 permission checks, 5 concurrent requests, an 18-second budget, and a directory under 1,000 accounts. Anything beyond these fails closed to `HOLD`.
- **Plain-text ADF on HOLD publish:** Approved HOLD responses are published as plain-text ADF paragraphs (`asUser()`) rather than rich-text markup.
- **No external LLM:** LeakGuard's gate is purely deterministic; its Rovo Agent uses Forge's native `rovo:agent` runtime to explain recorded audit keys.

---

## What's next

- Support paginated directory/audience verification for larger enterprise sites (`>= 1,000` users).
- Add a guided one-click reconciliation for `PUBLISH_UNKNOWN` holds (they are already surfaced in the Admin UI today).
- Expand supported Confluence link formats (e.g., whiteboards, databases, and resolved `/wiki/x/` short links via Confluence APIs).
