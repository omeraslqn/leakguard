'use strict';
const api = require('@forge/api');
const { evaluate } = require('./engine');
const { writeAudit, readAudit } = require('./audit');
const { createHold } = require('./hold');

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const AUDIT_KEY_RE = /^audit:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z):([A-Z][A-Z0-9_]*-\d+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const ALLOWED_EXPLAIN_EVENTS = new Set([
  'CHECK', 'HOLD_PUBLISHED', 'HOLD_BLOCKED', 'HOLD_STILL_HELD', 'HOLD_PUBLISH_UNKNOWN', 'HOLD_REJECTED', 'HOLD_EXPIRED', 'HOLD_PUBLISH_AUTHORIZED',
]);
const EVENT_RECOMMENDED_ACTIONS = {
  HOLD_PUBLISH_UNKNOWN: 'Comment publication status could not be confirmed. Check the Jira issue before manually reposting; automatic retries are disabled to prevent duplicate comments.',
  HOLD_EXPIRED: 'This held draft expired after 24 hours and was discarded. Re-run the Automation rule if a new response is needed.',
  HOLD_REJECTED: 'This held draft was rejected by an administrator and discarded. Re-run the Automation rule if a new response is needed.',
};
const RECOMMENDED_ACTIONS = {
  AUDIENCE_CANNOT_VIEW: 'Grant Confluence read access for the linked page(s) to all issue viewers, or remove the restricted link from the draft.',
  PERMISSION_UNVERIFIED: 'Verify the linked Confluence page exists and is accessible, then open LeakGuard -> Needs review to Recheck & Publish or Reject.',
  AUDIENCE_UNVERIFIED: 'Confirm the Jira project uses a supported permission scheme without anonymous or portal-only access and a bounded directory (<1,000 users), then open LeakGuard -> Needs review to Recheck & Publish or Reject.',
  CHECK_BUDGET_EXCEEDED: 'Reduce the number of Confluence links (max 5) or issue viewers (max 25), or open LeakGuard -> Needs review to Recheck & Publish or Reject.',
  UNSUPPORTED_CONFLUENCE_URL: 'Replace the unsupported Confluence URL (such as /wiki/x/ or /l/ share links) with a standard /wiki/spaces/<KEY>/pages/<ID> URL.',
  FOREIGN_CONFLUENCE_URL: 'Remove the external-site Confluence URL or replace it with a page on this site.',
  EMPTY_AGENT_RESPONSE: 'Ensure the agent step produces a non-empty response before running LeakGuard check.',
  UNRENDERED_SMART_VALUE: 'Check the Automation rule configuration so all smart values (such as {{agentResponse}}) render before LeakGuard check.',
  RESPONSE_TOO_LARGE: 'Shorten the agent response to 20,000 characters or fewer.',
  BAD_INPUT: 'Verify the Automation rule passes a valid Jira issue key (e.g., {{issue.key}}).',
  AUDIT_FAILED: 'Retry the check or open LeakGuard -> Needs review to Recheck & Publish or Reject.',
  INTERNAL_ERROR: 'Open LeakGuard -> Needs review to Recheck & Publish or Reject, or inspect Forge logs if the error persists.',
};
const ALLOWED_REASON_CODES = new Set(['NO_LINKS', 'ALL_VISIBLE', ...Object.keys(RECOMMENDED_ACTIONS)]);

// Automation action. BLOCK/HOLD -> { errors } so the rule stops; ALLOW -> flat outputs.
exports.check = async (payload) => {
  const p = (payload && (payload.inputs || payload)) || {};
  const { issueKey, agentText } = p;
  const safeIssueKey = typeof issueKey === 'string' && ISSUE_KEY_RE.test(issueKey) ? issueKey : 'INVALID-0';

  let result;
  try {
    result = await evaluate({ issueKey, agentText });
  } catch (e) {
    result = { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds: [] };
  }

  let auditKey = null;
  try {
    // P0-8: never persist user-supplied ruleName or raw invalid issueKey.
    const { key } = await writeAudit({
      issueKey: safeIssueKey,
      event: 'CHECK',
      decision: result.decision,
      reasonCode: result.reasonCode,
      pageIds: result.pageIds || [],
      rule: null,
    });
    auditKey = key;
  } catch (e) {
    // audit failure must never become ALLOW
    if (result.decision === 'ALLOW') result = { ...result, decision: 'HOLD', reasonCode: 'AUDIT_FAILED' };
  }

  let holdId = null;
  if (result.decision === 'HOLD') {
    try {
      const hold = await createHold({ issueKey: safeIssueKey, agentText, result, auditKey });
      holdId = (hold && hold.holdId) || null;
    } catch (e) {
      holdId = null; // decision stays HOLD
    }
  }

  // Content-free log only; never log raw invalid issueKey or agentText.
  console.log(JSON.stringify({
    decision: result.decision,
    reasonCode: result.reasonCode,
    auditKey,
    issueKey: safeIssueKey,
  }));

  if (result.decision !== 'ALLOW') {
    const msg = `LeakGuard ${result.decision}: ${result.reasonCode} (audit ${auditKey || 'unavailable'})`
      + (holdId ? ` hold ${holdId}` : '');
    return { errors: [{ message: msg }] };
  }
  return { decision: result.decision, reasonCode: result.reasonCode };
};

// Rovo action: explain a recorded BLOCK/HOLD from its audit key.
exports.explain = async (payload) => {
  const unavailable = { message: 'No LeakGuard stop record is available for that audit key.' };
  const auditKey = payload && payload.auditKey;
  const match = typeof auditKey === 'string' && AUDIT_KEY_RE.exec(auditKey);
  if (!match) return unavailable;

  const [, ts, issueKey] = match;
  try {
    const res = await api.asUser().requestJira(api.route`/rest/api/3/issue/${issueKey}?fields=key`);
    if (!res.ok) return unavailable;
    const issueBody = await res.json();
    if (!issueBody || issueBody.key !== issueKey) return unavailable;

    const record = await readAudit(auditKey);
    if (!record || record.ts !== ts || record.issue !== issueKey
      || !['BLOCK', 'HOLD'].includes(record.decision)
      || !ALLOWED_REASON_CODES.has(record.reasonCode)
      || !ALLOWED_EXPLAIN_EVENTS.has(record.event)) {
      return unavailable;
    }
    return {
      decision: record.decision,
      reasonCode: record.reasonCode,
      event: record.event,
      recommendedAction: EVENT_RECOMMENDED_ACTIONS[record.event] || RECOMMENDED_ACTIONS[record.reasonCode],
    };
  } catch (e) {
    return unavailable;
  }
};
