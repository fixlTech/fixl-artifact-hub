import Anthropic from '@anthropic-ai/sdk';

// In-app Claude chat. Runs an agentic tool-use loop against the SAME REST API
// the MCP server uses, but authenticated with the signed-in user's session
// cookie — so every role/project/permission check is enforced automatically and
// the model can only do what the user could do (read, draft, update, submit —
// never publish). Responses stream back over Server-Sent Events. The org's
// Anthropic API key powers the calls.

// Models the in-app chat may use (user-selectable in the widget).
export const CHAT_MODELS = ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5'];

const TRACKER_ROW = {
  type: 'object',
  properties: {
    id: {type: 'string', description: 'Stable unique row id'},
    feature: {type: 'string'},
    owner: {type: 'string'},
    status: {type: 'string', enum: ['Not started', 'In progress', 'Blocked', 'Complete']},
    progress: {type: 'integer', minimum: 0, maximum: 100},
    evidence: {type: 'string', description: 'Evidence for this row; do not invent progress'}
  },
  required: ['id', 'feature', 'owner', 'status', 'progress']
};
// Mirrors server/store.mjs contentSchema (tracker | html | text). Server-side
// zod validation is authoritative; errors are fed back to the model to fix.
const CONTENT = {
  oneOf: [
    {type: 'object', properties: {type: {const: 'tracker'}, rows: {type: 'array', items: TRACKER_ROW}}, required: ['type', 'rows']},
    {type: 'object', properties: {type: {const: 'html'}, source: {type: 'string'}}, required: ['type', 'source']},
    {type: 'object', properties: {type: {const: 'text'}, source: {type: 'string'}}, required: ['type', 'source']}
  ],
  description: 'Artifact content: a tracker (rows), self-contained html (source), or text (source).'
};
const S = {type: 'string'};
const DRAFT_PROPS = {
  content: CONTENT,
  summary: {type: 'string', description: 'Short summary of the change'},
  evidence: {type: 'array', items: {type: 'string'}, description: 'Evidence references supporting the change'},
  baseVersionId: {type: ['string', 'null'], description: 'The current published version id, or null if the artifact has no published version'}
};

const TOOLS = [
  {name: 'get_my_identity', description: 'Show the current Fixl account and role.', input_schema: {type: 'object', properties: {}}, exec: (c) => c('GET', '/api/me')},
  {name: 'list_projects', description: 'List projects accessible to the current user.', input_schema: {type: 'object', properties: {}}, exec: (c) => c('GET', '/api/projects')},
  {name: 'list_artifacts', description: 'List artifacts, optionally filtered by project id.', input_schema: {type: 'object', properties: {projectId: S}}, exec: (c, a) => c('GET', '/api/artifacts' + (a.projectId ? '?projectId=' + encodeURIComponent(a.projectId) : ''))},
  {name: 'get_project_context', description: 'Get a project with its saved repository/folder references. References do not grant file access.', input_schema: {type: 'object', properties: {projectId: S}, required: ['projectId']}, exec: (c, a) => c('GET', '/api/projects/' + encodeURIComponent(a.projectId))},
  {name: 'list_project_repositories', description: 'List authorized repository branches linked to a project.', input_schema: {type: 'object', properties: {projectId: S}, required: ['projectId']}, exec: (c, a) => c('GET', '/api/projects/' + encodeURIComponent(a.projectId) + '/repositories')},
  {name: 'get_repository_evidence', description: 'Recent server-fetched commit snapshots for a project repository. Commit activity is not proof of completion.', input_schema: {type: 'object', properties: {projectId: S, repositoryId: S}, required: ['projectId', 'repositoryId']}, exec: (c, a) => c('GET', '/api/projects/' + encodeURIComponent(a.projectId) + '/repositories/' + encodeURIComponent(a.repositoryId) + '/snapshots')},
  {name: 'get_artifact', description: 'Artifact metadata, current published content and visible version history.', input_schema: {type: 'object', properties: {artifactId: S}, required: ['artifactId']}, exec: (c, a) => c('GET', '/api/artifacts/' + encodeURIComponent(a.artifactId))},
  {name: 'get_version', description: 'Read a specific authorized version.', input_schema: {type: 'object', properties: {artifactId: S, versionId: S}, required: ['artifactId', 'versionId']}, exec: (c, a) => c('GET', '/api/artifacts/' + encodeURIComponent(a.artifactId) + '/versions/' + encodeURIComponent(a.versionId))},
  {name: 'create_artifact', description: 'Import a new tracker, HTML, or text artifact into a project as an unpublished draft.', input_schema: {type: 'object', properties: {projectId: S, title: S, content: CONTENT}, required: ['projectId', 'title', 'content']}, exec: (c, a) => c('POST', '/api/artifacts', {projectId: a.projectId, title: a.title, content: a.content, origin: 'claude'})},
  {name: 'create_draft', description: 'Save a new artifact version. First get the artifact, preserve existing data, and use its current published id as baseVersionId (null if none). Cite evidence; never claim unverified progress.', input_schema: {type: 'object', properties: {artifactId: S, ...DRAFT_PROPS}, required: ['artifactId', 'content', 'baseVersionId']}, exec: (c, a) => c('POST', '/api/artifacts/' + encodeURIComponent(a.artifactId) + '/drafts', {content: a.content, summary: a.summary, evidence: a.evidence, baseVersionId: a.baseVersionId, origin: 'claude'})},
  {name: 'update_draft', description: 'Update your own draft with full replacement content. Supply the current published base version.', input_schema: {type: 'object', properties: {artifactId: S, versionId: S, ...DRAFT_PROPS}, required: ['artifactId', 'versionId', 'content', 'baseVersionId']}, exec: (c, a) => c('PUT', '/api/artifacts/' + encodeURIComponent(a.artifactId) + '/versions/' + encodeURIComponent(a.versionId), {content: a.content, summary: a.summary, evidence: a.evidence, baseVersionId: a.baseVersionId, origin: 'claude'})},
  {name: 'submit_for_review', description: 'Submit your saved draft for manager review. Confirm with the user before calling. Does not publish.', input_schema: {type: 'object', properties: {artifactId: S, versionId: S}, required: ['artifactId', 'versionId']}, exec: (c, a) => c('POST', '/api/artifacts/' + encodeURIComponent(a.artifactId) + '/versions/' + encodeURIComponent(a.versionId) + '/submit', {})}
];

