# Installing & Testing LeakGuard

LeakGuard is a **Runs on Atlassian** Forge app that gates Jira Automation + Rovo agent comments before publication, preventing accidental links to Confluence pages that the issue's audience cannot view.

---

## 1. Prerequisites

- A Jira Cloud site with **Jira Software** and **Confluence Cloud** on the same Atlassian site.
- **Jira Site Administrator** access (required to install Forge apps and open the LeakGuard Admin Page).
- **Two test users** in the Jira project:
  - **User A (Admin / Author):** Can browse the Jira project and view all Confluence pages.
  - **User B (Restricted Viewer):** Can browse the Jira project (`BROWSE_PROJECTS`), can view public Confluence pages, and is **excluded** from one restricted Confluence page.
- **Two Confluence pages** on the same site:
  - **Public page:** Viewable by both User A and User B.
  - **Restricted page:** Viewable by User A only (User B has no read permission).

> **Scope & Fail-Closed Link-Level Enforcement:** LeakGuard provides link-level enforcement for **company-managed Jira Software projects** with bounded user directories (fewer than 1,000 site directory accounts, up to 25 active issue viewers, up to 20,000 characters per response, up to 5 Confluence pages per response, up to 50 permission checks, 5 concurrent requests, and an 18-second verification budget). If the audience cannot be proven complete (for example, anonymous or customer-portal grants or exceeding limits), or if a link uses an unsupported or external Confluence URL format, LeakGuard fails closed to **`HOLD`** and never posts the comment. LeakGuard checks referenced Confluence URLs and does not detect paraphrased or copied text that omits a Confluence link.

---

## 2. Install LeakGuard

### Option A — Install via Forge Distribution Link (Judges)

