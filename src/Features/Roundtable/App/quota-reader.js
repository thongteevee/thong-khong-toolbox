const { spawn } = require('child_process');
const os = require('os');
const { codexWindows, codexCredits, geminiWindows, claudeQuota } = require('./usage-metrics');
const LOCAL_OR_MANUAL_QUOTAS = {
  claude: 'Claude reports its limits while answering. They appear after its next reply.',
  cursor: 'Check usage in Cursor settings or with cursor agent usage limits.',
  ollama: 'Local Ollama runs on your PC with no remote usage limits.',
  opencode: 'Free local/Zen models depend on the provider configured in OpenCode.',
  qwen: 'Limits depend on your configured Qwen or local model provider.',
  kiro: 'Check your AWS Builder ID / Kiro plan usage inside Kiro CLI.',
  kilo: 'Run kilo /connect or check your Kilo Code provider account.',
};
function readQuota(id, launch = spawn) {
  if (LOCAL_OR_MANUAL_QUOTAS[id]) return Promise.resolve({ windows: [], status: LOCAL_OR_MANUAL_QUOTAS[id] });
  return new Promise((resolve) => {
    let done = false, output = '', buffer = '';
    const command = { gpt: 'codex', gemini: 'agy', grok: 'grok', copilot: 'copilot' }[id];
    if (!command) return resolve({ windows: [], status: 'No quota reader for this provider.' });
    const args = id === 'gpt' ? ['app-server'] : id === 'copilot' ? ['--headless', '--stdio', '--no-auto-update'] : ['usage', '--json'];
    const child = launch(command, args, { shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (value) => {
      if (done) return; done = true; clearTimeout(timer);
      child.stdin.end(); child.kill(); resolve({ ...value, checkedAt: Date.now() });
    };
    const timer = setTimeout(() => finish({ windows: [], status: 'Quota check timed out; retry refresh.' }), 10000);
    child.stdin.on('error', () => {}); child.stderr.on('data', () => {});
    const write = (message) => { if (!done) child.stdin.write(JSON.stringify(message) + '\n'); };
    child.on('error', () => finish({ windows: [], status: 'CLI unavailable or not signed in.' }));
    let frames = Buffer.alloc(0);
    child.stdout.on('data', (data) => {
      if (id === 'copilot') {
        frames = Buffer.concat([frames, Buffer.from(data)]);
        if (frames.length > 256 * 1024) return finish({ windows: [], status: 'Invalid Copilot quota response.' });
        for (;;) {
          const header = frames.indexOf('\r\n\r\n');
          if (header < 0) return;
          const length = Number(/Content-Length: *(\d+)/i.exec(frames.subarray(0, header).toString())?.[1]);
          if (!Number.isSafeInteger(length)) return finish({ windows: [], status: 'Invalid Copilot quota response.' });
          const end = header + 4 + length;
          if (frames.length < end) return;
          const payload = frames.subarray(header + 4, end);
          frames = frames.subarray(end);
          let message; try { message = JSON.parse(payload); } catch { continue; }
          if (message.id === 1) return finish(copilotQuota(message.result?.quotaSnapshots));
        }
      }
      output += data; buffer += data;
      if (id !== 'gpt') return;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) {
          if (message.error) { finish({ windows: [], status: 'CLI initialization unavailable.' }); return; }
          write({ method: 'initialized' }); write({ id: 2, method: 'account/rateLimits/read' });
        }
        if (message.id === 2) {
          const windows = message.result ? codexWindows(message.result) : [];
          finish({ windows, credits: message.result ? codexCredits(message.result) : null,
            status: windows.length ? 'Reported by Codex' : 'No subscription quota returned; check CLI sign-in.' });
        }
      }
    });
    child.on('close', (code) => {
      if (done) return;
      if (['gemini', 'grok'].includes(id) && code === 0) {
        try { const windows = geminiWindows(JSON.parse(output)); finish({ windows, status: windows.length ? 'Reported by ' + command : 'CLI did not return a recognized quota format.' }); return; } catch { }
      }
      finish({ windows: [], status: id === 'grok' ? 'Grok did not return plan limits. Open /usage in Grok for account usage.' : 'Quota unavailable; check CLI sign-in.' });
    });
    if (id === 'gpt') write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'roundtable_usage', title: 'AI Roundtable Usage', version: '1.0.0' } } });
    else if (id === 'copilot') {
      const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'account.getQuota', params: {} });
      child.stdin.write('Content-Length: ' + Buffer.byteLength(request) + '\r\n\r\n' + request);
    } else child.stdin.end();
  });
}
function copilotQuota(buckets = {}) {
  const windows = [], unlimited = [];
  for (const [key, label] of Object.entries({ premium_interactions: 'Plan allowance', chat: 'Chat', completions: 'Completions' })) {
    const bucket = buckets[key];
    if (!bucket) continue;
    if (bucket.isUnlimitedEntitlement) { unlimited.push(label); continue; }
    if (typeof bucket.remainingPercentage !== 'number') continue;
    windows.push({ label, usedPercent: Math.max(0, Math.min(100, 100 - bucket.remainingPercentage)),
      resetsAt: Date.parse(bucket.resetDate) / 1000 || null, informational: true });
  }
  const credits = unlimited.length ? 'Unlimited: ' + unlimited.join(', ') : null;
  return { windows, credits, status: windows.length ? 'Reported by Copilot' : credits || 'Copilot returned no plan allowance.' };
}
// Claude only reports its limits during a reply, so ask Haiku for a one-word reply and keep the
// rate_limit_event that comes with it. Costs one tiny call; the server only does this when the reading is missing or old.
function readClaudeQuota(launch = spawn) {
  return new Promise((resolve) => {
    let done = false, buffer = '';
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--no-session-persistence'];
    const win = process.platform === 'win32';
    const child = launch('claude', win ? args.map((a) => '"' + a + '"') : args, { cwd: os.tmpdir(), shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (value) => { if (done) return; done = true; clearTimeout(timer); try { child.kill(); } catch { } resolve({ ...value, checkedAt: Date.now() }); };
    const timer = setTimeout(() => finish({ windows: [], status: 'Claude did not report its limits in time; retry refresh.' }), 45000);
    child.stdin.on('error', () => {}); child.stderr.on('data', () => {});
    child.on('error', () => finish({ windows: [], status: 'Claude CLI unavailable or not signed in.' }));
    child.stdout.on('data', (data) => {
      buffer += data; let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
        let event; try { event = JSON.parse(line); } catch { continue; }
        const found = event.type === 'rate_limit_event' && claudeQuota(event.rate_limit_info || event.rateLimitInfo);
        if (found) return finish({ ...found, status: 'Reported by Claude CLI' });
      }
    });
    child.on('close', () => finish({ windows: [], status: 'Claude did not report its limits; check its sign-in.' }));
    child.stdin.end('Reply with OK only.');
  });
}
module.exports = { readQuota, readClaudeQuota };
