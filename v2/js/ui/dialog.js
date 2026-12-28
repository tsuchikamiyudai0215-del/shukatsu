/*
 * 確かめるためのポップアップ（Liquid Glass UI の Dialog）と、つまみを右端まで引いて決める確認（Slide to Confirm）。
 * window.confirm の代わりに使う。ask() は約束（Promise）で「はい」なら true、やめたら false を返す。
 *
 * ・重なりの5段目（--z-dialog）。シート（3段目）や開いた一覧（4段目）より上、お知らせ（6段目）より下
 * ・板は L2 のガラス（js/ui/glass.js の RULES が .dlg に付ける）。ボタンは .big なので L1 のガラスが付く
 * ・開いている間は後ろ（#app・#sheet・#side）を inert にして、Tab が外へ出ないようにする（フォーカスの閉じ込め）
 * ・Esc・「キャンセル」・板の外を押すと false。閉じたら、開く前に選んでいた所へフォーカスを返す
 * ・元に戻せない操作（slide を渡す）は、ボタンの代わりにつまみを右端まで引かせる。
 *   キーボードでは → で進み、End で右端まで行く（どちらも右端に着いたら決まる）
 */
import { html, setHtml } from '../html.js';
import { reduced } from '../state.js';

/** 開いている確認：{ wrap, resolve, back, inerted } */
let cur = null;
let seq = 0;

/** 閉じる動きの長さ。動きを減らす設定やテスト（jsdom）では待たない */
const OUT_MS = 180;
/** 引き切ったあと、チェックの印を見せてから閉じるまで */
const DONE_MS = 380;

const CHEVRON = html`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="slide-ch" d="M9 5.5l6.5 6.5L9 18.5"/><path class="slide-ok" d="M5.5 12.5l4.5 4.5 8.5-10"/></svg>`;

/* 後ろを触れないようにする。もともと inert のものは閉じたときもそのままにする */
function inertBack(on, list) {
  if (on) {
    const out = [];
    /* 下のタブバーも止める。押せると、確認の途中で別の画面へ移れてしまう */
    ['app', 'sheet', 'side', 'tabbar'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && !el.inert && !el.hasAttribute('inert')) { el.setAttribute('inert', ''); out.push(el); }
    });
    return out;
  }
  (list || []).forEach((el) => el.removeAttribute('inert'));
  return [];
}

function focusables(root) {
  return Array.from(root.querySelectorAll('button:not([disabled]),[href],input:not([type="hidden"]),select,textarea,[tabindex]:not([tabindex="-1"])'))
    .filter((el) => !el.closest('[hidden]'));
}

function close(answer) {
  const c = cur;
  if (!c) return;
  cur = null;
  window.removeEventListener('keydown', c.onKey, true);
  inertBack(false, c.inerted);
  const { wrap } = c;
  wrap.classList.add('out');
  const gone = () => { if (wrap.parentNode) wrap.remove(); };
  if (reduced() || !wrap.animate) gone(); else setTimeout(gone, OUT_MS);
  if (c.back && c.back.isConnected && c.back.focus) { try { c.back.focus({ preventScroll: true }); } catch (e) { /* 戻せない所もある */ } }
  /* つまみを引き切ったあとは、印を見せている間にどう閉じても「はい」 */
  c.resolve(c.sure ? true : answer);
}

/*
 * つまみを引いて決める。右端まで引いたら、指を離すのを待たずに決まる。手前で離すと、ばねで左へ戻る。
 * 引いている間は、塗り（.slide-fill）が少し遅れてついてきて、溝が指の下で少しふくらむ
 */
function wireSlide(box, onDone) {
  const knob = box.querySelector('.slide-knob');
  const fill = box.querySelector('.slide-fill');
  const pad = 4;
  let x = 0, max = 0, k = 52, start = 0, from = 0, id = null, done = false, lastX = 0, lastT = 0, speed = 0;
  const measure = () => {
    /* jsdom では大きさが 0 なので、決まった幅で計算する（キーボードの操作はそれで確かめる） */
    const w = box.clientWidth || 280;
    k = knob.offsetWidth || 52;
    max = Math.max(1, w - k - pad * 2);
  };
  const paint = () => {
    const t = x / max;
    /* 速く引くほど、進む向きに少し伸びる（ライブラリのつまみと同じ考え方。上限は 1.22 倍） */
    const stretch = 1 + Math.min(0.22, Math.abs(speed) * 0.35);
    knob.style.transform = 'translate3d(' + x.toFixed(1) + 'px,0,0) scale(' + stretch.toFixed(3) + ',' + (1 / Math.sqrt(stretch)).toFixed(3) + ')';
    /* 塗りはつまみの右の端まで。CSS の transition で少し遅れてついてくる */
    if (fill) fill.style.width = (x + k + pad * 2).toFixed(1) + 'px';
    box.style.setProperty('--slide-t', t.toFixed(3));
    knob.setAttribute('aria-valuenow', String(Math.round(t * 100)));
    knob.setAttribute('aria-valuetext', Math.round(t * 100) + '%');
    /* つまみのガラスは自分の位置が変わったことを知らないので、毎回測り直しを頼む（glass-layer.js の glass-measure） */
    knob.dispatchEvent(new window.Event('glass-measure'));
  };
  const finish = () => {
    if (done) return;
    done = true;
    x = max;
    speed = 0;
    box.classList.remove('held');
    box.classList.add('done');
    paint();
    onDone();
  };
  const goTo = (to, animate) => {
    if (done) return;
    measure();
    x = Math.max(0, Math.min(max, to));
    box.classList.toggle('springing', !!animate);
    paint();
    if (x >= max - 0.5) finish();
  };
  const down = (e) => {
    if (done || (e.button != null && e.button !== 0)) return;
    measure();
    id = e.pointerId;
    start = e.clientX;
    from = x;
    lastX = e.clientX; lastT = e.timeStamp || 0; speed = 0;
    box.classList.add('held');
    box.classList.remove('springing');
    try { knob.setPointerCapture(id); } catch (err) { /* 捕まえられない環境でも動かす */ }
    e.preventDefault();
  };
  const move = (e) => {
    if (id == null || e.pointerId !== id || done) return;
    const t = e.timeStamp || 0;
    if (t > lastT) speed = (e.clientX - lastX) / (t - lastT);
    lastX = e.clientX; lastT = t;
    x = Math.max(0, Math.min(max, from + e.clientX - start));
    paint();
    if (x >= max - 0.5) finish();
  };
  const up = (e) => {
    if (id == null || (e && e.pointerId !== id)) return;
    id = null;
    box.classList.remove('held');
    if (done) return;
    speed = 0;
    /* 決まる所まで行かなかったので、ばねで戻す */
    goTo(0, true);
  };
  const key = (e) => {
    if (done) return;
    const step = max * 0.25;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); goTo(x + step, true); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); goTo(x - step, true); }
    else if (e.key === 'End') { e.preventDefault(); goTo(max, true); }
    else if (e.key === 'Home') { e.preventDefault(); goTo(0, true); }
  };
  knob.addEventListener('pointerdown', down);
  knob.addEventListener('pointermove', move);
  knob.addEventListener('pointerup', up);
  knob.addEventListener('pointercancel', up);
  knob.addEventListener('lostpointercapture', up);
  knob.addEventListener('keydown', key);
  measure();
  paint();
}