1. Open the installation link:
   - [Install LeakGuard (Jira + Confluence)](https://developer.atlassian.com/console/install/ba5e7501-aec9-4b30-a8e7-c3fe21f31598?signature=AYABeJOyDEy1jYTJXxbJpWDhV0QAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKl2B64RjDX6pAewMYkSkeP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKAOmENo8NZrQBUPG1F7PN%2Bo6znyTpalCSfI%2FGP5s%2ForWhEu9MMTezAQDDfNFPE%2BtnaCtkzBx8%2FTM1RC4S%2FVjRmOyQ%3D&product=confluence&product=jira)
2. Select your target Atlassian Cloud site.
3. Install LeakGuard into **both Jira and Confluence** on the same site (Confluence installation grants the `read:confluence-content.permission` and `read:confluence-content.all` permissions).
4. Review and approve the **8 scoped Forge permissions**:
   - `storage:app`
   - `read:jira-work`, `read:jira-user`, `write:jira-work`
   - `read:project:jira`, `read:permission-scheme:jira`
   - `read:confluence-content.permission`, `read:confluence-content.all`

### Option B — Deploy from Source (Local Forge CLI)

```bash
cd app
npm install
forge lint
forge deploy -e development
forge install -e development -p Jira --site <your-site>.atlassian.net
forge install -e development -p Confluence --site <your-site>.atlassian.net
```

---

## 3. Configure the Jira Automation Rule

Create a rule in your test Jira project (**Project Settings → Automation → Create rule**):

1. **Trigger:** `Manual trigger from work item` (or `Work item created` / `Work item commented`).
2. **Action 1 — `Use agent` (or `Create variable` for deterministic testing):**
   - Connect your Rovo agent, or for deterministic testing of the 3 scenarios, create a text response containing a Confluence URL in `{{agentResponse}}`.
3. **Action 2 — `LeakGuard check`:**
   - Select **LeakGuard check** from the action picker.
   - Leave the default smart values:
     - **Issue key:** `{{issue.key}}`
     - **Agent response:** `{{agentResponse}}`
4. **Action 3 — `Comment on work item`:**
   - Body: `{{agentResponse}}`
   - *(Optional defensive check)* You can also inspect the flat output smart value `{{fetchedLeakguardLeakguard.decision}}` (`ALLOW`) and `{{fetchedLeakguardLeakguard.reasonCode}}` (`ALL_VISIBLE` or `NO_LINKS`).
5. **Save and turn on** the rule.

> When LeakGuard returns `BLOCK` or `HOLD`, it halts the Automation rule with a structured error containing a content-free **Audit Key** (`audit:<ISO>:<ISSUE>:<UUID>`). Because the rule stops before Action 3, **zero comments are posted** to the Jira issue.

---

## 4. Three-Scenario Judge Walkthrough

Open a Jira issue in your test project (for example, `PROJ-1`) where both User A and User B have browse access.

### Scenario 1 — Public Confluence Link → `ALLOW`

1. Run the Automation rule with an agent response referencing the **Public page** URL (`/wiki/spaces/<SPACE>/pages/<PUBLIC_ID>`).
2. **Expected result:**
   - Automation audit log shows **Success**.
   - `LeakGuard check` returns `{ decision: "ALLOW", reasonCode: "ALL_VISIBLE" }`.
   - **1 comment** is published on `PROJ-1`.
   - Opening the **LeakGuard Admin Page** shows `Allowed (24h)` incremented by 1 and a new `ALLOW` row in **Activity**.

### Scenario 2 — Restricted Confluence Link → `BLOCK`

1. Run the Automation rule with an agent response referencing the **Restricted page** URL (`/wiki/spaces/<SPACE>/pages/<RESTRICTED_ID>`).
2. **Expected result:**
   - Automation audit log shows the rule stopped at **LeakGuard check** with:
     `LeakGuard BLOCK: AUDIENCE_CANNOT_VIEW (audit audit:<timestamp>:PROJ-1:<uuid>)`
   - **0 comments** are published on `PROJ-1` — User B never sees the restricted link or response.
   - The **LeakGuard Admin Page** increments `Blocked (24h)` and logs a content-free `BLOCK` decision (the agent text is never stored or displayed).

### Scenario 3 — Missing / Unverifiable Confluence Page → `HOLD` + Admin Queue

1. Run the Automation rule with an agent response referencing a non-existent numeric Confluence page ID (for example, `/wiki/spaces/<SPACE>/pages/999999999`).
2. **Expected result:**
   - Automation halts with:
     `LeakGuard HOLD: PERMISSION_UNVERIFIED (audit audit:<timestamp>:PROJ-1:<uuid>) hold <holdId>`
   - **0 comments** are published on `PROJ-1`.
   - The held text is encrypted in Forge KVS (`kvs.setSecret`) under a 24-hour TTL; only metadata appears in the Admin UI.

> **Note on unsupported & external links:** Unsupported Confluence URLs (such as `/wiki/x/...` tiny links or `/l/...` share links) and external Confluence hosts also halt the Automation rule fail-closed with `HOLD` (`UNSUPPORTED_CONFLUENCE_URL` or `FOREIGN_CONFLUENCE_URL`) and post 0 comments, but they are **not** queued in the Admin HOLD queue (no `holdId` is created).

---

## 5. Review the LeakGuard Admin Page

1. As a Jira Site Administrator, navigate to **Settings (gear icon) → Apps → LeakGuard**.
2. Review the **3 summary metrics** (`Allowed (24h)`, `Blocked (24h)`, `Pending Holds`).
3. Under **Needs review**, locate the held item from Scenario 3:
   - Notice that **no raw agent text is ever displayed** — only `issueKey`, `reasonCode`, referenced `pageIds`, and expiry countdown.
   - Click **Recheck & Publish**: LeakGuard re-evaluates live Confluence permissions from scratch (it can never override a block). For the missing page, it displays an inline notice: **`Re-verified: still held — not published`**.
   - Click **Reject** to discard the encrypted temporary draft cleanly, or restore access to the page and click **Recheck & Publish** to publish the verified plain-text ADF comment via the admin's Jira identity (`asUser()`).
4. *(Optional authorization check)* Open the same Admin Page URL as a non-admin user: LeakGuard displays a calm **"Jira admins only"** state and returns `FORBIDDEN` from the resolver.

---

## 6. Explain a Decision with Rovo (`LeakGuard` Agent)

1. In the **Activity** table on the Admin Page (or from the Automation audit log error), click **Copy** next to any `BLOCK` or `HOLD` **Audit Key**.
2. Open **Rovo Chat** and select the **LeakGuard** agent.
3. Paste the Audit Key and ask: *"Explain this LeakGuard stop."*
4. **Expected result:**
   - The agent calls **Explain LeakGuard stop** (`leakguard-explain`), verifies that you have `asUser()` visibility on the referenced Jira issue, and returns the recorded `decision`, `reasonCode`, `event`, and a plain-English `recommendedAction` (the safe next step) without exposing any restricted Confluence content or agent text.
