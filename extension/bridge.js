// Runs inside the player page. Connects the page's "🔄 עדכן" button to the extension's background worker.
document.documentElement.dataset.ybExt = '1';
window.addEventListener('message', e => {
  if (e.source !== window || !e.data) return;
  if (e.data.yb === 'links') {                       // fresh direct links for a few videos, on demand
    chrome.runtime.sendMessage({ cmd: 'links', codes: e.data.codes || [] }, r =>
      window.postMessage({ from: 'yb-ext', yb: 'links', req: e.data.req, map: (r && r.map) || {}, bad: (r && r.bad) || [], err: chrome.runtime.lastError ? 'x' : (r && r.err) }, location.origin));
    return;
  }
  // publishing the (already encrypted) links file to the site, and the GitHub key that allows it
  if (e.data.yb === 'publish' || e.data.yb === 'token' || e.data.yb === 'hasToken') {
    const cmd = e.data.yb;
    chrome.runtime.sendMessage({ cmd, enc: e.data.enc, token: e.data.token }, r =>
      window.postMessage(Object.assign({ from: 'yb-ext', yb: cmd + '-r' }, r || { ok: false, err: 'התוסף לא הגיב, צריך לרענן אותו' }), location.origin));
    return;
  }
  if (e.data.yb !== 'start') return;
  const port = chrome.runtime.connect({ name: 'yb' });
  const toPage = m => window.postMessage(Object.assign({ from: 'yb-ext' }, m), location.origin);
  port.onMessage.addListener(toPage);
  port.onDisconnect.addListener(() => toPage({ yb: 'closed' }));
  port.postMessage({ cmd: 'start', seed: e.data.seed || {} });
});
