const { spawn } = require('child_process');
const { codexWindows, codexCredits, geminiWindows } = require('./usage-metrics');
const LOCAL_OR_MANUAL_QUOTAS = {
  claude: 'Claude reports its limits while answering. They appear after its next reply.',
  grok: 'Run /usage inside Grok CLI to view free promotional window limits.',
  copilot: 'Run /usage inside Copilot CLI or check your GitHub Copilot plan usage.',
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
    const command = id === 'gpt' ? 'codex' : 'agy';
    const args = id === 'gpt' ? ['app-server'] : ['usage', '--json'];
    const child = launch(command, args, { shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (value) => {
      if (done) return; done = true; clearTimeout(timer);
      child.stdin.end(); child.kill(); resolve({ ...value, checkedAt: Date.now() });
    };
    const timer = setTimeout(() => finish({ windows: [], status: 'Quota check timed out; retry refresh.' }), 10000);
    child.stdin.on('error', () => {}); child.stderr.on('data', () => {});
    const write = (message) => { if (!done) child.stdin.write(JSON.stringify(message) + '\n'); };
    child.on('error', () => finish({ windows: [], status: 'CLI unavailable or not signed in.' }));
    child.stdout.on('data', (data) => {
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
      if (id === 'gemini' && code === 0) {
        try { const windows = geminiWindows(JSON.parse(output)); finish({ windows, status: windows.length ? 'Reported by Antigravity' : 'CLI did not return a recognized quota format.' }); return; } catch { }
      }
      finish({ windows: [], status: 'Quota unavailable; check CLI sign-in.' });
    });
    if (id === 'gpt') write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'roundtable_usage', title: 'AI Roundtable Usage', version: '1.0.0' } } });
    else child.stdin.end();
  });
}
module.exports = { readQuota };
