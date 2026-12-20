'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const UUID = '12345678-1234-4234-8234-1234567890ab';
const TS = '2026-12-18T12:00:00.000Z';
const AUDIT_KEY = `audit:${TS}:LGD-1:${UUID}`;

// Helper to load index.js / resolver.js with mocked dependencies.
function loadWithMocks(targetPath, mocks) {
  const origLoad = Module._load;
  Module._load = function (request) {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) {
      return mocks[request];
    }
    return origLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(targetPath)];
    return require(targetPath);
  } finally {
    Module._load = origLoad;
  }
}

describe('index.check', () => {
  it('returns flat { decision, reasonCode } on ALLOW and strips ruleName', async () => {
    let audited = null;
    let holdCreated = false;
    const idx = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({ decision: 'ALLOW', reasonCode: 'ALL_VISIBLE', pageIds: ['3637250'] }) },
      './audit': {
        writeAudit: async (args) => { audited = args; return { key: AUDIT_KEY, record: { ts: TS, issue: 'LGD-1', ...args } }; },
        readAudit: async () => null,
      },
      './hold': { createHold: async () => { holdCreated = true; return { holdId: UUID }; } },
    });

    const out = await idx.check({ inputs: { issueKey: 'LGD-1', agentText: 'See page', ruleName: 'SECRET-IN-RULE' } });
    assert.deepEqual(out, { decision: 'ALLOW', reasonCode: 'ALL_VISIBLE' });
    assert.equal(audited.event, 'CHECK');
    assert.equal(audited.decision, 'ALLOW');
    assert.equal(audited.rule, null);
    assert.equal(holdCreated, false);
  });

  it('sanitizes invalid issueKey before audit and logging (S05)', async () => {
    let audited = null;
    const idx = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({ decision: 'HOLD', reasonCode: 'BAD_INPUT', pageIds: [] }) },
      './audit': {
        writeAudit: async (args) => { audited = args; return { key: `audit:${TS}:INVALID-0:${UUID}`, record: {} }; },
        readAudit: async () => null,
      },
      './hold': { createHold: async () => null },
    });

    const out = await idx.check({ issueKey: 'BAD SECRET TOKEN', agentText: 'hi' });
    assert.equal(audited.issueKey, 'INVALID-0');
    assert.doesNotMatch(out.errors[0].message, /SECRET/);
  });

  it('returns { errors } and creates no hold on BLOCK', async () => {
    let holdCreated = false;
    const idx = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({ decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds: ['3964929'] }) },
      './audit': {
        writeAudit: async () => ({ key: AUDIT_KEY, record: {} }),
        readAudit: async () => null,
      },
      './hold': { createHold: async () => { holdCreated = true; return { holdId: UUID }; } },
    });

    const out = await idx.check({ issueKey: 'LGD-1', agentText: 'Secret' });
    assert.ok(Array.isArray(out.errors) && out.errors.length === 1);
    assert.match(out.errors[0].message, /^LeakGuard BLOCK: AUDIENCE_CANNOT_VIEW \(audit audit:/);
    assert.doesNotMatch(out.errors[0].message, /Secret/);
    assert.equal(holdCreated, false);
  });

  it('returns { errors } with holdId on HOLD and creates hold', async () => {
    let holdArgs = null;
    const idx = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({ decision: 'HOLD', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['999999999'] }) },
      './audit': {
        writeAudit: async () => ({ key: AUDIT_KEY, record: {} }),
        readAudit: async () => null,
      },
      './hold': { createHold: async (args) => { holdArgs = args; return { holdId: UUID, expiresAt: TS }; } },
    });

    const out = await idx.check({ issueKey: 'LGD-1', agentText: 'Missing' });
    assert.ok(Array.isArray(out.errors) && out.errors.length === 1);
    assert.match(out.errors[0].message, new RegExp(`^LeakGuard HOLD: PERMISSION_UNVERIFIED \\(audit ${AUDIT_KEY}\\) hold ${UUID}$`));
    assert.equal(holdArgs.issueKey, 'LGD-1');
    assert.equal(holdArgs.auditKey, AUDIT_KEY);
  });

  it('flips ALLOW to HOLD AUDIT_FAILED when writeAudit throws', async () => {
    let holdArgs = null;
    const idx = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({ decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds: [] }) },
      './audit': {
        writeAudit: async () => { throw new Error('kvs down'); },
        readAudit: async () => null,
      },
      './hold': { createHold: async (args) => { holdArgs = args; return { holdId: UUID }; } },
    });

    const out = await idx.check({ issueKey: 'LGD-1', agentText: 'Hello' });
    assert.ok(Array.isArray(out.errors));
    assert.match(out.errors[0].message, /LeakGuard HOLD: AUDIT_FAILED \(audit unavailable\)/);
    assert.equal(holdArgs.result.reasonCode, 'AUDIT_FAILED');
  });
});

