// One WebRTC audio connection for GPT. The two guest CLIs share the conversation through text.
function podcastOrder(host, guests, question) {
  const people = ['gpt', ...guests];
  const named = people.filter(who => new RegExp('\\b' + who + '\\b', 'i').test(question));
  if (named.length) return named;
  if (host === 'you') return [];
  return [host, ...people.filter(who => who !== host)];
}
function createPodcast({ status, ensureChat, voiceFor, participants, host, onFloor }) {
  let current;
  function cancelGuests(c) {
    c.turn++;
    c.guest?.abort();
    if (c.gptDone) c.gptDone(false);
    if (c.channel?.readyState === 'open') {
      if (c.responseId) c.channel.send(JSON.stringify({ type: 'response.cancel', response_id: c.responseId }));
      if (c.playingId) c.channel.send(JSON.stringify({ type: 'output_audio_buffer.clear' }));
    }
    c.responseId = c.playingId = c.expectedId = null;
    window.speechSynthesis?.cancel();
  }
  function stop(message = '') {
    const c = current;
    current = null;
    if (c) {
      clearTimeout(c.timeout);
      clearTimeout(c.disconnectTimer);
      cancelGuests(c);
      c.abort.abort();
      c.stream?.getTracks().forEach(track => track.stop());
      c.pc?.close();
      c.audio.pause();
      c.audio.srcObject = null;
    }
    status(message, false);
    onFloor([]);
  }
  function remember(c, who, text) {
    if (!text || !text.trim()) return;
    const line = who + ': ' + text.trim();
    if (c.history.at(-1) !== line) c.history.push(line);
    if (c.history.length > 30) c.history.shift();
  }
  const labelOf = who => who === 'claude' ? 'Claude' : who === 'gemini' ? 'Gemini' : who === 'gpt' ? 'GPT' : who;
  function say(c, who, text, signal) {
    return new Promise((resolve, reject) => {
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voiceFor(who) || null;
      u.pitch = who === 'claude' ? 0.93 : 1.12;
      const finish = ok => { signal.removeEventListener('abort', abort); resolve(ok); };
      const abort = () => finish(false);
      signal.addEventListener('abort', abort, { once: true });
      u.onend = () => finish(true);
      u.onerror = () => { signal.removeEventListener('abort', abort); if (signal.aborted) resolve(false); else reject(new Error('Guest voice playback failed. Check your output device and Voice settings.')); };
      status(labelOf(who) + ' is speaking · You can interrupt', true);
      try { speechSynthesis.speak(u); }
      catch { signal.removeEventListener('abort', abort); reject(new Error('Guest voice playback is unavailable.')); }
    });
  }
  async function takeTurns(c, order) {
    if (!c.ready || current !== c) return;
    cancelGuests(c);
    const turn = c.turn;
    const guest = new AbortController(); c.guest = guest;
    for (const who of order) {
      if (current !== c || c.turn !== turn) return;
      try {
        if (who === 'gpt') {
          status('GPT has the floor · You can interrupt', true);
          const finished = await new Promise(resolve => {
            const timer = setTimeout(() => { if (current === c && c.turn === turn) stop('GPT audio timed out. Press Talk to reconnect.'); }, 60000);
            c.gptDone = ok => { clearTimeout(timer); c.gptDone = null; resolve(ok); };
            c.channel.send(JSON.stringify({ type: 'response.create', response: { instructions: 'You are GPT. Give your own concise spoken contribution. The podcast host is ' + c.host + '.' } }));
          });
          if (!finished) return;
          continue;
        }
        status(labelOf(who) + ' is thinking · You can interrupt', true);
        const res = await fetch('/api/calls/guest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callId: c.id, who, context: c.history.join('\n').slice(-8000) }), signal: guest.signal });
        const data = await res.json();
        if (!res.ok || !data.text) throw new Error(data.error || who + ' returned no reply.');
        if (current !== c || c.turn !== turn || !await say(c, who, data.text, guest.signal)) return;
        remember(c, who, data.text);
        c.channel.send(JSON.stringify({ type: 'conversation.item.create', item: { type: 'message', role: 'assistant',
          content: [{ type: 'text', text: who + ' said: ' + data.text }] } }));
      } catch (error) {
        if (current !== c || guest.signal.aborted) return;
        c.warning = who + ' unavailable: ' + error.message;
      }
    }
    if (current === c && turn === c.turn) status(c.warning || (c.host === 'you' ? 'You host · Name a guest or give them the floor below.' : 'Listening · Your turn'), true);
  }
  function transcript(c, role, text) {
    if (!text || current !== c) return;
    if (role === 'user' && !c.handled) {
      c.handled = true; remember(c, 'You', text);
      void takeTurns(c, podcastOrder(c.host, c.guests, text));
    }
    if (role === 'assistant') remember(c, 'GPT', text);
  }
  function event(c, e) {
    if (current !== c) return;
    switch (e.type) {
      case 'session.updated':
        if (!c.ready) {
          c.ready = true; clearTimeout(c.timeout);
          onFloor(['gpt', ...c.guests]);
          status('On air · ' + [ 'GPT', ...c.guests ].join(', ') + ' · Host: ' + c.host, true);
        }
        break;
      case 'input_audio_buffer.speech_started':
        cancelGuests(c); c.handled = false; c.itemId = e.item_id; c.warning = '';
        status('Listening · You have the floor', true); break;
      case 'conversation.item.input_audio_transcription.completed':
        if (!c.itemId || e.item_id === c.itemId) transcript(c, 'user', e.transcript);
        break;
      case 'conversation.item.input_audio_transcription.failed':
        status('Could not hear that turn. Please repeat it or choose a speaker.', true); break;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done': transcript(c, 'assistant', e.transcript); break;
      case 'output_audio_buffer.started':
        c.playingId = e.response_id;
        status('GPT is speaking · You can interrupt', true); break;
      case 'response.created': c.responseId = c.expectedId = e.response?.id; break;
      case 'response.done':
        c.responseId = null;
        if (e.response?.status === 'failed') stop(e.response.status_details?.error?.message || 'GPT audio failed.');
        else if (!c.playingId || (e.response?.status && e.response.status !== 'completed')) {
          c.expectedId = null; c.gptDone?.(e.response?.status === 'completed');
        }
        break;
      case 'output_audio_buffer.stopped':
        if (e.response_id === c.expectedId) { c.playingId = null; c.gptDone?.(true); }
        break;
      case 'error':
        if (!['response_cancel_not_active', 'output_audio_buffer_clearing_already_cleared'].includes(e.error?.code)) stop(e.error?.message || 'Live audio failed.');
        break;
    }
  }
  async function start() {
    if (current) return;
    if (!participants().gpt?.enabled) return status('Enable GPT in Chat settings for the live audio connection. You can choose anyone as host.', false);
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return status('Live audio needs localhost or HTTPS and a browser with WebRTC.', false);
    const c = { abort: new AbortController(), audio: new Audio(), turn: 0, history: [], guests: [], host: host() };
    current = c;
    try {
      status('Allow microphone access to join the call…', true);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (current !== c) { stream.getTracks().forEach(track => track.stop()); return; }
      c.stream = stream;
      for (const track of stream.getAudioTracks()) track.onended = () => { if (current === c) stop('Microphone disconnected. Reconnect it and press Talk again.'); };
      status('Connecting to GPT live audio…', true);
      c.timeout = setTimeout(() => { if (current === c) stop('Live audio connection timed out. Check your Codex sign-in and network.'); }, 55000);
      c.pc = new RTCPeerConnection();
      c.audio.autoplay = true;
      c.pc.ontrack = e => {
        if (current !== c) return;
        c.audio.srcObject = new MediaStream([e.track]);
        c.audio.play().catch(() => { if (current === c) stop('Allow audio playback for Roundtable, then press Talk again.'); });
      };
      c.pc.onconnectionstatechange = () => {
        if (current !== c) return;
        clearTimeout(c.disconnectTimer);
        if (c.pc.connectionState === 'failed') stop('Audio disconnected. Press Talk to reconnect.');
        if (c.pc.connectionState === 'disconnected') c.disconnectTimer = setTimeout(() => { if (current === c) stop('Audio disconnected. Press Talk to reconnect.'); }, 8000);
      };
      stream.getTracks().forEach(track => c.pc.addTrack(track, stream));
      c.channel = c.pc.createDataChannel('oai-events');
      c.channel.onopen = () => {
        if (current !== c) return;
        c.channel.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', audio: { input: {
          transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'server_vad', create_response: false, interrupt_response: true }
        } } } }));
      };
      c.channel.onclose = () => { if (current === c) stop('Voice connection closed.'); };
      c.channel.onmessage = ({ data }) => { let e; try { e = JSON.parse(data); } catch { return; } event(c, e); };
      const offer = await c.pc.createOffer();
      await c.pc.setLocalDescription(offer);
      const chat = await ensureChat();
      if (current !== c) return;
      c.history = chat.messages.filter(m => m.text && !m.error).slice(-10).map(m => m.who + ': ' + m.text);
      const res = await fetch('/api/calls/start', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: chat.id, host: c.host, sdp: offer.sdp }), signal: c.abort.signal });
      if (!res.ok) throw new Error((await res.json()).error || 'Could not open the call.');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (current === c) {
        const { done, value } = await reader.read();
        if (done || current !== c) break;
        buffer += value;
        const lines = buffer.split('\n'); buffer = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.type === 'error') throw new Error(msg.text);
          if (msg.type === 'call') { c.id = msg.id; c.guests = msg.guests; }
          if (msg.type === 'answer') await c.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        }
      }
      if (current === c) stop('The call ended.');
    } catch (error) {
      if (current === c) stop(error.name === 'NotAllowedError' ? 'Microphone is blocked. Close this window and open Roundtable again from Toolbox, then press Talk and choose Allow. (In a browser, allow it from the icon left of the address.)' : error.message);
    }
  }
  return {
    start, stop,
    mute(muted) { current?.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; }); },
    floor(who) { if (current?.ready && ['gpt', ...current.guests].includes(who)) void takeTurns(current, [who]); },
    get active() { return !!current; }
  };
}
if (typeof module !== 'undefined') module.exports = { createPodcast, podcastOrder };
