'use strict';
const crypto = require('node:crypto');
const { kvs, WhereConditions } = require('@forge/kvs');
const { writeAudit } = require('./audit');
const { evaluate } = require('./engine');
const { publishComment } = require('./publish');

const HOLDABLE = ['PERMISSION_UNVERIFIED', 'AUDIENCE_UNVERIFIED', 'CHECK_BUDGET_EXCEEDED', 'AUDIT_FAILED', 'INTERNAL_ERROR'];
const DAY_MS = 24 * 3600 * 1000;
const MAX_PAGES = 50;

const metaKey = (id) => `hold-meta:${id}`;
const bodyKey = (id) => `hold-body:${id}`;
const claimKey = (id) => `hold-claim:${id}`;

function isExpired(meta, nowMs) {
  const exp = Date.parse(meta && meta.expiresAt);
  return !Number.isFinite(exp) || exp <= nowMs;
}

async function acquireClaim(holdId, owner) {
  try {
    await kvs.set(claimKey(holdId), { owner, at: new Date().toISOString() }, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (e) {
    return false;
  }
}

async function releaseClaim(holdId) {
  try {
    await kvs.delete(claimKey(holdId));
  } catch (e) {
    // best-effort release
  }
}

async function createHold({ issueKey, agentText, result, auditKey }) {
  if (!result || result.decision !== 'HOLD' || !HOLDABLE.includes(result.reasonCode)) return null;
  const holdId = crypto.randomUUID();
  const created = Date.now();
  const meta = {
    v: 1,
    holdId,
    issueKey,
    reasonCode: result.reasonCode,
    pageIds: Array.isArray(result.pageIds) ? [...result.pageIds] : [],
    auditKey: auditKey ?? null,
    createdAt: new Date(created).toISOString(),
    expiresAt: new Date(created + DAY_MS).toISOString(),
    status: 'PENDING',
    resolvedAt: null,
    resolvedBy: null,
  };
  // Body first: a meta without a body is recoverable; compensate if meta creation fails.
  await kvs.setSecret(bodyKey(holdId), { agentText }, { ttl: { value: 24, unit: 'HOURS' } });
  try {
    await kvs.set(metaKey(holdId), meta);
  } catch (err) {
    try {
      await kvs.deleteSecret(bodyKey(holdId));
    } catch (e) {
      // best-effort compensation
    }
    throw err;
  }
  return { holdId, expiresAt: meta.expiresAt };
}

async function expireHoldClaimed(meta, nowMs) {
  meta.status = 'EXPIRED';
  meta.resolvedAt = new Date(nowMs).toISOString();
  meta.resolvedBy = null;
  await kvs.set(metaKey(meta.holdId), meta);
  await kvs.deleteSecret(bodyKey(meta.holdId));
  await writeAudit({
    issueKey: meta.issueKey,
    event: 'HOLD_EXPIRED',
    decision: 'HOLD',
    reasonCode: meta.reasonCode,
    pageIds: meta.pageIds || [],
    holdId: meta.holdId,
  });
}

async function listPendingHolds({ now = Date.now() } = {}) {
  const metas = [];
  let cursor;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    let q = kvs.query().where('key', WhereConditions.beginsWith('hold-meta:')).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results || []) metas.push(r.value);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  const pending = [];
  for (const meta of metas) {
    if (!meta || meta.status !== 'PENDING') continue;
    if (isExpired(meta, now)) {
      const claimOwner = `expire:${crypto.randomUUID()}`;
      if (await acquireClaim(meta.holdId, claimOwner)) {
        try {
          const fresh = await kvs.get(metaKey(meta.holdId));
          if (fresh && fresh.status === 'PENDING' && isExpired(fresh, now)) {
            await expireHoldClaimed(fresh, now);
          }
        } catch (e) {
          // expiry is best-effort; an overdue hold is still never listed as actionable
        } finally {
          await releaseClaim(meta.holdId);
        }
      }
      continue;
    }
    pending.push(meta);
  }
  return pending;
}

async function revertToPending(meta) {
  meta.status = 'PENDING';
  await kvs.set(metaKey(meta.holdId), meta);
}

async function stillHeld(meta, reasonCode, pageIds) {
  const { key } = await writeAudit({
    issueKey: meta.issueKey,
    event: 'HOLD_STILL_HELD',
    decision: 'HOLD',
    reasonCode,
    pageIds,
    holdId: meta.holdId,
  });
  return { status: 'STILL_HELD', reasonCode, auditKey: key };
}

// Body of approveHold after the hold has been moved to PUBLISHING.
async function runPublishing(meta, holdId, { accountId, useUser }, state) {
  const body = await kvs.getSecret(bodyKey(holdId));
  if (!body || typeof body.agentText !== 'string') {
    // Missing secret -> terminal expired state, never endlessly PENDING.
    await expireHoldClaimed(meta, Date.now());
    return { status: 'EXPIRED' };
  }

  // approveHold never overrides anything: re-verify from scratch.
  const evalResult = await evaluate({ issueKey: meta.issueKey, agentText: body.agentText });

  if (evalResult.decision === 'BLOCK') {
    meta.status = 'BLOCKED';
    meta.resolvedAt = new Date().toISOString();
    meta.resolvedBy = accountId;
    await kvs.set(metaKey(holdId), meta);
    await kvs.deleteSecret(bodyKey(holdId));
    const { key } = await writeAudit({
      issueKey: meta.issueKey,
      event: 'HOLD_BLOCKED',
      decision: 'BLOCK',
      reasonCode: evalResult.reasonCode,
      pageIds: evalResult.pageIds,
      holdId,
    });
    return { status: 'BLOCKED', reasonCode: evalResult.reasonCode, auditKey: key };
  }

  if (evalResult.decision !== 'ALLOW') {
    await revertToPending(meta);
    return stillHeld(meta, evalResult.reasonCode, evalResult.pageIds);
  }

  // P0-5: recheck expiry after evaluation.
  const pubNow = Date.now();
  if (isExpired(meta, pubNow)) {
    await expireHoldClaimed(meta, pubNow);
    return { status: 'EXPIRED' };
  }

  // P0-7: write and verify HOLD_PUBLISH_AUTHORIZED audit BEFORE POST.
  let authAuditKey;
  try {
    const authAudit = await writeAudit({
      issueKey: meta.issueKey,
      event: 'HOLD_PUBLISH_AUTHORIZED',
      decision: 'ALLOW',
      reasonCode: evalResult.reasonCode,
      pageIds: evalResult.pageIds,
      holdId,
    });
    authAuditKey = authAudit.key;
  } catch (e) {
    await revertToPending(meta);
    return { status: 'STILL_HELD', reasonCode: 'AUDIT_FAILED' };
  }

  // P0-4: persist attempt ID before POST.
  meta.publishAttemptId = crypto.randomUUID();
  await kvs.set(metaKey(holdId), meta);
  state.attemptPersisted = true;

  // P0-5: final expiry recheck immediately before the POST.
  const lastNow = Date.now();
  if (isExpired(meta, lastNow)) {
    await expireHoldClaimed(meta, lastNow);
    return { status: 'EXPIRED' };
  }

  let commentId;
  try {
    const published = await publishComment(meta.issueKey, body.agentText, { useUser });
    commentId = published.commentId;
  } catch (err) {
    if (err && err.definiteFailure) {
      await revertToPending(meta);
      return stillHeld(meta, 'INTERNAL_ERROR', evalResult.pageIds);
    }
    // Ambiguous outcome (timeout, network error, 5xx, missing commentId): never retry blindly.
    state.keepClaim = true;
    meta.status = 'PUBLISH_UNKNOWN';
    meta.resolvedAt = new Date().toISOString();
    meta.resolvedBy = accountId;
    await kvs.set(metaKey(holdId), meta);
    const { key } = await writeAudit({
      issueKey: meta.issueKey,
      event: 'HOLD_PUBLISH_UNKNOWN',
      decision: 'HOLD',
      reasonCode: 'INTERNAL_ERROR',
      pageIds: evalResult.pageIds,
      holdId,
    });
    return { status: 'PUBLISH_UNKNOWN', reasonCode: 'INTERNAL_ERROR', auditKey: key || authAuditKey };
  }

  meta.status = 'PUBLISHED';
  meta.commentId = commentId;
  meta.resolvedAt = new Date().toISOString();
  meta.resolvedBy = accountId;
  await kvs.set(metaKey(holdId), meta);
  await kvs.deleteSecret(bodyKey(holdId));
  const { key } = await writeAudit({
    issueKey: meta.issueKey,
    event: 'HOLD_PUBLISHED',
    decision: 'ALLOW',
    reasonCode: evalResult.reasonCode,
    pageIds: evalResult.pageIds,
    holdId,
  });
  return { status: 'PUBLISHED', reasonCode: evalResult.reasonCode, auditKey: key };
}

async function approveHold(holdId, { accountId, useUser = true }) {
  const claimOwner = `approve:${crypto.randomUUID()}`;
  const claimed = await acquireClaim(holdId, claimOwner);
  if (!claimed) {
    const current = await kvs.get(metaKey(holdId));
    if (!current) return { status: 'NOT_FOUND' };
    if (current.status === 'PUBLISH_UNKNOWN') return { status: 'PUBLISH_UNKNOWN' };
    return { status: 'ALREADY_RESOLVED' };
  }

  let keepClaim = false;
  try {
    const meta = await kvs.get(metaKey(holdId));
    if (!meta) return { status: 'NOT_FOUND' };
    if (meta.status === 'PUBLISH_UNKNOWN') return { status: 'PUBLISH_UNKNOWN' };
    if (meta.status !== 'PENDING') return { status: 'ALREADY_RESOLVED' };

    const preNow = Date.now();
    if (isExpired(meta, preNow)) {
      await expireHoldClaimed(meta, preNow);
      return { status: 'EXPIRED' };
    }

    meta.status = 'PUBLISHING';
    await kvs.set(metaKey(holdId), meta);

    // B2: once PUBLISHING, any unexpected failure must never leave the hold stuck.
    const state = { attemptPersisted: false, keepClaim: false };
    try {
      return await runPublishing(meta, holdId, { accountId, useUser }, state);
    } catch (unexpected) {
      if (state.attemptPersisted) {
        // A POST may have been attempted: never retry blindly.
        state.keepClaim = true;
        meta.status = 'PUBLISH_UNKNOWN';
        meta.resolvedAt = new Date().toISOString();
        meta.resolvedBy = accountId;
        try {
          await kvs.set(metaKey(holdId), meta);
        } catch (e) {
          // best-effort
        }
        let auditKey;
        try {
          const a = await writeAudit({
            issueKey: meta.issueKey,
            event: 'HOLD_PUBLISH_UNKNOWN',
            decision: 'HOLD',
            reasonCode: 'INTERNAL_ERROR',
            pageIds: meta.pageIds || [],
            holdId,
          });
          auditKey = a && a.key;
        } catch (e) {
          // best-effort
        }
        return { status: 'PUBLISH_UNKNOWN', reasonCode: 'INTERNAL_ERROR', auditKey };
      }
      // No POST was attempted: terminal EXPIRED, body removed.
      meta.status = 'EXPIRED';
      meta.resolvedAt = new Date().toISOString();
      meta.resolvedBy = null;
      try {
        await kvs.set(metaKey(holdId), meta);
      } catch (e) {
        // best-effort
      }
      try {
        await kvs.deleteSecret(bodyKey(holdId));
      } catch (e) {
        // best-effort
      }
      try {
        await writeAudit({
          issueKey: meta.issueKey,
          event: 'HOLD_EXPIRED',
          decision: 'HOLD',
          reasonCode: meta.reasonCode,
          pageIds: meta.pageIds || [],
          holdId,
        });
      } catch (e) {
        // best-effort
      }
      return { status: 'EXPIRED' };
    } finally {
      if (state.keepClaim) keepClaim = true;
    }
  } finally {
    if (!keepClaim) await releaseClaim(holdId);
  }
}

async function rejectHold(holdId, { accountId }) {
  const claimOwner = `reject:${crypto.randomUUID()}`;
  const claimed = await acquireClaim(holdId, claimOwner);
  if (!claimed) {
    const current = await kvs.get(metaKey(holdId));
    if (!current) return { status: 'NOT_FOUND' };
    if (current.status === 'PUBLISH_UNKNOWN') return { status: 'PUBLISH_UNKNOWN' };
    return { status: 'ALREADY_RESOLVED' };
  }

  try {
    const meta = await kvs.get(metaKey(holdId));
    if (!meta) return { status: 'NOT_FOUND' };
    if (meta.status === 'PUBLISH_UNKNOWN') return { status: 'PUBLISH_UNKNOWN' };
    if (meta.status !== 'PENDING') return { status: 'ALREADY_RESOLVED' };

    await kvs.deleteSecret(bodyKey(holdId));
    meta.status = 'REJECTED';
    meta.resolvedAt = new Date().toISOString();
    meta.resolvedBy = accountId;
    await kvs.set(metaKey(holdId), meta);
    const { key } = await writeAudit({
      issueKey: meta.issueKey,
      event: 'HOLD_REJECTED',
      decision: 'HOLD',
      reasonCode: meta.reasonCode,
      pageIds: meta.pageIds || [],
      holdId,
    });
    return { status: 'REJECTED', auditKey: key };
  } finally {
    await releaseClaim(holdId);
  }
}

module.exports = { HOLDABLE, createHold, listPendingHolds, approveHold, rejectHold };