describe('index.explain', () => {
  it('returns decision, reasonCode, event, and recommendedAction for valid BLOCK/HOLD audit key', async () => {
    const idx = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true, json: async () => ({ key: 'LGD-1' }) }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({}) },
      './audit': {
        writeAudit: async () => ({}),
        readAudit: async (k) => k === AUDIT_KEY ? { ts: TS, issue: 'LGD-1', event: 'CHECK', decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW' } : undefined,
      },
      './hold': { createHold: async () => null },
    });

    const out = await idx.explain({ auditKey: AUDIT_KEY });
    assert.equal(out.decision, 'BLOCK');
    assert.equal(out.reasonCode, 'AUDIENCE_CANNOT_VIEW');
    assert.equal(out.event, 'CHECK');
    assert.match(out.recommendedAction, /Grant Confluence read access/);
  });

  it('prioritizes terminal hold events (HOLD_PUBLISH_UNKNOWN, HOLD_EXPIRED, HOLD_REJECTED) over reasonCode', async () => {
    const cases = [
      ['HOLD_PUBLISH_UNKNOWN', 'INTERNAL_ERROR', /Check the Jira issue before manually reposting/],
      ['HOLD_EXPIRED', 'PERMISSION_UNVERIFIED', /expired after 24 hours and was discarded/],
      ['HOLD_REJECTED', 'PERMISSION_UNVERIFIED', /rejected by an administrator and discarded/],
    ];
    for (const [event, reasonCode, expected] of cases) {
      const idx = loadWithMocks(require.resolve('../src/index.js'), {
        '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true, json: async () => ({ key: 'LGD-1' }) }) }), route: (s) => s.join('') },
        './engine': { evaluate: async () => ({}) },
        './audit': {
          writeAudit: async () => ({}),
          readAudit: async () => ({ ts: TS, issue: 'LGD-1', event, decision: 'HOLD', reasonCode }),
        },
        './hold': { createHold: async () => null },
      });
      const out = await idx.explain({ auditKey: AUDIT_KEY });
      assert.equal(out.event, event);
      assert.match(out.recommendedAction, expected);
      assert.doesNotMatch(out.recommendedAction, /Recheck & Publish/);
    }
  });

  it('returns unavailable for ALLOW records, unknown reasonCode, mismatched issue key, invalid key, or no issue access', async () => {
    const idxNoAccess = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: false, status: 404 }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({}) },
      './audit': {
        writeAudit: async () => ({}),
        readAudit: async () => ({ ts: TS, issue: 'LGD-1', event: 'CHECK', decision: 'ALLOW', reasonCode: 'NO_LINKS' }),
      },
      './hold': { createHold: async () => null },
    });

    const badKey = await idxNoAccess.explain({ auditKey: 'audit:bad' });
    assert.match(badKey.message, /No LeakGuard stop record is available/);
    const noAccess = await idxNoAccess.explain({ auditKey: AUDIT_KEY });
    assert.match(noAccess.message, /No LeakGuard stop record is available/);

    const idxMismatch = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true, json: async () => ({ key: 'OTHER-2' }) }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({}) },
      './audit': {
        writeAudit: async () => ({}),
        readAudit: async () => ({ ts: TS, issue: 'LGD-1', event: 'CHECK', decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW' }),
      },
      './hold': { createHold: async () => null },
    });
    assert.match((await idxMismatch.explain({ auditKey: AUDIT_KEY })).message, /No LeakGuard stop record is available/);

    const idxBadReason = loadWithMocks(require.resolve('../src/index.js'), {
      '@forge/api': { asUser: () => ({ requestJira: async () => ({ ok: true, json: async () => ({ key: 'LGD-1' }) }) }), route: (s) => s.join('') },
      './engine': { evaluate: async () => ({}) },
      './audit': {
        writeAudit: async () => ({}),
        readAudit: async () => ({ ts: TS, issue: 'LGD-1', event: 'CHECK', decision: 'BLOCK', reasonCode: 'INJECTED_REASON' }),
      },
      './hold': { createHold: async () => null },
    });
    assert.match((await idxBadReason.explain({ auditKey: AUDIT_KEY })).message, /No LeakGuard stop record is available/);
  });
});

