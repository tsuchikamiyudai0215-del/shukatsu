/*
 * 絞り込みの切り替えと、終了・見送りの欄の開け閉め。どちらも一覧を描き直さず、変わる所だけを直す。
 */
import { setHtml } from '../../html.js';
import { ui, reduced } from '../../state.js';
import { keepLogos, collectLogos } from '../../logo.js';
import { LANES, laneOpen } from './lanes.js';
import { MOVE_ROWS, chunkRows, rowHtml } from './parts.js';
import { ensureChipVisible } from './chips.js';

/* 終了・見送りの欄を閉じる動きの長さ（app.css の accRowsOut と同じ） */
const ACC_OUT_MS = 160;
/* ずれた欄がすべる動きの長さ（app.css の accSlide と同じ） */
const ACC_SLIDE_MS = 360;

/* 絞り込みの入場の動きを流し直す印。同じクラスを付け直しても動きは最初からにならないので、
   中身が同じ2つの動き（filt-in と filt-in-b）を交互に付ける。付け直しのために見た目の計算を強制しなくて済む */
let filtTimer = 0;
let filtFlip = false;
export function stopFilter() { clearTimeout(filtTimer); filtTimer = 0; }

/* 行を入れ外し（change）すると、下の欄の置き場所が行の分だけずれる。1コマで飛んで見えないように、前に見えていた所からすべらせる。
   いちばん下まで送ってあるときに閉じると、ページごと下がって上の欄もずれるので、ずれた欄はどれも動かす */
let slideTimer = 0;
let slideFlip = false;
function slideLanes(view, change) {
  if (reduced()) { change(); return; }
  const lanes = [...view.querySelectorAll('.lane:not(.is-filt-hidden)')];
  const top = (el) => el.getBoundingClientRect().top;
  const from = lanes.map(top);
  const stop = () => { for (const el of lanes) { el.classList.remove('acc-slide', 'acc-slide-b'); el.style.removeProperty('--acc-dy'); } };
  clearTimeout(slideTimer);
  stop();
  change();
  /* 読むのを全部済ませてから書く。交互にすると、そのたびに置き場所の計算が走る */
  const by = lanes.map((el, i) => from[i] - top(el));
  slideFlip = !slideFlip;
  for (let i = 0; i < lanes.length; i++) {
    if (Math.abs(by[i]) < 1) continue;
    lanes[i].style.setProperty('--acc-dy', by[i].toFixed(1) + 'px');
    lanes[i].classList.add(slideFlip ? 'acc-slide' : 'acc-slide-b');
  }
  slideTimer = setTimeout(stop, ACC_SLIDE_MS);
}

/* 終了・見送りレーンの開閉だけを差し替える。一度組み立てた .rows 要素は枠が生きる間だけ控えて使い回す。
   slide に false を渡すと、ほかの欄をすべらせない（絞り込みを切り替えたとき。欄ごと入れ替わるので、入場の動きに任せる） */
export function syncCollapsibleLane(k, slide = true) {
  const view = document.getElementById('view');
  const col = view && view._collapsible;
  if ((k !== 'end' && k !== 'skip') || !col) return false;
  const lane = view.querySelector(`.lane[data-lane="${k}"]`);
  if (!lane) return false;
  const btn = lane.querySelector('.accord-btn');
  const list = col[k];
  const meta = LANES.find((g) => g.k === k);
  if (!btn || !list || !meta) return false;
  const open = laneOpen(k);
  /* 見出しの文字と矢印の向きだけを変える（矢印は CSS で回す） */
  const t = btn.querySelector('.acc-t');
  if (t) t.textContent = `${meta.lab} ${list.length}件`; else btn.textContent = `${meta.lab} ${list.length}件`;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  /* 閉じる動きの途中（acc-out）の行は、もう無いものとして扱う。途中で開き直したら、同じ行をそのまま使う */
  const existing = lane.querySelector('.rows:not(.acc-out)');
  if (open && !existing) {
    let wrap = col.built && col.built[k];
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'rows';
      const st = k === 'end' ? 'failed' : 'skipped';
      const rowsHtml = chunkRows(list.map((c, i) => rowHtml(c, null, col.nowDate, i, st, null)));
      keepLogos(wrap, () => setHtml(wrap, rowsHtml));
      if (col.built) col.built[k] = wrap;
    }
    /* 開いたときだけ、行が上から流れ込む（Accordion）。動きが終わったら印を外して、次に開いたときもまた流す */
    wrap.classList.remove('acc-out');
    wrap.classList.add('acc-in');
    wrap.addEventListener('animationend', () => wrap.classList.remove('acc-in'), { once: true });
    if (slide) slideLanes(view, () => lane.appendChild(wrap)); else lane.appendChild(wrap);
  } else if (!open && existing) {
    if (col.built) col.built[k] = existing;
    else collectLogos(existing);
    /* 開くときと同じく、上へ引っ込みながら薄くなってから外す。1コマで消すと、下の欄だけが急に飛んで見える */
    const gone = () => { if (slide && existing.isConnected) slideLanes(view, () => existing.remove()); else existing.remove(); };
    if (reduced() || !existing.animate) gone();
    else {
      existing.classList.remove('acc-in');
      existing.classList.add('acc-out');
      setTimeout(() => { if (existing.classList.contains('acc-out')) { existing.classList.remove('acc-out'); gone(); } }, ACC_OUT_MS);
    }
  }
  view._lastHtml = '';
  view._animRows = null;
  return true;
}

