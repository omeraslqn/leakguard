'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const forge = require('@forge/api');

const app = {
  async requestJira() { throw new Error('Unexpected Jira request'); },
  async requestConfluence() { throw new Error('Unexpected Confluence request'); },
};
test.mock.method(forge, 'asApp', () => app);
const { getSiteHost, getAudience, checkPages } = require('../src/permissions');

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const activeUser = (accountId) => ({ accountId, accountType: 'atlassian', active: true });
const grant = (holder, permission = 'BROWSE_PROJECTS') => ({ holder, permission });
const grantList = reply({ permissions: [grant({ type: 'group' }), grant({ type: 'anyone' }, 'CREATE_ISSUES')] });
const users = [activeUser('a'), activeUser('b')];
const jiraPaths = [
  '/rest/api/3/user/permission/search?issueKey=ENG_2-42&permissions=BROWSE_PROJECTS&maxResults=1000',
  '/rest/api/3/users/search?maxResults=1000',
  '/rest/api/3/project/ENG_2/permissionscheme',
  '/rest/api/3/permissionscheme/123/permission',
];
const unverified = { complete: false, accountIds: [], reason: 'AUDIENCE_UNVERIFIED' };

test('gets the installation host from Jira and throws when it cannot', async (t) => {
  let response = reply({ baseUrl: 'https://home.atlassian.net:8443/path' });
  const request = t.mock.method(app, 'requestJira', async () => response);
  assert.equal(await getSiteHost(), 'home.atlassian.net:8443');
  assert.equal(request.mock.calls[0].arguments[0].value, '/rest/api/3/serverInfo');
  for (response of [reply({}, 403), reply({ baseUrl: 'invalid' }), reply({ baseUrl: 'file:///server' })]) {
    await assert.rejects(getSiteHost());
  }
});

test('requires the full audience and a supported project permission scheme', async (t) => {
  const responses = [reply(users), reply(users), reply({ id: 123 }), grantList];
  const request = t.mock.method(app, 'requestJira', async () => responses.shift());
  assert.deepEqual(await getAudience('ENG_2-42'), { complete: true, accountIds: ['a', 'b'], reason: null });
  assert.deepEqual(request.mock.calls.map(({ arguments: [path] }) => path.value), jiraPaths);
});

test('skips app and inactive users before validating accounts and applying the audience cap', async (t) => {
  const atlassianUsers = Array.from({ length: 25 }, (_, id) => activeUser(String(id)));
  delete atlassianUsers[0].active;
  const skipped = Array.from({ length: 999 - atlassianUsers.length }, (_, id) => id % 2 === 0
    ? { accountType: 'app' }
    : { ...activeUser('0'), active: false });
  const directory = Array.from({ length: 999 }, (_, id) => activeUser(String(id)));
  const responses = [reply([...atlassianUsers, ...skipped]), reply(directory), reply({ id: 123 }), grantList];
  t.mock.method(app, 'requestJira', async () => responses.shift());
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(await getAudience('ENG_2-42'), {
    complete: true, accountIds: atlassianUsers.map(({ accountId }) => accountId), reason: null,
  });
  assert.equal(warn.mock.callCount(), 0);
});

test('refuses incomplete or invalid search results with content-free warnings', async (t) => {
  const request = t.mock.method(app, 'requestJira');
  const warn = t.mock.method(console, 'warn', () => {});
  const cases = [
    [reply(users, 201), 'search_http_201'],
    [reply(users, 'private@example.com'), 'search_http_unknown'],
    [reply({ values: users }), 'search_invalid'],
    [reply([]), 'empty_audience'],
    [reply([{ accountType: 'app' }, { ...activeUser('inactive'), active: false }]), 'empty_audience'],
    [reply(Array.from({ length: 1000 }, () => ({ accountType: 'app' }))), 'search_limit'],
    [reply([...users, activeUser('a')]), 'duplicate_account'],
    [reply([...users, { ...activeUser('c'), accountType: 'customer' }]), 'customer_account'],
    [reply([...users, { accountId: 'c' }]), 'invalid_account'],
    [reply([...users, activeUser(' ')]), 'invalid_account'],
    [reply([...users, activeUser(123)]), 'invalid_account'],
  ];
  for (const [response] of cases) {
    request.mock.mockImplementationOnce(async () => response);
    assert.deepEqual(await getAudience('ENG_2-42'), unverified);
  }
  assert.equal(request.mock.callCount(), cases.length);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args),
    cases.map(([, code]) => [`lg_audience_unverified:${code}`]));
});

test('refuses a directory with invalid entries or missing audience accounts', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const cases = [
    [[users[0], activeUser('c')], 'dir_inconsistent'],
    [[...users, {}], 'dir_invalid'],
    [[...users, activeUser(' ')], 'dir_invalid'],
  ];
  let directory;
  const request = t.mock.method(app, 'requestJira', async ({ value }) => {
    if (value === jiraPaths[0]) return reply(users);
    if (value === jiraPaths[1]) return reply(directory);
    throw new Error(`Unexpected path ${value}`);
  });
  for (const [entries] of cases) {
    directory = entries;
    assert.deepEqual(await getAudience('ENG_2-42'), unverified);
  }
  assert.equal(request.mock.callCount(), cases.length * 2);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args),
    cases.map(([, code]) => [`lg_audience_unverified:${code}`]));
});

