'use strict';
const assert = require('node:assert');
const crypto = require('node:crypto');
const { kvs, WhereConditions } = require('@forge/kvs');

const MAX_PAGES = 50;

// Content-free audit record: never agent text, never page titles, never user-supplied rule names.
async function writeAudit({ issueKey, event, decision, reasonCode, pageIds, holdId }) {
  const ts = new Date().toISOString();
  const key = `audit:${ts}:${issueKey}:${crypto.randomUUID()}`;
  const record = {
    v: 1,
    ts,
    issue: issueKey,
    event,
    decision,
    reasonCode,
    pageIds: Array.isArray(pageIds) ? [...pageIds] : [],
    rule: null,
    holdId: holdId ?? null,
  };
  await kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' });
  const stored = await kvs.get(key);
  if (stored === undefined || stored === null) throw new Error('audit read-back failed: record missing');
  assert.deepStrictEqual(stored, record, 'audit read-back mismatch');
  return { key, record };
}

async function readAudit(key) {
  const value = await kvs.get(key);
  return value === null ? undefined : value;
}

async function listRecentAudits({ limit = 25 } = {}) {
  const n = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 25;
  const all = [];
  let cursor;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    let q = kvs.query().where('key', WhereConditions.beginsWith('audit:')).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results || []) all.push({ ...r.value, key: r.key });
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  // Keys embed the ISO-ms timestamp, so descending key order is newest first.
  all.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  return all.slice(0, n);
}

module.exports = { writeAudit, readAudit, listRecentAudits };
