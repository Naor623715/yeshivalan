// ישיבאלן updater: runs as a bookmarklet inside the Instagram DM conversation.
// 1. scrolls back through the chat collecting reels that the player does not know yet
//    (with who sent them and where their frame/borders are),
// 2. fetches fresh direct video links for every known video (they expire after ~1 day),
// 3. on a click, opens the player and hands everything over with postMessage.
// install.html replaces __SEED__ / __TARGET__ and turns this file into a javascript: link.
(async () => {
  const SEED = __SEED__;          // {code: 'v' | 'p' | 'x'} from videos.json at install time
  const TARGET = __TARGET__;
  if (window.__ybRunning) return;
  if (location.host !== 'www.instagram.com' || !location.pathname.startsWith('/direct/t/')) {
    alert('ישיבאלן: קודם פותחים את השיחה עם אלן באינסטגרם, ואז לוחצים שוב על הכפתור.');
    return;
  }
  window.__ybRunning = true;

  // ---------- small floating panel ----------
  const ui = document.createElement('div');
  Object.assign(ui.style, { position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: 2147483647,
    background: 'rgba(28,28,35,.95)', color: '#fff', padding: '16px 22px', borderRadius: '18px', direction: 'rtl',
    font: '600 17px Segoe UI, Arial, sans-serif', boxShadow: '0 20px 40px rgba(0,0,0,.6)', border: '1px solid rgba(255,255,255,.15)',
    display: 'flex', gap: '14px', alignItems: 'center' });
  ui.innerHTML = '<span>🎬 ישיבאלן</span><span id="yb-t">מתחיל…</span>';
  document.body.appendChild(ui);
  const say = t => { ui.querySelector('#yb-t').textContent = t; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---------- what we already know (seed from install time + what earlier runs learned) ----------
  let store = {};
  try { store = JSON.parse(localStorage.getItem('yb_store') || '{}'); } catch (e) {}
  const known = new Map(Object.entries(store.known || {}));      // code -> 'v' video | 'p' photo | 'x' gone | '?' unknown
  Object.entries(SEED).forEach(([c, t]) => { if (!known.has(c)) known.set(c, t); });

  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const toCode = n => { let id = BigInt(n), s = ''; while (id > 0n) { s = alpha[Number(id % 64n)] + s; id /= 64n; } return s; };
  const toId = c => { let n = 0n; for (const ch of c) n = n * 64n + BigInt(alpha.indexOf(ch)); return n.toString(); };

  // Rows of uniform colour at the top/bottom of the thumbnail = border around the real content.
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

  // ---------- 1. collect new reels from the chat ----------
  const scroller = [...document.querySelectorAll('div')]
    .filter(d => /(auto|scroll)/.test(getComputedStyle(d).overflowY) && d.scrollHeight > d.clientHeight + 100 && d.clientWidth > innerWidth * 0.35)
    .sort((p, q) => q.scrollHeight - p.scrollHeight)[0];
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
    let last = null, stall = 0;
    while (hits.size < 25 && stall < 30 && fresh.size < 1000) {
      scan(); say(`סורק את השיחה… ${fresh.size} חדשים`);
      scroller.scrollBy(0, -900); await sleep(900);
      if (scroller.scrollTop === last) stall++; else stall = 0;
      last = scroller.scrollTop;
    }
    scan(); await Promise.all(pending);
    scroller.scrollTop = 0;
  }
  const extras = [...fresh.values()].reverse();     // oldest first, like the playlist

  // ---------- 2. fresh direct links ----------
  const H = { 'X-IG-App-ID': '936619743392459', 'X-Requested-With': 'XMLHttpRequest' };
  const todo = [...extras.map(e => e.c), ...[...known].filter(([, t]) => t === 'v' || t === '?').map(([c]) => c)];
  const map = {}; let done = 0;
  const q = [...todo];
  const worker = async () => {
    while (q.length) {
      const c = q.shift();
      try {
        const r = await fetch(`/api/v1/media/${toId(c)}/info/`, { headers: H });
        if (r.status === 429) { q.push(c); say('אינסטגרם ביקשה להאט, ממתין…'); await sleep(15000); continue; }
        if (r.status === 404 || r.status === 400) { known.set(c, 'x'); }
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
      done++; say(`מחדש קישורים… ${done}/${todo.length}`);
      await sleep(300);
    }
  };
  await Promise.all([worker(), worker()]);
  try { localStorage.setItem('yb_store', JSON.stringify({ known: Object.fromEntries(known) })); } catch (e) {}

  // ---------- 3. hand over to the player (needs a click so the browser allows the new tab) ----------
  say(`${extras.length} סרטונים חדשים, ${Object.keys(map).length} קישורים מוכנים`);
  const go = document.createElement('button');
  go.textContent = '▶ פתח בנגן';
  Object.assign(go.style, { background: '#e1306c', color: '#fff', border: 0, borderRadius: '12px', padding: '10px 18px', font: 'inherit', cursor: 'pointer' });
  const close = document.createElement('button');
  close.textContent = '✕';
  Object.assign(close.style, { background: 'transparent', color: '#fff', border: 0, font: 'inherit', cursor: 'pointer' });
  close.onclick = () => { ui.remove(); window.__ybRunning = false; };
  ui.append(go, close);
  const origin = new URL(TARGET).origin;
  go.onclick = () => {
    const w = window.open(TARGET + '#import', '_blank');
    const h = e => {
      if (e.origin !== origin) return;
      if (e.data?.type === 'yb-ready') w.postMessage({ type: 'yb-media', map, extras }, origin);
      if (e.data?.type === 'yb-media-ok') { say('✓ הנגן עודכן'); removeEventListener('message', h); setTimeout(() => { ui.remove(); window.__ybRunning = false; }, 4000); }
    };
    addEventListener('message', h);
  };
})();
