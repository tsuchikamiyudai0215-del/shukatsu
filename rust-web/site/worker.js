/*
 * 裏の係。画面のコード（v2/js の写し）を、作り物の document（win/js/dom.js の写し）の上で動かし、並べる・描くは Rust に頼む。
 * 裏の係には本物の document が無いので、同じ名前で作り物を置ける。本物の保存場所や通信には、つながらない。
 */
import init, { Board } from './app/board.js';

/* dom.js は window の道具を自分の物に置き換える。先に本物を取っておく */
const real = {
  raf: self.requestAnimationFrame ? self.requestAnimationFrame.bind(self) : (f) => real.after(() => f(real.clock.now()), 16),
  after: self.setTimeout.bind(self), stop: self.clearTimeout.bind(self), clock: self.performance, random: self.crypto,
  listen: self.addEventListener.bind(self), post: self.postMessage.bind(self), console: self.console,
  enc: new TextEncoder(), dec: new TextDecoder(), origin: self.location.origin
};
const fail = (s) => { real.console.error(s); real.post({ k: 'fail', s: String(s).slice(0, 400) }); };
globalThis.__panic = fail;

// ---------- 文字 ----------
/* v2/css/app.css の --body と同じ並び。iPhone では SF とヒラギノになる */
const FAMILY = 'system-ui,-apple-system,BlinkMacSystemFont,"SF Pro Text","Hiragino Sans","Hiragino Kaku Gothic ProN","Segoe UI Variable Text","Yu Gothic UI","Meiryo",sans-serif';
const ruler = new OffscreenCanvas(4, 4).getContext('2d');
const paper = new OffscreenCanvas(1024, 128), pen = paper.getContext('2d', { willReadFrequently: true });
const pick = (c, w, s, t) => { const f = `${w} ${s}px ${FAMILY}`, k = kern[/^[\x20-\x7e]*$/.test(t) ? 1 : 0]; if (c._f !== f) { c._f = f; c.font = f; } if (c.fontKerning !== k) c.fontKerning = k; };
/* 字を詰めるか（日本語まじり, 英数字だけ）。キャンバスとふつうの文字で決まりが逆のブラウザがあるので、表の係が測ったふつうの文字の幅に近いほうを選ぶ */
let kern = ['auto', 'auto'];
const SAMPLE = ['サンプル商事トップ', 'AVATo 11:17'];
const learn = (want) => { kern = SAMPLE.map((t, i) => { let best = 'auto', gap = 1e9; for (const k of ['auto', 'normal', 'none']) { ruler.font = `700 24px ${FAMILY}`; ruler.fontKerning = k; const d = Math.abs(ruler.measureText(t).width - want[i]); if (d < gap - 0.05) { gap = d; best = k; } } return best; }); ruler._f = ''; };
const [UP, DOWN] = (() => { pick(ruler, 400, 100, 'x'); const m = ruler.measureText('x'); return [m.fontBoundingBoxAscent / 100, m.fontBoundingBoxDescent / 100]; })();
globalThis.__tall = () => new Float32Array([UP, DOWN]);
globalThis.__measure = (t, size, w, track) => wide(t, w, size) + (track ? track * size * [...t].length : 0);
const wide = (t, w, size) => { if (!t) return 0; pick(ruler, w, size, t); return ruler.measureText(t).width; };
/* 文字を濃さだけの絵にする。大きさは CSS の px のまま頼み、紙の方を k 倍に広げる */
globalThis.__raster = (text, xs, size, w, track, line, pad, k, W, H) => {
  if (paper.width < W || paper.height < H) { paper.width = Math.max(paper.width, W); paper.height = Math.max(paper.height, H); pen._f = ''; }
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, W, H);
  pen.setTransform(k, 0, 0, k, 0, 0);
  pick(pen, w, size, text);
  pen.fillStyle = '#fff';
  /* ブラウザは、上と下の高さを丸めてから行の真ん中に置く */
  const up = Math.round(UP * size), down = Math.round(DOWN * size);
  text.split('\n').forEach((t, i) => {
    const y = Math.round((pad[1] + i * line + (line - up - down) / 2 + up) * k) / k, x = pad[0] + xs[i];
    if (!track) return pen.fillText(t, x, y);
    /* 字の間を空けるときは1字ずつ置く。となりの字との詰め（カーニング）が消えないように、「ここまでの幅」から自分の幅を引いて場所を決める */
    let head = '', n = 0;
    for (const c of t) { head += c; pen.fillText(c, x + wide(head, w, size) - wide(c, w, size) + n * track * size, y); n++; }
  });
  const d = pen.getImageData(0, 0, W, H).data, out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return out;
};

