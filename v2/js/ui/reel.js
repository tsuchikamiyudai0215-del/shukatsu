/*
 * 日時を選ぶリール（Liquid Glass UI の Date Reel）。締切・予定・実施日の日時の欄（js/views/fields.js の dtField）で使う。
 *
 * ・欄のボタンを押すと、日付・時・分の輪が並んだ板（js/ui/popover.js、4段目）が開く
 * ・輪はふつうのスクロール（scroll-snap）で回す。指ではじくと、ブラウザの慣性で滑って項目の上に止まる。
 *   マウスのホイールでも回る。止まったら、その輪の値だけを隠した欄（#〇〇D・#〇〇H・#〇〇M）に書く
 *   （1つの輪の止まりで全部を書くと、続けて回している途中のほかの輪の古い値で上書きしてしまう）
 * ・ボタンや項目を押して回すときは、行き先が先に決まっている。着くまでは輪の位置を値として読まない
 * ・回っている間は、真ん中から離れた項目ほど傾けて小さく薄くし、太鼓のように見せる（ライブラリは1項目20°）
 * ・下に「明日 23:59」などのすぐ選べるボタン。押すと値を書いてから、輪を1つずつ順に回して見せる
 * ・キーボード：輪の上で ↑↓ は1つ、PageUp/PageDown は大きく、Home/End は端へ。Enter で閉じる。
 *   Esc は開く前の値に戻して閉じる
 */
import { html, join } from '../html.js';
import { openMenu, closeMenu, menuEl } from './popover.js';
import { canStage } from './stage.js';

/** 1項目の高さ（CSS の --item と同じ）と、見せる段の数 */
export const ITEM = 36;
/** 1項目ぶん離れるごとに傾ける角度 */
const TILT = 20;
const SETTLE_MS = 110;
const DAY = 86400000;
const JST = 9 * 3600000;
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const p2 = (n) => ('0' + n).slice(-2);
const HOURS = Array.from({ length: 24 }, (_, i) => p2(i));
const MINS = Array.from({ length: 60 }, (_, i) => p2(i));

/* 日付は「1970-01-01 から何日目か」の数で扱う。時差や夏時間に左右されない */
const todayNum = () => Math.floor((Date.now() + JST) / DAY);
function numOf(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY) : null;
}
function ymdOf(n) {
  const d = new Date(n * DAY);
  return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
}
/** 輪の項目と、欄のボタンに出す日付の文字。今年でなければ年を付ける */
export function dayText(n, today = todayNum()) {
  const d = new Date(n * DAY);
  const y = d.getUTCFullYear();
  const ty = new Date(today * DAY).getUTCFullYear();
  return (y !== ty ? y + '/' : '') + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '(' + WD[d.getUTCDay()] + ')';
}
function dayLabel(n, today) {
  if (n === today) return '今日';
  if (n === today + 1) return '明日';
  return dayText(n, today);
}

/** 開いているリール：{ wrap, btn, wheels, before, today, first } */
let cur = null;

function fieldsOf(wrap) {
  const id = wrap.dataset.id;
  const q = (s) => wrap.querySelector('#' + id + s);
  return { d: q('D'), h: q('H'), m: q('M') };
}

/* 隠した欄の値を、欄のボタンの文字に写す */
export function syncDt(wrap) {
  const btn = wrap.querySelector('.dtf-btn');
  if (!btn) return;
  const f = fieldsOf(wrap);
  const n = f.d ? numOf(f.d.value) : null;
  const dv = btn.querySelector('.dtf-dv');
  const tv = btn.querySelector('.dtf-tv');
  const dt = n == null ? '日付を選ぶ' : dayText(n);
  if (dv) { if (dv.textContent !== dt) dv.textContent = dt; dv.classList.toggle('ph', n == null); }
  const tt = (f.h ? f.h.value : '00') + ':' + (f.m ? f.m.value : '00');
  if (tv && tv.textContent !== tt) tv.textContent = tt;
}