describe('resolver admin gate and destination authorization', () => {
  function makeResolver({ adminOk = true, issuePerms = {} } = {}) {
    class MockResolver {
      constructor() { this.defs = {}; }
      define(name, fn) { this.defs[name] = fn; }
      getDefinitions() { return this.defs; }
    }
    return loadWithMocks(require.resolve('../src/resolver.js'), {
      '@forge/resolver': MockResolver,
      '@forge/kvs': {
        WhereConditions: { beginsWith: (p) => p },
        kvs: {
          get: async (k) => k === `hold-meta:${UUID}` ? { holdId: UUID, issueKey: 'LGD-1' } : null,
          query: () => ({
            where: () => ({
              limit: () => ({
                getMany: async () => ({
                  results: [
                    { key: `hold-meta:${UUID}`, value: { holdId: UUID, issueKey: 'LGD-1', status: 'PUBLISH_UNKNOWN', reasonCode: 'PERMISSION_UNVERIFIED' } },
                    { key: 'hold-meta:other', value: { holdId: 'other', issueKey: 'SECRET-9', status: 'PUBLISH_UNKNOWN', reasonCode: 'PERMISSION_UNVERIFIED' } },
                  ],
                }),
              }),
            }),
          }),
        },
      },
      '@forge/api': {
        asUser: () => ({
          requestJira: async (url) => {
            if (url.includes('permissions=ADMINISTER')) {
              return { ok: true, json: async () => ({ permissions: { ADMINISTER: { havePermission: adminOk } } }) };
            }
            const m = /issueKey=([^&]+)/.exec(url);
            const key = m && m[1];
            const p = issuePerms[key] || { browse: true, addComments: true };
            return {
              ok: true,
              json: async () => ({
                permissions: {
                  BROWSE_PROJECTS: { havePermission: p.browse },
                  ADD_COMMENTS: { havePermission: p.addComments },
                },
              }),
            };
          },
        }),
        route: (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (vals[i] ?? ''), ''),
      },
      './audit': {
        listRecentAudits: async () => [
          { key: AUDIT_KEY, ts: TS, issue: 'LGD-1', event: 'CHECK', decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds: [] },
          { key: `audit:${TS}:SECRET-9:${UUID}`, ts: TS, issue: 'SECRET-9', event: 'CHECK', decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds: [] },
        ],
      },
      './hold': {
        listPendingHolds: async () => [
          { holdId: UUID, issueKey: 'LGD-1', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['999'] },
          { holdId: UUID, issueKey: 'SECRET-9', reasonCode: 'PERMISSION_UNVERIFIED', pageIds: ['999'] },
        ],
        approveHold: async (id, { accountId, useUser }) => ({ status: 'STILL_HELD', reasonCode: 'PERMISSION_UNVERIFIED', id, accountId, useUser }),
        rejectHold: async (id, { accountId }) => ({ status: 'REJECTED', id, accountId }),
      },
    });
  }

  it('returns FORBIDDEN for non-admin or missing context.accountId', async () => {
    const r = makeResolver({ adminOk: false });
    assert.deepEqual(await r._defs.getDashboard({ context: { accountId: 'acc1' } }), { error: 'FORBIDDEN' });
    assert.deepEqual(await r._defs.approveHold({ payload: { holdId: UUID }, context: { accountId: 'acc1' } }), { error: 'FORBIDDEN' });

    const rAdmin = makeResolver({ adminOk: true });
    assert.deepEqual(await rAdmin._defs.getDashboard({ context: {} }), { error: 'FORBIDDEN' });
  });

  it('filters dashboard to browsable issues and enforces canonical UUID + ADD_COMMENTS on approve', async () => {
    const r = makeResolver({
      adminOk: true,
      issuePerms: {
        'LGD-1': { browse: true, addComments: false },
        'SECRET-9': { browse: false, addComments: false },
      },
    });

    const dash = await r._defs.getDashboard({ context: { accountId: 'acc1' } });
    assert.equal(dash.metrics.pendingHolds, 1);
    assert.equal(dash.pendingHolds[0].issueKey, 'LGD-1');
    assert.equal(dash.publishUnknown.length, 1);
    assert.equal(dash.publishUnknown[0].issueKey, 'LGD-1');
    assert.equal(dash.recentDecisions.length, 1);
    assert.equal(dash.recentDecisions[0].issueKey, 'LGD-1');

    // Non-canonical 36-char string with hyphens must be rejected by HOLDID_RE.
    const nonUuid = '------------------------------------';
    assert.deepEqual(await r._defs.approveHold({ payload: { holdId: nonUuid }, context: { accountId: 'acc1' } }), { error: 'BAD_INPUT' });

    // LGD-1 has browse=true, addComments=false -> FORBIDDEN on approve, allowed on reject.
    assert.deepEqual(await r._defs.approveHold({ payload: { holdId: UUID }, context: { accountId: 'acc1' } }), { error: 'FORBIDDEN' });
    const rej = await r._defs.rejectHold({ payload: { holdId: UUID }, context: { accountId: 'acc1' } });
    assert.equal(rej.status, 'REJECTED');
  });

  it('approves when admin has BROWSE_PROJECTS + ADD_COMMENTS on destination issue', async () => {
    const r = makeResolver({ adminOk: true, issuePerms: { 'LGD-1': { browse: true, addComments: true } } });
    const app = await r._defs.approveHold({ payload: { holdId: UUID }, context: { accountId: 'acc1' } });
    assert.equal(app.status, 'STILL_HELD');
    assert.equal(app.useUser, true);
  });
});
