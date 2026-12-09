/*
 * 起動と画面の切り替え。
 *
 * クリックなどは document で1か所にまとめて受け、data-act の名前で処理を選ぶ。
 * HTML に onclick を書かないので、画面の文字列から処理が動くことはない。
 * start() で始め、戻り値の関数で止める（テストで何度も起動し直すため）。
 */
import { html, setHtml } from './html.js';
import { ui, resetUi, saveUi, TERMS, swapTerms, isWide, unbindMedia } from './state.js';
import * as store from './store.js';
import { hasConfig, clearConfig, note, netlog, abortStale } from './api.js';
import { resetLogos, hydrate, logoLoaded, logoFailed, onLogoChange, importLegacyManual, collectLogos } from './logo.js';
import { toast, staleShow, staleHide, busy, clearNoticeTimers } from './ui/notice.js';
import { initSheet, closeSheet, closeThen, dropSheet, isSheetOpen } from './ui/sheet.js';
import { attachLiquid } from './ui/liquid.js';
import { renderList, tickHero, applyFilter, resetListCache } from './views/list.js';
import { renderPassport, resetPassportCache } from './views/passport.js';
import { renderDetail, openDetail, closeDetail, sideEmpty, detailShown, detailActions, detailChanges, onDetailRerender, onToggle } from './views/detail.js';
import { openAdd, suggest, addActions, resetAdd } from './views/add.js';
import { openSearch, searchRun } from './views/search.js';
import { renderSetup, renderConnecting, readSetup } from './views/setup.js';
import { isEditing } from './views/fields.js';

let cleanups = [];
let booted = false;
let detailDirty = false;
/* スマホでシートを開いている間や記録タブを見ている間に、一覧の描き直しを見送ったか。戻ったときに作り直す */
let listDirty = false;
/* 記録タブへ移るときに一覧の要素を退避しておく。変わっていなければ戻るときにそのまま使い回す */
let listStash = null;
/* 一覧へ戻るときに記録タブの要素も退避しておく。データや通信記録が変わっていなければ使い回す */
let passDirty = false;
let passStash = null;
let enterTimer = 0;
let lastFetch = 0;

function jstDay() {
  return Math.floor((Date.now() + 9 * 3600000) / 86400000);
}

function netlogSig() {
  const log = netlog();
  const last = log.length ? log[log.length - 1] : null;
  return log.length + ':' + (last ? last.t + '|' + last.what + '|' + last.result : '');
}

function dropStashes() {
  listDirty = true;
  listStash = null;
  passDirty = true;
  passStash = null;
}

function listen(target, type, fn, opts) {
  target.addEventListener(type, fn, opts);
  cleanups.push(() => target.removeEventListener(type, fn, opts));
}

// ============================================================
// 描く
// ============================================================

function hideSplash() {
  if (booted) return;
  booted = true;
  const el = document.getElementById('splash');
  if (el) { el.classList.add('gone'); setTimeout(() => el.remove(), 340); }
}

function ensureShell() {
  if (document.getElementById('view')) return;
  setHtml(document.getElementById('app'), html`<div id="segHost"><div class="seg" id="seg"><span class="pill"></span>${TERMS.map((t, i) => html`<button id="sg${i}" data-act="term" data-v="${i}"><span>${t}</span><span class="sgn"></span></button>`)}</div></div><div id="view"></div>`);
  const dock = document.getElementById('tabbar');
  if (dock) dock.style.display = '';
  attachLiquid(document.getElementById('seg'), ['sg0', 'sg1'], (i) => setTerm(i), (i) => ui.term === TERMS[i]);
  attachLiquid(dock, ['tb-list', 'tb-pass'], (i) => setPage(i === 0 ? 'list' : 'pass'), (i) => (i === 0) === (ui.page === 'list'));
}

function syncPills(companies) {
  const dock = document.getElementById('tabbar');
  if (dock) {
    dock.classList.toggle('p1', ui.page !== 'list');
    const a = document.getElementById('tb-list'), b = document.getElementById('tb-pass');
    if (a) a.classList.toggle('on', ui.page === 'list');
    if (b) b.classList.toggle('on', ui.page === 'pass');
  }
  const seg = document.getElementById('seg');
  if (!seg) return;
  const all = companies || store.companies();
  const counts = [0, 0];
  for (let i = 0; i < all.length; i++) {
    const tm = Domain.termOf(all[i].term);
    if (tm === TERMS[0]) counts[0]++;
    else if (tm === TERMS[1]) counts[1]++;
  }
  TERMS.forEach((t, i) => {
    const b = document.getElementById('sg' + i);
    if (!b) return;
    b.classList.toggle('on', ui.term === t);
    /* 並びを入れ替えたときも、ボタンを作り直さずに名前だけ差し替える（同じ値なら触らない） */
    const sp = b.querySelector('span');
    if (sp && sp.textContent !== t) sp.textContent = t;
    const sn = b.querySelector('.sgn');
    const cStr = String(counts[i]);
    if (sn && sn.textContent !== cStr) sn.textContent = cStr;
  });
  seg.classList.toggle('i1', ui.term === TERMS[1]);
}

