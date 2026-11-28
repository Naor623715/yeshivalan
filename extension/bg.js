// Background worker: finds (or quietly opens, in the background) the DM tab with Alan, runs the scanner there,
// streams progress back to the player and hands it the result. Nothing is ever sent in the chat.
const THREAD = 'https://www.instagram.com/direct/t/120381989351398/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'yb') return;
  port.onMessage.addListener(m => {
    if (m.cmd === 'start') run(port, m.seed).catch(e => send(port, { yb: 'error', text: String(e && e.message || e) }));
  });
});
const send = (port, m) => { try { port.postMessage(m); } catch (e) {} };

function waitComplete(tabId) {
  return new Promise(res => {
    const done = () => { chrome.tabs.onUpdated.removeListener(l); res(); };
    const l = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    chrome.tabs.onUpdated.addListener(l);
    chrome.tabs.get(tabId).then(t => { if (t.status === 'complete') done(); }).catch(done);
    setTimeout(done, 30000);
  });
}

let busy = false;
async function run(port, seed) {
  if (busy) return send(port, { yb: 'error', text: 'עדכון כבר רץ' });
  busy = true;
  let tab, created = false;
  const onMsg = (msg, sender) => { if (tab && sender.tab && sender.tab.id === tab.id && msg.yb === 'progress') send(port, msg); };
  try {
    send(port, { yb: 'progress', p: 1, text: 'מתחבר לשיחה באינסטגרם…' });
    [tab] = await chrome.tabs.query({ url: THREAD + '*' });
    if (!tab) {
      tab = await chrome.tabs.create({ url: THREAD, active: false, index: 9999 });
      created = true;
      await waitComplete(tab.id);
      await sleep(6000);                      // let the chat render
    }
    const { known = {} } = await chrome.storage.local.get('known');
    chrome.runtime.onMessage.addListener(onMsg);
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scanner, args: [Object.assign({}, seed, known)] });
    const r = res && res.result;
    if (!r) throw new Error('לא התקבלה תשובה מאינסטגרם');
    if (r.error) throw new Error(r.error);
    await chrome.storage.local.set({ known: r.known });
    send(port, { yb: 'done', map: r.map, extras: r.extras });
  } finally {
    chrome.runtime.onMessage.removeListener(onMsg);
    if (created && tab) chrome.tabs.remove(tab.id).catch(() => {});
    busy = false;
  }
}

