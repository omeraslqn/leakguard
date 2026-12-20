# LeakGuard Privacy Policy

_Last updated: 19 December 2026_

LeakGuard checks an AI agent's response before it is posted to a Jira issue. If the response links to Confluence pages that the issue's audience cannot see, LeakGuard stops the comment. It runs entirely on Atlassian Forge and is built to collect as little data as possible.

## 1. What LeakGuard Reads

To make a decision, LeakGuard reads only:

- **The Jira issue key** passed in by your automation rule.
- **The agent response text**, only to find Confluence links in it. The response is processed in memory and is stored temporarily only when queued for administrative review. It is never written to audit records or app logs.
- **The project's permission scheme and the issue's viewers**, to work out who can see the issue. Viewer account IDs are used in memory for the permission checks below. They are never stored.
- **Confluence page IDs** taken from the links in the response.
- **Confluence read-permission checks**, which answer one question: can this viewer read this page? The answer is yes or no.

LeakGuard **never reads Confluence page content.** It never fetches page titles, bodies, comments, or attachments.

## 2. Where Data Is Stored

All data is stored in your site's Forge app storage (Forge KVS):

- **Audit records.** For each ALLOW, BLOCK, or HOLD decision, LeakGuard attempts to create one content-free record: a random UUID key, a timestamp, the issue key, the decision, a reason code, and the Confluence page IDs involved. Audit records never contain the response text, page titles, or rule names.
- **Hold drafts.** When a response is held for review, its text is stored encrypted with Forge's secret storage (`kvs.setSecret`) with a **24-hour TTL**, and is deleted earlier upon successful publication, rejection, or a blocking recheck (an uncertain `PUBLISH_UNKNOWN` outcome can retain the encrypted draft until the 24-hour TTL expires).
- **Hold status records.** Each hold also has a small status record: its ID, issue key, reason code, page IDs, timestamps, status, and—once resolved or uncertain—the resolving administrator's `resolvedBy` Atlassian account ID. This record does not contain the response text.

## 3. Zero External Egress: Runs on Atlassian

LeakGuard qualifies for **Runs on Atlassian**. All processing and storage happen inside Atlassian Forge.

- It makes no calls to external servers.
- It does not use third-party analytics, trackers, or AI/LLM services.
- It talks only to the Jira and Confluence APIs on your own site.

Your data never leaves Atlassian's infrastructure because of LeakGuard.

## 4. Personal Data

LeakGuard stores limited personal data within Atlassian Forge.

- **Administrator account IDs.** When an administrator publishes, rejects, or triggers a recheck that blocks a held response, or when publication has an uncertain outcome, the administrator's Atlassian account ID is stored in the hold status record for accountability. It is not displayed in the admin UI.
- **Temporary held responses.** Responses queued for review may contain personal information, including names, email addresses, or links. They are stored encrypted in Forge secret storage with a 24-hour TTL.
- **Viewer account IDs.** Used in memory for permission checks and not persisted as part of those checks.
- **Audit records and app logs.** Do not contain agent response text or administrator or viewer account IDs.

LeakGuard does not separately collect or store user profile names or email addresses.

An approved comment is posted under the approving administrator's own Jira identity.

## 5. Retention & Support Contact

| Data | How long it is kept |
| --- | --- |
| Hold drafts (encrypted response text) | 24-hour TTL; deleted earlier on publish, reject, or blocking recheck (`PUBLISH_UNKNOWN` may retain until TTL expiry). |
| Audit records and hold status records (including `resolvedBy` admin account IDs) | In your site's app storage until LeakGuard is uninstalled. |
| Viewer account IDs and permission-check results | Not stored. Used in memory for one check only. |

When LeakGuard is uninstalled, Atlassian deletes its app storage according to the Forge platform's data-retention rules.

**Questions or requests:** open an issue at `https://github.com/omeraslqn/leakguard/issues`, or contact us through the app's listing in the Atlassian Developer Console.
