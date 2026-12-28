/*
 * 入力欄（Liquid Glass UI の Input と Search）と、開け閉めする欄（Accordion）の動き。
 *
 * Input：文字を入れると、欄の右の端から消すボタンが「しずく」として芽吹き、空にすると溶けて戻る。
 *   しずくは、いま文字を入れている欄にだけ1つ出す（欄ごとにガラスを持たせると、設定欄だけで十数枚になって重いため）。
 *   欄の材質は CSS（app.css の L3 の地）。ボタンは押してもフォーカスを奪わないので、そのまま打ち続けられる
 * Accordion：details（この会社の設定・会社ごと・通信の記録）を、高さを伸び縮みさせて開け閉めする。
 *   開け閉めは details の open で持つので、開閉を覚える処理（toggle）がそのまま使える
 */
import { reduced, setSetOpen } from '../state.js';

const DROP = 26;
const INSET = 8;

/* しずくを出す欄。日付などのボタンや隠した欄、読むだけの欄には出さない */
const TEXTY = /^(text|search|url|email|tel|password|number|)$/;
function eligible(el) {
  if (!el || el.tagName !== 'INPUT' || el.readOnly || el.disabled) return false;
  if (!TEXTY.test(el.type || 'text')) return false;
  return el.classList.contains('f') || el.id === 'q';
}

const drops = new WeakMap();
/* 外すのを待っている欄ごとのタイマー。1つで持つと、欄から欄へ移ったときに前の欄のしずくが外れずに残る */
const hideTimers = new Map();

function cancelHide(input) {
  const t = hideTimers.get(input);
  if (t) { clearTimeout(t); hideTimers.delete(input); }
}

function dropFor(input) {
  let b = drops.get(input);
  if (b && b.isConnected && b.parentNode === input.parentNode) return b;
  b = document.createElement('button');
  b.type = 'button';
  b.className = 'fclear';
  b.tabIndex = -1;
  b.setAttribute('aria-label', '入力を消す');
  /* しずくの中身は決まった形なので、テンプレートを使わず要素で組み立てる */
  const neck = document.createElement('span');
  neck.className = 'fneck';
  neck.setAttribute('aria-hidden', 'true');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M2.5 2.5l7 7M9.5 2.5l-7 7');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.8');
  p.setAttribute('stroke-linecap', 'round');
  svg.appendChild(p);
  b.appendChild(neck);
  b.appendChild(svg);
  input.insertAdjacentElement('afterend', b);
  input.parentNode.classList.add('fdrop-host');
  drops.set(input, b);
  return b;
}

/* しずくを欄の右の端に置く。親を重なりの基準にしているので、欄の offset から測る */
function placeDrop(input, b) {
  const h = input.offsetHeight || 44;
  const left = (input.offsetLeft + (input.offsetWidth || 0) - DROP - INSET) + 'px';
  const top = (input.offsetTop + (h - DROP) / 2) + 'px';
  /* 1文字ごとに呼ばれるので、位置が変わったときだけ書く（同じ値でもスタイルの計算し直しが走る） */
  if (b._left !== left) { b._left = left; b.style.left = left; }
  if (b._top !== top) { b._top = top; b.style.top = top; }
}

function refresh(input) {
  if (!eligible(input)) return;
  const b = dropFor(input);
  const on = input.value !== '' && document.activeElement === input;
  /* 位置を測るのは、しずくが出るときだけ。1文字ごとに測ると、そのたびに配置の計算をやり直させる。
     検索の欄は、しずくが出るのと同時に幅が変わっていくので、測らずに CSS で右の端にくっつける（app.css の #q + .fclear） */
  if (on && input.id !== 'q' && !b.classList.contains('on')) placeDrop(input, b);
  b.classList.toggle('on', on);
  input.classList.toggle('has-drop', on);
}

function onFocusIn(e) {
  const t = e.target;
  if (!eligible(t)) return;
  cancelHide(t);
  refresh(t);
}

function onFocusOut(e) {
  const t = e.target;
  const b = drops.get(t);
  if (!b) return;
  /* 溶けて戻る動きを見せてから外す */
  b.classList.remove('on');
  t.classList.remove('has-drop');
  cancelHide(t);
  hideTimers.set(t, setTimeout(() => {
    hideTimers.delete(t);
    if (document.activeElement === t) return;
    if (b.parentNode) { b.parentNode.classList.remove('fdrop-host'); b.remove(); }
    drops.delete(t);
  }, reduced() ? 0 : 320));
}

function onInput(e) {
  const t = e.target;
  if (drops.has(t)) refresh(t);
}

/* 押してもフォーカスを奪わない（キーボードが閉じない・打ち続けられる） */
function onDown(e) {
  if (e.target.closest && e.target.closest('.fclear')) e.preventDefault();
}

function onClick(e) {
  const b = e.target.closest && e.target.closest('.fclear');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const input = b.previousElementSibling;
  if (!input || input.tagName !== 'INPUT') return;
  input.value = '';
  /* 検索や会社名の候補は input を見て動くので、打って消したときと同じ知らせを流す */
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  try { input.focus({ preventScroll: true }); } catch (err) { /* 何もしない */ }
  refresh(input);
}

/* ---------- Accordion ---------- */

const ACC_MS = 420;

function onSummary(e) {
  const s = e.target.closest && e.target.closest('details.acc > summary');
  if (!s) return;
  const d = s.parentNode;
  /* 動かせないとき（動きを減らす設定・古い端末・テストの jsdom）は、ふつうの details のまま */
  if (reduced() || typeof d.animate !== 'function') return;
  e.preventDefault();
  /* 動いている途中で押し直したときは、今の高さから逆へ動かす。閉じ終わるまで open は付いたままなので、印でも見分ける */
  const from = d.offsetHeight;
  const back = d.classList.contains('acc-closing');
  const closing = d.open && !back;
  if (d._acc) d._acc.cancel();
  /* 開閉は toggle で覚えるが、閉じ終わる前に別の会社へ移ると toggle が来ない。押した時点で覚えておく */
  if (d.id === 'setwrap') setSetOpen(!closing);
  if (!closing) d.open = true;
  const to = closing ? s.offsetHeight + (parseFloat(getComputedStyle(d).paddingTop) || 0) : d.scrollHeight;
  d.classList.add('acc-moving');
  d.classList.toggle('acc-closing', closing);
  /* 閉じかけで開き直したときは、中身がもう見えている。出る動きを流すと、一度消えてから出直して見える */
  d.classList.toggle('acc-back', back);
  const a = d.animate([{ height: from + 'px' }, { height: to + 'px' }], { duration: ACC_MS, easing: closing ? 'cubic-bezier(.4,0,.2,1)' : 'cubic-bezier(.2,.9,.25,1.06)' });
  d._acc = a;
  const done = () => {
    if (d._acc !== a) return;
    d._acc = null;
    d.classList.remove('acc-moving', 'acc-closing', 'acc-back');
    if (closing) d.open = false;
  };
  a.onfinish = done;
  a.oncancel = () => { if (d._acc === a) { d._acc = null; d.classList.remove('acc-moving', 'acc-closing', 'acc-back'); } };
}

/** 入力欄のしずくと開閉の動きを付ける。返す関数で外す */
export function installFieldFx() {
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('input', onInput);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('click', onSummary);
  return () => {
    hideTimers.forEach((t) => clearTimeout(t));
    hideTimers.clear();
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('input', onInput);
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('click', onSummary);
  };
}
