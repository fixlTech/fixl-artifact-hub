// Helpers for working with documents that are far larger than any AI model can read at once (up to 2 MB).
// Shared by the Claude connection (server/mcp.mjs) and the in-app assistant (server/chat.mjs, server/refine.mjs),
// so every route to an AI sees the same thing: small documents whole, large ones in pieces.
//
// `call(method, path, body)` is always the caller's own authenticated request function, so project access,
// per-document sharing and review locks are enforced by the normal API, never here.

export const INLINE_CHARS = 30000, PAGE_DEFAULT = 20000, PAGE_MAX = 50000;
const enc = encodeURIComponent;

export const bodyText = c => c?.type === 'tracker' ? JSON.stringify(c, null, 2) : (c?.source ?? '');
export const sizeOf = c => c ? {type: c.type, chars: bodyText(c).length} : null;

// A write tool never echoes back what the caller just sent.
export const written = v => {
  if (!v || typeof v !== 'object' || !('content' in v)) return v;
  const {content, ...rest} = v;
  return {...rest, content: sizeOf(content), note: 'Content is not echoed back. Use read_content to read it.'};
};

// Small documents come back whole, large HTML/text ones as a short preview.
export const readable = v => {
  const c = v?.content;
  if (!c || c.type === 'tracker') return v;
  const text = bodyText(c);
  if (text.length <= INLINE_CHARS) return v;
  return {...v, content: {type: c.type, truncated: true, chars: text.length, preview: text.slice(0, 2000), howToRead: 'This document is large. Use search_content to find text and read_content to read it in pieces. Edit it with patch_artifact; do not resend the whole document.'}};
};

// The text of one version (default: the current published one).
export async function versionText(call, artifactId, versionId) {
  const v = versionId ? await call('GET', '/api/artifacts/' + enc(artifactId) + '/versions/' + enc(versionId)) : (await call('GET', '/api/artifacts/' + enc(artifactId))).published;
  if (!v) throw new Error('This artifact has no published version. Pass a versionId.');
  return {v, text: bodyText(v.content)};
}

export async function readContent(call, {artifactId, versionId, offset = 0, length = PAGE_DEFAULT}) {
  const {v, text} = await versionText(call, artifactId, versionId);
  offset = Math.max(0, Math.floor(Number(offset)) || 0);
  length = Math.min(PAGE_MAX, Math.max(1, Math.floor(Number(length)) || PAGE_DEFAULT));
  const out = text.slice(offset, offset + length);
  return {versionId: v.id, number: v.number, state: v.state, type: v.content.type, totalChars: text.length, offset, returned: out.length, hasMore: offset + out.length < text.length, nextOffset: offset + out.length, text: out};
}

export async function searchContent(call, {artifactId, query, versionId, context = 80, maxMatches = 20}) {
  if (typeof query !== 'string' || !query) throw new Error('query is required');
  context = Math.min(300, Math.max(0, Math.floor(Number(context)) || 0));
  maxMatches = Math.min(50, Math.max(1, Math.floor(Number(maxMatches)) || 20));
  const {v, text} = await versionText(call, artifactId, versionId);
  const hay = text.toLowerCase(), needle = query.toLowerCase();
  const matches = [];
  let total = 0, i = hay.indexOf(needle);
  while (i >= 0) {
    total++;
    if (matches.length < maxMatches) matches.push({offset: i, before: text.slice(Math.max(0, i - context), i), match: text.slice(i, i + query.length), after: text.slice(i + query.length, i + query.length + context)});
    i = hay.indexOf(needle, i + needle.length);
  }
  return {versionId: v.id, number: v.number, totalMatches: total, shown: matches.length, matches};
}