// ---------- runs inside the Instagram DM tab ----------
async function scanner(KNOWN) {
  const say = (p, text) => { try { chrome.runtime.sendMessage({ yb: 'progress', p, text }); } catch (e) {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  if (!location.pathname.startsWith('/direct/t/')) return { error: 'צריך להיות מחובר לאינסטגרם בכרום' };
  const known = new Map(Object.entries(KNOWN));
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const toCode = n => { let id = BigInt(n), s = ''; while (id > 0n) { s = alpha[Number(id % 64n)] + s; id /= 64n; } return s; };
  const toId = c => { let n = 0n; for (const ch of c) n = n * 64n + BigInt(alpha.indexOf(ch)); return n.toString(); };

  // rows of uniform colour at top/bottom of the thumbnail = border around the content
  async function band(src) {
    const b = await createImageBitmap(await (await fetch(src)).blob());
    const W = b.width, H = b.height, c = new OffscreenCanvas(W, H), x = c.getContext('2d');
    x.drawImage(b, 0, 0);
    const d = x.getImageData(0, 0, W, H).data, N = 120, rows = [];
    for (let k = 0; k < N; k++) {
      const y = Math.min(H - 1, Math.floor((k + .5) * H / N)); let s = 0, s2 = 0, n = 0;
      for (let i = 0; i < W; i += 2) { const p = (y * W + i) * 4, v = d[p] + d[p + 1] + d[p + 2]; s += v; s2 += v * v; n++; }
      const m = s / n; rows.push([m, Math.sqrt(Math.max(0, s2 / n - m * m))]);
    }
    const flat = i => rows[i][1] < 18;
    let a = 0; while (a < N && flat(a) && Math.abs(rows[a][0] - rows[0][0]) < 30) a++;
    let e = N - 1; while (e > a && flat(e) && Math.abs(rows[e][0] - rows[N - 1][0]) < 30) e--;
    return { ar: +(W / H).toFixed(4), b: [+(a / N).toFixed(2), +((e + 1) / N).toFixed(2)] };
  }

  // wait for the chat list to exist
  let scroller;
  for (let t = 0; t < 20 && !scroller; t++) {
    scroller = [...document.querySelectorAll('div')]
      .filter(d => /(auto|scroll)/.test(getComputedStyle(d).overflowY) && d.scrollHeight > d.clientHeight + 100 && d.clientWidth > innerWidth * 0.35)
      .sort((p, q) => q.scrollHeight - p.scrollHeight)[0];
    if (!scroller) await sleep(1000);
  }

  // ---- 1. new reels (scroll back until we meet videos we already know) ----
  const fresh = new Map(), hits = new Set(), pending = [];
  const scan = () => document.querySelectorAll('img').forEach(img => {
    if (!img.src.includes('ig_cache_key=') || img.height <= 100) return;
    let m; try { m = atob(new URLSearchParams(img.src.split('?')[1]).get('ig_cache_key').split('.')[0]).match(/\d+/); } catch (e) { return; }
    if (!m) return;
    const c = toCode(m[0]);
    if (known.has(c)) { hits.add(c); return; }
    if (fresh.has(c)) return;
    const g = img.closest('[role="group"]');
    const it = { c, f: g && g.querySelector('a[aria-label^="Open the profile page of"]') ? 'a' : 'n' };
    fresh.set(c, it);
    pending.push(band(img.src).then(r => Object.assign(it, r)).catch(() => {}));
  });
  if (scroller) {
    scroller.scrollTop = 0; await sleep(1200);
    let last = null, stall = 0;
    while (hits.size < 25 && stall < 15 && fresh.size < 1000) {
      scan();
      say(Math.min(18, 2 + hits.size * 0.6), `סורק את השיחה… ${fresh.size} חדשים`);
      scroller.scrollBy(0, -900); await sleep(900);
      if (scroller.scrollTop === last) stall++; else stall = 0;
      last = scroller.scrollTop;
    }
    scan(); await Promise.all(pending);
    scroller.scrollTop = 0;
  }
  const extras = [...fresh.values()].reverse();     // oldest first, like the playlist

  // ---- 2. fresh direct video links ----
  const H = { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' };
  const todo = [...extras.map(e => e.c), ...[...known].filter(([, t]) => t === 'v' || t === '?').map(([c]) => c)];
  const map = {}; let done = 0, authFail = 0;
  const q = [...todo];
  const worker = async () => {
    while (q.length) {
      const c = q.shift();
      try {
        const r = await fetch(`/api/v1/media/${toId(c)}/info/`, { headers: H, credentials: 'include' });
        if (r.status === 429) { q.push(c); say(20 + 80 * done / todo.length, 'אינסטגרם ביקשה להאט, ממתין…'); await sleep(15000); continue; }
        if (r.status === 401 || r.status === 403) authFail++;
        else if (r.status === 404 || r.status === 400) known.set(c, 'x');
        else {
          const it = (await r.json()).items?.[0];
          const src = it?.media_type === 8 ? ((it.carousel_media || []).find(x => x.video_versions) || it) : it;
          const vv = src?.video_versions?.[0];
          if (vv) {
            map[c] = { u: vv.url, w: src.original_width || vv.width, h: src.original_height || vv.height,
                       e: parseInt(new URL(vv.url).searchParams.get('oe'), 16) || 0 };
            known.set(c, 'v');
          } else if (it) known.set(c, 'p');
        }
      } catch (e) {}
      done++;
      say(20 + 80 * done / todo.length, `מחדש קישורים… ${done}/${todo.length}`);
      await sleep(250);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (authFail > todo.length / 2) return { error: 'אינסטגרם לא מאשרת גישה, צריך להתחבר מחדש באינסטגרם' };
  return { map, extras, known: Object.fromEntries(known) };
}