// ---------- 画面のコードに渡す窓口 ----------
let board, P, view = { w: 0, h: 0, s: 1 };
const t0 = real.clock.now();
const now = () => real.clock.now() - t0;
const kept = new Map();
const later = (f) => real.after(() => { f(); wake(); }, 0);
const NATIVE = {
  site: real.origin + '/shukatsu/v2/',
  commit: (s) => { board.commit(s); wake(); }, watch() {}, box: (id) => board.rect(id), scroll: (...a) => { board.scroll(...a); wake(); }, reveal: (id, s) => board.reveal(id, s),
  hit: (x, y) => board.hit(x, y), size: () => [view.w, view.h, view.s], select: (id, a, b) => board.select(id, a, b),
  now, random: (n) => real.random.getRandomValues(new Uint8Array(n)), encode: (s) => real.enc.encode(s), decode: (b) => real.dec.decode(b),
  base64: () => '', thumb() {}, paste() {}, digest() {}, hkdf() {}, seal() {}, unseal() {},
  /* 試しなので、外とはつながない。つながらなかったと答える */
  pbkdf2: (id) => later(() => P.reply(id)), fetch: (id) => later(() => P.answer(id, 0, '')), stop() {}, picture: (u) => later(() => P.picture(u, 0, 0)),
  pick: (id) => later(() => P.picked(id)), save() {}, open() {}, copy() {}, notify() {}, reload() {},
  /* 覚えるのは、開いているあいだだけ。本物のアプリの保存場所には触れない */
  get: (k) => kept.get(k), set: (k, v) => { kept.set(k, v); return true; }, del: (k) => { kept.delete(k); }, keys: () => [...kept.keys()],
  log: (kind, s) => { real.post({ k: 'log', s: `${kind}: ${s}` }); if (kind === 'error') real.console.error(s); }
};

// ---------- 1コマ ----------
let asked = false, last = 0, idle = true, timer = 0, near = 0, rollY = 0, speed = null;
const gaps = [], works = [];
function wake() { if (!asked && P) { asked = true; real.raf(loop); } }
function loop(t) {
  asked = false;
  const a = real.clock.now(), gap = a - last;
  last = a;
  if (!idle && gap < 200) { gaps.push(gap); if (gaps.length > 240) gaps.shift(); }
  try {
    P.tick();
    const more = P.frame(now());
    const next = more ? 0 : P.next();
    P.flush();
    /* 指を離したあとの、板の中の勢い（後ろの一覧は iPhone が自分で動かす） */
    if (speed) { const dt = Math.min(gap, 40), d = speed.v * dt; board.wheel(speed.id, 0, -d); speed.v *= Math.exp(-dt / 325); if (Math.abs(speed.v) < 0.02) speed = null; }
    let busy = board.step(idle ? 0.008 : Math.min(gap / 1000, 0.05), gap / 1000) || more || !!speed;
    for (const id of board.rolled()) { P.scroll(id); busy = true; }
    const done = board.ended();
    if (done) { for (const [id, kind, name] of JSON.parse(done)) P.ended(id, kind, name); busy = true; }
    if (busy) P.flush();
    board.draw();
    idle = !busy;
    works.push(real.clock.now() - a); if (works.length > 240) works.shift();
    tell(busy);
    real.stop(timer);
    if (busy) wake(); else if (next >= 0) timer = real.after(wake, Math.max(4, next));
  } catch (e) { fail(e && e.stack ? e.stack : e); }
}

/* 表の係に、スクロールの高さと、横に引く部品の場所を教える */
let sent = '';
const SLIDE = '.tabbar,#seg', INNER = '.chiprow';
function tell(busy) {
  const n = real.clock.now();
  if (busy && n - near < 90) return;
  near = n;
  const [tall, y, lock] = board.whole();
  const box = (q, hold, dy) => [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => [r.left, r.top + dy, r.width, r.height, hold].map((v) => typeof v === 'number' ? Math.round(v) : v));
  const m = { k: 'page', tall: Math.round(tall), lock: !!lock, over: lock ? [[0, 0, view.w, view.h, 'sheet']] : box('.tabbar', 'slide', 0), inside: lock ? [] : box('#seg,.chiprow', 'slide', y) };
  /* 画面のコードが送ったとき（区分を替えて先頭へ戻るなど）だけ、位置も渡す */
  if (Math.abs(y - rollY) > 0.6) { m.y = y; rollY = y; }
  const s = JSON.stringify(m);
  if (s !== sent || m.y !== undefined) { sent = s; real.post(m); }
}
real.after(function stat() {
  if (gaps.length > 20) {
    const g = [...gaps].sort((a, b) => a - b), w = [...works].sort((a, b) => a - b);
    real.post({ k: 'stat', fps: Math.round(1000 * gaps.length / gaps.reduce((a, b) => a + b, 0)), late: g[Math.floor(g.length * 0.95)], work: w[w.length >> 1].toFixed(1), slow: w[Math.floor(w.length * 0.95)].toFixed(1), gpu: board.adapter() });
  }
  real.after(stat, 500);
}, 500);

