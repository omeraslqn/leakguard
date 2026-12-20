'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { kvs } = require('@forge/kvs');

// ---- in-memory KVS fake (installed before requiring the module under test) ----
let store = new Map();
let calls = [];
let pageSize = 100;
let corruptReadBack = null; // fn(record) -> value returned by get

test.mock.method(kvs, 'set', async (key, value, options) => {
  calls.push({ op: 'set', key, options });
  if (options && options.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error('key exists');
  store.set(key, structuredClone(value));
});
test.mock.method(kvs, 'get', async (key) => {
  const v = store.get(key);
  if (corruptReadBack && v !== undefined) return corruptReadBack(structuredClone(v));
  return v === undefined ? undefined : structuredClone(v);
});
test.mock.method(kvs, 'query', () => {
  const st = { prefix: '', cursor: 0, limit: 100 };
  const b = {
    where(_p, cond) { st.prefix = cond.value !== undefined ? cond.value : cond.values[0]; return b; },
    cursor(c) { st.cursor = Number(c); return b; },
    limit(n) { st.limit = n; return b; },
    async getMany() {
      calls.push({ op: 'query', prefix: st.prefix, cursor: st.cursor, limit: st.limit });
      const keys = [...store.keys()].filter((k) => k.startsWith(st.prefix)).sort();
      const size = Math.min(st.limit, pageSize);
      const slice = keys.slice(st.cursor, st.cursor + size);
      const next = st.cursor + size < keys.length ? String(st.cursor + size) : undefined;
      return { results: slice.map((k) => ({ key: k, value: structuredClone(store.get(k)) })), nextCursor: next };
    },
  };
  return b;
});

const { writeAudit, readAudit, listRecentAudits } = require('../src/audit');

const KEY_RE = /^audit:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z):([A-Z][A-Z0-9_]*-\d+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const base = { issueKey: 'LGD-1', event: 'CHECK', decision: 'BLOCK', reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds: ['111'] };

test.beforeEach(() => { store = new Map(); calls = []; pageSize = 100; corruptReadBack = null; });

test('writeAudit: key matches contract regex and record has exact shape', async () => {
  const { key, record } = await writeAudit({ ...base, rule: 'My Rule-1.x_y' });
  const m = KEY_RE.exec(key);
  assert.ok(m);
  assert.strictEqual(m[1], record.ts);
  assert.strictEqual(m[2], 'LGD-1');
  assert.deepStrictEqual(record, {
    v: 1, ts: record.ts, issue: 'LGD-1', event: 'CHECK', decision: 'BLOCK',
    reasonCode: 'AUDIENCE_CANNOT_VIEW', pageIds: ['111'], rule: null, holdId: null,
  });
  assert.deepStrictEqual(store.get(key), record);
});

test('writeAudit: uses FAIL_IF_EXISTS', async () => {
  await writeAudit(base);
  const set = calls.find((c) => c.op === 'set');
  assert.deepStrictEqual(set.options, { keyPolicy: 'FAIL_IF_EXISTS' });
});

test('writeAudit: keeps holdId and defaults missing to null', async () => {
  const a = await writeAudit({ ...base, holdId: 'abc' });
  assert.strictEqual(a.record.holdId, 'abc');
  const b = await writeAudit(base);
  assert.strictEqual(b.record.holdId, null);
  assert.strictEqual(b.record.rule, null);
});

test('writeAudit: always stores rule: null (P0-8)', async () => {
  const cases = [undefined, null, '', 'ok rule', 'bad/rule', '<script>', 'new\nline', 42];
  for (const rule of cases) {
    const { record } = await writeAudit({ ...base, rule });
    assert.strictEqual(record.rule, null, String(rule));
  }
});

test('writeAudit: never stores extra fields such as agentText', async () => {
  const { record } = await writeAudit({ ...base, agentText: 'SECRET', title: 'Secret page' });
  assert.deepStrictEqual(Object.keys(record).sort(),
    ['decision', 'event', 'holdId', 'issue', 'pageIds', 'reasonCode', 'rule', 'ts', 'v']);
  assert.ok(!JSON.stringify([...store.values()]).includes('SECRET'));
});

test('writeAudit: copies pageIds, non-array becomes []', async () => {
  const ids = ['1', '2'];
  const { record } = await writeAudit({ ...base, pageIds: ids });
  ids.push('3');
  assert.deepStrictEqual(record.pageIds, ['1', '2']);
  assert.deepStrictEqual((await writeAudit({ ...base, pageIds: undefined })).record.pageIds, []);
});

test('writeAudit: throws when kvs.set fails', async () => {
  kvs.set.mock.mockImplementationOnce(async () => { throw new Error('boom'); });
  await assert.rejects(writeAudit(base), /boom/);
});

test('writeAudit: throws when read-back is missing', async () => {
  kvs.get.mock.mockImplementationOnce(async () => undefined);
  await assert.rejects(writeAudit(base), /missing/);
});

test('writeAudit: throws on read-back mismatch in any field', async () => {
  const mutations = [
    (r) => ({ ...r, decision: 'ALLOW' }),
    (r) => ({ ...r, pageIds: ['999'] }),
    (r) => ({ ...r, rule: 'x' }),
    (r) => ({ ...r, holdId: 'h' }),
    (r) => ({ ...r, extra: 1 }),
    (r) => { const { v, ...rest } = r; return rest; },
  ];
  for (const m of mutations) {
    corruptReadBack = m;
    await assert.rejects(writeAudit(base), assert.AssertionError);
  }
});

test('readAudit: returns record or undefined', async () => {
  const { key, record } = await writeAudit(base);
  assert.deepStrictEqual(await readAudit(key), record);
  assert.strictEqual(await readAudit('audit:nope'), undefined);
});

function seed(n) {
  for (let i = 0; i < n; i += 1) {
    const ts = new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString();
    const key = `audit:${ts}:LGD-${i}:00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    store.set(key, { v: 1, ts, issue: `LGD-${i}`, event: 'CHECK', decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds: [], rule: null, holdId: null });
  }
  store.set('hold-meta:x', { not: 'audit' });
}

test('listRecentAudits: newest first, includes key, ignores other prefixes, default 25', async () => {
  seed(30);
  const list = await listRecentAudits();
  assert.strictEqual(list.length, 25);
  assert.strictEqual(list[0].issue, 'LGD-29');
  assert.strictEqual(list[24].issue, 'LGD-5');
  assert.ok(list.every((r) => KEY_RE.test(r.key)));
  assert.ok(list.every((r, i) => i === 0 || list[i - 1].ts > r.ts));
  assert.ok(calls.filter((c) => c.op === 'query').every((c) => c.prefix === 'audit:' && c.limit === 100));
});

test('listRecentAudits: clamps limit to 1..100', async () => {
  seed(150);
  assert.strictEqual((await listRecentAudits({ limit: 0 })).length, 1);
  assert.strictEqual((await listRecentAudits({ limit: -5 })).length, 1);
  assert.strictEqual((await listRecentAudits({ limit: 1000 })).length, 100);
  assert.strictEqual((await listRecentAudits({ limit: 3 })).length, 3);
  assert.strictEqual((await listRecentAudits({ limit: NaN })).length, 25);
});

test('listRecentAudits: paginates with cursor so the newest records are found', async () => {
  seed(130);
  pageSize = 40;
  const list = await listRecentAudits({ limit: 100 });
  assert.strictEqual(list[0].issue, 'LGD-129');
  assert.strictEqual(list.length, 100);
  assert.ok(calls.filter((c) => c.op === 'query').length >= 4);
});

test('listRecentAudits: empty store', async () => {
  assert.deepStrictEqual(await listRecentAudits(), []);
});
