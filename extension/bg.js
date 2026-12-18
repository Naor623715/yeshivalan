// Background worker: finds (or quietly opens, in the background) the DM tab with Alan and drives the update
// from here in short steps. Timing lives in this worker on purpose: Chrome throttles timers inside background
// tabs (down to once a minute), so the Instagram tab only runs quick one-shot steps without sleeping.
// Nothing is ever sent in the chat.
const THREAD = 'https://www.instagram.com/direct/t/120381989351398/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'yb') return;
  port.onMessage.addListener(m => {
    if (m.cmd === 'start') run(port, m.seed).catch(e => send(port, { yb: 'error', text: String(e && e.message || e) }));
  });
});
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m && m.cmd === 'token') { chrome.storage.local.set({ ghToken: (m.token || '').trim() }).then(() => reply({ ok: true })); return true; }
  if (m && m.cmd === 'hasToken') {
    new Promise(res => { try { chrome.runtime.sendNativeMessage('club.yeshivalan.publish', { cmd: 'ping' }, r => res(!chrome.runtime.lastError && r && r.ok)); } catch (e) { res(false); } })
      .then(helper => chrome.storage.local.get('ghToken').then(r => reply({ ok: helper || !!r.ghToken, helper })));
    return true;
  }
  if (m && m.cmd === 'publish') { publish(m.enc).then(reply, e => reply({ ok: false, err: String(e && e.message || e) })); return true; }
  if (m && m.cmd === 'links') { links(m.codes).then(reply, e => reply({ map: {}, bad: [], err: String(e && e.message || e) })); return true; }
});