/* 絞り込みを切り替える。描き直さずに、レーンの表示だけを変える。
   move に false を渡すと、入場の動きもチップの寄せもせず、レーンと行の印だけを今の並びに合わせる */
export function applyFilter(move = true) {
  const view = document.getElementById('view');
  if (!view) return;
  /* クラスだけを直接変えたので、次の renderList で古い HTML 文字列と取り違えないように消しておく */
  view._lastHtml = '';
  const chips = view.querySelectorAll('.chiprow button');
  for (let i = 0; i < chips.length; i++) chips[i].classList.toggle('on', chips[i].dataset.v === ui.filt);
  if (move) ensureChipVisible(view, true);
  const box = view.querySelector('.lanes');
  if (!box) return;
  box.classList.toggle('single', ui.filt !== 'all');
  const prevAnim = view._animRows || Array.from(box.querySelectorAll('.row:not([data-still])'));
  const nextAnim = [];
  const laneEls = box.children;
  for (let i = 0; i < laneEls.length; i++) {
    const l = laneEls[i];
    if (!l.classList || !l.classList.contains('lane')) continue;
    const hide = ui.filt !== 'all' && l.dataset.lane !== ui.filt;
    l.classList.toggle('is-filt-hidden', hide);
    l.inert = hide;
    if (hide) l.setAttribute('aria-hidden', 'true');
    else l.removeAttribute('aria-hidden');
    if (hide || nextAnim.length >= MOVE_ROWS) continue;
    const rowsBox = l.querySelector('.rows');
    if (!rowsBox) continue;
    const rs = rowsBox.children;
    for (let j = 0; j < rs.length && nextAnim.length < MOVE_ROWS; j++) {
      const ch = rs[j];
      if (!ch.classList) continue;
      if (ch.classList.contains('row')) nextAnim.push(ch);
      else if (ch.classList.contains('rblk')) {
        const sub = ch.children;
        for (let k = 0; k < sub.length && nextAnim.length < MOVE_ROWS; k++) {
          if (sub[k].classList && sub[k].classList.contains('row')) nextAnim.push(sub[k]);
        }
      }
    }
  }
  /* 画面に見えている先頭 MOVE_ROWS 行だけを動かす。前回の先頭行から外れた行だけ data-still に戻す */
  const nextSet = new Set(nextAnim);
  for (let i = 0; i < prevAnim.length; i++) {
    const r = prevAnim[i];
    if (!nextSet.has(r)) {
      if (r.style.animationDelay) r.style.animationDelay = '';
      if (!r.hasAttribute('data-still')) r.setAttribute('data-still', '');
    }
  }
  for (let i = 0; i < nextAnim.length; i++) {
    const r = nextAnim[i];
    const delay = (i * 18) + 'ms';
    if (r.style.animationDelay !== delay) r.style.animationDelay = delay;
    if (r.hasAttribute('data-still')) r.removeAttribute('data-still');
  }
  view._animRows = nextAnim;
  if (!move) return;
  clearTimeout(filtTimer);
  filtFlip = !filtFlip;
  box.classList.remove('filt-in', 'filt-in-b');
  box.classList.add(filtFlip ? 'filt-in' : 'filt-in-b');
  /* 動き終わったら外す。付けたままだと、あとで描き直したときにもう一度流れる */
  filtTimer = setTimeout(() => box.classList.remove('filt-in', 'filt-in-b'), 600);
}
