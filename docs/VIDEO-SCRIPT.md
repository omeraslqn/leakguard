# LeakGuard — Demo Video Script (4:15)

**Format:** Clean screen capture of Jira, Confluence, and Rovo Chat. Voiceover only; minimal on-screen captions.
**Audio:** Original voiceover or royalty-free ambient bed. No licensed music, no third-party marks.
**Tone:** Calm, plain, confident. Short sentences. No jargon on screen without a reason.

| Time | Chapter |
|---|---|
| 0:00–0:20 | Problem |
| 0:20–0:45 | How it works |
| 0:45–1:15 | ALLOW |
| 1:15–1:55 | BLOCK |
| 1:55–2:40 | HOLD + Recheck & Publish |
| 2:40–3:20 | Rovo agent: explain + safe next step |
| 3:20–3:55 | Architecture & security |
| 3:55–4:15 | Impact |

---

## 0:00–0:20 | Problem

**Visual:** Title card "LeakGuard". Simple three-step diagram: Rovo agent → restricted Confluence link → Jira comment everyone can see.

**Voiceover:**
> "Automation can now write replies for you. But an agent can link to a Confluence page that some people on that Jira issue aren't allowed to open. Once the comment is posted, it's too late. LeakGuard checks first."

## 0:20–0:45 | How it works

**Visual:** Automation rule with three steps: *Use agent* → **LeakGuard check** → *Comment on work item*. Three labels appear: ALLOW, BLOCK, HOLD.

**Voiceover:**
> "You add one step, right before the comment. LeakGuard reads every Confluence link in the reply and asks Confluence whether everyone who can see this issue can see those pages. Then it decides: allow it, block it, or hold it for a person to review."

## 0:45–1:15 | ALLOW

**Visual:** Run the rule with a public page link. Automation log shows **ALLOW · ALL_VISIBLE**. Refresh the issue: one comment.

**Voiceover:**
> "Here the agent links a public page. Everyone on the issue can open it, so LeakGuard allows it, and the comment appears as usual."

## 1:15–1:55 | BLOCK

**Visual:** Briefly show the restricted page's permissions (second viewer excluded). Run the rule with that link. Log shows the rule stopped: **BLOCK · AUDIENCE_CANNOT_VIEW** and an audit key. Refresh the issue: no new comment. Then repeat with a long reply where the restricted link is the very last line: still blocked.

**Voiceover:**
> "Now the agent links a restricted page that one viewer can't open. LeakGuard stops the rule right here. No comment is posted. Even when that link is buried at the end of a long reply, it's still caught. Every stop gets an audit key, and the audit record is designed to hold no reply content."

## 1:55–2:40 | HOLD + Recheck & Publish

**Visual:** Run the rule with a link to a page that can't be verified. Log shows **HOLD**. Open **LeakGuard** in Jira admin. Show the **Needs review** heading with the held item (issue, reason, expiry; no reply text). Click **Recheck & Publish**. Inline note: still held, not published. Scroll to the **Activity** table (it shows the latest 25 visible records): shortened audit key with a one-click **Copy**.

**Voiceover:**
> "When LeakGuard can't be sure, it doesn't guess. It holds. The draft waits under Needs review for up to 24 hours, and nothing is posted. An admin can press Recheck & Publish. That runs every check again from scratch. If the page is still unverifiable, it stays held. Below, Activity lists the latest 25 visible decisions. Copy an audit key with one click."

## 2:40–3:20 | Rovo agent: explain + safe next step

**Visual:** Rovo Chat, **LeakGuard** agent. Paste the copied key. Ask: *"Why did this stop?"* Answer shows the decision, reason, and a short **recommended action** in plain English.

**Voiceover:**
> "Paste that key into the LeakGuard agent in Rovo and ask why. It first confirms you can see the issue. Then it tells you what happened, and what to do next, in plain English. For example: replace the unsupported link, or open Needs review. No restricted text. No guessing."

## 3:20–3:55 | Architecture & security

**Visual:** One clean slide, four lines:
1. Link-level checks: Confluence links only
2. Bounded by design: under 1,000 directory accounts · 25 viewers · 5 pages · 50 checks · 5 concurrent · 18 s budget
3. Content-free UUID audits · drafts in `kvs.setSecret` · atomic claim locks
4. Runs on Atlassian · 8 scoped permissions

**Voiceover:**
> "LeakGuard checks Confluence links. Copied text without a link is out of scope. It's built for company-managed projects within clear limits: under a thousand directory accounts, 25 viewers, 5 pages, 50 checks, 5 at a time, and an 18-second budget. Go past a limit and it holds instead of guessing. Audit records are designed to hold no content. Drafts sit in Forge's encrypted secret storage, with atomic locks, and automatic retries are disabled when publish status is unconfirmed. It all runs on Atlassian with eight scoped permissions. No external servers."

## 3:55–4:15 | Impact

**Visual:** Admin page beside a green ALLOW comment and a blocked entry in Activity. Closing card: **LeakGuard — Safe AI automation for software teams.**

**Voiceover:**
> "Teams shouldn't have to choose between AI automation and keeping pages private. LeakGuard lets safe replies through, stops risky ones, and leaves a clear record. That's LeakGuard."
