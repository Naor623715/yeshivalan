// Runs inside the player page. Connects the page's "🔄 עדכן" button to the extension's background worker.
document.documentElement.dataset.ybExt = '1';
window.addEventListener('message', e => {
  if (e.source !== window || !e.data || e.data.yb !== 'start') return;
  const port = chrome.runtime.connect({ name: 'yb' });
  const toPage = m => window.postMessage(Object.assign({ from: 'yb-ext' }, m), location.origin);
  port.onMessage.addListener(toPage);
  port.onDisconnect.addListener(() => toPage({ yb: 'closed' }));
  port.postMessage({ cmd: 'start', seed: e.data.seed || {} });
});
