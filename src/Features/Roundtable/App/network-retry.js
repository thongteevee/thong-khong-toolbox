// When the internet drops or the PC sleeps, an AI call fails for a reason that has nothing to do with the AI.
// withNetworkRetry waits until the internet is back and tries the call again, a few times at most.
// Everything it needs is passed in, so tests can run it without a network.
const dns = require('node:dns');

const NETWORK_ERROR = /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|socket hang up|fetch failed|network error|network is unreachable|connection (?:error|reset|refused|closed|lost)|stream disconnected|getaddrinfo|could not resolve host|unable to connect|no internet|you are offline)\b/i;
const isNetworkError = (e) => NETWORK_ERROR.test(String(e?.message || e || ''));

// Asks DNS (not a cache) for a few AI hosts: the answer only says whether the internet is reachable. No data is sent.
const HOSTS = ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com'];
async function isOnline() {
  const resolver = new dns.promises.Resolver({ timeout: 4000, tries: 1 });
  for (const host of HOSTS) { try { await resolver.resolve4(host); return true; } catch { } }
  return false;
}

const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});

// Sleep or hibernate shows up as a jump in the wall clock between two ticks.
function createWakeWatch({ tickMs = 10000, now = Date.now } = {}) {
  let last = now(), wokeAt = 0;
  const timer = setInterval(() => { const t = now(); if (t - last > tickMs * 3) wokeAt = t; last = t; }, tickMs);
  timer.unref?.();
  return { sleptSince: (t) => wokeAt > t, stop: () => clearInterval(timer), _tick: () => { const t = now(); if (t - last > tickMs * 3) wokeAt = t; last = t; } };
}

// attempt(): one try. A try that fails because of the network (or because the PC slept during it) waits for the
// internet, then goes again. A stop (signal) or any other error ends it at once.
async function withNetworkRetry(attempt, { signal, online = isOnline, wait = sleep, sleptSince = () => false, onWaiting,
  tries = 3, maxWaitMs = 10 * 60 * 1000, pollMs = 5000, now = Date.now } = {}) {
  for (let n = 0; ; n++) {
    const started = now();
    try { return await attempt(n); }
    catch (e) {
      if (signal?.aborted || n >= tries || !(isNetworkError(e) || sleptSince(started))) throw e;
      onWaiting?.(n + 1);
      const giveUp = now() + maxWaitMs;
      while (!(await online())) {
        if (signal?.aborted || now() >= giveUp) throw e;
        await wait(pollMs, signal);
      }
      if (signal?.aborted) throw e;
      await wait(2000 * (n + 1), signal); // a moment for the connection to settle
      if (signal?.aborted) throw e;
    }
  }
}

module.exports = { withNetworkRetry, isNetworkError, isOnline, createWakeWatch, sleep };