/** root の中の日時の欄のボタンを、隠した欄の値にそろえる */
export function syncDts(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('.dtf').forEach(syncDt);
}

/* ---------- 輪 ---------- */

function wheelHtml(key, name, labels, idx) {
  return html`<div class="wheel w${key}" data-w="${key}" role="spinbutton" tabindex="0" aria-label="${name}" aria-valuemin="0" aria-valuemax="${labels.length - 1}" aria-valuenow="${idx}" aria-valuetext="${labels[idx]}"><div class="wtrack">${labels.map((t, i) => html`<div class="wi" data-i="${i}">${t}</div>`)}</div></div>`;
}

/* 真ん中に近い項目だけを傾ける。前のコマで傾けて、もう範囲の外に出た項目は元に戻す */
function paintWheel(w) {
  w.raf = 0;
  const center = w.el.scrollTop / ITEM;
  const lo = Math.max(0, Math.floor(center) - 4), hi = Math.min(w.items.length - 1, Math.ceil(center) + 4);
  const now = new Set();
  for (let i = lo; i <= hi; i++) {
    const off = i - center;
    const a = Math.max(-80, Math.min(80, off * TILT));
    const it = w.items[i];
    /* 遠近は項目ごとに付ける（項目は輪の孫なので、輪の perspective は効かない） */
    it.style.transform = 'perspective(260px) rotateX(' + (-a).toFixed(2) + 'deg) scale(' + (1 - Math.min(0.2, Math.abs(off) * 0.05)).toFixed(3) + ')';
    it.style.opacity = Math.max(0.15, 1 - Math.abs(off) * 0.28).toFixed(3);
    now.add(i);
  }
  w.painted.forEach((i) => { if (!now.has(i)) { w.items[i].style.transform = ''; w.items[i].style.opacity = ''; } });
  w.painted = now;
}

function scrollWheel(w, i, smooth) {
  const top = i * ITEM;
  if (smooth && typeof w.el.scrollTo === 'function') {
    w.goal = i;
    w.at = null;
    w.el.scrollTo({ top, behavior: 'smooth' });
    waitRest(w);
  } else {
    letGo(w);
    w.el.scrollTop = top;
  }
  if (!w.raf) w.raf = requestAnimationFrame(() => paintWheel(w));
}

function letGo(w) {
  w.goal = null;
  w.again = false;
}

function waitRest(w) {
  clearTimeout(w.settle);
  w.settle = setTimeout(() => rest(w), SETTLE_MS);
}

/* 動いた合図がしばらく来なかったとき。動作が重いと、回っている途中でもここへ来る */
function rest(w) {
  w.settle = 0;
  const top = w.el.scrollTop;
  const i = Math.round(top / ITEM);
  if (w.goal == null) {
    if (i !== w.idx) { setIdx(w, i); commit(w); }
    return;
  }
  /* 行き先が決まっている間は、位置を値にしない（途中の時刻が締切に入ってしまう）。2回続けて同じ所にいたら止まったとみなす */
  if (top !== w.at) { w.at = top; waitRest(w); return; }
  if (i === w.goal) { letGo(w); return; }
  /* はじいた勢いに負けて手前で止まったら、もう一度回す。それでも届かなければ、その場で合わせる */
  w.again = !w.again;
  scrollWheel(w, w.goal, w.again);
}

function dropRests(c) {
  Object.values(c.wheels).forEach((w) => { clearTimeout(w.settle); w.settle = 0; });
}

function setIdx(w, i) {
  w.idx = Math.max(0, Math.min(w.labels.length - 1, i));
  w.el.setAttribute('aria-valuenow', String(w.idx));
  w.el.setAttribute('aria-valuetext', w.labels[w.idx]);
}