function enter() {
  const el = document.getElementById('view');
  if (!el) return;
  /* 付け直しのために見た目の計算を強制しない（offsetWidth を読まない）。一覧は作り直したばかりの要素なので、
     クラスが付いたままでも動きは最初から流れる。前の切り替えのタイマーは止め、新しい動きの途中で外れないようにする */
  clearTimeout(enterTimer);
  el.classList.add('enter');
  /* 動く最初の10枚は 9 × 18ms ＋ 280ms ≒ 0.45 秒で終わる。終わったらすぐ外して、動いている間だけ作った層を早く手放す */
  enterTimer = setTimeout(() => el.classList.remove('enter'), 600);
}

/* 画面全体を描き直す。入力中は詳細だけ描き直しを待たせ、入力が終わってから描く */
function renderAll(pageChanged) {
  if (!hasConfig()) { renderSetup(); return; }
  const all = store.companies();
  /* 自動のロゴ探しより先に、旧版で手で入れたロゴを写しておく（写すのは最初の1回だけ） */
  importLegacyManual(all);
  ensureShell();
  syncPills(all);
  /* 切り替えの直後（0.6秒ほど）に保存などで描き直すと、入場の動きがもう一度流れる。切り替え以外では先に外す */
  if (!pageChanged) { clearTimeout(enterTimer); const v = document.getElementById('view'); if (v) v.classList.remove('enter'); }
  /* スマホで詳細などを開いている間は、後ろの見えない一覧を描き直さない。保存のたびに60社分を描き直すと、手前の操作が引っかかる。
     見送ったことを覚えておき、閉じたときに1回だけ描き直す（closedSheet） */
  const view = document.getElementById('view');
  const hidden = !pageChanged && !isWide() && isSheetOpen() && view;
  if (hidden) dropStashes();
  else if (ui.page === 'pass') {
    /* 記録タブへ移るとき、今見ている一覧が最新なら要素ごと退避しておく。
       記録タブを見ている間に保存や更新が来たら退避を捨て、戻るときに作り直す */
    if (pageChanged && !listDirty && view && view.querySelector('.lanes')) {
      collectLogos(view);
      const lanes = view.querySelector('.lanes');
      if (lanes) lanes.classList.remove('filt-in', 'filt-in-b');
      const frag = document.createDocumentFragment();
      while (view.firstChild) frag.appendChild(view.firstChild);
      listStash = { frag, term: ui.term, next: view.dataset.next || '' };
    } else if (!pageChanged) {
      listDirty = true;
      listStash = null;
      passDirty = true;
      passStash = null;
    }
    const canReusePass = pageChanged && !passDirty && passStash && passStash.term === ui.term
      && passStash.day === jstDay() && passStash.logSig === netlogSig() && view;
    passDirty = false;
    if (canReusePass) {
      view.replaceChildren(passStash.frag);
      passStash = null;
    } else {
      passStash = null;
      renderPassport();
    }
  } else {
    if (pageChanged && !passDirty && view && view.querySelector('.pwrap')) {
      const frag = document.createDocumentFragment();
      while (view.firstChild) frag.appendChild(view.firstChild);
      passStash = { frag, term: ui.term, day: jstDay(), logSig: netlogSig() };
    } else if (!pageChanged) {
      passDirty = true;
      passStash = null;
    }
    const nextAt = listStash && listStash.next ? parseInt(listStash.next, 10) : 0;
    const expired = !!(nextAt && nextAt <= Date.now());
    const canReuse = !listDirty && listStash && listStash.term === ui.term && !expired && view;
    listDirty = false;
    if (canReuse) {
      view.replaceChildren(listStash.frag);
      view.dataset.next = listStash.next;
      listStash = null;
      tickHero(() => { if (!isEditing()) renderAll(); });
    } else {
      listStash = null;
      renderList(() => { if (!isEditing()) renderAll(); });
    }
  }
  if (pageChanged) enter();
  if (ui.openId) {
    if (!store.company(ui.openId)) { ui.openId = null; if (isWide()) sideEmpty(); else if (isSheetOpen()) closeSheet(); }
    else if (detailShown() || isWide()) {
      if (isEditing() && editingInDetail()) detailDirty = true; else renderDetail();
    }
  } else if (isWide()) sideEmpty();
  hydrate(all);
}

