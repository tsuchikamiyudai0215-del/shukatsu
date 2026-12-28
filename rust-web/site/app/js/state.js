/*
 * 画面の状態（表示中のページ・区分・絞り込み・開いている会社など）。
 * 表示中のページ・区分・絞り込みと、設定欄の開閉は端末に覚えておく。
 */
import * as storage from './storage.js';

/* 区分の並び。時期によって本選考を先に見たくなるので、入れ替えたかどうかを端末に覚えておく。
   TERMS は中身を入れ替えるだけにして、読み込んだ先からいつも同じ配列が見えるようにする */
const TERM_BASE = ['インターン', '本選考'];
export const TERMS = TERM_BASE.slice();
export const PAGES = ['list', 'pass'];

function applyTermOrder() {
  const order = storage.get('term_swap', '0') === '1' ? [TERM_BASE[1], TERM_BASE[0]] : TERM_BASE;
  TERMS.splice(0, TERMS.length, ...order);
}

export function swapTerms() {
  storage.set('term_swap', TERMS[0] === TERM_BASE[0] ? '1' : '0');
  applyTermOrder();
}

export const ui = {};

export function resetUi() {
  bindMedia();
  applyTermOrder();
  const saved = storage.getJson('ui', {});
  ui.page = PAGES.includes(saved.page) ? saved.page : 'list';
  /* 前の名前（夏インターン）で覚えていても、今の名前に読み替えて開く */
  const term = saved.term ? Domain.termOf(saved.term) : '';
  ui.term = TERMS.includes(term) ? term : TERMS[0];
  ui.filt = typeof saved.filt === 'string' ? saved.filt : 'all';
  ui.openId = null;         // 詳細を開いている会社の id
  ui.tab = 'info';
  ui.setOpen = storage.get('set_open', '0') === '1';
  ui.endOpen = false;
  ui.skipOpen = false;
  ui.openInChrome = storage.get('chrome', '0') === '1';
}

export function saveUi() {
  storage.setJson('ui', { page: ui.page, term: ui.term, filt: ui.filt });
}

export function setSetOpen(on) {
  ui.setOpen = !!on;
  storage.set('set_open', on ? '1' : '0');
}

export function setOpenInChrome(on) {
  ui.openInChrome = !!on;
  storage.set('chrome', on ? '1' : '0');
}

/* 段階の候補。自分で足した名前は端末に覚えておき、次から候補に出す */
export function stagePalette() {
  const list = Domain.STAGE_CANDIDATES.slice();
  storage.getJson('stages', []).forEach((s) => { if (s && !list.includes(s)) list.push(s); });
  return list;
}

/* 予定の種別の候補。自分で入れた名前は端末に覚えておき、次から候補に出す */
export function eventKindPalette() {
  const list = Domain.EVENT_KINDS.slice();
  storage.getJson('ev_kinds', []).forEach((s) => { if (s && !list.includes(s)) list.push(s); });
  return list;
}

export function rememberEventKind(name) {
  const a = storage.getJson('ev_kinds', []);
  if (name && !Domain.EVENT_KINDS.includes(name) && !a.includes(name)) { a.push(name); storage.setJson('ev_kinds', a); }
}

export function rememberStage(name) {
  const a = storage.getJson('stages', []);
  if (name && !a.includes(name)) { a.push(name); storage.setJson('stages', a); }
}

/* 画面の幅は matchMedia の change で覚えておく。DOM を書き換えた直後に window.innerWidth を読むと
   ブラウザがレイアウトを計算し直してしまうため。jsdom など matchMedia の無い環境では innerWidth を使う */
let mqWide = null;
let wide = false;
let onMqWide = null;
let mqTwo = null;
let twoCol = false;
let onMqTwo = null;

function watchMq(query, onChange) {
  const mq = window.matchMedia(query);
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else if (mq.addListener) mq.addListener(onChange);
  return mq;
}

function unwatchMq(mq, onChange) {
  if (!mq || !onChange) return;
  if (mq.removeEventListener) mq.removeEventListener('change', onChange);
  else if (mq.removeListener) mq.removeListener(onChange);
}

function bindMedia() {
  unbindMedia();
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  onMqWide = (e) => { wide = e.matches; };
  mqWide = watchMq('(min-width: 1000px)', onMqWide);
  wide = mqWide.matches;
  onMqTwo = (e) => { twoCol = e.matches; };
  mqTwo = watchMq('(min-width: 820px)', onMqTwo);
  twoCol = mqTwo.matches;
}

export function unbindMedia() {
  unwatchMq(mqWide, onMqWide);
  unwatchMq(mqTwo, onMqTwo);
  mqWide = mqTwo = onMqWide = onMqTwo = null;
}

export function isWide() {
  if (mqWide) return wide;
  return window.innerWidth >= 1000;
}

/* 記録タブが2列になる幅（app.css の @media (min-width:820px) と合わせる） */
export function isTwoCol() {
  if (mqTwo) return twoCol;
  return window.innerWidth >= 820;
}

/* 「視差を減らす」を毎回その場で読む。途中で設定を変えても、次の動きから従う */
export function reduced() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
