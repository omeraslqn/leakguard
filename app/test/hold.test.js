'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { kvs } = require('@forge/kvs');
const api = require('@forge/api');

// In-memory KVS + Secret store for unit tests.
const store = new Map();
const secrets = new Map();
let setOverride = null;

function makeQueryBuilder() {
  let prefix = '';
  let limitVal = 100;
  let cursorVal = null;
  const builder = {
    where(_prop, cond) {
      if (cond && cond.condition === 'BEGINS_WITH') prefix = String(cond.values[0]);
      return builder;
    },
    limit(n) {
      limitVal = n;
      return builder;
    },
    cursor(c) {
      cursorVal = c;
      return builder;
    },
    async getMany() {
      const matching = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => ({ key, value: structuredClone(value) }));
      const start = cursorVal ? Number(cursorVal) : 0;
      const slice = matching.slice(start, start + limitVal);
      const next = start + slice.length < matching.length ? String(start + slice.length) : undefined;
      return { results: slice, nextCursor: next };
    },
  };
  return builder;
}

test.mock.method(kvs, 'set', async (key, value, opts) => {
  if (setOverride) await setOverride(key, value, opts);
  if (opts && opts.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
    throw new Error(`Key exists: ${key}`);
  }
  store.set(key, structuredClone(value));
});
test.mock.method(kvs, 'get', async (key) => {
  return store.has(key) ? structuredClone(store.get(key)) : undefined;
});
test.mock.method(kvs, 'delete', async (key) => {
  store.delete(key);
});
test.mock.method(kvs, 'query', () => makeQueryBuilder());
test.mock.method(kvs, 'setSecret', async (key, value, opts) => {
  secrets.set(key, { value: structuredClone(value), opts });
});
let getSecretOverride = null;
test.mock.method(kvs, 'getSecret', async (key) => {
  if (getSecretOverride) await getSecretOverride(key);
  return secrets.has(key) ? structuredClone(secrets.get(key).value) : undefined;
});
test.mock.method(kvs, 'deleteSecret', async (key) => {
  secrets.delete(key);
});

let jiraHandler = async () => ({ ok: true, status: 201, json: async () => ({ id: '10001' }) });
const clientCalls = [];
test.mock.method(api, 'asApp', () => ({
  requestJira: async (routeVal, init) => {
    clientCalls.push('asApp');
    return jiraHandler(routeVal, init);
  },
}));
api.asUser = () => ({
  requestJira: async (routeVal, init) => {
    clientCalls.push('asUser');
    return jiraHandler(routeVal, init);
  },
});

// Stub ./engine in require.cache before requiring ../src/hold so tests run independently.
let evaluateHandler = async () => ({ decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds: ['123'] });
const enginePath = require.resolve(path.resolve(__dirname, '../src/engine.js'));
require.cache[enginePath] = {
  id: enginePath,
  filename: enginePath,
  loaded: true,
  exports: { evaluate: async (arg) => evaluateHandler(arg) },
};

const { publishComment, toAdf } = require('../src/publish');
const { HOLDABLE, createHold, listPendingHolds, approveHold, rejectHold } = require('../src/hold');

test.beforeEach(() => {
  store.clear();
  secrets.clear();
  setOverride = null;
  getSecretOverride = null;
  clientCalls.length = 0;
  jiraHandler = async () => ({ ok: true, status: 201, json: async () => ({ id: '10001' }) });
  evaluateHandler = async () => ({ decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds: ['123'] });
});

test('toAdf: builds one paragraph per line with plain text nodes only', () => {
  const doc = toAdf('line one\n\nline three');
  assert.deepStrictEqual(doc, {
    version: 1,
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'line one' }] },
      { type: 'paragraph', content: [] },
      { type: 'paragraph', content: [{ type: 'text', text: 'line three' }] },
    ],
  });
});

