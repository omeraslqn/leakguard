'use strict';

const { asApp, route } = require('@forge/api');

const MAX_AUDIENCE = 25;
const MAX_CONCURRENT_REQUESTS = 5;
const BROWSE_HOLDER_TYPES = new Set([
  'group', 'projectRole', 'user', 'applicationRole', 'projectLead', 'reporter',
  'assignee', 'userCustomField', 'groupCustomField',
]);
const LOGGABLE_UNSUPPORTED_HOLDER_TYPES = new Set(['anyone', 'authenticated', 'sd.customer.portal.only']);
const queuedRequests = [];
let activeRequests = 0;

function warnUnverified(code) {
  console.warn(`lg_audience_unverified:${code}`);
  return null;
}

function httpStatusCode(status) {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : 'unknown';
}

async function getSiteHost() {
  const response = await asApp().requestJira(route`/rest/api/3/serverInfo`);
  if (!response.ok) throw new Error('Jira server info request failed');
  const { baseUrl } = await response.json();
  const { host } = new URL(baseUrl);
  if (!host) throw new Error('Jira server info did not contain a host');
  return host;
}

async function hasBoundedDirectory(app) {
  const response = await app.requestJira(route`/rest/api/3/users/search?maxResults=1000`);
  if (response.status !== 200) return warnUnverified(`dir_http_${httpStatusCode(response.status)}`);
  const users = await response.json();
  if (!Array.isArray(users)) return warnUnverified('dir_invalid');
  if (users.length === 0) return warnUnverified('dir_empty');
  if (users.length >= 1000) return warnUnverified('dir_limit');
  const directory = new Set();
  for (const user of users) {
    const accountId = user?.accountId;
    if (typeof accountId !== 'string' || !accountId.trim()) return warnUnverified('dir_invalid');
    directory.add(accountId);
  }
  return directory;
}

async function hasSupportedBrowseGrants(app, projectKey) {
  const schemeResponse = await app.requestJira(route`/rest/api/3/project/${projectKey}/permissionscheme`);
  if (!schemeResponse.ok) return warnUnverified(`scheme_http_${httpStatusCode(schemeResponse.status)}`);
  const scheme = await schemeResponse.json();
  const schemeId = scheme?.id;
  if (!['number', 'string'].includes(typeof schemeId) || !/^\d+$/.test(schemeId)) {
    return warnUnverified('scheme_invalid');
  }

  const grantsResponse = await app.requestJira(route`/rest/api/3/permissionscheme/${schemeId}/permission`);
  if (!grantsResponse.ok) return warnUnverified(`grants_http_${httpStatusCode(grantsResponse.status)}`);
  const grants = await grantsResponse.json();
  const permissions = grants?.permissions;
  if (!Array.isArray(permissions)) return warnUnverified('grants_invalid');

  let hasBrowseGrant = false;
  for (const grant of permissions) {
    if (typeof grant?.permission !== 'string' || !grant.permission) return warnUnverified('grants_invalid');
    if (grant.permission !== 'BROWSE_PROJECTS') continue;
    const holderType = typeof grant.holder === 'string' ? grant.holder : grant.holder?.type;
    if (!BROWSE_HOLDER_TYPES.has(holderType)) {
      const safeType = LOGGABLE_UNSUPPORTED_HOLDER_TYPES.has(holderType) ? holderType : 'unknown';
      return warnUnverified(`holder_${safeType}`);
    }
    hasBrowseGrant = true;
  }
  return hasBrowseGrant || warnUnverified('no_browse_grants');
}

async function getAudience(issueKey) {
  const unverified = { complete: false, accountIds: [], reason: 'AUDIENCE_UNVERIFIED' };
  const reject = (code) => {
    warnUnverified(code);
    return unverified;
  };
  try {
    const app = asApp();
    const response = await app.requestJira(
      route`/rest/api/3/user/permission/search?issueKey=${issueKey}&permissions=BROWSE_PROJECTS&maxResults=1000`
    );
    if (response.status !== 200) return reject(`search_http_${httpStatusCode(response.status)}`);
    const users = await response.json();
    if (!Array.isArray(users)) return reject('search_invalid');
    if (users.length >= 1000) return reject('search_limit');

    const accountIds = new Set();
    for (const user of users) {
      if (user?.accountType === 'app' || user?.active === false) continue;
      if (user?.accountType === 'customer') return reject('customer_account');
      if (user?.accountType !== 'atlassian' || typeof user.accountId !== 'string' || !user.accountId.trim()) {
        return reject('invalid_account');
      }
      if (accountIds.has(user.accountId)) return reject('duplicate_account');
      accountIds.add(user.accountId);
    }
    if (accountIds.size === 0) return reject('empty_audience');

    const directory = await hasBoundedDirectory(app);
    if (!directory) return unverified;
    for (const accountId of accountIds) {
      if (!directory.has(accountId)) return reject('dir_inconsistent');
    }
    const [projectKey] = issueKey.split('-');
    if (!await hasSupportedBrowseGrants(app, projectKey)) return unverified;
    if (accountIds.size > MAX_AUDIENCE) {
      return { complete: false, accountIds: [], reason: 'CHECK_BUDGET_EXCEEDED' };
    }
    return { complete: true, accountIds: [...accountIds], reason: null };
  } catch {
    return reject('exception');
  }
}

async function checkPermission(pageId, accountId, deadline) {
  if (activeRequests < MAX_CONCURRENT_REQUESTS) {
    activeRequests += 1;
  } else {
    await new Promise((resolve) => queuedRequests.push(resolve));
  }

  try {
    if (!(Date.now() < deadline)) return { pageId, status: 'budget' };
    const response = await asApp().requestConfluence(route`/wiki/rest/api/content/${pageId}/permission/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ subject: { type: 'user', identifier: accountId }, operation: 'read' }),
    });
    if (response.status === 404) return { pageId, status: 'notfound' };
    if (!response.ok) return { pageId, status: 'error', httpStatus: response.status };
    const body = await response.json();
    if (!(Date.now() < deadline)) return { pageId, status: 'budget' };
    if (typeof body?.hasPermission !== 'boolean') return { pageId, status: 'error' };
    return { pageId, status: 'ok', allowed: body.hasPermission };
  } catch (error) {
    const status = error?.status ?? error?.statusCode ?? error?.response?.status;
    return { pageId, status: status === 404 ? 'notfound' : 'error' };
  } finally {
    const next = queuedRequests.shift();
    // Hand off the reserved slot directly so new calls cannot jump the queue.
    if (next) next();
    else activeRequests -= 1;
  }
}

async function checkPage(pageId, accountIds, deadline) {
  let failure;
  for (const accountId of accountIds) {
    const result = await checkPermission(pageId, accountId, deadline);
    if (result.status === 'budget' || result.allowed === false) return result;
    if (result.status !== 'ok') failure ??= result;
  }
  return failure ?? { pageId, status: 'ok', allowed: true };
}

async function checkPages(pageIds, accountIds, { deadline }) {
  if (accountIds.length === 0) return pageIds.map((pageId) => ({ pageId, status: 'error' }));
  return Promise.all(pageIds.map((pageId) => checkPage(pageId, accountIds, deadline)));
}

module.exports = { getSiteHost, getAudience, checkPages };
