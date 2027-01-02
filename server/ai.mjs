// Company-wide AI settings: which providers and models are available, the keys (encrypted at rest),
// limits, usage, and per-project switches. Keys never leave the server: they are not returned by any
// endpoint and are not logged.
import {createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID} from 'node:crypto';
import {z} from 'zod';
import {makeProvider} from './ai-providers.mjs';

// Suggestions only. Model names change often, so the admin can edit the list, and these should be
// checked against the provider's own documentation when you set it up.
export const DEFAULT_ANTHROPIC_MODELS = [
  {id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6 · balanced'},
  {id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 · fast'},
  {id: 'claude-opus-5-6', label: 'Claude Opus 5.6 · most capable'},
  {id: 'claude-fable-5-2', label: 'Claude Fable 5.2'}
];
const DEFAULT_LIMITS = {perHour: 30, monthlyTokens: 0};
const DEFAULT_MAX_TOKENS = 16000;

const modelSchema = z.object({id: z.string().trim().min(1).max(200), label: z.string().trim().max(80).optional(), maxTokens: z.number().int().min(256).max(128000).optional()});
// A model service address. Plain http is allowed because local models (Ollama, vLLM) usually listen on http://localhost.
// Cloud metadata addresses are refused outright.
const baseUrl = z.string().trim().max(300).refine(v => {
  if (!v) return true;
  try {
    const u = new URL(v);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return false;
    if (/^169\.254\./.test(u.hostname) || /metadata\.google\.internal$/i.test(u.hostname)) return false;
    return true;
  } catch { return false; }
}, 'Enter a full http(s) address without a user name or password. Cloud metadata addresses are not allowed.');
const providerSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9-]{1,40}$/).optional(),
  label: z.string().trim().min(1).max(60),
  kind: z.enum(['anthropic', 'openai']),
  baseUrl: baseUrl.optional().default(''),
  apiKey: z.string().max(1000).optional(),
  clearKey: z.boolean().optional(),
  models: z.array(modelSchema).min(1).max(30)
});
export const settingsSchema = z.object({
  providers: z.array(providerSchema).max(8),
  defaultModel: z.string().max(250).default(''),
  fallbackModel: z.string().max(250).default(''),
  limits: z.object({perHour: z.number().int().min(1).max(1000), monthlyTokens: z.number().int().min(0).max(1e11)}).default(DEFAULT_LIMITS),
  enabled: z.boolean().default(true)
});

const splitRef = ref => { const i = String(ref || '').indexOf(':'); return i < 0 ? [null, null] : [ref.slice(0, i), ref.slice(i + 1)]; };
export const refOf = (providerId, modelId) => providerId + ':' + modelId;
const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); };