/* 輪の値を隠した欄へ書く。日付がまだ空なら、輪に見えている日付も一緒に書く（時刻だけ選んで日付が空のまま、にしない） */
function commit(w) {
  const c = cur;
  if (!c) return;
  const f = fieldsOf(c.wrap);
  if (w.key === 'd' && f.d) f.d.value = ymdOf(c.first + w.idx);
  if (w.key === 'h' && f.h) f.h.value = HOURS[w.idx];
  if (w.key === 'm' && f.m) f.m.value = MINS[w.idx];
  if (w.key !== 'd' && f.d && !f.d.value && c.wheels.d) f.d.value = ymdOf(c.first + c.wheels.d.idx);
  syncDt(c.wrap);
}

function wireWheel(w) {
  w.el.addEventListener('scroll', () => {
    if (w.key === 'd' && cur && cur.rest && w.el.scrollTop / ITEM > w.items.length - 20) cur.rest();
    if (!w.raf) w.raf = requestAnimationFrame(() => paintWheel(w));
    waitRest(w);
  }, { passive: true });
  /* 自分で回し始めたら、行き先は忘れて、止まった所を値にする。マウスで押すだけでは輪は止まらないので、指とホイールだけを見る */
  w.el.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') letGo(w); }, { passive: true });
  w.el.addEventListener('wheel', (e) => { if (e.deltaY) letGo(w); }, { passive: true });
  /* 上か下の項目を押したら、そこまで回す */
  w.el.addEventListener('click', (e) => {
    const it = e.target.closest && e.target.closest('.wi');
    if (!it) return;
    const i = +it.dataset.i;
    if (i === w.idx) return;
    setIdx(w, i);
    commit(w);
    scrollWheel(w, i, true);
  });
  w.el.addEventListener('keydown', (e) => {
    if (w.key === 'd' && cur && cur.rest) cur.rest();
    const big = w.key === 'd' ? 7 : w.key === 'h' ? 6 : 10;
    const map = { ArrowUp: -1, ArrowDown: 1, PageUp: -big, PageDown: big };
    let to = null;
    if (e.key in map) to = w.idx + map[e.key];
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = w.labels.length - 1;
    else if (e.key === 'Enter') { e.preventDefault(); closeMenu('pick'); return; }
    if (to == null) return;
    e.preventDefault();
    setIdx(w, to);
    commit(w);
    scrollWheel(w, w.idx, false);
  });
}

/* ---------- すぐ選べるボタン ---------- */

/*
 * 締切は「今日／明日 23:59」「3日後」「1週間後」、予定は「明日 10:00」など、終わりの欄は開始の欄から数える。
 * 返すのは [文字, { day, hh, mm }]。day は日付の数
 */
function quickList(wrap, today) {
  const def = String(wrap.dataset.def || '00:00');
  const noTime = wrap.classList.contains('no-time');
  const t = (s) => (noTime ? '' : ' ' + s);
  const at = (day, hm) => ({ day, hh: hm.slice(0, 2), mm: hm.slice(3, 5) });
  const kind = String(wrap.dataset.quick || '');
  if (kind === 'due') {
    return [['今日' + t('23:59'), at(today, '23:59')], ['明日' + t('23:59'), at(today + 1, '23:59')], ['3日後', at(today + 3, def)], ['1週間後', at(today + 7, def)]];
  }
  if (kind.indexOf('end:') === 0) {
    const from = document.getElementById(kind.slice(4) + 'Wrap');
    const ff = from ? fieldsOf(from) : null;
    const s = ff && ff.d ? numOf(ff.d.value) : null;
    const base = s == null ? today : s;
    const sh = ff && ff.h ? +ff.h.value || 0 : 10;
    const sm = ff && ff.m ? ff.m.value || '00' : '00';
    const out = [['開始と同じ日' + t(def), at(base, def)]];
    if (!noTime) out.push(['開始の1時間後', sh < 23 ? { day: base, hh: p2(sh + 1), mm: sm } : { day: base + 1, hh: '00', mm: sm }]);
    out.push(['開始の翌日' + t(def), at(base + 1, def)]);
    return out;
  }
  return [['明日' + t(def), at(today + 1, def)], ['明後日' + t(def), at(today + 2, def)], ['1週間後' + t(def), at(today + 7, def)]];
}