// ---------- 指 ----------
const M = { x: 0, y: 0, dx: 0, dy: 0, b: 0, bs: 0, ctrl: false, shift: false, alt: false, n: 1 };
let hold = null;
const put = (m) => { M.dx = m.x - M.x; M.dy = m.y - M.y; M.x = m.x; M.y = m.y; };
const drop = () => { board.up(); M.bs = 0; P.pointer('pointercancel', hold.id, M); P.flush(); board.settle(); board.leave(); };
const HAND = {
  down(m) {
    put(m); M.dx = M.dy = 0; M.bs = 1; speed = null;
    const id = board.hover(m.x, m.y);
    hold = { id, x: m.x, y: m.y, t: m.t, v: 0, kind: m.hold, rolling: false };
    board.down(id);
    P.pointer('pointerdown', id, M);
    if (m.hold === 'sheet') P.touch('touchstart', id, M);
    P.flush();
  },
  move(m) {
    if (!hold) return;
    const dt = Math.max(1, m.t - hold.t);
    put(m); hold.t = m.t;
    /* 板を下へ引いて閉じる動きは画面のコードに任せる。止めた（preventDefault）ときは中身を送らない */
    const pulled = hold.kind === 'sheet' && !hold.rolling && P.touch('touchmove', hold.id, M);
    if (hold.kind === 'sheet' && !hold.rolling && !hold.pulling && Math.abs(m.y - hold.y) > 8) { drop(); if (pulled) hold.pulling = true; else hold.rolling = true; }
    if (hold.pulling) { P.flush(); return; }
    if (hold.rolling) { board.wheel(hold.id, 0, -M.dy); hold.v = hold.v * 0.6 + (M.dy / dt) * 0.4; return; }
    const id = board.hover(m.x, m.y);
    board.drag();
    P.pointer('pointermove', id, M); P.flush();
  },
  up(m) {
    if (!hold) return;
    put(m); M.bs = 0;
    if (hold.kind === 'sheet') { P.touch('touchend', hold.id, M); P.flush(); }
    if (hold.pulling) { hold = null; return; }
    if (hold.rolling) { if (m.t - hold.t < 60 && Math.abs(hold.v) > 0.05) speed = { id: hold.id, v: hold.v }; hold = null; return; }
    const id = board.hover(m.x, m.y), got = board.up();
    P.pointer('pointerup', id, M); P.flush();
    const to = got || board.common(hold.id, id);
    if (to) { P.click(to, M); P.flush(); }
    board.settle();
    /* 指を離したら、乗せた印は残さない */
    board.leave();
    hold = null;
  },
  cancel() {
    if (hold && hold.kind === 'sheet') { P.touch('touchcancel', hold.id, M); P.flush(); }
    if (hold && !hold.rolling && !hold.pulling) drop();
    hold = null;
  },
  scroll(m) { rollY = m.y; board.follow(m.y); },
  size(m) { view = { w: m.w, h: m.h, s: m.s }; board.resize(m.w, m.h, m.s); P.resize(); P.flush(); },
  seen(m) { P.visible(m.on); P.flush(); if (m.on) idle = true; },
  ask(m) { let v; try { v = (0, eval)(m.src); } catch (e) { v = '失敗：' + e; } real.post({ k: 'answer', id: m.id, v }); }
};

async function open(m) {
  view = { w: m.w, h: m.h, s: m.s };
  learn(m.wide);
  await init({ module_or_path: new URL('./app/board_bg.wasm', import.meta.url) });
  const got = now();
  board = await Board.open(m.canvas, m.w, m.h, m.s, new Float32Array(m.safe));
  const loaded = now();
  /* 裏の係が初めから持っている名前のうち、書き換えを断る物は、先に自分の物にしておく */
  for (const k of ['navigator', 'location', 'crypto', 'performance', 'self', 'origin', 'caches', 'indexedDB', 'localStorage', 'history', 'document', 'window', 'isSecureContext']) Object.defineProperty(globalThis, k, { value: undefined, writable: true, configurable: true });
  globalThis.__native = NATIVE;
  await import('./app/dom.js');
  await import('./app/domain.js');
  P = globalThis.__page;
  P.load((await import('./app/body.js')).default);
  const main = await import('./app/js/main.js');
  const { route } = await import('./app/js/local/backend.js');
  (await import('./app/js/demo.js')).fill(route, 0);
  globalThis.__app = main.start();
  P.flush();
  wake();
  real.raf(() => real.raf(() => real.post({ k: 'ready', got: Math.round(got), loaded: Math.round(loaded), all: Math.round(now()), gpu: board.adapter() })));
}
const queue = [];
real.listen('message', ({ data: m }) => {
  if (m.k === 'open') return open(m).then(() => { queue.splice(0).forEach(take); }, (e) => fail(e && e.stack ? e.stack : e));
  if (!P) return queue.push(m);
  take(m);
});
function take(m) { try { HAND[m.k](m); wake(); } catch (e) { fail(e && e.stack ? e.stack : e); } }
