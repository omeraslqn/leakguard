'use strict';

const URL_START = /(?:https?:\/\/|\/\/|(?<![\w./@-])(?:[a-z][a-z\d+.-]*:\/\/|(?:[\w-]+\.)+atlassian\.net\.?(?=[:/])|\/wiki|\/l\/))/;
const URL_BODY = /(?:(?!(?:https?:)?\/\/)[^\s<>"'`\[\](),;]|\((?:(?!(?:https?:)?\/\/)[^()\s<>"'`,;])*\)|\[(?:(?!(?:https?:)?\/\/)[^\[\]\s<>"'`,;])*\])*/;
const URL_CANDIDATE = new RegExp(URL_START.source + URL_BODY.source, 'gi');
const SPACE_PAGE = /^\/wiki\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/;
const VIEW_PAGE = '/wiki/pages/viewpage.action';

function parseConfluenceLinks(text, siteHost) {
  const pageIds = new Set();
  const unsupported = [];
  const foreign = [];
  const installHost = siteHost.replace(/\.(?=:\d+$|$)/, '');

  for (const match of text.matchAll(URL_CANDIDATE)) {
    const [candidate] = match;
    const after = text[match.index + candidate.length];
    const link = after === ')' || after === '>' ? candidate : candidate.replace(/[.,]+$/, '');
    let url;
    try {
      const address = /^[a-z][a-z\d+.-]*:\/\//i.test(link) || link.startsWith('/')
        ? link : `https://${link}`;
      url = new URL(address, `https://${siteHost}`);
    } catch {
      if (/\/wiki|\/l\/|[?&]pageId=/i.test(link)) unsupported.push(link);
      continue;
    }

    const { host, hostname, pathname, searchParams } = url;
    const lowerPathname = pathname.toLowerCase();
    const isWikiPath = lowerPathname.startsWith('/wiki') || lowerPathname.includes('/wiki/');
    const isSharePath = lowerPathname.startsWith('/l/');
    if (host.replace(/\.(?=:\d+$|$)/, '') !== installHost) {
      if ((hostname.replace(/\.$/, '').endsWith('.atlassian.net') && (isWikiPath || isSharePath))
          || /\/wiki\/spaces\//i.test(url.href) || url.href.includes('pageId=')
          || searchParams.has('pageId')) {
        foreign.push(link);
      }
      continue;
    }

    if (isSharePath) {
      unsupported.push(link);
      continue;
    }
    if (!isWikiPath) continue;
    const pathId = SPACE_PAGE.exec(lowerPathname)?.[1];
    const [queryId, duplicateId] = searchParams.getAll('pageId');
    if (pathId && !searchParams.has('pageId')) {
      pageIds.add(pathId);
    } else if (lowerPathname === VIEW_PAGE && duplicateId === undefined && /^\d+$/.test(queryId ?? '')) {
      pageIds.add(queryId);
    } else {
      unsupported.push(link);
    }
  }

  return { pageIds: [...pageIds], unsupported, foreign };
}

module.exports = { parseConfluenceLinks };
