// Targeted edits to an HTML or text artifact: send only find/replace pairs, not the whole document.
// Shared by the in-app assistant and the MCP tools so both behave identically. `c(method,path,body)` is
// the caller's authenticated request function, so every check (project access, document grants,
// draft ownership, review locks) is still enforced by the normal API.

// Where an edit would start from: the caller's own editable draft on top of the current published version
// (so earlier edits accumulate), otherwise the published version itself.
export async function editableSource(c, artifactId) {
  const me = await c('GET', '/api/me');
  const d = await c('GET', '/api/artifacts/' + encodeURIComponent(artifactId));
  const pub = d && d.published;
  const publishedId = d && d.artifact ? (d.artifact.published_id || null) : null;
  // Earlier edits live in the caller's own draft that is based on the current published version.
  // Edit THAT draft in place; starting again from the published text would silently drop them.
  const mine = (d.versions || []).filter(v => v.author_id === me.id && (v.base_id || null) === publishedId);
  const editable = mine.filter(v => ['draft', 'changes_requested'].includes(v.state));
  if (editable.length) {
    const full = await c('GET', '/api/artifacts/' + encodeURIComponent(artifactId) + '/versions/' + encodeURIComponent(editable[0].id));
    return {content: full.content, target: {mode: 'update', versionId: editable[0].id, number: editable[0].number}, publishedId, artifact: d.artifact, detail: d, me};
  }
  const review = mine.find(v => v.state === 'review');
  if (review) throw new Error('Your version v' + review.number + ' is awaiting manager review and is locked for editing. Call recall_submission for this version first to return it to draft, then edit again.');
  if (!(pub && pub.content)) throw new Error('This artifact has no published version and no editable draft. Use create_artifact or create_draft to add content first.');
  return {content: pub.content, target: {mode: 'create'}, publishedId, artifact: d.artifact, detail: d, me};
}

// Applies find/replace pairs to a string. Returns the new text and a per-pair report.
export function applyReplacements(source, replacements) {
  const report = [];
  for (const r of (replacements || [])) {
    if (typeof r?.find !== 'string' || typeof r?.replace !== 'string') throw new Error('Each replacement needs string "find" and "replace".');
    if (r.find === '') throw new Error('"find" cannot be empty.');
    const count = source.split(r.find).length - 1;
    if (r.all === false) { const i = source.indexOf(r.find); if (i >= 0) source = source.slice(0, i) + r.replace + source.slice(i + r.find.length); report.push({find: r.find, replaced: i >= 0 ? 1 : 0}); }
    else { source = source.split(r.find).join(r.replace); report.push({find: r.find, replaced: count}); }
  }
  return {source, report};
}

export async function patchArtifact(c, a) {
  const {content: srcContent, target, publishedId} = await editableSource(c, a.artifactId);
  if (srcContent.type !== 'html' && srcContent.type !== 'text') throw new Error('patch_artifact only edits html or text artifacts; this is a ' + srcContent.type + ' artifact — use create_draft/update_draft instead.');
  const {source, report} = applyReplacements(srcContent.source, a.replacements);
  if (report.every(x => x.replaced === 0)) throw new Error('None of the find strings were present; nothing changed. Call get_artifact and copy the exact text to replace.');
  const body = {content: {type: srcContent.type, source}, summary: a.summary, evidence: a.evidence, baseVersionId: publishedId, origin: 'claude'};
  const draft = target.mode === 'create'
    ? await c('POST', '/api/artifacts/' + encodeURIComponent(a.artifactId) + '/drafts', body)
    : await c('PUT', '/api/artifacts/' + encodeURIComponent(a.artifactId) + '/versions/' + encodeURIComponent(target.versionId), body);
  return {draft, replacements: report, newLength: source.length, mode: target.mode};
}