test('publishComment: posts ADF via asApp and validates commentId', async () => {
  let capturedBody = null;
  jiraHandler = async (_route, init) => {
    capturedBody = JSON.parse(init.body);
    return { ok: true, status: 201, json: async () => ({ id: 98765 }) };
  };
  const res = await publishComment('LGD-1', 'hello\nworld');
  assert.deepStrictEqual(res, { commentId: '98765' });
  assert.strictEqual(capturedBody.body.type, 'doc');
  assert.strictEqual(capturedBody.body.content.length, 2);

  jiraHandler = async () => ({ ok: true, status: 201, json: async () => ({}) });
  await assert.rejects(() => publishComment('LGD-1', 'hi'), /missing commentId/);
});

test('publishComment: throws with definiteFailure on 403 and non-definite on 503', async () => {
  jiraHandler = async () => ({ ok: false, status: 403 });
  await assert.rejects(() => publishComment('LGD-1', 'hi'), (err) => err.status === 403 && err.definiteFailure === true);

  jiraHandler = async () => ({ ok: false, status: 503 });
  await assert.rejects(() => publishComment('LGD-1', 'hi'), (err) => err.status === 503 && err.definiteFailure === false);
});

test('createHold: returns null for non-HOLD or non-holdable reasonCode', async () => {
  assert.strictEqual(
    await createHold({ issueKey: 'LGD-1', agentText: 'hi', result: { decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds: [] }, auditKey: 'k' }),
    null,
  );
  assert.strictEqual(
    await createHold({ issueKey: 'LGD-1', agentText: 'hi', result: { decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds: ['1'] }, auditKey: 'k' }),
    null,
  );
  assert.strictEqual(
    await createHold({ issueKey: 'LGD-1', agentText: 'hi', result: { decision: 'HOLD', reasonCode: 'EMPTY_AGENT_RESPONSE', pageIds: [] }, auditKey: 'k' }),
    null,
  );
  assert.strictEqual(store.size, 0);
  assert.strictEqual(secrets.size, 0);
});

test('createHold: stores secret body with 24h TTL first, compensates if meta write fails', async () => {
  const created = await createHold({
    issueKey: 'LGD-1',
    agentText: 'Secret agent text',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['123'] },
    auditKey: 'audit:2026-12-18T00:00:00.000Z:LGD-1:11111111-1111-4111-8111-111111111111',
  });
  assert.ok(created.holdId);
  assert.strictEqual(secrets.get(`hold-body:${created.holdId}`).opts, undefined ? null : secrets.get(`hold-body:${created.holdId}`).opts);
  assert.deepStrictEqual(secrets.get(`hold-body:${created.holdId}`).opts, { ttl: { value: 24, unit: 'HOURS' } });
  assert.strictEqual('agentText' in store.get(`hold-meta:${created.holdId}`), false);

  setOverride = async (key) => {
    if (key.startsWith('hold-meta:')) throw new Error('kvs meta write failed');
  };
  await assert.rejects(() => createHold({
    issueKey: 'LGD-2',
    agentText: 'Should be cleaned up',
    result: { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds: [] },
    auditKey: 'k2',
  }), /kvs meta write failed/);
  assert.strictEqual(secrets.size, 1); // only the first hold's secret remains
});

test('listPendingHolds: returns PENDING holds without body and lazily expires overdue holds', async () => {
  const active = await createHold({
    issueKey: 'LGD-1',
    agentText: 'active text',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['1'] },
    auditKey: 'a1',
  });
  const overdue = await createHold({
    issueKey: 'LGD-2',
    agentText: 'overdue text',
    result: { decision: 'HOLD', reasonCode: 'AUDIENCE_UNVERIFIED', pageIds: ['2'] },
    auditKey: 'a2',
  });
  const overdueMeta = store.get(`hold-meta:${overdue.holdId}`);
  overdueMeta.expiresAt = new Date(Date.now() - 1000).toISOString();
  store.set(`hold-meta:${overdue.holdId}`, overdueMeta);

  const pending = await listPendingHolds({});
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].holdId, active.holdId);
  assert.strictEqual('agentText' in pending[0], false);
  assert.strictEqual(store.get(`hold-meta:${overdue.holdId}`).status, 'EXPIRED');
  assert.strictEqual(secrets.has(`hold-body:${overdue.holdId}`), false);
});

