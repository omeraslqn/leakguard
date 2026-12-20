'use strict';
const Resolver = require('@forge/resolver').default || require('@forge/resolver');
const api = require('@forge/api');
const { kvs, WhereConditions } = require('@forge/kvs');
const { listRecentAudits } = require('./audit');
const hold = require('./hold');

const HOLDID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;

async function isAdmin() {
  try {
    const res = await api.asUser().requestJira(api.route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    if (!res.ok) return false;
    const body = await res.json();
    return !!(body && body.permissions && body.permissions.ADMINISTER && body.permissions.ADMINISTER.havePermission === true);
  } catch (e) {
    return false;
  }
}

async function getIssuePermissions(issueKey) {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) {
    return { browse: false, addComments: false };
  }
  try {
    const res = await api.asUser().requestJira(
      api.route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=BROWSE_PROJECTS,ADD_COMMENTS`
    );
    if (!res.ok) return { browse: false, addComments: false };
    const body = await res.json();
    const p = (body && body.permissions) || {};
    return {
      browse: !!(p.BROWSE_PROJECTS && p.BROWSE_PROJECTS.havePermission === true),
      addComments: !!(p.ADD_COMMENTS && p.ADD_COMMENTS.havePermission === true),
    };
  } catch (e) {
    return { browse: false, addComments: false };
  }
}

// Wrap a definition with identity + admin gate and uniform error shape.
function gated(fn) {
  return async (req) => {
    try {
      if (!req || !req.context || !req.context.accountId) return { error: 'FORBIDDEN' };
      if (!(await isAdmin())) return { error: 'FORBIDDEN' };
      return await fn(req);
    } catch (e) {
      return { error: 'INTERNAL_ERROR' };
    }
  };
}

function holdIdOf(req) {
  const id = req && req.payload && req.payload.holdId;
  return typeof id === 'string' && HOLDID_RE.test(id) ? id : null;
}

async function listPublishUnknownHolds() {
  if (typeof kvs.query !== 'function' || !WhereConditions) return [];
  const out = [];
  let cursor;
  for (let i = 0; i < 50; i += 1) {
    let q = kvs.query().where('key', WhereConditions.beginsWith('hold-meta:')).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results || []) {
      const m = r && r.value;
      if (m && m.status === 'PUBLISH_UNKNOWN') out.push(m);
    }
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return out;
}

const getDashboard = async () => {
  const [pendingHolds, unknownHolds, audits] = await Promise.all([
    hold.listPendingHolds({}),
    listPublishUnknownHolds(),
    listRecentAudits({ limit: 100 }),
  ]);
  const cache = new Map();
  const canBrowse = async (issueKey) => {
    if (!cache.has(issueKey)) cache.set(issueKey, (await getIssuePermissions(issueKey)).browse);
    return cache.get(issueKey);
  };

  const visibleHolds = [];
  for (const h of pendingHolds) {
    if (await canBrowse(h.issueKey)) visibleHolds.push(h);
  }

  const visibleUnknown = [];
  for (const u of unknownHolds) {
    if (await canBrowse(u.issueKey)) visibleUnknown.push(u);
  }

  const visibleAudits = [];
  for (const a of audits) {
    if (await canBrowse(a.issue)) visibleAudits.push(a);
  }

  const dayAgo = Date.now() - 24 * 3600 * 1000;
  let allowed24h = 0;
  let blocked24h = 0;
  for (const a of visibleAudits) {
    if (a.event !== 'CHECK' || Date.parse(a.ts) < dayAgo) continue;
    if (a.decision === 'ALLOW') allowed24h += 1;
    else if (a.decision === 'BLOCK') blocked24h += 1;
  }

  return {
    metrics: { allowed24h, blocked24h, pendingHolds: visibleHolds.length },
    pendingHolds: visibleHolds,
    publishUnknown: visibleUnknown,
    recentDecisions: visibleAudits.slice(0, 25).map((a) => ({
      auditKey: a.key, ts: a.ts, issueKey: a.issue, decision: a.decision, reasonCode: a.reasonCode, pageIds: a.pageIds,
    })),
  };
};

const approve = async (req) => {
  const holdId = holdIdOf(req);
  if (!holdId) return { error: 'BAD_INPUT' };
  const meta = await kvs.get(`hold-meta:${holdId}`);
  if (!meta) return { status: 'NOT_FOUND' };
  const perms = await getIssuePermissions(meta.issueKey);
  if (!perms.browse || !perms.addComments) return { error: 'FORBIDDEN' };
  return hold.approveHold(holdId, { accountId: req.context.accountId, useUser: true });
};

const reject = async (req) => {
  const holdId = holdIdOf(req);
  if (!holdId) return { error: 'BAD_INPUT' };
  const meta = await kvs.get(`hold-meta:${holdId}`);
  if (!meta) return { status: 'NOT_FOUND' };
  const perms = await getIssuePermissions(meta.issueKey);
  if (!perms.browse) return { error: 'FORBIDDEN' };
  return hold.rejectHold(holdId, { accountId: req.context.accountId });
};

const resolver = new Resolver();
resolver.define('getDashboard', gated(getDashboard));
resolver.define('approveHold', gated(approve));
resolver.define('rejectHold', gated(reject));

exports.handler = resolver.getDefinitions();
exports._defs = { getDashboard: gated(getDashboard), approveHold: gated(approve), rejectHold: gated(reject) };
