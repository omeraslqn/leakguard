'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const forge = require('@forge/api');

const app = {
  async requestJira() { throw new Error('Unexpected Jira request'); },
  async requestConfluence() { throw new Error('Unexpected Confluence request'); },
};
test.mock.method(forge, 'asApp', () => app);
const { evaluate } = require('../src/engine');

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const issueKey = 'ENG_2-42';
const siteInfo = reply({ baseUrl: 'https://home.atlassian.net' });
const link = (id) => `/wiki/spaces/ENG/pages/${id}`;
const result = (decision, reasonCode, pageIds = []) => ({ decision, reasonCode, pageIds });

function mockJira(t, options = {}) {
  return t.mock.method(app, 'requestJira', async ({ value }) => {
    if (value === '/rest/api/3/serverInfo') return siteInfo;
    if (value === '/rest/api/3/users/search?maxResults=1000') {
      return options.directoryResponse ?? reply(
        Array.from({ length: options.audienceSize ?? 2 }, (_, id) => ({ accountId: `viewer-${id}` }))
      );
    }
    if (value === `/rest/api/3/user/permission/search?issueKey=${issueKey}&permissions=BROWSE_PROJECTS&maxResults=1000`) {
      const users = Array.from({ length: options.audienceSize ?? 2 }, (_, id) => ({
        accountId: `viewer-${id}`, accountType: 'atlassian', active: true,
      }));
      return options.usersResponse ?? reply(users);
    }
    if (value === '/rest/api/3/project/ENG_2/permissionscheme') return reply({ id: 123 });
    if (value === '/rest/api/3/permissionscheme/123/permission') {
      options.onGrants?.();
      return reply({ permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group' } }] });
    }
    throw new Error(`Unexpected path ${value}`);
  });
}

test('validates the response before the issue key and before any Jira lookup', async (t) => {
  const jira = t.mock.method(app, 'requestJira');
  assert.deepEqual(await evaluate(), result('HOLD', 'EMPTY_AGENT_RESPONSE'));
  assert.deepEqual(await evaluate({ issueKey: 'invalid', agentText: '{{issue.key}}' }),
    result('HOLD', 'UNRENDERED_SMART_VALUE'));
  assert.deepEqual(await evaluate({ issueKey, agentText: 'x'.repeat(20001) }), result('HOLD', 'RESPONSE_TOO_LARGE'));
  for (const badKey of [null, 'eng-42', 'ENG-abc', ' ENG-42', { toString: () => issueKey }]) {
    assert.deepEqual(await evaluate({ issueKey: badKey, agentText: 'valid text' }), result('HOLD', 'BAD_INPUT'));
  }
  assert.equal(jira.mock.callCount(), 0);
});

test('checks the host even for no-link text and stops before querying the audience for rejected links', async (t) => {
  const jira = mockJira(t);
  const cases = [
    ['Read https://example.org/?q=1', result('ALLOW', 'NO_LINKS')],
    [`${link('1')} /wiki/x/abc`, result('HOLD', 'UNSUPPORTED_CONFLUENCE_URL', ['1'])],
    [`${link('1')} /wiki/x/abc https://other.atlassian.net/wiki/x/bar`, result('HOLD', 'FOREIGN_CONFLUENCE_URL', ['1'])],
    [['1', '2', '3', '4', '5', '6'].map(link).join(' '), result('HOLD', 'CHECK_BUDGET_EXCEEDED', ['1', '2', '3', '4', '5', '6'])],
  ];
  for (const [agentText, expected] of cases) {
    assert.deepEqual(await evaluate({ issueKey, agentText }), expected);
  }
  assert.deepEqual(jira.mock.calls.map(({ arguments: [path] }) => path.value), cases.map(() => '/rest/api/3/serverInfo'));
});

test('holds when the audience is unverified or its cap is exceeded', async (t) => {
  const options = { audienceSize: 26 };
  mockJira(t, options);
  t.mock.method(console, 'warn', () => {});
  const confluence = t.mock.method(app, 'requestConfluence');
  assert.deepEqual(await evaluate({ issueKey, agentText: link('1') }), result('HOLD', 'CHECK_BUDGET_EXCEEDED', ['1']));
  options.usersResponse = reply({}, 403);
  assert.deepEqual(await evaluate({ issueKey, agentText: link('2') }), result('HOLD', 'AUDIENCE_UNVERIFIED', ['2']));
  assert.equal(confluence.mock.callCount(), 0);
});

test('allows 50 checks and holds when the number of pairs is higher', async (t) => {
  const options = { audienceSize: 10 };
  mockJira(t, options);
  const confluence = t.mock.method(app, 'requestConfluence', async () => reply({ hasPermission: true }));
  const pageIds = ['1', '2', '3', '4', '5'];
  const agentText = pageIds.map(link).join(' ');
  assert.deepEqual(await evaluate({ issueKey, agentText }), result('ALLOW', 'ALL_VISIBLE', pageIds));
  assert.equal(confluence.mock.callCount(), 50);

  options.audienceSize = 17;
  const overBudgetPages = pageIds.slice(0, 3);
  assert.deepEqual(await evaluate({ issueKey, agentText: overBudgetPages.map(link).join(' ') }),
    result('HOLD', 'CHECK_BUDGET_EXCEEDED', overBudgetPages));
  assert.equal(confluence.mock.callCount(), 50);
});

test('checks only eligible Jira users and holds for an active customer', async (t) => {
  const users = [
    { accountId: 'viewer', accountType: 'atlassian', active: true },
    { accountId: 'app', accountType: 'app', active: true },
    { accountId: 'inactive', accountType: 'atlassian', active: false },
  ];
  mockJira(t, { usersResponse: reply(users), directoryResponse: reply([...users]) });
  t.mock.method(console, 'warn', () => {});
  const confluence = t.mock.method(app, 'requestConfluence', async () => reply({ hasPermission: true }));
  assert.deepEqual(await evaluate({ issueKey, agentText: link('1') }), result('ALLOW', 'ALL_VISIBLE', ['1']));
  assert.equal(confluence.mock.callCount(), 1);
  assert.equal(JSON.parse(confluence.mock.calls[0].arguments[1].body).subject.identifier, 'viewer');

  users.push({ accountId: 'customer', accountType: 'customer', active: true });
  assert.deepEqual(await evaluate({ issueKey, agentText: link('1') }), result('HOLD', 'AUDIENCE_UNVERIFIED', ['1']));
  assert.equal(confluence.mock.callCount(), 1);
});

test('blocks a long response with a restricted final link despite another page lookup failing', async (t) => {
  mockJira(t);
  t.mock.method(app, 'requestConfluence', async ({ value }, { body }) => {
    if (value.includes('/2/')) return reply({}, 404);
    const restricted = value.includes('/3/') && JSON.parse(body).subject.identifier === 'viewer-1';
    return reply({ hasPermission: !restricted });
  });
  const start = `${link('1')} ${link('2')} `;
  const end = ` ${link('3')}`;
  assert.deepEqual(await evaluate({ issueKey, agentText: start + 'x'.repeat(20000 - start.length - end.length) + end }),
    result('BLOCK', 'AUDIENCE_CANNOT_VIEW', ['1', '2', '3']));
  assert.deepEqual(await evaluate({ issueKey, agentText: link('2') }), result('HOLD', 'PERMISSION_UNVERIFIED', ['2']));
});

test('charges Jira lookups against the deadline measured at evaluation start', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  mockJira(t, { onGrants: () => { now = 19000; } });
  const confluence = t.mock.method(app, 'requestConfluence');
  assert.deepEqual(await evaluate({ issueKey, agentText: link('1') }), result('HOLD', 'CHECK_BUDGET_EXCEEDED', ['1']));
  assert.equal(confluence.mock.callCount(), 0);
});

test('holds when checkPages reports visibility after the evaluation deadline', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  mockJira(t);
  const checkPages = t.mock.method(require('../src/permissions'), 'checkPages', async () => {
    now = 19001;
    return [{ pageId: '1', status: 'ok', allowed: true }];
  });

  // Reload the engine so its destructured import picks up the mock.
  const enginePath = require.resolve('../src/engine');
  const originalEngine = require.cache[enginePath];
  t.after(() => { require.cache[enginePath] = originalEngine; });
  delete require.cache[enginePath];
  const { evaluate: evaluateWithLateCheck } = require('../src/engine');

  assert.deepEqual(await evaluateWithLateCheck({ issueKey, agentText: link('1') }),
    result('HOLD', 'CHECK_BUDGET_EXCEEDED', ['1']));
  assert.deepEqual(checkPages.mock.calls.map(({ arguments: args }) => args), [
    [['1'], ['viewer-0', 'viewer-1'], { deadline: 19000 }],
  ]);
});

test('converts unexpected failures into internal-error results', async (t) => {
  t.mock.method(app, 'requestJira', async () => { throw new Error('Jira unavailable'); });
  assert.deepEqual(await evaluate({ issueKey, agentText: link('1') }), result('HOLD', 'INTERNAL_ERROR'));
  const input = { get agentText() { throw new Error('Input unavailable'); } };
  assert.deepEqual(await evaluate(input), result('HOLD', 'INTERNAL_ERROR'));
});