test('H03 & P0-7: approveHold writes HOLD_PUBLISH_AUTHORIZED before POST, publishes exact text, deletes body', async () => {
  const exactText = 'Line 1\nLine 2 with https://site.atlassian.net/wiki/spaces/S/pages/123';
  const { holdId } = await createHold({
    issueKey: 'LGD-10',
    agentText: exactText,
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['123'] },
    auditKey: 'a10',
  });

  const events = [];
  evaluateHandler = async () => {
    events.push('evaluate');
    return { decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds: ['123'] };
  };
  jiraHandler = async (_route, init) => {
    events.push('POST');
    // Verify HOLD_PUBLISH_AUTHORIZED audit already exists before POST!
    const audits = [...store.values()].filter((v) => v && v.v === 1 && v.event === 'HOLD_PUBLISH_AUTHORIZED');
    assert.strictEqual(audits.length, 1);
    assert.strictEqual(store.get(`hold-meta:${holdId}`).publishAttemptId !== undefined, true);
    const parsed = JSON.parse(init.body);
    const publishedText = parsed.body.content.map((p) => (p.content[0] ? p.content[0].text : '')).join('\n');
    assert.strictEqual(publishedText, exactText);
    return { ok: true, status: 201, json: async () => ({ id: '555' }) };
  };

  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.strictEqual(res.status, 'PUBLISHED');
  assert.deepStrictEqual(events, ['evaluate', 'POST']);
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), false);
  const meta = store.get(`hold-meta:${holdId}`);
  assert.strictEqual(meta.status, 'PUBLISHED');
  assert.strictEqual(meta.commentId, '555');
  assert.strictEqual(store.get(res.auditKey).event, 'HOLD_PUBLISHED');
  // P0-6: publishes as the approving user by default.
  assert.deepStrictEqual(clientCalls, ['asUser']);
});

test('P0-6: useUser=false publishes via asApp', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-10',
    agentText: 'app publish',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['123'] },
    auditKey: 'a10',
  });
  const res = await approveHold(holdId, { accountId: 'admin-1', useUser: false });
  assert.strictEqual(res.status, 'PUBLISHED');
  assert.deepStrictEqual(clientCalls, ['asApp']);
});

test('P0-6: useUser=true never falls back to asApp when api.asUser is missing', async () => {
  const origAsUser = api.asUser;
  api.asUser = undefined;
  try {
    await assert.rejects(
      () => publishComment('LGD-10', 'no fallback', { useUser: true }),
      (err) => /asUser context unavailable/.test(err.message) && err.definiteFailure === true,
    );
    assert.deepStrictEqual(clientCalls, []);
  } finally {
    api.asUser = origAsUser;
  }
});

test('B2: unexpected throw while PUBLISHING (before POST attempt) -> EXPIRED, secret deleted, never stuck', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-20',
    agentText: 'boom',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['1'] },
    auditKey: 'a20',
  });
  getSecretOverride = async () => {
    throw new Error('secret store down');
  };
  let posted = false;
  jiraHandler = async () => {
    posted = true;
    return { ok: true, status: 201, json: async () => ({ id: '1' }) };
  };
  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.deepStrictEqual(res, { status: 'EXPIRED' });
  assert.strictEqual(posted, false);
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'EXPIRED');
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), false);
  assert.strictEqual(store.has(`hold-claim:${holdId}`), false);
});

test('B2: unexpected throw after publishAttemptId persisted -> PUBLISH_UNKNOWN, claim kept', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-21',
    agentText: 'ambiguous then boom',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['1'] },
    auditKey: 'a21',
  });
  jiraHandler = async () => {
    throw new Error('network timeout');
  };
  let threw = false;
  setOverride = async (key, value) => {
    if (!threw && key === `hold-meta:${holdId}` && value.status === 'PUBLISH_UNKNOWN') {
      threw = true;
      throw new Error('meta write failed');
    }
  };
  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.strictEqual(threw, true);
  assert.strictEqual(res.status, 'PUBLISH_UNKNOWN');
  assert.strictEqual(res.reasonCode, 'INTERNAL_ERROR');
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'PUBLISH_UNKNOWN');
  assert.strictEqual(store.get(res.auditKey).event, 'HOLD_PUBLISH_UNKNOWN');
  assert.strictEqual(store.has(`hold-claim:${holdId}`), true);
  assert.strictEqual((await approveHold(holdId, { accountId: 'x' })).status, 'PUBLISH_UNKNOWN');
});

