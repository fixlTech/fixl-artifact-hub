// How the in-app AI reaches documents: through the SAME HTTP API a person uses, carrying that person's own
// session, so project membership, per-document sharing, review locks and every other rule apply unchanged.
// This file adds only two things on top: the per-project AI switches, and a private marker that lets the
// server label versions written by the AI with the model that made them.
import {randomBytes, timingSafeEqual} from 'node:crypto';

// Known only to this process. Browsers and API clients cannot send it, so they cannot forge an "AI" label.
const TRUST = randomBytes(24).toString('hex');
export const isTrusted = req => {
  const h = req.get?.('x-fixl-ai');
  if (typeof h !== 'string') return false;
  // Lengths are compared in BYTES, not characters: Node hands headers over as latin1, so a
  // header of the right character length can still become a longer buffer and make
  // timingSafeEqual throw, which would surface as a 500 instead of a plain refusal.
  const got = Buffer.from(h), want = Buffer.from(TRUST);
  return got.length === want.length && timingSafeEqual(got, want);
};
// The `ai` field of a draft body is honoured only on internal AI requests; from anyone else it is dropped.
export const aiInput = req => {
  const {ai, ...rest} = req.body || {};
  return isTrusted(req) && ai ? {...rest, ai} : rest;
};

const WRITE_PATH = /^\/api\/artifacts(?:\/[^/?]+\/(?:drafts|versions\/[^/?]+))?$/;
const projectOf = (store, path, body) => {
  let m = path.match(/^\/api\/projects\/([^/?]+)/);
  if (m) return decodeURIComponent(m[1]);
  m = path.match(/^\/api\/artifacts\/([^/?]+)/);
  if (m) return store.get('SELECT project_id FROM artifacts WHERE id=?', decodeURIComponent(m[1]))?.project_id || null;
  m = path.match(/[?&]projectId=([^&]+)/);
  if (m) return decodeURIComponent(m[1]);
  return body?.projectId || null;
};

// A request function for one AI conversation.
//   picked   the model in use (ai.pick())
//   prompt   what the person asked, recorded on any version the AI writes
export function makeCall(req, {store, ai, picked, prompt = ''}) {
  const base = 'http://127.0.0.1:' + req.socket.localPort;
  const cookie = req.headers.cookie || '';
  // Why the AI may not work with a project, or null if it may.
  const blocked = pid => {
    if (!pid) return null;
    const pol = ai.projectPolicy(pid);
    if (!pol.enabled) return 'AI is turned off for this project.';
    if (pol.model && pol.model !== picked.ref) return 'This project is pinned to ' + (ai.find(pol.model)?.label || 'another model') + '. Open the document and use Refine with AI, or choose that model.';
    return null;
  };
  const call = async (method, path, body) => {
    const why = blocked(projectOf(store, path, body));
    if (why) throw new Error(why);
    if (body && method !== 'GET' && WRITE_PATH.test(path.split('?')[0]) && (method === 'POST' || method === 'PUT')) body = {...body, origin: 'ai', ai: {model: picked.label, prompt: String(prompt).slice(0, 500)}};
    const r = await fetch(base + path, {method, headers: {Cookie: cookie, 'X-Fixl-Ai': TRUST, ...(body ? {'Content-Type': 'application/json'} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('Request failed (' + r.status + ')'));
    // Lists never reveal projects the AI is not allowed to work with.
    if (method === 'GET' && Array.isArray(data) && /^\/api\/(projects|artifacts)(\?|$)/.test(path)) return data.filter(x => !blocked(path.startsWith('/api/projects') ? x.id : x.project_id));
    return data;
  };
  call.blocked = blocked;
  return call;
}
