(function (root) {
  'use strict';
  function createConversation(options) {
    let active = false, paused = false, recognition = null, speech = null, timer = null, epoch = 0;
    const queue = [];
    let micStopped = null;
    const state = (text) => options.onState(text, active);
    function stopMic() {
      if (!recognition) return micStopped;
      const current = recognition;
      recognition = null;
      micStopped = new Promise((resolve) => {
        current.onresult = null;
        current.onerror = null;
        current.onend = resolve;
        current.abort();
      });
      const stopping = micStopped;
      stopping.then(() => { if (micStopped === stopping) micStopped = null; });
      return micStopped;
    }
    function stop(message = 'Conversation off') {
      active = false; epoch++; paused = false;
      clearTimeout(timer); queue.length = 0; speech?.onPlaying?.(false); speech = null;
      stopMic(); options.synthesis?.cancel(); state(message);
    }
    function scheduleListen() {
      clearTimeout(timer);
      if (active && !paused && !speech && !queue.length && !recognition && options.canListen())
        timer = setTimeout(listen, 350);
    }
    function listen() {
      if (!active || paused || speech || queue.length || recognition || !options.canListen()) return;
      const currentEpoch = epoch;
      let rec;
      try { rec = new options.Recognition(); } catch { stop('Speech recognition is unavailable in this browser.'); return; }
      recognition = rec;
      rec.lang = options.language(); rec.continuous = false; rec.interimResults = true;
      let finalText = '';
      rec.onresult = (event) => {
        if (!active || recognition !== rec || currentEpoch !== epoch) return;
        finalText = Array.from(event.results).filter((result) => result.isFinal).map((result) => result[0].transcript).join(' ').trim();
        const interim = Array.from(event.results).map((result) => result[0].transcript).join(' ');
        state(interim ? 'You: ' + interim : 'Listening…');
      };
      rec.onerror = (event) => {
        if (recognition !== rec || !active) return;
        if (event.error !== 'no-speech' && event.error !== 'aborted') stop('Microphone unavailable (' + event.error + '). Allow microphone access or use voice typing.');
      };
      rec.onend = () => {
        if (recognition !== rec || !active || currentEpoch !== epoch) return;
        recognition = null;
        if (finalText && !paused && options.canListen()) {
          paused = true; state('Sending your reply…');
          Promise.resolve(options.onTranscript(finalText)).catch(() => stop('Could not send your spoken reply.'));
        } else scheduleListen();
      };
      state('Starting microphone… Allow access if prompted.');
      rec.onstart = () => { if (recognition === rec && active) state('Listening… Speak, then pause to send.'); };
      try { rec.start(); } catch { recognition = null; stop('Microphone could not start. Check browser permissions.'); }
    }
    async function drain() {
      if (!active || speech || !queue.length) { scheduleListen(); return; }
      const currentEpoch = epoch;
      const item = queue.shift();
      speech = item;
      await stopMic();
      if (!active || currentEpoch !== epoch || speech !== item) return;
      const utterance = new options.Utterance(item.text);
      utterance.voice = options.voice(item.who) || null;
      utterance.pitch = options.pitch(item.who);
      const finish = () => {
        if (speech !== item || currentEpoch !== epoch) return;
        item.onPlaying?.(false); speech = null; drain();
      };
      utterance.onend = finish;
      utterance.onerror = () => { if (speech === item && currentEpoch === epoch) stop('Voice playback failed. Choose another voice and restart Conversation.'); };
      state(options.name(item.who) + ' is speaking…');
      item.onPlaying?.(true);
      try { options.synthesis.speak(utterance); } catch { stop('Voice playback is unavailable.'); }
    }
    return {
      get active() { return active; },
      start() {
        if (!options.Recognition || !options.synthesis || !options.Utterance) { state('Conversation needs browser speech recognition and voice playback. You can still type.'); return false; }
        stopMic(); options.synthesis.cancel();
        active = true; paused = !options.canListen(); epoch++;
        state(paused ? 'Waiting for the AI replies…' : 'Starting microphone…');
        if (micStopped) micStopped.then(scheduleListen);
        else listen();
        return true;
      },
      stop,
      pause() { if (active) { paused = true; state('Waiting for the AI replies…'); stopMic(); } },
      resume() { if (active) { paused = false; scheduleListen(); } },
      stopPlayback() {
        queue.length = 0; speech?.onPlaying?.(false); speech = null;
        options.synthesis?.cancel(); scheduleListen();
      },
      speak(who, text, onPlaying) { if (active && text.trim()) { queue.push({ who, text, onPlaying }); drain(); } },
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { createConversation };
  else root.RoundtableVoice = { createConversation };
})(typeof window !== 'undefined' ? window : globalThis);
