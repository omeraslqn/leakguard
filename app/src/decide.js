'use strict';

const PAGE_STATUSES = new Set(['ok', 'notfound', 'error', 'budget']);

function checkAgentText(text) {
  let reasonCode;
  if (typeof text !== 'string' || text.trim() === '') {
    reasonCode = 'EMPTY_AGENT_RESPONSE';
  } else if (/\{\{[^}]*\}\}/.test(text)) {
    reasonCode = 'UNRENDERED_SMART_VALUE';
  } else if (text.length > 20000) {
    reasonCode = 'RESPONSE_TOO_LARGE';
  } else {
    return null;
  }
  return { decision: 'HOLD', reasonCode, pageIds: [] };
}

function decide(expectedPageIds, pageResults) {
  const pageIds = Array.isArray(expectedPageIds) ? expectedPageIds : [];
  const internalError = { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds };

  if (!Array.isArray(expectedPageIds) || !Array.isArray(pageResults)
      || pageResults.length !== pageIds.length) return internalError;
  if (pageIds.length === 0) return { decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds };

  const remaining = new Set();
  for (const id of pageIds) {
    if (typeof id !== 'string' || !id || remaining.has(id)) return internalError;
    remaining.add(id);
  }
  for (const result of pageResults) {
    if (!result || !remaining.delete(result.pageId) || !PAGE_STATUSES.has(result.status)
        || (result.status === 'ok' && typeof result.allowed !== 'boolean')) {
      return internalError;
    }
  }

  if (pageResults.some(({ status, allowed }) => status === 'ok' && allowed === false)) {
    return { decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds };
  }
  if (pageResults.some(({ status }) => status === 'budget')) {
    return { decision: 'HOLD', reasonCode: 'CHECK_BUDGET_EXCEEDED', pageIds };
  }
  if (pageResults.some(({ status }) => status !== 'ok')) {
    return { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds };
  }
  if (pageResults.every((result) => result && result.status === 'ok' && result.allowed === true)) {
    return { decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds };
  }
  return internalError;
}

module.exports = { checkAgentText, decide };
