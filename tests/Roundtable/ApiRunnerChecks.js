const assert = require('node:assert/strict');
const { resolveApiTarget, parseSseData, runApiPrompt } = require('../../src/Features/Roundtable/App/api-runner');

function mockSseResponse(lines) {
  const encoded = new TextEncoder().encode(lines.join('\n') + '\n');
  let sent = false;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: encoded };
          },
        };
      },
    },
  };
}

(async () => {
  assert.throws(() => resolveApiTarget('grok', { key: '' }), /no API key/i);
  assert.equal(resolveApiTarget('ollama', { key: '' }).baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(resolveApiTarget('gpt', { key: '', baseUrl: 'http://localhost:1234/v1' }).baseUrl, 'http://localhost:1234/v1');

  assert.deepEqual(parseSseData('openai', JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })), { delta: 'hi', usage: null });
  assert.deepEqual(parseSseData('anthropic', JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'yo' } })), { delta: 'yo', usage: null });
  assert.deepEqual(parseSseData('gemini', JSON.stringify({ candidates: [{ content: { parts: [{ text: 'sup' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, cachedContentTokenCount: 1 } })), {
    delta: 'sup',
    usage: { input: 5, output: 2, cached: 1 },
  });

  const deltas = [];
  const res = await runApiPrompt('grok', 'ping', {
    key: 'xai-fixture',
    model: 'grok-4',
    onDelta: (d) => deltas.push(d),
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.x.ai/v1/chat/completions');
      assert.match(init.headers.authorization, /Bearer xai-fixture/);
      return mockSseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}',
        'data: {"choices":[{"delta":{"content":"lo"}}],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
        'data: [DONE]',
      ]);
    },
  });
  assert.deepEqual(deltas, ['Hel', 'lo']);
  assert.equal(res.text, 'Hello');
  assert.deepEqual(res.usage, { input: 10, output: 2, cached: null });

  console.log('Passed API runner endpoint resolution, SSE delta parsing, local Ollama key-optional routing, and streaming fetch execution.');
})();