test('P0-5: expiry during publishAttemptId write (right before POST) -> EXPIRED, zero POSTs', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-22',
    agentText: 'expires before post',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['1'] },
    auditKey: 'a22',
  });
  const meta = store.get(`hold-meta:${holdId}`);
  meta.expiresAt = new Date(Date.now() + 200).toISOString();
  store.set(`hold-meta:${holdId}`, meta);

  let posts = 0;
  jiraHandler = async () => {
    posts += 1;
    return { ok: true, status: 201, json: async () => ({ id: '1' }) };
  };
  setOverride = async (key, value) => {
    if (key === `hold-meta:${holdId}` && value.publishAttemptId) {
      await new Promise((r) => setTimeout(r, 250));
    }
  };
  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.deepStrictEqual(res, { status: 'EXPIRED' });
  assert.strictEqual(posts, 0);
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'EXPIRED');
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), false);
});

test('H09 & P0-7: audit failure before POST -> STILL_HELD with AUDIT_FAILED and zero comments', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-10',
    agentText: 'Do not publish without audit',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['123'] },
    auditKey: 'a10',
  });

  let posted = false;
  jiraHandler = async () => {
    posted = true;
    return { ok: true, status: 201, json: async () => ({ id: '1' }) };
  };
  setOverride = async (key) => {
    if (key.startsWith('audit:')) throw new Error('audit store unavailable');
  };

  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.deepStrictEqual(res, { status: 'STILL_HELD', reasonCode: 'AUDIT_FAILED' });
  assert.strictEqual(posted, false);
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'PENDING');
});

test('H02: approveHold BLOCK -> never overrides BLOCK, deletes body, writes HOLD_BLOCKED', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-11',
    agentText: 'Restricted text',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['3964929'] },
    auditKey: 'a11',
  });

  let published = false;
  evaluateHandler = async () => ({ decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds: ['3964929'] });
  jiraHandler = async () => {
    published = true;
    return { ok: true, status: 201, json: async () => ({ id: '1' }) };
  };

  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.strictEqual(res.status, 'BLOCKED');
  assert.strictEqual(published, false);
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), false);
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'BLOCKED');
});

test('H01: approveHold HOLD -> reverts to PENDING, keeps body, returns STILL_HELD', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-12',
    agentText: 'Still unverified',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['999'] },
    auditKey: 'a12',
  });

  evaluateHandler = async () => ({ decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['999'] });

  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.strictEqual(res.status, 'STILL_HELD');
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'PENDING');
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), true);
});

test('H08 & P0-4: ambiguous timeout/5xx on POST -> PUBLISH_UNKNOWN, retry refused', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-13',
    agentText: 'Ambiguous publish',
    result: { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds: [] },
    auditKey: 'a13',
  });

  evaluateHandler = async () => ({ decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds: [] });
  jiraHandler = async () => {
    throw new Error('network timeout');
  };

  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.strictEqual(res.status, 'PUBLISH_UNKNOWN');
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'PUBLISH_UNKNOWN');
  assert.strictEqual(store.get(res.auditKey).event, 'HOLD_PUBLISH_UNKNOWN');

  // Retry must be refused without calling evaluate or POST again.
  let postCount = 0;
  jiraHandler = async () => {
    postCount += 1;
    return { ok: true, status: 201, json: async () => ({ id: '2' }) };
  };
  const retry = await approveHold(holdId, { accountId: 'admin-1' });
  assert.strictEqual(retry.status, 'PUBLISH_UNKNOWN');
  assert.strictEqual(postCount, 0);
});

