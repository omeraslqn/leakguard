'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkAgentText, decide } = require('../src/decide');

test('validates agent text in precedence order and accepts 20,000 code units', () => {
  const cases = [
    [undefined, 'EMPTY_AGENT_RESPONSE'], [123, 'EMPTY_AGENT_RESPONSE'],
    [' \t\n', 'EMPTY_AGENT_RESPONSE'], [' '.repeat(20001), 'EMPTY_AGENT_RESPONSE'],
    ['Prefix {{issue\n.key}} suffix', 'UNRENDERED_SMART_VALUE'],
    ['x'.repeat(20001) + '{{}}', 'UNRENDERED_SMART_VALUE'],
    ['x'.repeat(20001), 'RESPONSE_TOO_LARGE'],
  ];
  for (const [text, reasonCode] of cases) {
    assert.deepEqual(checkAgentText(text), { decision: 'HOLD', reasonCode, pageIds: [] });
  }
  assert.equal(checkAgentText('x'.repeat(20000)), null);
});

const visible = (pageId) => ({ pageId, status: 'ok', allowed: true });
const denied = (pageId) => ({ pageId, status: 'ok', allowed: false });
const budget = { pageId: '2', status: 'budget' };
const missing = { pageId: '1', status: 'notfound' };

test('validates checks before returning no-links and applies decision precedence', () => {
  assert.deepEqual(decide([], null), { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds: [] });
  assert.deepEqual(decide([], []), { decision: 'ALLOW', reasonCode: 'NO_LINKS', pageIds: [] });
  assert.deepEqual(decide([], [visible('1')]), { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds: [] });
  const pageIds = ['1', '2'];
  const cases = [
    [[budget, denied('1')], 'BLOCK', 'AUDIENCE_CANNOT_VIEW'],
    [[missing, denied('2')], 'BLOCK', 'AUDIENCE_CANNOT_VIEW'],
    [[missing, budget], 'HOLD', 'CHECK_BUDGET_EXCEEDED'],
    [[missing, visible('2')], 'HOLD', 'PERMISSION_UNVERIFIED'],
    [[visible('2'), visible('1')], 'ALLOW', 'ALL_VISIBLE'],
  ];
  for (const [checks, decision, reasonCode] of cases) {
    assert.deepEqual(decide(pageIds, checks), { decision, reasonCode, pageIds });
  }
});

test('rejects malformed checks before acting on a denial', () => {
  const cases = [
    [['1', '2'], null], [['1', '2'], [denied('1')]],
    [['1', '2'], [denied('1'), { status: 'error' }]],
    [['1', '2'], [denied('1'), visible('1')]], [['1', '2'], [denied('1'), visible('3')]],
    [['1', '2'], [denied('1'), { pageId: '2', status: 'ok' }]],
    [['1', '1'], [denied('1'), visible('1')]], [Array(1), [visible('1')]], [null, []],
  ];
  for (const [ids, checks] of cases) {
    assert.deepEqual(decide(ids, checks), { decision: 'HOLD', reasonCode: 'INTERNAL_ERROR', pageIds: ids ?? [] });
  }
  const checksWithHole = [denied('1')];
  checksWithHole.length = 2;
  assert.equal(decide(['1', '2'], checksWithHole).reasonCode, 'INTERNAL_ERROR');
});
