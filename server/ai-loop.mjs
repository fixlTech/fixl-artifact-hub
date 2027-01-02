// One tool-use loop for every provider. The caller supplies how a tool call is executed, so this file
// knows nothing about documents, permissions or HTTP.
import {ProviderError} from './ai-providers.mjs';

// What a person may be told about a failure. The raw message from an AI service can include fragments of the
// company's key or details of its account, so it is logged for the admin and never shown.
export function friendlyError(e) {
  if (e instanceof ProviderError) {
    const s = e.status;
    if (s === 401 || s === 403) return 'The AI service did not accept the company\u2019s key. Ask a manager to check Settings \u2192 AI.';
    if (s === 404) return 'The AI service does not know that model name. Ask a manager to check Settings \u2192 AI.';
    if (s === 429) return 'The AI service is busy or over its limit. Try again in a moment.';
    if (s >= 500) return 'The AI service had a problem. Try again in a moment.';
    if (s === 400) return 'The AI service could not process that request. Try a shorter request, or ask a manager to check the model settings.';
    return 'Could not reach the AI service. Try again in a moment.';
  }
  return String(e?.message || e);
}

// Runs the model until it stops asking for tools.
//   picked      {provider, model, maxTokens, ...}   from ai.pick()
//   fallback    optional second pick, used only if the first call fails before anything was produced
//   convo       the conversation (mutated: assistant turns and tool results are appended)
//   execute     async (toolUseBlock) -> {content: string, is_error?: boolean, terminal?: any}
// Returns {status: 'end' | 'max_tokens' | 'steps' | 'terminal' | 'aborted', terminal?, picked}.
export async function agentLoop({picked, fallback = null, system, tools, convo, maxSteps = 10, signal, onText, onUsage, execute, onFallback}) {
  const defs = tools.map(({name, description, input_schema}) => ({name, description, input_schema}));
  let produced = false;
  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) return {status: 'aborted', picked};
    const args = () => ({model: picked.model, system, tools: defs, messages: convo, maxTokens: picked.maxTokens, signal, onText: t => { produced = true; onText?.(t); }});
    let resp;
    try {
      resp = await picked.provider.complete(args());
    } catch (e) {
      if (signal?.aborted) return {status: 'aborted', picked};
      // Fall back to the second model only before any work happened, so nothing is half-done or said twice.
      if (fallback && step === 0 && !produced && e instanceof ProviderError && e.retryable) {
        console.error('AI call failed, trying the fallback model:', e.status || '', String(e.message).slice(0, 300));
        picked = fallback; fallback = null; onFallback?.(picked);
        resp = await picked.provider.complete(args());
      } else throw e;
    }
    onUsage?.(resp.usage, picked);
    if (resp.content.length) convo.push({role: 'assistant', content: resp.content});
    if (resp.stopReason !== 'tool_use') return {status: resp.stopReason === 'max_tokens' ? 'max_tokens' : 'end', picked};
    const results = [];
    let terminal = null;
    for (const b of resp.content.filter(x => x.type === 'tool_use')) {
      if (signal?.aborted) return {status: 'aborted', picked};
      const r = await execute(b);
      results.push({type: 'tool_result', tool_use_id: b.id, content: r.content, ...(r.is_error ? {is_error: true} : {})});
      if (r.terminal) terminal = r.terminal;
    }
    convo.push({role: 'user', content: results});
    if (terminal) return {status: 'terminal', terminal, picked};
  }
  return {status: 'steps', picked};
}