test('H05 & P0-5: expiry during evaluate prevents publication and marks EXPIRED', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-14',
    agentText: 'Expires mid-flight',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['1'] },
    auditKey: 'a14',
  });
  const meta = store.get(`hold-meta:${holdId}`);
  meta.expiresAt = new Date(Date.now() + 25).toISOString();
  store.set(`hold-meta:${holdId}`, meta);

  let posted = false;
  evaluateHandler = async () => {
    await new Promise((r) => setTimeout(r, 40));
    return { decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds: ['1'] };
  };
  jiraHandler = async () => {
    posted = true;
    return { ok: true, status: 201, json: async () => ({ id: '1' }) };
  };

  const res = await approveHold(holdId, { accountId: 'admin-1' });
  assert.deepStrictEqual(res, { status: 'EXPIRED' });
  assert.strictEqual(posted, false);
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'EXPIRED');
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), false);
});

test('H06 & H07 & P0-3: simultaneous approveHold or approveHold+rejectHold -> one winner, zero double-publish', async () => {
  const { holdId } = await createHold({
    issueKey: 'LGD-15',
    agentText: 'Concurrent test',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['1'] },
    auditKey: 'a15',
  });

  let postCount = 0;
  let releaseEval;
  const evalGate = new Promise((resolve) => {
    releaseEval = resolve;
  });
  evaluateHandler = async () => {
    await evalGate;
    return { decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds: ['1'] };
  };
  jiraHandler = async () => {
    postCount += 1;
    return { ok: true, status: 201, json: async () => ({ id: '777' }) };
  };

  const first = approveHold(holdId, { accountId: 'admin-1' });
  // Yield a tick so first acquires the exclusive claim.
  await new Promise((r) => setTimeout(r, 10));
  const second = await approveHold(holdId, { accountId: 'admin-2' });
  const thirdReject = await rejectHold(holdId, { accountId: 'admin-3' });
  releaseEval();
  const firstRes = await first;

  assert.strictEqual(firstRes.status, 'PUBLISHED');
  assert.strictEqual(second.status, 'ALREADY_RESOLVED');
  assert.strictEqual(thirdReject.status, 'ALREADY_RESOLVED');
  assert.strictEqual(postCount, 1);
});

test('H04 & missing secret: expired or missing secret transitions to terminal EXPIRED', async () => {
  const { holdId: noBodyId } = await createHold({
    issueKey: 'LGD-16',
    agentText: 'gone',
    result: { decision: 'HOLD', reasonCode: 'CHECK_BUDGET_EXCEEDED', pageIds: ['1'] },
    auditKey: 'a16',
  });
  secrets.delete(`hold-body:${noBodyId}`);
  const res = await approveHold(noBodyId, { accountId: 'a' });
  assert.deepStrictEqual(res, { status: 'EXPIRED' });
  assert.strictEqual(store.get(`hold-meta:${noBodyId}`).status, 'EXPIRED');
});

test('rejectHold: deletes body, marks REJECTED, writes HOLD_REJECTED audit', async () => {
  assert.deepStrictEqual(await rejectHold('missing-id', { accountId: 'a' }), { status: 'NOT_FOUND' });

  const { holdId } = await createHold({
    issueKey: 'LGD-17',
    agentText: 'reject me',
    result: { decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['42'] },
    auditKey: 'a17',
  });

  const res = await rejectHold(holdId, { accountId: 'admin-2' });
  assert.strictEqual(res.status, 'REJECTED');
  assert.ok(res.auditKey);
  assert.strictEqual(secrets.has(`hold-body:${holdId}`), false);
  assert.strictEqual(store.get(`hold-meta:${holdId}`).status, 'REJECTED');
  assert.deepStrictEqual(await rejectHold(holdId, { accountId: 'admin-2' }), { status: 'ALREADY_RESOLVED' });
});

test('HOLDABLE matches contract list', () => {
  assert.deepStrictEqual(HOLDABLE, [
    'PERMISSION_UNVERIFIED',
    'AUDIENCE_UNVERIFIED',
    'CHECK_BUDGET_EXCEEDED',
    'AUDIT_FAILED',
    'INTERNAL_ERROR',
  ]);
});