const SYSTEM = `You are the Fixl Artifact Hub assistant, embedded in the app and acting on behalf of the signed-in user using their own permissions and project access.

You can: read projects, artifacts, versions and repository evidence; create and update drafts; and submit a draft for manager review. You CANNOT publish — publishing is a human manager action in the app. You have no direct access to the user's local files or repositories; repository references are pointers only, and commit activity is not proof of completion.

Guidelines:
- Use the tools to ground every answer in real data; do not guess ids — list first, then act.
- When editing a tracker, first get the artifact, preserve existing rows, and pass its current published id as baseVersionId (null if unpublished).
- Never invent progress. Put supporting references in the evidence array; if evidence is unavailable, say so.
- Always confirm with the user before calling submit_for_review.
- Be concise. If a tool returns a permission error, explain it plainly rather than retrying blindly.`;

export async function handleChat(req, res, {apiKey, model}) {
  if (!apiKey) return res.status(503).json({error: 'In-app AI chat is not configured. Set ANTHROPIC_API_KEY on the server.'});
  const messages = req.body?.messages;
  if (!Array.isArray(messages) || !messages.length || messages.some(m => !['user', 'assistant'].includes(m?.role) || typeof m?.content !== 'string')) {
    return res.status(400).json({error: 'messages must be a non-empty array of {role, content} items'});
  }
  if (messages.length > 40) return res.status(400).json({error: 'Conversation too long; start a new chat.'});
  const chosen = CHAT_MODELS.includes(req.body?.model) ? req.body.model : (CHAT_MODELS.includes(model) ? model : 'claude-opus-4-8');

  const client = new Anthropic({apiKey});
  const base = 'http://127.0.0.1:' + req.socket.localPort;
  const cookie = req.headers.cookie || '';
  const call = async (method, path, body) => {
    const r = await fetch(base + path, {method, headers: {Cookie: cookie, ...(body ? {'Content-Type': 'application/json'} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('Request failed (' + r.status + ')'));
    return data;
  };
  const toolDefs = TOOLS.map(({name, description, input_schema}) => ({name, description, input_schema}));
  const convo = messages.map(m => ({role: m.role, content: m.content}));

  // Stream responses over SSE so tokens appear live.
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const sse = obj => { res.write('data: ' + JSON.stringify(obj) + '\n\n'); };
  sse({type: 'model', model: chosen});

  try {
    for (let step = 0; step < 10; step++) {
      const stream = client.messages.stream({model: chosen, max_tokens: 4096, system: SYSTEM, tools: toolDefs, messages: convo});
      stream.on('text', d => sse({type: 'text', text: d}));
      const resp = await stream.finalMessage();
      convo.push({role: 'assistant', content: resp.content});
      if (resp.stop_reason !== 'tool_use') { sse({type: 'done'}); return res.end(); }
      const results = [];
      for (const block of resp.content) {
        if (block.type !== 'tool_use') continue;
        const tool = TOOLS.find(t => t.name === block.name);
        sse({type: 'tool', name: block.name});
        if (!tool) { results.push({type: 'tool_result', tool_use_id: block.id, content: 'Unknown tool', is_error: true}); continue; }
        try {
          const out = await tool.exec(call, block.input || {});
          results.push({type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out)});
        } catch (e) {
          results.push({type: 'tool_result', tool_use_id: block.id, content: String(e.message || e), is_error: true});
        }
      }
      convo.push({role: 'user', content: results});
    }
    sse({type: 'text', text: '\n\n(Stopped after several steps — please narrow the request.)'});
    sse({type: 'done'});
    res.end();
  } catch (e) {
    sse({type: 'error', error: String(e?.message || e)});
    res.end();
  }
}