/* 値を書いてから、輪を1つずつ順に回して見せる（ライブラリの「輪が順に回る」） */
function applyQuick(q) {
  const c = cur;
  if (!c) return;
  if (c.rest && q.day >= c.first + c.wheels.d.labels.length) c.rest();
  const f = fieldsOf(c.wrap);
  if (f.d) f.d.value = ymdOf(q.day);
  if (f.h && q.hh) f.h.value = q.hh;
  if (f.m && q.mm) f.m.value = q.mm;
  syncDt(c.wrap);
  const order = [['d', q.day - c.first], ['h', HOURS.indexOf(q.hh)], ['m', MINS.indexOf(q.mm)]];
  order.forEach(([k, i], n) => {
    const w = c.wheels[k];
    if (!w || i < 0) return;
    setIdx(w, i);
    /* 順番を待つ輪にも、行き先は先に渡す。前にはじいた勢いがまだ残っていて、待つ間に止まることがある */
    w.goal = w.idx;
    if (n === 0) scrollWheel(w, w.idx, true);
    else setTimeout(() => { if (cur === c) scrollWheel(w, w.idx, true); }, n * 90);
  });
}

/* ---------- 開く・閉じる ---------- */

export function openReel(btn) {
  const wrap = btn.closest('.dtf');
  if (!wrap) return null;
  const f = fieldsOf(wrap);
  const today = todayNum();
  const curDay = f.d ? numOf(f.d.value) : null;
  const pick = curDay == null ? today : curDay;
  /* 日付の輪は、今日と今の値を含めて、前は2か月・後ろは1年半。
     600日分を開くコマで並べると引っかかるので、後ろは先に40日だけ作り、残りはすぐあとに足す。
     前の日も後回しにすると、足したときに位置をずらすことになり、回している途中の輪が止まってしまう */
  const first = Math.min(today, pick) - 60;
  const end = Math.max(today, pick) + 540;
  const canDefer = canStage(document.body);
  const last = canDefer ? Math.min(end, pick + 40) : end;
  const days = [];
  for (let n = first; n <= last; n++) days.push(dayLabel(n, today));
  const hh = f.h ? f.h.value : '00';
  const mm = f.m ? f.m.value : '00';
  const hi = Math.max(0, HOURS.indexOf(hh)), mi = Math.max(0, MINS.indexOf(mm));
  const noTime = wrap.classList.contains('no-time');
  const quick = quickList(wrap, today);
  const optional = wrap.dataset.optional === '1';
  const content = html`<div class="reel${noTime ? ' no-time' : ''}">${wheelHtml('d', '日付', days, pick - first)}${!noTime && html`${wheelHtml('h', '時', HOURS, hi)}<span class="wcolon" aria-hidden="true">:</span>${wheelHtml('m', '分', MINS, mi)}`}<div class="wband" aria-hidden="true"></div></div><div class="rquick">${join(quick.map(([t], i) => html`<button type="button" class="rq" data-q="${i}">${t}</button>`))}</div><div class="rfoot">${(optional || curDay != null) && html`<button type="button" class="rclear">日付を消す</button>`}<button type="button" class="rdone">決定</button></div>`;
  const before = { d: f.d ? f.d.value : '', h: hh, m: mm };
  let focusRaf = 0;
  const el = openMenu(btn, content, {
    cls: 'reelmenu', role: 'dialog', label: noTime ? '日付を選ぶ' : '日時を選ぶ', minWidth: noTime ? 240 : 300, width: noTime ? 240 : 320,
    onClose: (reason) => {
      if (focusRaf) { cancelAnimationFrame(focusRaf); focusRaf = 0; }
      const c = cur;
      /* 自分で回した輪が止まるのを待っていたら、今見えている所を値にする。待たずに閉じると、回す前の時刻が残る */
      if (c && reason !== 'escape') Object.values(c.wheels).forEach((w) => { if (w.settle && w.goal == null) rest(w); });
      cur = null;
      if (!c) return;
      clearTimeout(c.restTimer);
      dropRests(c);
      Object.values(c.wheels).forEach((w) => { if (w.raf) cancelAnimationFrame(w.raf); });
      /* Esc は、開く前の値に戻す */
      if (reason === 'escape') {
        const g = fieldsOf(c.wrap);
        if (g.d) g.d.value = c.before.d;
        if (g.h) g.h.value = c.before.h;
        if (g.m) g.m.value = c.before.m;
        syncDt(c.wrap);
      }
    }
  });
  const wheels = {};
  el.querySelectorAll('.wheel').forEach((w) => {
    const key = w.dataset.w;
    const labels = key === 'd' ? days : key === 'h' ? HOURS : MINS;
    const o = { key, el: w, labels, items: Array.from(w.querySelectorAll('.wi')), idx: +w.getAttribute('aria-valuenow'), painted: new Set(), raf: 0, settle: 0, goal: null, at: null, again: false };
    wheels[key] = o;
  });
  const c = { wrap, btn, wheels, before, today, first, quick, rest: null, restTimer: 0 };
  if (last < end) {
    c.rest = () => {
      c.rest = null;
      clearTimeout(c.restTimer);
      const w = wheels.d;
      const frag = document.createDocumentFragment();
      for (let n = last + 1; n <= end; n++) {
        const d = document.createElement('div');
        d.className = 'wi';
        d.dataset.i = String(n - first);
        d.textContent = dayLabel(n, today);
        w.labels.push(d.textContent);
        w.items.push(d);
        frag.appendChild(d);
      }
      w.el.querySelector('.wtrack').appendChild(frag);
      w.el.setAttribute('aria-valuemax', String(w.labels.length - 1));
    };
    c.restTimer = setTimeout(() => { if (cur === c && c.rest) c.rest(); }, 260);
  }
  cur = c;
  el.addEventListener('click', (e) => {
    const t = e.target.closest && e.target.closest('button');
    if (!t || !cur) return;
    if (t.classList.contains('rq')) { applyQuick(cur.quick[+t.dataset.q][1]); return; }
    if (t.classList.contains('rdone')) { closeMenu('pick'); return; }
    if (t.classList.contains('rclear')) {
      const g = fieldsOf(cur.wrap);
      /* まだ回っている輪があると、閉じるときに日付が入り直してしまう */
      dropRests(cur);
      if (g.d) g.d.value = '';
      syncDt(cur.wrap);
      closeMenu('pick');
    }
  });
  const first0 = wheels.d && wheels.d.el;
  const focusIt = () => { if (first0 && first0.isConnected) { try { first0.focus({ preventScroll: true }); } catch (e) { /* 何もしない */ } } };
  if (canDefer) {
    /* opening クラス付与直後の同期スタイル再計算を避け、初回ペイント直前の rAF でスクロール位置・傾き・フォーカスをまとめて合わせる */
    focusRaf = requestAnimationFrame(() => {
      focusRaf = 0;
      if (cur !== c) return;
      Object.values(wheels).forEach((w) => { w.el.scrollTop = w.idx * ITEM; paintWheel(w); wireWheel(w); });
      focusIt();
    });
  } else {
    Object.values(wheels).forEach((w) => { scrollWheel(w, w.idx, false); wireWheel(w); });
    focusIt();
  }
  return el;
}

function onClick(e) {
  const btn = e.target.closest && e.target.closest('.dtf-btn');
  if (!btn) return;
  e.preventDefault();
  if (cur && cur.btn === btn && menuEl()) { closeMenu('pick'); return; }
  openReel(btn);
}

/** リールを動かす。返す関数で外す */
export function installReel() {
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
}