/**
 * 確かめる。
 *   message：本文（\n で改行）
 *   title：太字の見出し（任意）
 *   ok / cancel：ボタンの文字（ok は slide のときは使わない）
 *   tone：'blue'（ふつう）か 'red'（消すなど）
 *   slide：渡すと、ボタンの代わりにつまみを右端まで引かせる。文字は溝の中に出す（例：「引いて削除」）
 *   dismiss：Esc や外側を押して閉じたときの答え（ふだんは false）。キャンセルのボタンが「〇〇だけする」のように
 *            何かをする確認では null などを渡し、閉じただけのときは何もしないようにする
 */
export function ask(opts) {
  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  if (cur) close(false);
  const n = ++seq;
  const tone = o.tone === 'red' ? 'red' : 'blue';
  const tid = 'dlgT' + n, mid = 'dlgM' + n;
  const wrap = document.createElement('div');
  wrap.className = 'dlgwrap';
  const dismiss = 'dismiss' in o ? o.dismiss : false;
  setHtml(wrap, html`<div class="dlgveil" data-dlg="dismiss"></div><div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="${o.title ? tid : mid}"${o.title ? html` aria-describedby="${mid}"` : ''}>${o.title && html`<div class="dlg-t" id="${tid}">${o.title}</div>`}<div class="dlg-m" id="${mid}">${o.message || ''}</div>${o.slide && html`<div class="slide ${tone}"><div class="slide-fill" aria-hidden="true"></div><span class="slide-lab" aria-hidden="true">${o.slide}</span><button type="button" class="slide-knob" role="slider" aria-label="${o.slide}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0%">${CHEVRON}</button></div>`}<div class="dlg-btns"><button type="button" class="big dlg-no" data-dlg="cancel">${o.cancel || 'キャンセル'}</button>${!o.slide && html`<button type="button" class="big dlg-ok ${tone}" data-dlg="ok">${o.ok || 'OK'}</button>`}</div></div>`);
  const back = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  return new Promise((resolve) => {
    const onKey = (e) => {
      if (!cur || cur.wrap !== wrap) return;
      if (e.key === 'Escape') {
        /* シートの Esc（app/events.js）まで届くと、確認と一緒にシートも閉じるので止める */
        e.preventDefault();
        e.stopPropagation();
        close(dismiss);
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables(wrap.querySelector('.dlg'));
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i === -1 || i === list.length - 1 ? 0 : i + 1);
      e.preventDefault();
      list[next].focus();
    };
    cur = { wrap, resolve, back, onKey, inerted: inertBack(true) };
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-dlg]');
      if (!b || !cur || cur.wrap !== wrap) return;
      e.preventDefault();
      e.stopPropagation();
      close(b.dataset.dlg === 'ok' ? true : b.dataset.dlg === 'dismiss' ? dismiss : false);
    });
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(wrap);
    const slide = wrap.querySelector('.slide');
    if (slide) {
      wireSlide(slide, () => {
        if (!cur || cur.wrap !== wrap) return;
        cur.sure = true;
        /* 引き切ったら、チェックの印を少し見せてから閉じる */
        if (reduced()) close(true);
        else setTimeout(() => { if (cur && cur.wrap === wrap) close(true); }, DONE_MS);
      });
    }
    /* 消すなど元に戻せない確認は、うっかり Enter で決まらないよう「キャンセル」かつまみを先に選ぶ */
    const first = slide ? wrap.querySelector('.slide-knob') : wrap.querySelector(tone === 'red' ? '.dlg-no' : '.dlg-ok');
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } }
  });
}

/** テスト用：開いている確認を閉じる */
export function closeDialog() { close(false); }
