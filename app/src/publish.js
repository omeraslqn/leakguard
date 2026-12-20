'use strict';
const api = require('@forge/api');

function toAdf(text) {
  const lines = String(text).split('\n');
  return {
    version: 1,
    type: 'doc',
    content: lines.map((line) => ({
      type: 'paragraph',
      content: line.length ? [{ type: 'text', text: line }] : [],
    })),
  };
}

async function publishComment(issueKey, text, { useUser = false } = {}) {
  let client;
  if (useUser) {
    if (typeof api.asUser !== 'function') {
      const err = new Error('publish failed: asUser context unavailable');
      err.definiteFailure = true;
      throw err;
    }
    client = api.asUser();
  } else {
    client = api.asApp();
  }
  const res = await client.requestJira(api.route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: toAdf(text) }),
  });
  if (!res.ok) {
    const err = new Error(`publish failed: HTTP ${res.status}`);
    err.status = res.status;
    err.definiteFailure = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    throw err;
  }
  const data = await res.json();
  const commentId = data && data.id != null ? String(data.id).trim() : '';
  if (!commentId) {
    throw new Error('publish ambiguous: missing commentId in response');
  }
  return { commentId };
}

module.exports = { publishComment, toAdf };
