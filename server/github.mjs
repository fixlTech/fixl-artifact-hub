import {fail} from './store.mjs';

// Read-only GitHub browsing for the chat "+" picker and for Claude's tools.
// Security mirrors features.syncRepository: the token is server-side and read-only,
// the repo must BOTH be linked to the project and appear in GITHUB_ALLOWED_REPOS,
// and the caller needs the project's readEvidence permission. Nothing here writes
// to GitHub, and no per-user GitHub credential is ever involved.

const MAX_FILE_BYTES = 200_000; // what we are willing to hand to the model
const API = 'https://api.github.com';

function repoFor(store, user, projectId, repoId, github) {
  store.requireProject(user, projectId, 'readEvidence');
  const r = store.get('SELECT * FROM repositories WHERE project_id=? AND id=?', projectId, repoId);
  if (!r) fail(404, 'Repository is not linked to this project');
  if (!r.active) fail(409, 'Repository is disabled; saved evidence remains available');
  if (!github?.token) fail(503, 'Configure a server-side read-only GITHUB_TOKEN before browsing GitHub');
  const name = r.owner + '/' + r.repository;
  if (!(github.allowlist || []).map(x => x.toLowerCase()).includes(name.toLowerCase())) fail(403, 'Repository must appear in GITHUB_ALLOWED_REPOS on the server');
  return r;
}

// Repository paths come from the client; keep them inside the repo and URL-safe.
function safePath(path) {
  const p = String(path ?? '').replace(/^\/+/, '');
  if (!p) return '';
  if (p.length > 400 || /\x00/.test(p) || p.split('/').some(seg => seg === '..')) fail(400, 'Invalid repository path');
  return p.split('/').map(encodeURIComponent).join('/');
}

async function ghJson(github, path, search = {}) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(search)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  let response;
  try {
    response = await (github.fetcher || fetch)(url, {
      headers: {Authorization: 'Bearer ' + github.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'FixlArtifactHub'},
      redirect: 'error', signal: AbortSignal.timeout(15000)
    });
  } catch { fail(502, 'GitHub request could not be completed'); }
  if (response.status === 404) fail(404, 'Not found in the repository');
  if (!response.ok) fail(response.status === 403 || response.status === 429 ? 429 : 502, 'GitHub returned ' + response.status + '; check token permissions, repository and branch');
  try { return await response.json(); } catch { fail(502, 'GitHub returned invalid JSON'); }
}

const str = (v, n) => String(v ?? '').slice(0, n);

// Folder listing for the picker: one level at a time.
export async function tree(store, user, projectId, repoId, path, github) {
  const r = repoFor(store, user, projectId, repoId, github);
  const data = await ghJson(github, '/repos/' + encodeURIComponent(r.owner) + '/' + encodeURIComponent(r.repository) + '/contents/' + safePath(path), {ref: r.branch});
  if (!Array.isArray(data)) fail(400, 'That path is a file, not a folder');
  return {
    repository: r.owner + '/' + r.repository, branch: r.branch, path: String(path ?? '').replace(/^\/+/, ''),
    entries: data.filter(e => e && (e.type === 'dir' || e.type === 'file'))
      .map(e => ({name: str(e.name, 200), path: str(e.path, 400), type: e.type, size: Number(e.size) || 0}))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
      .slice(0, 300)
  };
}

export async function file(store, user, projectId, repoId, path, github) {
  const r = repoFor(store, user, projectId, repoId, github);
  if (!path) fail(400, 'A file path is required');
  const data = await ghJson(github, '/repos/' + encodeURIComponent(r.owner) + '/' + encodeURIComponent(r.repository) + '/contents/' + safePath(path), {ref: r.branch});
  if (Array.isArray(data) || data.type !== 'file') fail(400, 'That path is a folder, not a file');
  if (data.encoding !== 'base64' || typeof data.content !== 'string') fail(415, 'That file cannot be read as text');
  const bytes = Buffer.from(data.content, 'base64');
  const truncated = bytes.length > MAX_FILE_BYTES;
  const text = bytes.subarray(0, MAX_FILE_BYTES).toString('utf8');
  if (text.includes('\u0000')) fail(415, 'That file looks binary; only text files can be imported');
  return {repository: r.owner + '/' + r.repository, branch: r.branch, path: str(data.path, 400), size: bytes.length, truncated, text};
}

export async function commits(store, user, projectId, repoId, github) {
  const r = repoFor(store, user, projectId, repoId, github);
  const raw = await ghJson(github, '/repos/' + encodeURIComponent(r.owner) + '/' + encodeURIComponent(r.repository) + '/commits', {sha: r.branch, per_page: 20});
  if (!Array.isArray(raw)) fail(502, 'Unexpected GitHub response');
  return {
    repository: r.owner + '/' + r.repository, branch: r.branch,
    warning: 'Commit activity is evidence of changes, not proof of feature completion or successful QA.',
    commits: raw.filter(c => typeof c.sha === 'string' && /^[a-fA-F0-9]{7,64}$/.test(c.sha)).map(c => ({
      sha: c.sha, subject: str(c.commit?.message, 300).split('\n')[0],
      author: str(c.author?.login || c.commit?.author?.name || 'Unknown', 100),
      date: str(c.commit?.committer?.date || c.commit?.author?.date, 50),
      url: 'https://github.com/' + r.owner + '/' + r.repository + '/commit/' + c.sha
    }))
  };
}

export async function pulls(store, user, projectId, repoId, state, github) {
  const r = repoFor(store, user, projectId, repoId, github);
  const s = ['open', 'closed', 'all'].includes(state) ? state : 'open';
  const raw = await ghJson(github, '/repos/' + encodeURIComponent(r.owner) + '/' + encodeURIComponent(r.repository) + '/pulls', {state: s, per_page: 20, sort: 'updated', direction: 'desc'});
  if (!Array.isArray(raw)) fail(502, 'Unexpected GitHub response');
  return {
    repository: r.owner + '/' + r.repository, state: s,
    pulls: raw.map(p => ({
      number: Number(p.number) || 0, title: str(p.title, 300), author: str(p.user?.login, 100),
      state: p.merged_at ? 'merged' : str(p.state, 20), draft: !!p.draft,
      base: str(p.base?.ref, 200), head: str(p.head?.ref, 200),
      created: str(p.created_at, 50), updated: str(p.updated_at, 50),
      url: str(p.html_url, 300)
    }))
  };
}

export async function issues(store, user, projectId, repoId, state, github) {
  const r = repoFor(store, user, projectId, repoId, github);
  const s = ['open', 'closed', 'all'].includes(state) ? state : 'open';
  const raw = await ghJson(github, '/repos/' + encodeURIComponent(r.owner) + '/' + encodeURIComponent(r.repository) + '/issues', {state: s, per_page: 20, sort: 'updated', direction: 'desc'});
  if (!Array.isArray(raw)) fail(502, 'Unexpected GitHub response');
  return {
    repository: r.owner + '/' + r.repository, state: s,
    // GitHub returns pull requests from the issues endpoint too; keep only real issues.
    issues: raw.filter(i => !i.pull_request).map(i => ({
      number: Number(i.number) || 0, title: str(i.title, 300), author: str(i.user?.login, 100),
      state: str(i.state, 20), labels: (i.labels || []).slice(0, 10).map(l => str(l?.name ?? l, 60)),
      comments: Number(i.comments) || 0, created: str(i.created_at, 50), updated: str(i.updated_at, 50),
      url: str(i.html_url, 300)
    }))
  };
}