// ---- on-demand links: uses any open Instagram tab, or a quiet background one that closes after 3 idle minutes ----
let helper = null, helperT;
async function igTab() {
  const tabs = await chrome.tabs.query({ url: 'https://www.instagram.com/*' });
  const t = tabs.find(t => t.status === 'complete') || tabs[0];
  if (t) { await waitComplete(t.id); return t; }
  if (helper) { try { const h = await chrome.tabs.get(helper); await waitComplete(h.id); return h; } catch (e) { helper = null; } }
  const h = await chrome.tabs.create({ url: 'https://www.instagram.com/accounts/edit/', active: false, index: 9999 });
  helper = h.id; await waitComplete(h.id);
  return h;
}
async function links(codes) {
  codes = (codes || []).slice(0, 24);
  const tab = await igTab();
  clearTimeout(helperT);
  helperT = setTimeout(() => { if (helper) chrome.tabs.remove(helper).catch(() => {}); helper = null; }, 3 * 60000);
  const map = {}, bad = [];
  for (let i = 0; i < codes.length; i += 6) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: stepFetch, args: [codes.slice(i, i + 6)] });
    for (const [c, x] of Object.entries((r && r.result) || {})) {
      if (x.m) map[c] = x.m; else if (x.s === 200 || x.t === 'x') bad.push(c);
      if (x.s === 401 || x.s === 403) throw new Error('צריך להתחבר לאינסטגרם בכרום');
    }
  }
  return { map, bad };
}
// ---- publish links.enc to the site's GitHub repository (the file is encrypted by the player before it gets here) ----
const REPO = 'Naor623715/yeshivalan';
// First choice: the small helper installed on this computer (Documents\yeshivalan-publisher), which pushes with the
// computer's own git sign-in. Fallback: a GitHub key saved in the player's settings.
function viaHelper(enc) {
  return new Promise(res => {
    try {
      chrome.runtime.sendNativeMessage('club.yeshivalan.publish', { cmd: 'publish', enc }, r => {
        if (chrome.runtime.lastError) return res(null);          // helper not installed on this computer
        res(r || { ok: false, err: 'העוזר במחשב לא החזיר תשובה' });
      });
    } catch (e) { res(null); }
  });
}
async function publish(enc) {
  if (!enc || enc.length < 100) return { ok: false, err: 'קובץ ריק' };
  const h = await viaHelper(enc);
  if (h) return h.ok ? { ok: true } : { ok: false, err: 'העלאה לאתר נכשלה: ' + (h.err || '') };
  const { ghToken } = await chrome.storage.local.get('ghToken');
  if (!ghToken) return { ok: false, err: 'notoken' };
  const H = { Authorization: 'Bearer ' + ghToken, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const list = await fetch(`https://api.github.com/repos/${REPO}/contents/?ref=main`, { headers: H, cache: 'no-store' });
  if (list.status === 401 || list.status === 403 || list.status === 404) return { ok: false, err: 'המפתח של GitHub לא תקין או שפג תוקפו' };
  const cur = ((await list.json()) || []).find(f => f.path === 'links.enc');
  const b64 = btoa(enc);                           // enc is plain ASCII (JSON with base64 inside)
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/links.enc`, {
    method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, H),
    body: JSON.stringify({ message: 'Refresh shared links', content: b64, branch: 'main', sha: cur && cur.sha })
  });
  if (!r.ok) return { ok: false, err: 'GitHub החזיר שגיאה ' + r.status };
  return { ok: true };
}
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

let busySince = 0;
async function run(port, seed) {
  if (busySince && Date.now() - busySince < 10 * 60000) return send(port, { yb: 'error', text: 'עדכון כבר רץ' });
  busySince = Date.now();
  let tab, created = false;
  const say = (p, text) => send(port, { yb: 'progress', p, text });
  try {
    say(1, 'מתחבר לשיחה באינסטגרם…');
    [tab] = await chrome.tabs.query({ url: THREAD + '*' });
    if (!tab) {
      tab = await chrome.tabs.create({ url: THREAD, active: false, index: 9999 });
      created = true;
      await waitComplete(tab.id);
    }
    const exec = async (func, args = []) => {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
      return r && r.result;
    };
    const { known = {} } = await chrome.storage.local.get('known');
    const all = Object.assign({}, seed, known);

    // ---- 1. new reels: scroll back until enough known videos were seen ----
    let st = null;
    for (let t = 0; t < 25; t++) {               // wait for the chat to render
      st = await exec(stepSetup, [all]);
      if (st && (st.ok || st.error)) break;
      await sleep(1000);
    }
    if (!st || st.error) throw new Error(st && st.error || 'השיחה באינסטגרם לא נטענה');
    if (!st.ok) throw new Error('השיחה באינסטגרם לא נטענה');
    await sleep(1200);
    let lastTop = null, lastH = null, stall = 0, s = { hits: 0, fresh: 0 };
    for (let i = 0; i < 400 && s.hits < 25 && stall < 12 && s.fresh < 1000; i++) {
      s = await exec(stepScroll);
      say(Math.min(18, 2 + s.hits * 0.64), `סורק את השיחה… ${s.fresh} חדשים`);
      await sleep(900);
      if (s.top === lastTop && s.h === lastH) stall++; else stall = 0;
      lastTop = s.top; lastH = s.h;
    }
    say(19, 'מנתח את הסרטונים החדשים…');
    const { extras, todo } = await exec(stepFinishScan);

    // ---- 2. fresh direct links, in small parallel batches ----
    const map = {}, learned = {};
    let done = 0, authFail = 0;
    const q = [...todo];
    while (q.length) {
      const batch = q.splice(0, 6);
      const res = await exec(stepFetch, [batch]);
      let slow = false;
      for (const [c, r] of Object.entries(res || {})) {
        if (r.s === 429) { q.push(c); slow = true; continue; }
        done++;
        if (r.s === 401 || r.s === 403) authFail++;
        else if (r.t) learned[c] = r.t;
        if (r.m) map[c] = r.m;
      }
      if (authFail > 20 && authFail > done / 2) throw new Error('אינסטגרם לא מאשרת גישה, צריך להתחבר מחדש באינסטגרם');
      say(20 + 80 * done / Math.max(1, todo.length), slow ? 'אינסטגרם ביקשה להאט, ממתין…' : `מחדש קישורים… ${done}/${todo.length}`);
      await sleep(slow ? 15000 : 400);
    }
    await chrome.storage.local.set({ known: Object.assign(all, learned) });
    send(port, { yb: 'done', map, extras });
  } finally {
    if (created && tab) chrome.tabs.remove(tab.id).catch(() => {});
    busySince = 0;
  }
}

// ================= steps, each runs inside the Instagram DM tab (extension's isolated world) =================
function stepSetup(KNOWN) {
  if (!location.pathname.startsWith('/direct/t/')) return { error: 'צריך להיות מחובר לאינסטגרם בכרום' };
  const scroller = [...document.querySelectorAll('div')]
    .filter(d => /(auto|scroll)/.test(getComputedStyle(d).overflowY) && d.scrollHeight > d.clientHeight + 100 && d.clientWidth > innerWidth * 0.35)
    .sort((p, q) => q.scrollHeight - p.scrollHeight)[0];
  if (!scroller) return { ok: false };
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const Y = window.__yb = { scroller, known: new Map(Object.entries(KNOWN)), fresh: new Map(), hits: new Set(), pending: [] };
  Y.toCode = n => { let id = BigInt(n), s = ''; while (id > 0n) { s = alpha[Number(id % 64n)] + s; id /= 64n; } return s; };
  // rows of uniform colour at top/bottom of the thumbnail = border around the content
  Y.band = async src => {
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
  };
  Y.scan = () => document.querySelectorAll('img').forEach(img => {
    if (!img.src.includes('ig_cache_key=') || img.height <= 100) return;
    let m; try { m = atob(new URLSearchParams(img.src.split('?')[1]).get('ig_cache_key').split('.')[0]).match(/\d+/); } catch (e) { return; }
    if (!m) return;
    const c = Y.toCode(m[0]);
    if (Y.known.has(c)) { Y.hits.add(c); return; }
    if (Y.fresh.has(c)) return;
    const g = img.closest('[role="group"]');
    const it = { c, f: g && g.querySelector('a[aria-label^="Open the profile page of"]') ? 'a' : 'n' };
    Y.fresh.set(c, it);
    Y.pending.push(Y.band(img.src).then(r => Object.assign(it, r)).catch(() => {}));
  });
  scroller.scrollTop = 0;
  return { ok: true };
}

function stepScroll() {
  const Y = window.__yb;
  Y.scan();
  Y.scroller.scrollBy(0, -900);
  return { hits: Y.hits.size, fresh: Y.fresh.size, top: Y.scroller.scrollTop, h: Y.scroller.scrollHeight };
}

async function stepFinishScan() {
  const Y = window.__yb;
  Y.scan();
  await Promise.all(Y.pending);
  Y.scroller.scrollTop = 0;
  const extras = [...Y.fresh.values()].reverse();     // oldest first, like the playlist
  const todo = [...extras.map(e => e.c), ...[...Y.known].filter(([, t]) => t === 'v' || t === '?').map(([c]) => c)];
  return { extras, todo };
}

async function stepFetch(codes) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const toId = c => { let n = 0n; for (const ch of c) n = n * 64n + BigInt(alpha.indexOf(ch)); return n.toString(); };
  const H = { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' };
  const out = {};
  await Promise.all(codes.map(async c => {
    try {
      const r = await fetch(`/api/v1/media/${toId(c)}/info/`, { headers: H, credentials: 'include' });
      if (r.status === 429 || r.status === 401 || r.status === 403) { out[c] = { s: r.status }; return; }
      if (r.status === 404 || r.status === 400) { out[c] = { s: r.status, t: 'x' }; return; }
      const it = (await r.json()).items?.[0];
      const src = it?.media_type === 8 ? ((it.carousel_media || []).find(x => x.video_versions) || it) : it;
      const vv = src?.video_versions?.[0];
      if (vv) out[c] = { s: 200, t: 'v', m: { u: vv.url, w: src.original_width || vv.width, h: src.original_height || vv.height, d: Math.round(src.video_duration || it.video_duration || 0),
                                               e: parseInt(new URL(vv.url).searchParams.get('oe'), 16) || 0 } };
      else out[c] = { s: 200, t: it ? 'p' : undefined };
    } catch (e) { out[c] = { s: 0 }; }
  }));
  return out;
}