function editingInDetail() {
  /* 選考ルートの行をつかんでいる間は、詳細を描き直すと行が消えて指から外れる */
  if (document.body.classList.contains('route-dragging')) return true;
  const a = document.activeElement;
  return !!(a && a.closest && a.closest('#side, #sheet .card.detail'));
}

function setTerm(i) {
  ui.term = TERMS[i];
  dropStashes();
  saveUi();
  window.scrollTo(0, 0);
  renderAll(true);
}

function setPage(p) {
  ui.page = p;
  saveUi();
  window.scrollTo(0, 0);
  renderAll(true);
}

// ============================================================
// 読み込み
// ============================================================

/* アプリに戻ってから最新を取りに行くまでの間 */
const RESUME_WAIT_MS = 800;
/* アプリに戻ったときに取り直すのは、前に取ってからこれだけたっているときだけ */
const RESUME_FETCH_MS = 180000;

/* 取りに行っている最中なら、もう1本は出さずに同じ結果を待つ（戻るたびに重ねて出すと、混んでいる GAS をさらに詰まらせる） */
let refreshing = null;

function refresh(quiet) {
  if (!refreshing) refreshing = refreshOnce(quiet).finally(() => { refreshing = null; });
  else if (!quiet) staleShow();
  return refreshing;
}

async function refreshOnce(quiet) {
  if (!quiet) staleShow();
  try {
    await store.refresh();
    lastFetch = Date.now();
    staleHide();
    /* 前に「取り消す」の待ち時間中に閉じて、送れなかった操作があれば送り直す */
    const n = store.replayOutbox();
    if (n) note('送り直し', n + '件');
    return true;
  } catch (e) {
    /* 鍵が違うと言われても、一覧が出ているなら消さない。接続設定へ移るのは、出すものが何も無いときだけ */
    if (e.unauthorized && !store.companies().length) { renderSetup(e.message); return false; }
    /* アプリに戻ったときの裏の取り直しは、一覧が出ていれば黙って次の機会に回す。
       スマホは戻った直後につながっていないことが多く、そのたびに赤い知らせを出すとうるさい */
    if (quiet &&!e.unauthorized && store.companies().length) { lastFetch = 0; return false; }
    staleShow(e.unauthorized ? '鍵が違うと言われました。記録タブの下の「接続先を変える」から確かめてください。' : '最新を取得できませんでした。');
    return false;
  }
}

function showLoadError(e) {
  hideSplash();
  setHtml(document.getElementById('app'), html`<div style="color:var(--dim);font-size:13px;line-height:1.9;padding:40px 0">読み込めませんでした。<br>${e && e.message ? e.message : ''}<br><br><button class="gh" data-act="reload">再読み込み</button><button class="gh" style="margin-left:8px" data-act="setup-open">接続設定</button></div>`);
}

async function boot() {
  if (!hasConfig()) { note('起動', '接続設定なし'); hideSplash(); renderSetup(); return; }
  /* 端末に残っている分を先に出し、裏で最新を取る */
  const cached = store.loadCache();
  note('起動', cached ? '控え ' + store.companies().length + '社' : '控えなし');
  if (cached) {
    hideSplash();
    renderAll(true);
    await refresh(false);
    return;
  }
  /* 控えが無いと、返事が来るまで読み込みの画面のまま。遅いときは、待っていることと「再読み込み」を出す */
  const slow = setTimeout(() => {
    const more = document.getElementById('splashMore');
    if (more && !booted) setHtml(more, html`<div>サーバーの返事を待っています。</div><button class="gh" data-act="reload">再読み込み</button>`);
  }, SLOW_MS);
  try {
    await store.refresh();
    lastFetch = Date.now();
    hideSplash();
    renderAll(true);
  } catch (e) {
    if (e.unauthorized) { hideSplash(); renderSetup(e.message); return; }
    showLoadError(e);
  } finally {
    clearTimeout(slow);
  }
}

/* 読み込みの画面に「再読み込み」を出すまでの間 */
let SLOW_MS = 6000;
/* テストで縮めるため */
export function setSlowWait(ms) { SLOW_MS = ms; }