export function createAi(store, opts = {}) {
  const {secret = randomBytes(32).toString('hex'), providerFactory = makeProvider} = opts;
  const aesKey = createHash('sha256').update('fixl-ai-settings:' + secret).digest();
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS ai_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_project(project_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, model TEXT);
    CREATE TABLE IF NOT EXISTS ai_usage(id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT, artifact_id TEXT, kind TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ai_usage_created ON ai_usage(created);
  `);

  const seal = text => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', aesKey, iv); const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]); return [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.'); };
  const unseal = blob => { try { const [iv, tag, ct] = blob.split('.').map(x => Buffer.from(x, 'base64')); const d = createDecipheriv('aes-256-gcm', aesKey, iv); d.setAuthTag(tag); return Buffer.concat([d.update(ct), d.final()]).toString('utf8'); } catch { return ''; } };

  // Providers that come from the server's environment: read-only here.
  const envProviders = [];
  if (opts.apiKey) envProviders.push({id: 'anthropic', label: 'Anthropic (server key)', kind: 'anthropic', baseUrl: opts.anthropicBaseUrl || '', env: true, key: opts.apiKey, models: opts.anthropicModels?.length ? opts.anthropicModels : DEFAULT_ANTHROPIC_MODELS});
  if (opts.openaiBaseUrl || opts.openaiKey) envProviders.push({id: 'openai', label: 'OpenAI-compatible (server)', kind: 'openai', baseUrl: opts.openaiBaseUrl || '', env: true, key: opts.openaiKey || '', models: (opts.openaiModels || []).map(id => ({id}))});

  const readConfig = () => {
    const row = store.get("SELECT value FROM ai_settings WHERE key='config'");
    const c = row ? JSON.parse(row.value) : {};
    return {providers: c.providers || [], defaultModel: c.defaultModel || '', fallbackModel: c.fallbackModel || '', limits: {...DEFAULT_LIMITS, ...(opts.perHour !== undefined ? {perHour: opts.perHour} : {}), ...(c.limits || {})}, enabled: c.enabled !== false};
  };
  const writeConfig = c => store.run("INSERT INTO ai_settings(key,value) VALUES('config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(c));
  const allProviders = () => [...envProviders.map(p => ({...p, keyEnc: undefined})), ...readConfig().providers];
  const keyOf = p => p.env ? p.key : (p.keyEnc ? unseal(p.keyEnc) : '');
  // A stored key that will not decrypt is NOT the same as no key at all: it means
  // AI_SETTINGS_KEY changed (or the generated ai.key was lost with the container), and
  // the manager has to be told that rather than shown "not set up yet".
  const keyBroken = p => !p.env && !!p.keyEnc && !keyOf(p);
  // A provider can be used when it has a key, or (for OpenAI-compatible servers) a custom address, e.g. a local model that needs none.
  const usable = p => p.models?.length && (keyOf(p) || (p.kind === 'openai' && p.baseUrl));

  const cache = new Map();
  const providerFor = id => {
    const p = allProviders().find(x => x.id === id);
    if (!p || !usable(p)) return null;
    const key = keyOf(p), sig = [p.kind, p.baseUrl, key].join('|');
    const hit = cache.get(id);
    if (hit?.sig === sig) return hit.instance;
    const instance = providerFactory({kind: p.kind, baseUrl: p.baseUrl, id: p.id}, {apiKey: key});
    cache.set(id, {sig, instance});
    return instance;
  };

  const models = () => {
    const cfg = readConfig();
    if (!cfg.enabled) return [];
    return allProviders().filter(usable).flatMap(p => p.models.map(m => ({ref: refOf(p.id, m.id), label: m.label || m.id, provider: p.label, providerId: p.id, model: m.id, maxTokens: m.maxTokens})));
  };
  const find = ref => models().find(m => m.ref === ref) || null;
  const defaultRef = () => { const cfg = readConfig(), list = models(); return (find(cfg.defaultModel) || list[0] || {}).ref || null; };

  const api = {
    available: () => models().length > 0,
    models, defaultRef, find, limits: () => readConfig().limits, fallbackRef: () => { const f = find(readConfig().fallbackModel); return f ? f.ref : null; },
    // The model for a request: the project's pinned model wins, then the person's choice, then the default.
    pick(ref, pinned) {
      const m = (pinned && find(pinned)) || (ref && find(ref)) || find(defaultRef());
      if (!m) return null;
      return {...m, maxTokens: m.maxTokens || DEFAULT_MAX_TOKENS, provider: providerFor(m.providerId), providerLabel: m.provider};
    },
    publicConfig() {
      const cfg = readConfig();
      return {
        enabled: cfg.enabled, defaultModel: cfg.defaultModel, fallbackModel: cfg.fallbackModel, limits: cfg.limits,
        providers: allProviders().map(p => ({id: p.id, label: p.label, kind: p.kind, baseUrl: p.baseUrl || '', env: !!p.env, keySet: !!keyOf(p), keyBroken: keyBroken(p), models: p.models}))
      };
    },
    saveConfig(input) {
      const data = settingsSchema.parse(input);
      const old = readConfig();
      const taken = new Set(envProviders.map(p => p.id));
      const seen = new Set();
      const providers = data.providers.map(p => {
        let id = p.id;
        if (id && taken.has(id)) throw Object.assign(new Error('"' + id + '" is managed by the server and cannot be changed here'), {status: 400});
        const prev = id && old.providers.find(x => x.id === id);
        if (id && !prev) id = undefined;
        id = id || (p.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'provider') + '-' + randomUUID().slice(0, 6);
        if (seen.has(id)) throw Object.assign(new Error('Duplicate provider'), {status: 400});
        seen.add(id);
        let keyEnc = prev?.keyEnc;
        if (p.clearKey) keyEnc = undefined;
        if (p.apiKey) keyEnc = seal(p.apiKey.trim());
        const mids = new Set();
        const mlist = p.models.filter(m => !mids.has(m.id) && mids.add(m.id)).map(m => ({id: m.id, ...(m.label ? {label: m.label} : {}), ...(m.maxTokens ? {maxTokens: m.maxTokens} : {})}));
        return {id, label: p.label, kind: p.kind, baseUrl: p.baseUrl || '', ...(keyEnc ? {keyEnc} : {}), models: mlist};
      });
      const next = {providers, defaultModel: data.defaultModel, fallbackModel: data.fallbackModel, limits: data.limits, enabled: data.enabled};
      writeConfig(next);
      cache.clear();
      // A default or fallback that no longer exists is dropped rather than left dangling.
      const valid = new Set(models().map(m => m.ref));
      if (next.defaultModel && !valid.has(next.defaultModel)) next.defaultModel = '';
      if (next.fallbackModel && !valid.has(next.fallbackModel)) next.fallbackModel = '';
      writeConfig(next);
      return api.publicConfig();
    },
    // ----- Per-project switches -----
    projectPolicy(projectId) {
      const r = projectId && store.get('SELECT enabled,model FROM ai_project WHERE project_id=?', projectId);
      return r ? {enabled: !!r.enabled, model: r.model || null} : {enabled: true, model: null};
    },
    setProjectPolicy(projectId, {enabled, model}) {
      if (!store.get('SELECT id FROM projects WHERE id=?', projectId)) throw Object.assign(new Error('Project not found'), {status: 404});
      if (model && !find(model)) throw Object.assign(new Error('That model is not available. Choose one from the list.'), {status: 400});
      store.run('INSERT INTO ai_project(project_id,enabled,model) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET enabled=excluded.enabled,model=excluded.model', projectId, enabled ? 1 : 0, model || null);
      return api.projectPolicy(projectId);
    },
    projectPolicies: () => Object.fromEntries(store.all('SELECT project_id,enabled,model FROM ai_project').map(r => [r.project_id, {enabled: !!r.enabled, model: r.model || null}])),
    // ----- Usage -----
    record({userId, projectId, artifactId, kind, provider, model, usage}) {
      store.run('INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?,?,?,?)', randomUUID(), userId || null, projectId || null, artifactId || null, kind, provider, model, usage?.input || 0, usage?.output || 0, new Date().toISOString());
    },
    monthTokens: () => store.get('SELECT coalesce(sum(input_tokens+output_tokens),0) n FROM ai_usage WHERE created>=?', monthStart()).n,
    overBudget() { const cap = readConfig().limits.monthlyTokens; return cap > 0 && api.monthTokens() >= cap; },
    usageReport() {
      const since = monthStart(), cap = readConfig().limits.monthlyTokens;
      const sum = 'sum(input_tokens) input, sum(output_tokens) output, count(*) requests';
      return {
        since, monthlyTokens: cap, used: api.monthTokens(),
        byUser: store.all(`SELECT coalesce(u.name,'(removed)') name, ${sum} FROM ai_usage a LEFT JOIN users u ON u.id=a.user_id WHERE a.created>=? GROUP BY a.user_id ORDER BY sum(input_tokens+output_tokens) DESC LIMIT 50`, since),
        byModel: store.all(`SELECT provider, model, ${sum} FROM ai_usage WHERE created>=? GROUP BY provider, model ORDER BY sum(input_tokens+output_tokens) DESC`, since),
        byKind: store.all(`SELECT kind, ${sum} FROM ai_usage WHERE created>=? GROUP BY kind`, since)
      };
    },
    // A tiny real request, so an admin can check a key and model name before people rely on them.
    async test(ref) {
      const m = api.pick(ref);
      if (!m || m.ref !== ref) throw Object.assign(new Error('Unknown model'), {status: 400});
      if (!m.provider) throw Object.assign(new Error('This provider has no key yet'), {status: 400});
      const started = Date.now();
      const out = await m.provider.complete({model: m.model, system: 'Reply with the single word OK.', messages: [{role: 'user', content: 'Connection test'}], maxTokens: 32});
      return {ok: true, ms: Date.now() - started, reply: out.content.filter(b => b.type === 'text').map(b => b.text).join('').slice(0, 80), usage: out.usage};
    }
  };
  return api;
}
