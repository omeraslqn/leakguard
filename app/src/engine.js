'use strict';

const { parseConfluenceLinks } = require('./links');
const { checkAgentText, decide } = require('./decide');
const { getSiteHost, getAudience, checkPages } = require('./permissions');

const MAX_CHECKS = 50;

async function evaluate(input) {
  let pageIds = [];
  const hold = (reasonCode) => ({ decision: 'HOLD', reasonCode, pageIds });

  try {
    const start = Date.now();
    const deadline = start + 18000;
    const agentText = input?.agentText;
    const textResult = checkAgentText(agentText);
    if (textResult) return textResult;

    const issueKey = input?.issueKey;
    if (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) return hold('BAD_INPUT');

    const siteHost = await getSiteHost();
    const links = parseConfluenceLinks(agentText, siteHost);
    pageIds = links.pageIds;
    if (links.foreign.length) return hold('FOREIGN_CONFLUENCE_URL');
    if (links.unsupported.length) return hold('UNSUPPORTED_CONFLUENCE_URL');
    if (!pageIds.length) return { decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds };
    if (pageIds.length > 5) return hold('CHECK_BUDGET_EXCEEDED');

    const audience = await getAudience(issueKey);
    if (!audience.complete) return hold(audience.reason);
    if (pageIds.length * audience.accountIds.length > MAX_CHECKS) return hold('CHECK_BUDGET_EXCEEDED');

    const pageResults = await checkPages(pageIds, audience.accountIds, { deadline });
    const result = decide(pageIds, pageResults);
    if (result.decision === 'ALLOW' && !(Date.now() < deadline)) return hold('CHECK_BUDGET_EXCEEDED');
    return result;
  } catch {
    return hold('INTERNAL_ERROR');
  }
}

module.exports = { evaluate };
