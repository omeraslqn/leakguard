'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseConfluenceLinks } = require('../src/links');

const siteHost = 'home.atlassian.net';

test('extracts both formats in text order and deduplicates exact ID strings', () => {
  const text = [
    `[First](https://${siteHost}/wiki/pages/viewpage.action?pageId=002#heading)`,
    'See /wiki/spaces/ENG/pages/123/Page_(title).',
    `https://${siteHost}/wiki/spaces/ENG/pages/002?src=search`,
    '</wiki/pages/viewpage.action?src=search&pageId=9007199254740993>',
  ].join('\n');
  assert.deepEqual(parseConfluenceLinks(text, siteHost), {
    pageIds: ['002', '123', '9007199254740993'], unsupported: [], foreign: [],
  });
});

test('keeps every unsupported wiki URL even when a supported link is present', () => {
  const unsupported = [
    '/wiki/', '/wiki/x/EX', '/wiki/spaces/ENG/blog/123', '/wiki/pages/edit-v2/123',
    '/wiki/spaces/ENG/pages/123abc', '/wiki/spaces/ENG/pages/123-abc', '/wiki/spaces/ENG/pages/123(label)',
    '/wiki/pages/viewpage.action?pageId=123abc', '/wiki/pages/viewpage.action?pageId=1&pageId=2',
    '/jira/wiki/attachments/123',
  ].map((path) => path.startsWith('/jira') ? `https://${siteHost}${path}` : path);
  const text = ['/wiki/spaces/ENG/pages/123', ...unsupported, '</wiki/pages/viewpage.action?pageId=3.>'].join(' ');
  assert.deepEqual(parseConfluenceLinks(text, siteHost), {
    pageIds: ['123'], unsupported: [...unsupported, '/wiki/pages/viewpage.action?pageId=3.'], foreign: [],
  });
});

test('rejects wiki roots and ambiguous page IDs', () => {
  const unsupported = [
    '/wiki', '/WIKI', `https://${siteHost}/wiki`, `https://${siteHost}/WIKI`,
    '/wiki-unknown',
    `https://${siteHost}/wiki/spaces/ENG/pages/123?pageId=456`,
    '/wiki/spaces/ENG/pages/123?pageId=123',
    '/wiki/spaces/ENG/pages/123?pageId',
    '/wiki/pages/viewpage.action?pageId=123&pageId=123',
  ];
  assert.deepEqual(parseConfluenceLinks(unsupported.join(' '), siteHost), {
    pageIds: [], unsupported, foreign: [],
  });
});

test('separates URLs joined by punctuation or an embedded URL start', () => {
  const page = `https://${siteHost}/wiki/spaces/D/pages/1/a`;
  const shortLink = `https://${siteHost}/wiki/x/ABC`;
  for (const text of [
    `${page},${shortLink}`, `${page};${shortLink}`, `${page}${shortLink}`,
    `${page}//${siteHost}/wiki/x/ABC`, `${page};/wiki/x/ABC`,
  ]) {
    const expectedLink = text.slice(page.length).replace(/^[,;]/, '');
    assert.deepEqual(parseConfluenceLinks(text, siteHost), {
      pageIds: ['1'], unsupported: [expectedLink], foreign: [],
    }, text);
  }
});

test('reports malformed Confluence URLs as unsupported', () => {
  const unsupported = [
    `https://${siteHost}:invalid/wiki/spaces/D/pages/1`,
    'https://[invalid]/wiki/spaces/D/pages/2',
  ];
  const text = [...unsupported, 'https://example.org:invalid/search'].join(' ');
  assert.deepEqual(parseConfluenceLinks(text, siteHost), { pageIds: [], unsupported, foreign: [] });
});

test('reports install-host share links as unsupported and normalizes trailing host dots', () => {
  const unsupported = [`https://${siteHost}/l/cp/123`, '/l/cp/456', `https://${siteHost}./l/cp/789`];
  const text = [...unsupported, `https://${siteHost}./wiki/spaces/D/pages/1`, 'https://example.org/l/cp/123'].join(' ');
  for (const host of [siteHost, `${siteHost}.`]) {
    assert.deepEqual(parseConfluenceLinks(text, host), { pageIds: ['1'], unsupported, foreign: [] });
  }
});

test('classifies foreign URLs by the actual host and ignores ordinary URLs', () => {
  const foreign = [
    'https://other.atlassian.net/wiki/x/ABC', 'https://example.org/?pageId=001', 'https://[::1]/?pageId=001',
    `https://${siteHost}.example.org/wiki/spaces/ENG/pages/123`,
    `https://${siteHost}@example.org/wiki/spaces/ENG/pages/123`,
    `https://${siteHost}:8443/wiki/x/ABC`, '//other.atlassian.net/wiki/blog/123',
  ];
  const text = ['https://example.org/?q=1', `https://${siteHost}/browse/ENG-123`, ...foreign].join(' ');
  assert.deepEqual(parseConfluenceLinks(text, siteHost), { pageIds: [], unsupported: [], foreign });
});

test('reports foreign Atlassian share links regardless of path casing', () => {
  const foreign = ['https://other.atlassian.net/l/cp/abc', 'https://other.atlassian.net/L/cp/def'];
  const unsupported = ['/L/cp/ghi'];
  const text = [...foreign, ...unsupported, 'https://example.org/L/cp/abc'].join(' ');
  assert.deepEqual(parseConfluenceLinks(text, siteHost), { pageIds: [], unsupported, foreign });
});

test('classifies uppercase wiki paths for install and foreign hosts', () => {
  const foreign = [
    'https://other.atlassian.net/WIKI/x/ABC',
    'https://example.org/WIKI/SPACES/ENG/PAGES/789',
  ];
  const unsupported = ['/WIKI/x/DEF'];
  const text = ['/WIKI/spaces/ENG/pages/123', '/WIKI/pages/viewpage.action?pageId=456', ...unsupported, ...foreign].join(' ');
  assert.deepEqual(parseConfluenceLinks(text, siteHost), { pageIds: ['123', '456'], unsupported, foreign });
});