async function connect() {
  const { err, changed } = readSetup();
  if (err) { renderSetup(err, true); return; }
  if (changed) {
    /* 別のシートにつなぎ直した。前のシートの会社は id が違うので、手元から捨てる */
    store.clearData();
    resetLogos();
    ui.openId = null;
    dropStashes();
  }
  renderConnecting();
  try {
    await store.refresh();
    lastFetch = Date.now();
    setHtml(document.getElementById('app'), html``);
    renderAll(true);
  } catch (e) {
    renderSetup(e.message || '接続できませんでした。');
  }
}

// ============================================================
// 操作
// ============================================================

const actions = Object.assign({
  open: (el) => openDetail(el.dataset.id),
  term: (el) => setTerm(+el.dataset.v),
  'swap-terms': () => { swapTerms(); dropStashes(); renderAll(); toast(TERMS[0] + 'を先に並べました。', true); },
  page: (el) => setPage(el.dataset.v),
  search: () => openSearch(),
  add: () => { if (!isWide()) ui.openId = null; openAdd(); },
  filt: (el) => {
    const k = el.dataset.v;
    const prev = ui.filt;
    ui.filt = ui.filt === k && k !== 'all' ? 'all' : k;
    saveUi();
    /* 終了・見送りの欄は絞り込みで開け閉めが変わるので、出入りするときは組み直す */
    const shut = (f) => (f === 'end' && !ui.endOpen) || (f === 'skip' && !ui.skipOpen);
    if (shut(ui.filt) || shut(prev)) { renderAll(); applyFilter(); return; }
    applyFilter();
  },
  'toggle-lane': (el) => {
    /* 絞り込み中はその欄しか無いので、閉じさせない */
    if (ui.filt === el.dataset.v) return;
    if (el.dataset.v === 'end') ui.endOpen = !ui.endOpen; else ui.skipOpen = !ui.skipOpen;
    renderAll();
    applyFilter();
  },
  pick: (el) => {
    const id = el.dataset.id;
    closeThen(() => {
      const c = store.company(id);
      if (!c) return;
      ui.term = Domain.termOf(c.term);
      saveUi();
      ui.openId = id;
      ui.tab = 'info';
      renderAll(true);
      renderDetail();
    });
  },
  setup: () => connect(),
  'setup-open': () => { ui.openId = null; dropStashes(); dropSheet(); renderSetup('', true); },
  'setup-cancel': () => {
    setHtml(document.getElementById('app'), html``);
    renderAll(true);
  },
  reload: () => window.location.reload(),
  'reset-cfg': () => {
    if (!window.confirm('接続設定を消して、やり直しますか。')) return;
    clearConfig();
    store.clearData();
    ui.openId = null;
    dropStashes();
    renderSetup();
  }
}, detailActions, addActions);

function onClick(e) {
  const el = e.target.closest ? e.target.closest('[data-act]') : null;
  if (!el) return;
  const name = el.dataset.act;
  if (!Object.prototype.hasOwnProperty.call(actions, name)) return;
  if (name !== 'open') e.stopPropagation();
  e.preventDefault();
  try {
    const r = actions[name](el, e);
    if (r && r.catch) r.catch((err) => { busy(false); toast(err.message || 'うまくいきませんでした。'); });
  } catch (err) {
    toast(err.message || 'うまくいきませんでした。');
  }
}

function onInput(e) {
  const k = e.target.dataset && e.target.dataset.input;
  if (k === 'suggest') suggest(e.target.value);
  if (k === 'search') searchRun(e.target.value);
}

function onChange(e) {
  const k = e.target.dataset && e.target.dataset.change;
  if (k && Object.prototype.hasOwnProperty.call(detailChanges, k)) detailChanges[k](e.target);
}

function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'Escape') {
    if (isSheetOpen()) closeSheet();
    else if (isWide() && ui.openId) closeDetail();
    return;
  }
  const k = e.target.dataset && e.target.dataset.enter;
  if (e.key !== 'Enter' || !k || e.isComposing) return;
  e.preventDefault();
  if (k === 'search-first') {
    const f = document.querySelector('#qres button');
    if (f) f.click();
  } else if (Object.prototype.hasOwnProperty.call(actions, k)) {
    actions[k](e.target, e);
  }
}

/* 保存の失敗は、理由をそのまま出す。何が起きたか分からないと直しようがないので */
function onStoreError(e) {
  if (e.good) toast(e.message, true);
  else if (e.conflict || e.warning) toast(e.message);
  else toast('保存できませんでした：' + e.message);
}

