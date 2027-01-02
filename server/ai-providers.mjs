// Model-neutral layer: every AI provider is reached through one small interface, so the rest of the app
// (chat, refine, tools) is written once.
//
//   provider.complete({model, system, tools, messages, maxTokens, signal, onText})
//     -> {content: [blocks], stopReason: 'tool_use' | 'end' | 'max_tokens', usage: {input, output}}
//
// Conversations and tool calls use ONE neutral format (the Anthropic content-block shape):
//   message  {role: 'user'|'assistant', content: string | block[]}
//   blocks   {type:'text', text} | {type:'tool_use', id, name, input} | {type:'tool_result', tool_use_id, content, is_error?}
//   tools    {name, description, input_schema}
// The adapters translate that to and from each provider's own wire format.
import Anthropic from '@anthropic-ai/sdk';

export class ProviderError extends Error {
  constructor(message, {status, retryable} = {}) { super(message); this.status = status; this.retryable = retryable ?? (status === 429 || status >= 500 || status === undefined); }
}

// ---------- Anthropic ----------
export function anthropicProvider({apiKey, baseUrl}) {
  const client = new Anthropic({apiKey, ...(baseUrl ? {baseURL: baseUrl} : {})});
  return {
    kind: 'anthropic',
    async complete({model, system, tools, messages, maxTokens, signal, onText}) {
      try {
        const stream = client.messages.stream({model, max_tokens: maxTokens, system, ...(tools?.length ? {tools} : {}), messages}, {signal});
        if (onText) stream.on('text', onText);
        const resp = await stream.finalMessage();
        return {
          content: resp.content.map(b => b.type === 'text' ? {type: 'text', text: b.text} : b.type === 'tool_use' ? {type: 'tool_use', id: b.id, name: b.name, input: b.input} : null).filter(Boolean),
          stopReason: resp.stop_reason === 'tool_use' ? 'tool_use' : resp.stop_reason === 'max_tokens' ? 'max_tokens' : 'end',
          usage: {input: resp.usage?.input_tokens || 0, output: resp.usage?.output_tokens || 0}
        };
      } catch (e) {
        if (signal?.aborted) throw e;
        throw new ProviderError(String(e?.message || e), {status: e?.status});
      }
    }
  };
}

// ---------- OpenAI-compatible (OpenAI, Azure OpenAI, Gemini's compatible endpoint, Ollama, vLLM, OpenRouter, LiteLLM...) ----------
const blocksOf = c => typeof c === 'string' ? [{type: 'text', text: c}] : (c || []);

// Neutral messages -> chat.completions messages.
export function toOpenAiMessages(system, messages) {
  const out = [];
  if (system) out.push({role: 'system', content: system});
  for (const m of messages) {
    const blocks = blocksOf(m.content);
    if (m.role === 'assistant') {
      const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
      const calls = blocks.filter(b => b.type === 'tool_use').map(b => ({id: b.id, type: 'function', function: {name: b.name, arguments: JSON.stringify(b.input ?? {})}}));
      out.push({role: 'assistant', content: text || (calls.length ? null : ''), ...(calls.length ? {tool_calls: calls} : {})});
    } else {
      // tool results become their own "tool" messages, which must directly follow the assistant's tool calls
      for (const b of blocks.filter(b => b.type === 'tool_result')) out.push({role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content)});
      const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
      if (text || !blocks.some(b => b.type === 'tool_result')) out.push({role: 'user', content: text});
    }
  }
  return out;
}

export function openAiProvider({apiKey, baseUrl, fetchImpl = fetch}) {
  const root = String(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  // OpenAI's newer models want max_completion_tokens; most compatible servers still use max_tokens.
  const tokenParam = /(^|\.)openai\.com$/i.test((() => { try { return new URL(root).hostname; } catch { return ''; } })()) ? 'max_completion_tokens' : 'max_tokens';
  return {
    kind: 'openai',
    async complete({model, system, tools, messages, maxTokens, signal, onText}) {
      const body = {
        model, stream: true, stream_options: {include_usage: true}, [tokenParam]: maxTokens,
        messages: toOpenAiMessages(system, messages),
        ...(tools?.length ? {tools: tools.map(t => ({type: 'function', function: {name: t.name, description: t.description, parameters: t.input_schema}}))} : {})
      };
      let res;
      try {
        res = await fetchImpl(root + '/chat/completions', {method: 'POST', signal, headers: {'Content-Type': 'application/json', ...(apiKey ? {Authorization: 'Bearer ' + apiKey} : {})}, body: JSON.stringify(body)});
      } catch (e) {
        if (signal?.aborted) throw e;
        throw new ProviderError('Could not reach the AI service: ' + String(e?.message || e));
      }
      if (!res.ok) {
        let msg = 'The AI service returned ' + res.status;
        try { const j = await res.json(); msg = j?.error?.message || j?.error || j?.message || msg; } catch { /* keep default */ }
        throw new ProviderError(String(msg), {status: res.status});
      }
      let text = '', finish = null, usage = {input: 0, output: 0};
      const calls = new Map();
      const dec = new TextDecoder();
      let buf = '';
      const handle = line => {
        if (!line.startsWith('data:')) return;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let j; try { j = JSON.parse(data); } catch { return; }
        if (j.error) throw new ProviderError(String(j.error.message || j.error));
        if (j.usage) usage = {input: j.usage.prompt_tokens || 0, output: j.usage.completion_tokens || 0};
        const ch = j.choices?.[0];
        if (!ch) return;
        const d = ch.delta || {};
        if (typeof d.content === 'string' && d.content) { text += d.content; onText?.(d.content); }
        for (const tc of d.tool_calls || []) {
          const i = tc.index ?? 0;
          const cur = calls.get(i) || {id: '', name: '', args: ''};
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(i, cur);
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      };
      try {
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, {stream: true});
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, nl).trim()); buf = buf.slice(nl + 1); }
        }
        if (buf.trim()) handle(buf.trim());
      } catch (e) {
        if (signal?.aborted || e instanceof ProviderError) throw e;
        throw new ProviderError('The AI service stopped responding: ' + String(e?.message || e));
      }
      const content = [];
      if (text) content.push({type: 'text', text});
      let n = 0;
      for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
        let input = {};
        try { input = c.args ? JSON.parse(c.args) : {}; } catch { input = {__invalid_arguments: c.args}; }
        content.push({type: 'tool_use', id: c.id || 'call_' + (++n) + '_' + Math.random().toString(36).slice(2, 8), name: c.name, input});
      }
      const hasCalls = content.some(b => b.type === 'tool_use');
      return {content, stopReason: hasCalls ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end', usage};
    }
  };
}

export function makeProvider(cfg, keys = {}) {
  const apiKey = keys.apiKey || '';
  if (cfg.kind === 'anthropic') return anthropicProvider({apiKey, baseUrl: cfg.baseUrl || undefined});
  if (cfg.kind === 'openai') return openAiProvider({apiKey, baseUrl: cfg.baseUrl || undefined});
  throw new Error('Unknown provider kind: ' + cfg.kind);
}
