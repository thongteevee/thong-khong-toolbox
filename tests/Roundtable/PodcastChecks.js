const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { chromium } = require(path.resolve(process.argv[2]));
const app = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { podcastOrder } = require(path.join(app, 'public/podcast'));
const fixture = path.resolve(__dirname, '../../dist/PodcastChecks', randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const addr = server => 'http://127.0.0.1:' + server.address().port;
const bind = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  for (const host of ['you', 'claude', 'gpt', 'gemini']) {
    const order = podcastOrder(host, ['claude', 'gemini'], 'What do you think?');
    if (host === 'you') assert.deepEqual(order, []);
    else { assert.equal(order[0], host); assert.equal(new Set(order).size, 3); }
    assert.deepEqual(podcastOrder(host, ['claude', 'gemini'], 'Gemini, explain that.'), ['gemini']);
  }
  let page, browser, server;
  const signal = http.createServer(async (req, res) => {
    try {
      let offer = ''; for await (const part of req) offer += part;
      const answer = await page.evaluate(async sdp => {
        const peer = new RTCPeerConnection(); window.remotePeer = peer;
        peer.ondatachannel = ({ channel }) => {
          window.remoteChannel = channel;
          channel.onmessage = ({ data }) => {
            const e = JSON.parse(data);
            const emit = msg => channel.send(JSON.stringify(msg));
            if (e.type === 'session.update') {
              window.autoResponse = e.session.audio.input.turn_detection.create_response;
              emit({ type: 'session.updated', session: e.session });
            }
            if (e.type === 'response.create') {
              window.turns.push('gpt');
              emit({ type: 'response.created', response: { id: 'reply' } });
              emit({ type: 'output_audio_buffer.started', response_id: 'reply' });
              emit({ type: 'response.output_audio_transcript.done', transcript: 'GPT fixture reply' });
              emit({ type: 'response.done', response: { id: 'reply', status: 'completed' } });
              emit({ type: 'output_audio_buffer.stopped', response_id: 'reply' });
            }
          };
        };
        await peer.setRemoteDescription({ type: 'offer', sdp });
        const ctx = new AudioContext(); const tone = ctx.createOscillator(); const stream = ctx.createMediaStreamDestination();
        tone.connect(stream); tone.start(); await ctx.resume();
        peer.addTrack(stream.stream.getAudioTracks()[0], stream.stream);
        await peer.setLocalDescription(await peer.createAnswer());
        if (peer.iceGatheringState !== 'complete') await new Promise(resolve => { peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') resolve(); }; });
        return peer.localDescription.sdp;
      }, offer);
      res.end(answer);
    } catch (e) { res.writeHead(500); res.end(e.message); }
  });
  await bind(signal);
  try {
    const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
    const script = path.join(bin, 'provider.js');
    fs.writeFileSync(script, `
const who = process.argv[2];
if (who === 'codex') {
  const emit = msg => console.log(JSON.stringify(msg));
  require('node:readline').createInterface({input:process.stdin}).on('line',async line => {
    const m=JSON.parse(line);
    if(m.method==='initialize') emit({id:m.id,result:{}});
    if(m.method==='account/read') emit({id:m.id,result:{account:{type:'chatgpt'}}});
    if(m.method==='thread/start') emit({id:m.id,result:{thread:{id:'fixture'}}});
    if(m.method==='thread/realtime/start'){
      const r=await fetch(process.env.FIXTURE_SIGNAL,{method:'POST',body:m.params.transport.sdp});
      emit({method:'thread/realtime/sdp',params:{threadId:'fixture',sdp:await r.text()}});
    }
    if(m.method==='thread/realtime/stop') process.exit(0);
  });
} else {
  process.stdin.resume(); process.stdin.on('end',()=>console.log(JSON.stringify(who==='claude'
    ? {type:'result',result:'Claude fixture reply'} : {event:'result',result:{status:'SUCCESS',response:'Gemini fixture reply'}})));
}
`);
    for (const name of ['claude', 'agy', 'codex']) {
      const win = process.platform === 'win32';
      fs.writeFileSync(path.join(bin, name + (win ? '.cmd' : '')), win ?
        '@echo off\r\n"' + process.execPath + '" "' + script + '" ' + name + '\r\n' :
        '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" ' + name + '\n', { mode: 0o755 });
    }
    const listener = http.createServer(); await bind(listener); const url = addr(listener);
    await new Promise(resolve => listener.close(resolve));
    const env = { ...process.env, HOST: '127.0.0.1', PORT: new URL(url).port, ACCESS_CODE: '', FIXTURE_SIGNAL: addr(signal),
      DATA_DIR: path.join(fixture, 'data'), CODEX_HOME: path.join(fixture, 'codex'), TEMP: fixture, TMP: fixture, TMPDIR: fixture };
    const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
    env[pathKey] = bin + (process.platform === 'win32' ? ';' + path.join(process.env.SystemRoot, 'System32') : '');
    server = spawn(process.execPath, ['server.js'], { env, cwd: app, stdio: 'ignore', windowsHide: true });
    for (let i = 0; i < 60; i++) { try { await fetch(url + '/api/meta'); break; } catch { await wait(100); } }
    assert.equal((await fetch(url + '/api/calls/start', { method: 'POST', headers: { Origin: 'https://different.invalid', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    browser = await chromium.launchPersistentContext(path.join(fixture, 'browser'), { channel: 'msedge', headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'], env: { ...process.env, TEMP: fixture, TMP: fixture } });
    page = browser.pages()[0];
    await page.route('**/api/usage/refresh', r => r.fulfill({ json: {} }));
    await page.route('https://**/*', r => r.abort());
    await page.addInitScript(() => {
      window.turns = []; window.tracks = [];
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => { const s = await get(constraints); window.tracks.push(...s.getTracks()); return s; };
      speechSynthesis.speak = u => { turns.push(u.text.split(' ')[0].toLowerCase()); window.lastSpeech = u; if (!window.holdGuest) setTimeout(() => u.onend(), 25); };
    });
    await page.goto(url);
    const talk = page.locator('#quickConversation'), host = page.locator('#podcastHost');
    const send = async (type, props = {}) => page.evaluate(e => remoteChannel.send(JSON.stringify(e)), { type, ...props });
    const speak = async text => { const item_id = randomUUID(); await send('input_audio_buffer.speech_started', { item_id }); await send('conversation.item.input_audio_transcription.completed', { item_id, transcript: text }); };
    await host.selectOption('claude'); await talk.click();
    await page.waitForSelector('#podcastFloor button');
    await page.waitForFunction(async () => {
      const stats = [...(await remotePeer.getStats()).values()];
      return stats.some(s => s.type === 'inbound-rtp' && s.packetsReceived > 0) && stats.some(s => s.type === 'outbound-rtp' && s.packetsSent > 0);
    });
    await page.locator('#muteCall').click();
    assert.equal(await page.evaluate(() => tracks.at(-1).enabled), false);
    await page.locator('#muteCall').click();
    assert.equal(await page.evaluate(() => tracks.at(-1).enabled), true);
    assert.equal(await page.evaluate(() => autoResponse), false);
    await speak('Discuss our topic.');
    await page.waitForFunction(() => turns.length === 3);
    assert.deepEqual(await page.evaluate(() => turns), ['claude', 'gpt', 'gemini']);
    await talk.click();
    assert(await page.evaluate(() => tracks.every(t => t.readyState === 'ended')));
    await page.route('**/api/calls/start', r => r.fulfill({ status: 403, json: { error: 'Sign in to Codex to start a live call.' } }));
    await talk.click();
    await page.waitForFunction(() => document.querySelector('#talkStatus').textContent.includes('Sign in to Codex'));
    assert(await page.evaluate(() => tracks.every(t => t.readyState === 'ended')));
    await page.unroute('**/api/calls/start');
    await host.selectOption('you'); await talk.click(); await page.waitForSelector('#podcastFloor button');
    await speak('I have a question for the room.');
    await page.waitForFunction(() => document.querySelector('#talkStatus').textContent.includes('You host'));
    assert.equal(await page.evaluate(() => turns.length), 3);
    await page.evaluate(() => { window.holdGuest = true; });
    await page.getByRole('button', { name: 'Gemini', exact: true }).last().click();
    await page.waitForFunction(() => turns.length === 4);
    await speak('GPT, please take over.');
    await page.waitForFunction(() => turns.length === 5);
    assert.deepEqual(await page.evaluate(() => turns.slice(-2)), ['gemini', 'gpt']);
    assert(await page.evaluate(() => tracks.at(-1).readyState === 'live'));
    await talk.click();
    assert(await page.evaluate(() => tracks.every(t => t.readyState === 'ended')));
    console.log('Passed live WebRTC negotiation, host choices, guest CLI replies, barge-in, and microphone release using generated media in ' + fixture);
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    signal.closeAllConnections(); signal.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