// ============================================================
// 引っ張って更新・キーボード・画面の幅
// ============================================================

function pullToRefresh() {
  let y0 = 0, x0 = 0, pulling = false, dist = 0, locked = false, shown = false, lastScroll = 0, raf = 0, resetTimer = 0;
  const el = () => document.getElementById('ptr');
  /* 指の動きは1コマに何回も届く。そのたびに書くと無駄なので、次の描画の前に1回だけ、そのときの距離で書く */
  const draw = () => {
    raf = 0;
    if (!pulling) return;
    const p = el(); if (!p) return;
    shown = true;
    const t = Math.min(1, dist / 90);
    p.style.opacity = t.toFixed(2);
    p.style.transform = 'translate3d(-50%,' + Math.min(56, dist * 0.6) + 'px,0) scale(' + (0.7 + t * 0.3).toFixed(2) + ')';
    const ring = p.querySelector('.ptrRing');
    if (ring) ring.style.transform = 'rotate(' + dist * 3 + 'deg)';
  };
  const reset = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (!shown) return;
    shown = false;
    const p = el(); if (!p) return;
    p.classList.remove('spin');
    p.style.transition = 'opacity .3s var(--ease),transform .5s var(--spring)';
    p.style.opacity = '0';
    p.style.transform = 'translate3d(-50%,-40px,0) scale(.7)';
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { p.style.transition = ''; }, 520);
  };
  listen(window, 'scroll', () => { lastScroll = Date.now(); }, { passive: true });
  listen(document, 'touchstart', (e) => {
    pulling = false; locked = false;
    if (isSheetOpen() || window.scrollY > 0 || Date.now() - lastScroll < 350 || e.touches.length !== 1) return;
    if (e.target.closest && e.target.closest('.chiprow,.tabbar,.seg,.tab-pane,#side')) return;
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
    pulling = true; dist = 0;
  }, { passive: true });
  listen(document, 'touchmove', (e) => {
    if (!pulling) return;
    if (e.touches.length !== 1) { pulling = false; reset(); return; }
    const dy = e.touches[0].clientY - y0, dx = e.touches[0].clientX - x0;
    if (!locked) {
      if (Math.abs(dx) > Math.abs(dy)) { pulling = false; return; }
      if (Math.abs(dy) < 8) return;
      if (dy <= 0 || window.scrollY > 0) { pulling = false; return; }
      locked = true;
    }
    dist = dy;
    if (dist <= 0 || window.scrollY > 0) { pulling = false; reset(); return; }
    if (!raf) raf = requestAnimationFrame(draw);
  }, { passive: true });
  listen(document, 'touchend', async () => {
    if (!pulling) return;
    pulling = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    /* 普通のタップなど、リングを一度も動かしていないときは reset でスタイルを書き換えない */
    if (!(dist > 110 && locked && hasConfig())) { reset(); return; }
    const p = el();
    if (p) { shown = true; p.classList.add('spin'); p.style.opacity = '1'; p.style.transform = 'translate3d(-50%,40px,0) scale(1)'; }
    if (await refresh(true)) toast('最新に更新しました。', true);
    reset();
  }, { passive: true });
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); clearTimeout(resetTimer); });
}

/*
 * キーボードの高さを --kb に入れる。iPhone は、スクロールでアドレスバーが縮んだり伸びたりするたびにも
 * visualViewport の resize・scroll が続けて届く。そのたびに html の変数を書き換えると、ページ全体の見た目を
 * 計算し直すことになり、スクロールが重くなる。文字を入れる欄にいるときだけ測り、値が変わったときだけ書く
 */
function keyboardWatch() {
  const vv = window.visualViewport;
  if (!vv) return;
  let last = -1;
  const apply = () => {
    const a = document.activeElement;
    const typing = !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    const gap = typing ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    if (gap === last) return;
    last = gap;
    document.documentElement.style.setProperty('--kb', gap + 'px');
    document.body.classList.toggle('kb-open', gap > 120);
  };
  listen(vv, 'resize', apply);
  listen(vv, 'scroll', apply);
  /* 欄から出たら、キーボードの分を戻す（キーボードが閉じる動きのあとに測り直す） */
  listen(document, 'focusin', apply);
  listen(document, 'focusout', () => setTimeout(apply, 0));
  apply();
}

// ============================================================
// 始める・止める
// ============================================================

