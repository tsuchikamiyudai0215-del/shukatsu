/*
 * ボタンや入力欄から開く一覧（Liquid Glass UI の Popover・Dropdown Menu・Select の展開）。
 * 選ぶ欄（js/ui/select.js）・日時のリール（js/ui/reel.js）・会社名の候補（js/views/add.js）が同じものを使う。
 *
 * ・重なりの4段目（--z-menu）。body に出して position:fixed で開いたボタンの上か下に置く。
 *   シートの中に置くと、スクロール欄（.tab-pane）に切られて下の方の一覧が欠けるため
 * ・開くときは、ボタンの形から一覧がふくらんで出て、間を「首」（.gneck）が伸びてつなぎ、ちぎれる。
 *   閉じるときは同じ動きを逆に流す（ライブラリの GlassPopup と同じ考え方。動きは CSS の keyframes）
 * ・板のガラスは js/ui/glass.js の RULES が .gmenu に付ける（Card のすりガラス、光は無し）
 * ・外を押す・Esc・Tab で閉じる。開いたボタンが描き直しで消えたら閉じる。スクロールしたら付いていく
 */
import { setHtml } from '../html.js';
import { reduced } from '../state.js';

/** ボタンと一覧の間（首の長さ）。ライブラリは「12px ほどあける」 */
const GAP = 12;
const EDGE = 10;
const OUT_MS = 220;

/** 開いている一覧：{ el, neck, anchor, opts, raf } */
let cur = null;

export function menuAnchor() { return cur ? cur.anchor : null; }
export function menuEl() { return cur ? cur.el : null; }

/* 開いたボタンのそばに置く。下に入らなければ上に出す。preRect は DOM 追加前に測ったボタンの矩形（省略可） */
function place(preRect) {
  const c = cur;
  if (!c) return;
  c.raf = 0;
  const a = c.anchor;
  if (!a.isConnected) { closeMenu('gone'); return; }
  const r = preRect || a.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 390;
  /* キーボードが出ている間は、見えている範囲の下の端までにする（iPhone） */
  const vv = window.visualViewport;
  const vh = vv && vv.height ? vv.height + (vv.offsetTop || 0) : (window.innerHeight || 800);
  /* ボタンが画面の外までスクロールしたら閉じる（宙に浮いた一覧を残さない） */
  if (r.bottom < 0 || r.top > vh) { closeMenu('scroll'); return; }
  const el = c.el;
  const w = Math.min(vw - EDGE * 2, Math.max(r.width, c.opts.minWidth || 0, c.opts.width || 0));
  const wPx = w + 'px';
  if (el.style.width !== wPx) el.style.width = wPx;
  /*
   * 板の高さは、中に隠れている分も足して測る。今の高さ（max-height で切られた高さ）のまま置く場所を決めると、
   * このあと max-height を広げたときに板が伸びて、開いたボタンに重なる
   */
  const box = el.querySelector('.gmenu-in');
  const h = (el.offsetHeight || 0) + (box ? Math.max(0, box.scrollHeight - box.clientHeight) : 0);
  const below = vh - r.bottom - GAP - EDGE;
  const above = r.top - GAP - EDGE;
  const up = h > below && above > below;
  const room = Math.max(120, up ? above : below);
  el.style.maxHeight = room + 'px';
  const hh = Math.min(h, room);
  let left = r.left;
  if (c.opts.align === 'center') left = r.left + r.width / 2 - w / 2;
  left = Math.max(EDGE, Math.min(vw - EDGE - w, left));
  const top = up ? r.top - GAP - hh : r.bottom + GAP;
  el.style.left = left.toFixed(1) + 'px';
  el.style.top = top.toFixed(1) + 'px';
  el.dataset.side = up ? 'top' : 'bottom';
  /*
   * 開く動きの起点：ボタンの真ん中の真下（上に開くなら真上）。縦横は同じ倍率で広げる。
   * 縦横を別の倍率にすると角が楕円に潰れ、開き終わりで角丸の四角へ急に替わって見えるため
   */
  const ox = Math.max(0, Math.min(w, r.left + r.width / 2 - left));
  el.style.setProperty('--menu-origin', ox.toFixed(1) + 'px ' + (up ? '100%' : '0'));
  /* 首：ボタンと一覧が横に重なる所の真ん中に、間の分だけ */
  const n = c.neck;
  const l0 = Math.max(r.left, left), r0 = Math.min(r.right, left + w);
  const nw = Math.max(16, Math.min(r0 - l0, r.width) * 0.5);
  n.style.left = ((l0 + r0) / 2 - nw / 2).toFixed(1) + 'px';
  n.style.width = nw.toFixed(1) + 'px';
  n.style.top = (up ? r.top - GAP - 2 : r.bottom - 2).toFixed(1) + 'px';
  n.style.height = (GAP + 4) + 'px';
  n.dataset.side = el.dataset.side;
}

function schedule() {
  if (cur && !cur.raf) cur.raf = requestAnimationFrame(() => place());
}

