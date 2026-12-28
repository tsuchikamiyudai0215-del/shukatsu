/*
 * 表の係。指とスクロールを受けて、裏の係（worker.js）へ渡すだけ。描くのは全部、裏の係の Rust。
 * 裏で描くと、表が忙しくてもスクロールが止まらない。
 */
const $ = (id) => document.getElementById(id);
const say = (s) => { $('say').textContent = s; };
const began = performance.now();
const roll = $('roll'), canvas = $('c');

if (!canvas.transferControlToOffscreen || !window.Worker) say('この iPhone では動きません。\niOS 17 より新しい版が要ります。');
else {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const size = () => ({ w: innerWidth, h: innerHeight, s: Math.min(devicePixelRatio || 1, 3) });
  const fit = (z) => { canvas.style.width = z.w + 'px'; canvas.style.height = z.h + 'px'; };
  const z = size();
  fit(z);
  const c = getComputedStyle($('safe'));
  /* ふつうの文字の幅。裏の係が、文字の詰め方をこれに合わせる（見本は worker.js の SAMPLE と同じ） */
  const wide = ['サンプル商事トップ', 'AVATo 11:17'].map((t) => { const s = document.body.appendChild(document.createElement('span')); s.textContent = t; s.style.cssText = 'position:fixed;visibility:hidden;white-space:pre;font:700 24px system-ui,-apple-system,BlinkMacSystemFont,"SF Pro Text","Hiragino Sans","Hiragino Kaku Gothic ProN","Segoe UI Variable Text","Yu Gothic UI","Meiryo",sans-serif'; const w = s.getBoundingClientRect().width; s.remove(); return w; });
  const off = canvas.transferControlToOffscreen();
  w.postMessage({ k: 'open', canvas: off, ...z, wide, safe: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map(parseFloat) }, [off]);
  w.onerror = (e) => say('動きませんでした。\n' + (e.message || '読み込めません。'));

  /* 向きを変えたとき・バーが縮んだとき */
  let late = 0;
  addEventListener('resize', () => { clearTimeout(late); late = setTimeout(() => { const n = size(); fit(n); w.postMessage({ k: 'size', ...n }); }, 60); });
  document.addEventListener('visibilitychange', () => w.postMessage({ k: 'seen', on: !document.hidden }));

  /* 裏から頼まれて動かした分を、指で動かした分と取り違えないように覚えておく */
  let told = -1;
  roll.addEventListener('scroll', () => { const y = roll.scrollTop; if (Math.abs(y - told) < 0.6) { told = -1; return; } told = -1; w.postMessage({ k: 'scroll', y }); }, { passive: true });

  const send = (k) => (e) => { if (e.isPrimary) w.postMessage({ k, x: e.clientX, y: e.clientY, t: e.timeStamp, hold: e.target.dataset ? e.target.dataset.hold || '' : '' }); };
  addEventListener('pointerdown', send('down'));
  addEventListener('pointermove', send('move'));
  addEventListener('pointerup', send('up'));
  /* iPhone がスクロールを始めると、押したことは取り消される */
  addEventListener('pointercancel', send('cancel'));
  addEventListener('contextmenu', (e) => e.preventDefault());

  /* 横に引く部品の上だけは、iPhone にスクロールさせない。見えない箱を重ねて、そこだけ指の決まりを変える */
  const lay = (host, l) => {
    while (host.children.length > l.length) host.lastChild.remove();
    l.forEach((r, i) => {
      const n = host.children[i] || host.appendChild(document.createElement('i'));
      n.style.cssText = `left:${r[0]}px;top:${r[1]}px;width:${r[2]}px;height:${r[3]}px`;
      n.dataset.hold = r[4];
    });
  };
  const hz = new URLSearchParams(location.search).has('hz');
  w.onmessage = ({ data: m }) => {
    if (m.k === 'page') {
      $('tall').style.height = m.tall + 'px';
      roll.style.overflowY = m.lock ? 'hidden' : 'scroll';
      lay($('over'), m.over);
      lay($('tall'), m.inside);
      if (m.y !== undefined && Math.abs(roll.scrollTop - m.y) > 0.6) { told = m.y; roll.scrollTop = m.y; }
    } else if (m.k === 'ready') { say(''); window.__ready = performance.now() - began; window.__info = m; if (hz) $('hz').textContent = `開くまで ${Math.round(window.__ready)}ms`; }
    else if (m.k === 'stat') { window.__stat = m; if (hz) $('hz').textContent = `${m.fps}コマ/秒  1コマ ${m.work}ms（遅い時 ${m.slow}ms）\n開くまで ${Math.round(window.__ready)}ms  ${m.gpu}`; }
    else if (m.k === 'fail') { (window.__fail ||= []).push(m.s); say('動きませんでした。\n' + m.s); }
    else if (m.k === 'log') (window.__log ||= []).push(m.s);
    else if (m.k === 'answer') { const f = asks.get(m.id); asks.delete(m.id); if (f) f(m.v); }
  };
  /* 試しの台本から、裏の画面の中身を聞く口。手元（localhost）だけで開く */
  const asks = new Map();
  let id = 1;
  if (location.hostname === 'localhost') window.__ask = (src) => new Promise((ok) => { asks.set(id, ok); w.postMessage({ k: 'ask', id: id++, src }); });
}