test('refuses unsupported or unreadable browse grants before applying the audience cap', async (t) => {
  const largeAudience = Array.from({ length: 26 }, (_, id) => activeUser(String(id)));
  const warn = t.mock.method(console, 'warn', () => {});
  const cases = [
    ['scheme_http_403', reply({}, 403)],
    ['scheme_invalid', reply({})],
    ['grants_http_500', reply({ id: 123 }), reply({}, 500)],
    ['grants_invalid', reply({ id: 123 }), reply({})],
    ['exception', reply({ id: 123 }), new Error('private@example.com')],
    ['holder_anyone', reply({ id: 123 }), reply({ permissions: [grant({ type: 'anyone' })] })],
    ['holder_sd.customer.portal.only', reply({ id: 123 }), reply({ permissions: [grant({ type: 'sd.customer.portal.only' })] })],
    ['holder_anyone', reply({ id: 123 }), reply({ permissions: [grant('anyone')] })],
    ['no_browse_grants', reply({ id: 123 }), reply({ permissions: [] })],
    ['no_browse_grants', reply({ id: 123 }), reply({ permissions: [grant({ type: 'group' }, 'CREATE_ISSUES')] })],
    ['holder_unknown', reply({ id: 123 }), reply({ permissions: [grant({ type: 'group' }), grant({ type: 'private@example.com' })] })],
    ['holder_unknown', reply({ id: 123 }), reply({ permissions: [grant()] })],
  ];
  let responses;
  t.mock.method(app, 'requestJira', async () => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  for (const [, ...schemeResponses] of cases) {
    responses = [reply(largeAudience), reply(largeAudience), ...schemeResponses];
    assert.deepEqual(await getAudience('ENG_2-42'), unverified);
  }

  const directoryCases = [
    ['dir_http_403', reply({}, 403)],
    ['dir_empty', reply([])],
    ['dir_invalid', reply({ values: users })],
    ['dir_limit', reply(Array.from({ length: 1000 }, (_, id) => activeUser(String(id))))],
  ];
  for (const [, dirResponse] of directoryCases) {
    responses = [reply(users), dirResponse, reply({ id: 123 }), grantList];
    assert.deepEqual(await getAudience('ENG_2-42'), unverified);
  }

  responses = [reply(largeAudience), reply(largeAudience), reply({ id: 123 }), grantList];
  assert.deepEqual(await getAudience('ENG_2-42'), { complete: false, accountIds: [], reason: 'CHECK_BUDGET_EXCEEDED' });
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args),
    [...cases, ...directoryCases].map(([code]) => [`lg_audience_unverified:${code}`]));
});

test('checks as the app per account and stops a page at the first verified denial', async (t) => {
  const request = t.mock.method(app, 'requestConfluence', async (_path, options) => {
    const { subject } = JSON.parse(options.body);
    if (subject.identifier === 'a') throw new Error('Transport failure');
    return reply({ hasPermission: false });
  });
  const results = await checkPages(['1'], ['a', 'b', 'c'], { deadline: Date.now() + 18000 });
  assert.deepEqual(results, [{ pageId: '1', status: 'ok', allowed: false }]);
  assert.deepEqual(request.mock.calls.map(({ arguments: [path, options] }) => ({
    path: path.value, method: options.method, body: JSON.parse(options.body),
  })), ['a', 'b'].map((identifier) => ({
    path: '/wiki/rest/api/content/1/permission/check', method: 'POST',
    body: { subject: { type: 'user', identifier }, operation: 'read' },
  })));
});

test('reports missing, malformed, failed and visible pages separately', async (t) => {
  const request = t.mock.method(app, 'requestConfluence', async (path) => {
    const id = path.value.split('/')[5];
    if (id === '1') return reply({}, 404);
    if (id === '2') throw Object.assign(new Error('Not found'), { status: 404 });
    if (id === '3') return reply({ hasPermission: 'true' });
    if (id === '4') return reply({}, 429);
    if (id === '5') return { ...reply(), json: async () => { throw new SyntaxError('Invalid JSON'); } };
    return reply({ hasPermission: true });
  });
  const deadline = Date.now() + 18000;
  assert.deepEqual(await checkPages(['1', '2'], [], { deadline }), [
    { pageId: '1', status: 'error' }, { pageId: '2', status: 'error' },
  ]);
  assert.equal(request.mock.callCount(), 0);
  assert.deepEqual(await checkPages(['1', '2', '3', '4', '5', '6'], ['a'], { deadline }), [
    { pageId: '1', status: 'notfound' }, { pageId: '2', status: 'notfound' },
    { pageId: '3', status: 'error' }, { pageId: '4', status: 'error', httpStatus: 429 },
    { pageId: '5', status: 'error' }, { pageId: '6', status: 'ok', allowed: true },
  ]);
});

test('reports budget when the deadline expires while reading the permission response', async (t) => {
  let now = 1999;
  t.mock.method(Date, 'now', () => now);
  const json = t.mock.fn(async () => {
    now = 2000;
    return { hasPermission: true };
  });
  t.mock.method(app, 'requestConfluence', async () => ({ ...reply(), json }));
  assert.deepEqual(await checkPages(['1'], ['a'], { deadline: 2000 }), [{ pageId: '1', status: 'budget' }]);
  assert.equal(json.mock.callCount(), 1);
});

test('shares five request slots across calls and rechecks deadlines after queueing', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const pending = [];
  const request = t.mock.method(app, 'requestConfluence', () => new Promise((resolve) => pending.push(resolve)));
  const runningPageIds = ['1', '2', '3', '4', '5'];
  const running = checkPages(runningPageIds, ['a'], { deadline: 2000 });
  const queued = checkPages(['6', '7'], ['a', 'b'], { deadline: 1999 });
  assert.equal(request.mock.callCount(), 5);

  now = 1999;
  for (const resolve of pending) resolve(reply({ hasPermission: true }));
  assert.deepEqual(await running, runningPageIds.map((pageId) => ({ pageId, status: 'ok', allowed: true })));
  assert.deepEqual(await queued, ['6', '7'].map((pageId) => ({ pageId, status: 'budget' })));
  assert.equal(request.mock.callCount(), 5);
});
