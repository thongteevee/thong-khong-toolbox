const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

// The CLI negotiates the call using its own login. Audio flows over the browser's WebRTC connection.
function openLiveCall({ offer, context, send, end, launch = spawn }) {
  const child = launch('codex', ['app-server'], { shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let threadId, closed = false;
  const timeout = setTimeout(() => close('GPT voice took too long to connect. Check your Codex sign-in and try again.'), 45000);
  const lines = createInterface({ input: child.stdout });
  function write(message) { child.stdin.write(JSON.stringify(message) + '\n'); }
  function close(error) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    if (threadId && child.stdin.writable) write({ id: 5, method: 'thread/realtime/stop', params: { threadId } });
    child.stdin.end();
    lines.close();
    const reap = setTimeout(() => {
      if (process.platform === 'win32' && child.pid) {
        try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
      }
      try { child.kill(); } catch {}
    }, 1500);
    reap.unref();
    child.once('close', () => clearTimeout(reap));
    end(error);
  }
  child.on('error', () => close('Could not launch Codex. Install the Codex CLI and sign in with ChatGPT.'));
  child.stdin.on('error', () => close('Lost the connection to Codex.'));
  child.once('close', () => close('Codex closed the voice session.'));
  lines.on('line', line => {
    if (closed) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const p = msg.params || {};
    if (msg.error) return close(String(msg.error.message || 'Codex voice is unavailable.').slice(0, 350));
    if (msg.id === 1) {
      write({ method: 'initialized' });
      write({ id: 2, method: 'account/read', params: { refreshToken: false } });
    } else if (msg.id === 2) {
      if (msg.result?.account?.type !== 'chatgpt') return close('Sign in to Codex with your ChatGPT account to start a live call.');
      write({ id: 3, method: 'thread/start', params: { ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' } });
    } else if (msg.id === 3) {
      threadId = msg.result?.thread?.id;
      if (!threadId) return close('Codex could not open a voice thread.');
      write({ id: 4, method: 'thread/realtime/start', params: { threadId, version: 'v3', outputModality: 'audio', transport: { type: 'webrtc', sdp: offer },
        includeStartupContext: false, clientManagedHandoffs: true,
        prompt: 'You are GPT in a live podcast discussion. Give a brief spoken answer, then leave space for the other participants. Speak only for yourself. No tools. Earlier discussion:\n' + context } });
    } else if (msg.method && msg.id != null) {
      write({ id: msg.id, error: { code: -32601, message: 'This voice client does not run tools.' } });
    } else if (threadId && p.threadId === threadId) {
      if (msg.method === 'thread/realtime/sdp') { clearTimeout(timeout); send({ type: 'answer', sdp: p.sdp }); }
      if (msg.method === 'thread/realtime/error') close(p.message || 'GPT voice failed.');
      if (msg.method === 'thread/realtime/closed') close(p.reason || 'GPT ended the call.');
    }
  });
  write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'roundtable_voice', version: '1.0.0' }, capabilities: { experimentalApi: true } } });
  return close;
}
module.exports = { openLiveCall };