function onDown(e) {
  const c = cur;
  if (!c) return;
  const t = e.target;
  if (c.el.contains(t)) return;
  /* 開いたボタンをもう一度押したときは、ボタンの側で閉じる（ここで閉じると、すぐ開き直してしまう） */
  if (c.anchor.contains(t)) return;
  closeMenu('outside');
}

function onKey(e) {
  const c = cur;
  if (!c) return;
  if (e.key === 'Escape') {
    /* シートの Esc（app/events.js）まで届くと、一覧と一緒にシートも閉じるので止める */
    e.preventDefault();
    e.stopPropagation();
    closeMenu('escape');
    return;
  }
  if (e.key === 'Tab') closeMenu('tab');
}

function onScroll(e) {
  if (cur && e.target !== cur.el && !(e.target.nodeType === 1 && cur.el.contains(e.target))) schedule();
}

/**
 * 一覧を開く。content は html`` で組み立てたもの。
 *   cls：板に足す class（'selmenu' など）
 *   role：板の role（listbox・dialog など）。label は aria-label
 *   minWidth / width：幅（ボタンより狭くはしない）
 *   align：'start'（左をそろえる）か 'center'
 *   onClose(reason)：閉じたとき。reason は 'pick'・'escape'・'outside'・'tab'・'gone'・'scroll'・'replace'
 * 返すのは板の要素。中のボタンなどはここから探す
 */
export function openMenu(anchor, content, opts = {}) {
  if (cur) closeMenu('replace');
  const el = document.createElement('div');
  el.className = 'gmenu' + (opts.cls ? ' ' + opts.cls : '');
  if (opts.role) el.setAttribute('role', opts.role);
  if (opts.label) el.setAttribute('aria-label', opts.label);
  if (opts.id) el.id = opts.id;
  /* 中身は .gmenu-in に入れる。スクロールするのはこの箱だけ（板の角にスクロールバーの溝を出さない。app.css） */
  const inner = document.createElement('div');
  inner.className = 'gmenu-in';
  setHtml(inner, content);
  el.appendChild(inner);
  const neck = document.createElement('div');
  neck.className = 'gneck';
  neck.setAttribute('aria-hidden', 'true');
  /* DOM 追加の前にボタンの矩形を読んで幅を決めておき、追加直後の強制レイアウトを1回で済ませる */
  const preRect = anchor.isConnected ? anchor.getBoundingClientRect() : null;
  if (preRect) {
    const vw = window.innerWidth || document.documentElement.clientWidth || 390;
    const w = Math.min(vw - EDGE * 2, Math.max(preRect.width, opts.minWidth || 0, opts.width || 0));
    el.style.width = w + 'px';
  }
  cur = { el, neck, anchor, opts, raf: 0 };
  document.body.appendChild(neck);
  document.body.appendChild(el);
  place(preRect);
  anchor.setAttribute('aria-expanded', 'true');
  /* 板は body 直下に置くので、読み上げでは aria-controls でボタンと板をつなぐ */
  if (opts.id) anchor.setAttribute('aria-controls', opts.id);
  anchor.classList.add('menu-open');
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', schedule);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', schedule);
  /* 動きの始まりの形は、置いた位置から作る。置く前に動き始めると、左上から飛んでくる */
  el.classList.add('opening');
  neck.classList.add('opening');
  return el;
}

/** 開いている一覧を閉じる。reason は onClose に渡す */
export function closeMenu(reason = 'close') {
  const c = cur;
  if (!c) return;
  cur = null;
  if (c.raf) cancelAnimationFrame(c.raf);
  window.removeEventListener('pointerdown', onDown, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', schedule);
  if (window.visualViewport) window.visualViewport.removeEventListener('resize', schedule);
  c.anchor.setAttribute('aria-expanded', 'false');
  c.anchor.classList.remove('menu-open');
  const { el, neck } = c;
  el.classList.remove('opening');
  neck.classList.remove('opening');
  el.classList.add('closing');
  neck.classList.add('closing');
  el.setAttribute('inert', '');
  /* 閉じる動きの間に同じ id の一覧を開き直すと、id が2つになって古い方を探してしまうので、先に外す */
  el.removeAttribute('id');
  c.anchor.removeAttribute('aria-controls');
  const gone = () => { el.remove(); neck.remove(); };
  /* 閉じる動きのあいだも、もう押せないようにしておく。テスト（jsdom）と動きを減らす設定では待たない */
  if (reduced() || !el.animate || reason === 'gone') gone(); else setTimeout(gone, OUT_MS);
  /* 選んだ・Esc で閉じたときは、開いたボタンへフォーカスを返す（外を押したときは押した所に任せる） */
  if ((reason === 'pick' || reason === 'escape') && c.anchor.isConnected) {
    try { c.anchor.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ }
  }
  if (c.opts.onClose) c.opts.onClose(reason);
}

/** 中身が変わって高さが変わったとき（候補が届いたなど）に置き直す */
export function placeMenu() { if (cur) place(); }