/* シートを閉じたあと。開いている間に一覧が変わっていなければ作り直さない（見るだけ・ID のコピーだけで閉じたとき、
   60社分を作り直すと戻った直後のスクロールが止まる）。止めていた秒読みと、その間に過ぎた締切の組み直しだけ追いつく */
function closedSheet() {
  if (!isWide()) ui.openId = null;
  if (listDirty || !document.getElementById('view')) { listDirty = false; renderAll(); return; }
  syncPills();
  if (ui.page === 'list') tickHero(() => { if (!isEditing()) renderAll(); });
}

export function start() {
  cleanups = [];
  booted = false;
  detailDirty = false;
  listDirty = false;
  listStash = null;
  passDirty = false;
  passStash = null;
  resetListCache();
  resetPassportCache();
  clearTimeout(enterTimer);
  refreshing = null;
  resetUi();
  store.resetStore();
  resetLogos();
  resetAdd();
  /* iPhone（Chrome も中身は WebKit）だけ、見た目の軽くし方を変える。iPad は Mac のふりをするので、指で触れる数で見分ける */
  const nav = window.navigator;
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  document.documentElement.classList.toggle('ios', ios);

  /* 最初の描画は boot が行う。それより後の変化だけをここで描き直す */
  store.onChange(() => { if (hasConfig() && document.getElementById('view')) renderAll(); });
  store.onError(onStoreError);
  onLogoChange(() => renderAll());
  /* 入場の動きを見せるのは、区分が切り替わるとき（本選考への引き継ぎ）だけ */
  onDetailRerender((changed) => renderAll(!!changed));
  cleanups.push(initSheet(closedSheet));

  listen(document, 'click', onClick);
  listen(document, 'input', onInput);
  listen(document, 'change', onChange);
  listen(document, 'keydown', onKey);
  listen(document, 'toggle', onToggle, true);
  /* ロゴの読み込み。img の load と error は泡立たないので、捕まえる側で受ける */
  listen(document, 'load', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.logo')) logoLoaded(e.target); }, true);
  listen(document, 'error', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.logo')) logoFailed(e.target); }, true);
  /* 入力が終わったら、待たせていた詳細の描き直しをする */
  listen(document, 'focusout', () => setTimeout(() => {
    if (detailDirty && !isEditing()) { detailDirty = false; if (ui.openId) renderDetail(true); }
  }, 0));
  /* 画面を離れるときは、待たせている保存を送り切る */
  listen(document, 'visibilitychange', () => {
    if (document.hidden) { store.flush(true); return; }
    /* 裏にいる間に止まっていた通信は、時計も止まっていて打ち切られていない。ここで打ち切ってやり直させる */
    abortStale();
    if (!isEditing() && hasConfig() && document.getElementById('view')) {
      renderAll();
      /* 戻った直後は、スマホの通信がまだつながっていないことが多い。少し置いてから取りに行く。
         使うのは本人だけで、ほかの端末で変えることは少ないので、前に取ってから3分たっていなければ取り直さない（通信を減らす） */
      if (Date.now() - lastFetch > RESUME_FETCH_MS) setTimeout(() => { if (!document.hidden) refresh(true); }, RESUME_WAIT_MS);
    }
  });
  listen(window, 'pagehide', () => store.flush(true));
  let wasWide = isWide();
  listen(window, 'resize', () => {
    syncPills();
    if (isWide() === wasWide) return;
    wasWide = isWide();
    dropStashes();
    resetPassportCache();
    dropSheet();
    renderAll(true);
  });
  pullToRefresh();
  keyboardWatch();

  /* スマホで詳細などを開いている間は、見えない一覧を数え直さない。1秒ごとに後ろが描き変わると、手前の操作がカクつく。
     閉じれば次の1秒で追いつき、その間に過ぎた締切もそこで組み直す */
  const timer = setInterval(() => {
    if (ui.page !== 'list' || (isSheetOpen() && !isWide())) return;
    tickHero(() => { if (!isEditing()) renderAll(); });
  }, 1000);
  cleanups.push(() => clearInterval(timer));

  const ready = boot();
  return {
    ready,
    stop() {
      clearTimeout(enterTimer);
      unbindMedia();
      cleanups.forEach((fn) => { try { fn(); } catch (e) { /* 何もしない */ } });
      cleanups = [];
      store.resetStore();
      resetAdd();
      clearNoticeTimers();
    }
  };
}

/* 画面の幅によるつまみの位置合わせ（読み込み直後はボタンの幅が確定していないことがある） */
export function settlePills() {
  syncPills();
  setTimeout(syncPills, 80);
  setTimeout(syncPills, 300);
}
