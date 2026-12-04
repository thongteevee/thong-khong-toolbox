// Direct HTTP/HTTPS streaming API runner for providers toggled from CLI -> API mode.
// Supports Anthropic Messages, Google Gemini SSE, and OpenAI-compatible endpoints (GPT, Grok, Ollama, Qwen, OpenRouter, etc.).

const DEFAULT_API_ENDPOINTS = {
  claude: { protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
  gpt: { protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5' },
  gemini: { protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  grok: { protocol: 'openai', baseUrl: 'https://api.x.ai/v1', model: 'grok-4' },
  copilot: { protocol: 'openai', baseUrl: 'https://models.github.ai/inference', model: 'openai/gpt-4.1' },
  ollama: { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', optionalKey: true },
  qwen: { protocol: 'openai', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  opencode: { protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  kilo: { protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  openrouter: { protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
};

function resolveApiTarget(id, { key = '', baseUrl = '', model = 'default' } = {}) {
  const preset = DEFAULT_API_ENDPOINTS[id];
  if (!preset && !baseUrl) throw new Error(`No API endpoint configured for "${id}".`);
  const protocol = preset?.protocol || 'openai';
  const resolvedUrl = (baseUrl || preset.baseUrl).replace(/\/+$/, '');
  const resolvedModel = model && model !== 'default' ? model : (preset?.model || 'gpt-4o-mini');
  if (!key && !preset?.optionalKey && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(resolvedUrl)) {
    throw new Error(`API mode selected for "${id}", but no API key is configured. Enter one in Settings or switch back to CLI mode.`);
  }
  return { protocol, baseUrl: resolvedUrl, model: resolvedModel, key };
}

function parseSseData(protocol, payload) {
  if (!payload || payload === '[DONE]') return {};
  let obj;
  try { obj = JSON.parse(payload); } catch { return {}; }
  if (obj.error) {
    throw new Error(String(obj.error.message || obj.error));
  }
  if (protocol === 'anthropic') {
    const delta = obj.type === 'content_block_delta' && obj.delta?.type === 'text_delta' ? obj.delta.text : '';
    const u = obj.usage || obj.message?.usage;
    const usage = u ? {
      input: u.input_tokens ?? null,
      output: u.output_tokens ?? null,
      cached: u.cache_read_input_tokens ?? null,
    } : null;
    return { delta, usage };
  }
  if (protocol === 'gemini') {
    const parts = obj.candidates?.[0]?.content?.parts || [];
    const delta = parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
    const u = obj.usageMetadata;
    const usage = u ? {
      input: u.promptTokenCount ?? null,
      output: u.candidatesTokenCount ?? null,
      cached: u.cachedContentTokenCount ?? null,
    } : null;
    return { delta, usage };
  }
  const delta = obj.choices?.[0]?.delta?.content ?? obj.choices?.[0]?.message?.content ?? '';
  const u = obj.usage;
  const usage = u ? {
    input: u.prompt_tokens ?? u.input_tokens ?? null,
    output: u.completion_tokens ?? u.output_tokens ?? null,
    cached: u.prompt_tokens_details?.cached_tokens ?? u.cached_input_tokens ?? null,
  } : null;
  return { delta: typeof delta === 'string' ? delta : '', usage };
}

const SHARED_DECODER = new TextDecoder();

async function runApiPrompt(id, prompt, { model = 'default', system, key, baseUrl, signal, onDelta, fetchImpl = fetch } = {}) {
  const target = resolveApiTarget(id, { key, baseUrl, model });
  let url, headers, body;

  if (target.protocol === 'anthropic') {
    url = `${target.baseUrl}/messages`;
    headers = { 'content-type': 'application/json', 'x-api-key': target.key, 'anthropic-version': '2023-06-01' };
    body = { model: target.model, max_tokens: 4096, stream: true, ...(system ? { system } : {}), messages: [{ role: 'user', content: prompt }] };
  } else if (target.protocol === 'gemini') {
    url = `${target.baseUrl}/models/${encodeURIComponent(target.model)}:streamGenerateContent?alt=sse`;
    headers = { 'content-type': 'application/json', 'x-goog-api-key': target.key };
    body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    };
  } else {
    url = `${target.baseUrl}/chat/completions`;
    headers = { 'content-type': 'application/json', ...(target.key ? { authorization: `Bearer ${target.key}` } : {}) };
    body = {
      model: target.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
    };
  }

  const response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`API ${response.status}: ${errText.slice(0, 300) || response.statusText}`);
  }

  let text = '';
  let usage = null;
  const reader = response.body.getReader();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += SHARED_DECODER.decode(value, { stream: true });
    // Optimization: scan chunk lines with an advancing offset (`start`) and slice buffer once per chunk
    // instead of slicing `buffer = buffer.slice(idx + 1)` on every newline (avoids O(k^2) string copying on dense streams).
    /* Old per-line slicing:
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      ...
    }
    */
    let start = 0;
    let idx;
    while ((idx = buffer.indexOf('\n', start)) >= 0) {
      const line = buffer.slice(start, idx).trim();
      start = idx + 1;
      if (!line.startsWith('data:')) continue;
      const parsed = parseSseData(target.protocol, line.slice(5).trim());
      if (parsed.usage) usage = parsed.usage;
      if (parsed.delta) {
        text += parsed.delta;
        onDelta?.(parsed.delta);
      }
    }
    if (start > 0) buffer = buffer.slice(start);
  }
  const trailing = buffer.trim();
  if (trailing.startsWith('data:')) {
    const parsed = parseSseData(target.protocol, trailing.slice(5).trim());
    if (parsed.usage) usage = parsed.usage;
    if (parsed.delta) {
      text += parsed.delta;
      onDelta?.(parsed.delta);
    }
  }
  return { text, usage };
}

module.exports = { DEFAULT_API_ENDPOINTS, resolveApiTarget, parseSseData, runApiPrompt };
