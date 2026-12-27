/*
 * 起動と画面の切り替え。
 *
 * クリックなどは document で1か所にまとめて受け、data-act の名前で処理を選ぶ。
 * HTML に onclick を書かないので、画面の文字列から処理が動くことはない。
 * start() で始め、戻り値の関数で止める（テストで何度も起動し直すため）。
 */
import { html, setHtml } from './html.js';
import { ui, resetUi, saveUi, TERMS, swapTerms, isWide, unbindMedia, setSetOpen } from './state.js';
import * as store from './store.js';
import { hasConfig, clearConfig, note, netlogRaw, abortStale } from './api.js';
import { resetLogos, hydrate, logoLoaded, logoFailed, onLogoChange, importLegacyManual, collectLogos, markReadyLogos, lockExternalImages } from './logo.js';
import { initPrefs, isLocal, externalOn, setMode, welcomed, welcomeUnset, setWelcomed, syncEnabled } from './prefs.js';
import * as storage from './storage.js';
import * as localDb from './local/db.js';
import { toast, staleShow, staleHide, stalePull, stalePullEnd, spinHide, busy, isBusy, clearNoticeTimers } from './ui/notice.js';
import { initSheet, closeSheet, closeThen, dropSheet, isSheetOpen } from './ui/sheet.js';
import { attachLiquid } from './ui/liquid.js';
import { attachPressGlow } from './ui/glow.js';
import { renderList, tickHero, applyFilter, syncCollapsibleLane, resetListCache } from './views/list.js';
import { isEditing } from './ui/editing.js';

/* 詳細・追加・検索・接続設定・記録・入力補助は、最初の一覧を描く瞬間には使わない。
   一覧を出してガラスの初回描画が終わった直後に裏で読み込んでおき、起動時の通信とスクリプト解釈を軽くする */
let detailMod = null, detailLoading = null;
let addMod = null, addLoading = null;
let searchMod = null, searchLoading = null;
let setupMod = null, setupLoading = null;
let dataMod = null, dataLoading = null;
let passMod = null, passLoading = null;
let dialogMod = null, dialogLoading = null;
let popoverMod = null, popoverLoading = null;
let uiMods = null, uiLoading = null;
let syncMod = null, syncLoading = null;
let syncWiredGen = 0;
let runGen = 0;

/* 読み込みに失敗したら控えを空に戻し、次に押したときにもう一度読みに行く。
   残したままだと、圏外で一度失敗しただけで再読み込みするまで開けなくなる */
function retryable(p, reset) {
  return p.catch((e) => { reset(); throw e; });
}

/* 選ぶ欄や日時のリールを使う画面は、その部品が付いてから開く。先に開くと、欄を押しても何も出ない */
function withUi(loading) {
  return Promise.all([loading, installDeferredUi(runGen)]).then(([m]) => m);
}

function loadDetail() {
  if (detailMod) return Promise.resolve(detailMod);
  if (!detailLoading) {
    detailLoading = retryable(withUi(import('./views/detail.js')).then((m) => {
      detailMod = m;
      m.onDetailRerender((changed) => renderAll(!!changed));
      Object.assign(actions, m.detailActions);
      return m;
    }), () => { detailLoading = null; });
  }
  return detailLoading;
}

function loadAdd() {
  if (addMod) return Promise.resolve(addMod);
  if (!addLoading) {
    addLoading = retryable(withUi(import('./views/add.js')).then((m) => {
      addMod = m;
      Object.assign(actions, m.addActions);
      return m;
    }), () => { addLoading = null; });
  }
  return addLoading;
}

function loadSearch() {
  if (searchMod) return Promise.resolve(searchMod);
  if (!searchLoading) searchLoading = retryable(import('./views/search.js').then((m) => { searchMod = m; return m; }), () => { searchLoading = null; });
  return searchLoading;
}

function loadSetup() {
  if (setupMod) return Promise.resolve(setupMod);
  if (!setupLoading) setupLoading = retryable(import('./views/setup.js').then((m) => { setupMod = m; return m; }), () => { setupLoading = null; });
  return setupLoading;
}

function loadPassport() {
  if (passMod) return Promise.resolve(passMod);
  if (!passLoading) passLoading = retryable(import('./views/passport.js').then((m) => (passMod = m)), () => { passLoading = null; });
  return passLoading;
}

function loadDialog() {
  if (dialogMod) return Promise.resolve(dialogMod);
  if (!dialogLoading) dialogLoading = retryable(import('./ui/dialog.js').then((m) => (dialogMod = m)), () => { dialogLoading = null; });
  return dialogLoading;
}

function loadPopover() {
  if (popoverMod) return Promise.resolve(popoverMod);
  if (!popoverLoading) popoverLoading = retryable(import('./ui/popover.js').then((m) => (popoverMod = m)), () => { popoverLoading = null; });
  return popoverLoading;
}

function loadUiMods() {
  if (uiMods) return Promise.resolve(uiMods);
  if (!uiLoading) {
    uiLoading = retryable(
      Promise.all([import('./ui/select.js'), import('./ui/reel.js'), import('./ui/fieldfx.js'), loadPopover()])
        .then(([sel, reel, ffx]) => (uiMods = { sel, reel, ffx })),
      () => { uiLoading = null; }
    );
  }
  return uiLoading;
}

let deferredUiInstalledGen = 0;
function installDeferredUi(gen) {
  return loadUiMods().then((u) => {
    if (gen !== runGen || deferredUiInstalledGen === gen) return;
    deferredUiInstalledGen = gen;
    cleanups.push(u.sel.installSelect(), u.reel.installReel(), u.ffx.installFieldFx());
  });
}

/* 同期（sync/engine.js と e2ee.js）は同期を使っていない起動では初回描画後に裏で読み込み、起動時の解釈を軽くする */
function loadSync() {
  if (syncMod) return Promise.resolve(syncMod);
  if (!syncLoading) syncLoading = retryable(import('./sync/engine.js').then((m) => (syncMod = m)), () => { syncLoading = null; });
  return syncLoading;
}
function wireSync(m, gen) {
  if (!m || gen !== runGen || syncWiredGen === gen) return m;
  syncWiredGen = gen;
  m.onStatus(syncAcct);
  m.onRemoteChange(() => { store.refresh().catch(() => {}); });
  /* 止まっている印は読み込む前には分からないので、ここで付け直す */
  syncAcct();
  return m;
}
function ensureSync() {
  const gen = runGen;
  if (syncMod) return Promise.resolve(wireSync(syncMod, gen));
  return loadSync().then((m) => wireSync(m, gen));
}

/* 「アカウント」と最初の画面。めったに開かないので、要るときに読み込む */
function loadData() {
  if (dataMod) { ensureSync().catch(() => {}); return Promise.resolve(dataMod); }
  if (!dataLoading) {
    dataLoading = retryable(Promise.all([withUi(import('./views/data.js')), ensureSync()]).then(([m]) => {
      dataMod = m;
      Object.assign(actions, m.dataActions);
      m.setDataHooks({ restart: restartData, close: closeSheet, reload: () => window.location.reload() });
      return m;
    }), () => { dataLoading = null; });
  }
  return dataLoading;
}

/* はじめての端末（まだ何も選んでおらず、データも同期も無い）か */
function needWelcome() { return !welcomed() && isLocal() && !syncEnabled() && !localDb.hasData(); }

/* 最初の画面を出す。もう出ていれば、入力の途中を消さないよう描き直さない */
async function showWelcome() {
  stopTickTimer();
  resetShellRefs();
  if (document.querySelector('.welcome')) return;
  setWelcomed(false);
  const m = await loadData();
  if (needWelcome()) m.renderWelcome();
}

/* 置き場所を変えた・読み込んだ・同期でつないだあとに、データを読み直して一覧から描き直す。
   fresh はデータを消してログアウトしたとき。最初の画面に戻す。synced は、今同期したばかりのとき（もう1回は送らない） */
async function restartData(opts) {
  const { fresh, synced } = opts || {};
  setWelcomed(!fresh);
  store.clearData();
  resetLogos();
  ui.openId = null;
  dropStashes();
  dropSheet();
  resetShellRefs();
  setHtml(document.getElementById('app'), html``);
  if (!hasConfig()) { stopTickTimer(); (await loadSetup()).renderSetup(); return; }
  if (fresh) { await showWelcome(); return; }
  try {
    await store.refresh();
    lastFetch = Date.now();
  } catch (e) {
    if (e.unauthorized) { (await loadSetup()).renderSetup(e.message); return; }
    showLoadError(e);
    return;
  }
  renderAll(true);
  if (!synced && syncEnabled()) ensureSync().then((m) => { if (m) m.syncNow('切り替え'); }).catch(() => {});
  /* 最初の画面から来たときは、詳細などの部品をまだ読んでいない */
  warmViewsAfterPaint();
}

/* 「アカウント」を開くときに押したボタン。閉じると中の × ごと消えるので、キーボードと読み上げの位置をここへ戻す */
let dataFrom = null;
function focusBack() {
  if (!dataFrom) return;
  const el = dataFrom.isConnected ? dataFrom : document.getElementById('acct');
  dataFrom = null;
  const at = document.activeElement;
  if (el && (!at || at === document.body)) el.focus({ preventScroll: true });
}

/* 今のコマを描き終えてから動かす */
function afterPaint(fn) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(fn, 0));
  else setTimeout(fn, 0);
}

/* ガラスの用意。幕を外す所と、画面部品の先読みの両方から呼ぶので、1回だけ始めて同じ返事を返す。
   WebGL2 がある端末では ui/glass.js が使う下位4モジュールも同時に読み始め、直列の通信待ちを省く */
let glassUp = null;
function loadGlass() {
  if (!glassUp) {
    if (typeof WebGL2RenderingContext === 'undefined') {
      glassUp = import('./ui/glass.js').then((m) => m.startGlass()).catch(() => false);
    } else {
      glassUp = Promise.all([
        import('./ui/glass.js'),
        import('./glass/engine.js'),
        import('./glass/glass-layer.js'),
        import('./glass/glass-lens.js'),
        import('./glass/dom-snapshot.js')
      ]).then(([m]) => m.startGlass()).catch(() => false);
    }
  }
  return glassUp;
}

/* glassOnly は最初の画面のとき。ログインするかどうかを選ぶまで、詳細などの部品は使わない */
function warmViewsAfterPaint(glassOnly) {
  const gen = runGen;
  return new Promise((resolve) => {
    /* まずガラスの読み込みと初回描画を先に終わらせ、幕が消え始めてから残りの画面部品を裏で読み込む */
    const go = () => {
      const g = loadGlass();
      if (glassOnly) {
        g.finally(() => { installDeferredUi(gen).catch(() => {}); });
        resolve();
        return;
      }
      g.finally(() => {
        Promise.all([loadDetail(), loadAdd(), loadSearch(), loadSetup(), loadPassport(), installDeferredUi(gen), ensureSync()])
          .then(() => resolve(), () => resolve());
      });
    };
    afterPaint(go);
  });
}

function onToggle(e) {
  if (e.target && e.target.id === 'setwrap') setSetOpen(e.target.open);
}

let cleanups = [];
let booted = false;
let detailDirty = false;
/* 一覧（2区分ぶん）と記録タブは別々の枠（pane）に置き、切り替えるときは DOM から抜かずに隠す。
   DocumentFragment へ抜くと戻るときに全行のスタイルとレイアウトを作り直す羽目になるため。
   データが変わったら裏の枠を空にして作り直す */
let listDirty = false;
let listMeta = Object.create(null);   // term → { next, filt, endOpen, skipOpen }
let passDirty = false;
let passMeta = null;
let stashesDirty = false;
let paneMap = null;
let activeEl = null;
let shellRefs = null;
let pillCountKey = '';
let pillCounts = [0, 0];
let enterTimer = 0;
let splashTimer = 0;
let resumeTimer = 0;
let focusTimer = 0;
let stashTimer = 0;
let tickTimer = 0;
let lastFetch = 0;
let lastHydrateRev = -1;

/* 秒読みのタイマーは、一覧が表に見えている間だけ動かし、記録タブ・裏画面・スマホのシート表示中は止めて CPU の起床をなくす */
function stopTickTimer() {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = 0; }
}

function syncTickTimer() {
  const want = !document.hidden && ui.page === 'list' && hasConfig() && !(isSheetOpen() && !isWide());
  if (!want) { stopTickTimer(); return; }
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    if (document.hidden || ui.page !== 'list' || (isSheetOpen() && !isWide())) { stopTickTimer(); return; }
    tickHero(() => { if (!isEditing()) renderAll(); });
  }, 1000);
}

function jstDay() {
  return Math.floor((Date.now() + 9 * 3600000) / 86400000);
}

function activePaneKey() {
  return ui.page === 'pass' ? 'pass' : 'list:' + ui.term;
}

function paneEl(key) {
  return (paneMap && paneMap[key]) || document.querySelector(`.view[data-pane="${key}"]`);
}

function clearPane(key) {
  const el = paneEl(key);
  if (!el) return;
  if (key.startsWith('list:')) {
    collectLogos(el);
    resetListCache(el);
    delete listMeta[key.slice(5)];
  }
  if (el.firstChild) el.textContent = '';
}

function clearInactivePanes() {
  clearTimeout(stashTimer);
  stashTimer = 0;
  stashesDirty = false;
  const cur = activePaneKey();
  if (paneMap) {
    for (const k in paneMap) if (k !== cur) clearPane(k);
    return;
  }
  document.querySelectorAll('.view[data-pane]').forEach((el) => {
    const k = el.dataset.pane;
    if (k !== cur) clearPane(k);
  });
}

function dropStashes(deferClear) {
  if (deferClear) {
    /* ボタンを押したそのフレームからは外しつつ、シートを閉じるフレームに重ならないよう直後の空き時間で先に片付ける */
    stashesDirty = true;
    if (!stashTimer) {
      stashTimer = setTimeout(() => {
        stashTimer = 0;
        if (stashesDirty) clearInactivePanes();
      }, 0);
    }
  } else {
    clearInactivePanes();
  }
  listDirty = true;
  listMeta = Object.create(null);
  passDirty = true;
  passMeta = null;
}

function listen(target, type, fn, opts) {
  target.addEventListener(type, fn, opts);
  cleanups.push(() => target.removeEventListener(type, fn, opts));
}

// ============================================================
// 描く
// ============================================================

/* ガラスを待って幕を残しておく長さの上限。間に合わない端末では、ガラスが付く前の見た目のまま先に見せる */
const SPLASH_WAIT_MS = 500;

/* 起動の幕を薄くして外す。glass を渡すと、ガラスが描けてから外す。先に外すと、ガラスの無い見た目（白い札や灰色の板）が
   ちらっと出て、ガラスが付いた瞬間に画面じゅうの色が変わって見える */
function hideSplash(glass) {
  if (booted) return;
  booted = true;
  const el = document.getElementById('splash');
  if (!el) return;
  clearTimeout(splashTimer);
  const wait = splashTimer = setTimeout(off, glass ? SPLASH_WAIT_MS : 0);
  const nextRaf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 0));
  /* 初回描画の rAF 内でガラスの非同期読込を開始し、初回レイアウトと並列に解釈を進める。
     begin() が engine.frame() を次 rAF へ積んだ直後に off を同じ rAF へ積むことで、ガラス描画完了フレームで幕を外す */
  if (glass) nextRaf(() => loadGlass().then(() => nextRaf(off)));
  else off();
  function off() {
    /* 時間切れで先に外したあとや、アプリを止めたあとに、もう一度は動かさない */
    if (splashTimer !== wait) return;
    clearTimeout(wait);
    el.classList.add('gone');
    splashTimer = setTimeout(() => { splashTimer = 0; el.remove(); }, 340);
  }
}

/* 同期が止まっているときは、一覧の上の人のアイコンに印を付ける。開かないと気付けないため */
function syncAcct() {
  const el = document.getElementById('acct');
  if (!el) return;
  const bad = syncMod ? syncMod.status().alert : false;
  el.classList.toggle('warn', bad);
  el.setAttribute('aria-label', bad ? 'アカウント（同期が止まっています）' : 'アカウント');
}

function ensureShell() {
  if (activeEl && activeEl.isConnected) return;
  if (document.getElementById('view')) return;
  const cur = activePaneKey();
  const keys = ['list:インターン', 'list:本選考', 'pass'];
  setHtml(document.getElementById('app'), html`<div id="segHost"><div class="seg" id="seg"><span class="pill"></span>${TERMS.map((t, i) => html`<button id="sg${i}" data-act="term" data-v="${i}"><span>${t}</span><span class="sgn"></span></button>`)}</div><button type="button" id="acct" class="acct" data-act="data-open" aria-label="アカウント"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 19.5c.8-3.6 3.5-5.3 7-5.3s6.2 1.7 7 5.3"/></svg></button></div>${keys.map((k) => html`<div class="view${k === cur ? '' : ' view-stash'}" data-pane="${k}"${k === cur ? html` id="view"` : html` aria-hidden="true"`}></div>`)}`);
  paneMap = Object.create(null);
  activeEl = null;
  document.querySelectorAll('.view[data-pane]').forEach((el) => {
    paneMap[el.dataset.pane] = el;
    if (el.classList.contains('view-stash')) el.inert = true;
    else activeEl = el;
  });
  const dock = document.getElementById('tabbar');
  if (dock) dock.style.display = '';
  syncAcct();
  const seg = document.getElementById('seg');
  const sg0 = document.getElementById('sg0'), sg1 = document.getElementById('sg1');
  shellRefs = {
    dock,
    tbList: document.getElementById('tb-list'),
    tbPass: document.getElementById('tb-pass'),
    seg,
    sgBtns: [sg0, sg1],
    sgLabels: [sg0 && sg0.querySelector('span'), sg1 && sg1.querySelector('span')],
    sgCounts: [sg0 && sg0.querySelector('.sgn'), sg1 && sg1.querySelector('.sgn')]
  };
  cleanups.push(attachLiquid(seg, ['sg0', 'sg1'], (i) => setTerm(i), (i) => ui.term === TERMS[i]));
  cleanups.push(attachLiquid(dock, ['tb-list', 'tb-pass'], (i) => setPage(i === 0 ? 'list' : 'pass'), (i) => (i === 0) === (ui.page === 'list')));
}

/* 表示するタブ・区分の枠へ id="view" と id="heroCd" を移し、裏側の枠は DOM に残したまま隠す。
   すでに出ている枠と隠す枠の2つだけを触り、関係ない3つ目の裏枠は見に行かない */
function activatePane(key) {
  const target = paneEl(key);
  if (!target) return null;
  if (activeEl && activeEl !== target && activeEl.isConnected) {
    const prevHero = activeEl.querySelector('#heroCd, .cd[data-hero]');
    activeEl.classList.remove('enter');
    if (activeEl.id === 'view') activeEl.removeAttribute('id');
    if (prevHero && prevHero.id === 'heroCd') prevHero.removeAttribute('id');
    activeEl.classList.add('view-stash');
    activeEl.setAttribute('aria-hidden', 'true');
    activeEl.inert = true;
  }
  activeEl = target;
  if (target.classList.contains('view-stash')) {
    target.classList.remove('view-stash');
    target.removeAttribute('aria-hidden');
    target.inert = false;
  }
  if (target.id !== 'view') target.id = 'view';
  const hero = target.querySelector('.cd[data-hero]');
  if (hero && hero.id !== 'heroCd') hero.id = 'heroCd';
  return target;
}

function syncPills(companies) {
  const R = shellRefs;
  const dock = (R && R.dock && R.dock.isConnected) ? R.dock : document.getElementById('tabbar');
  if (dock) {
    const isList = ui.page === 'list';
    dock.classList.toggle('p1', !isList);
    const a = (R && R.tbList && R.tbList.isConnected) ? R.tbList : document.getElementById('tb-list');
    const b = (R && R.tbPass && R.tbPass.isConnected) ? R.tbPass : document.getElementById('tb-pass');
    if (a) a.classList.toggle('on', isList);
    if (b) b.classList.toggle('on', !isList);
  }
  const seg = (R && R.seg && R.seg.isConnected) ? R.seg : document.getElementById('seg');
  if (!seg) return;
  const cKey = store.rev() + '|' + TERMS[0];
  if (cKey !== pillCountKey) {
    const all = companies || store.companies();
    let c0 = 0, c1 = 0;
    for (let i = 0; i < all.length; i++) {
      const tm = Domain.termOf(all[i].term);
      if (tm === TERMS[0]) c0++;
      else if (tm === TERMS[1]) c1++;
    }
    pillCountKey = cKey;
    pillCounts = [c0, c1];
  }
  for (let i = 0; i < TERMS.length; i++) {
    const t = TERMS[i];
    const b = (R && R.sgBtns[i] && R.sgBtns[i].isConnected) ? R.sgBtns[i] : document.getElementById('sg' + i);
    if (!b) continue;
    b.classList.toggle('on', ui.term === t);
    /* 並びを入れ替えたときも、ボタンを作り直さずに名前だけ差し替える（同じ値なら触らない） */
    const sp = (R && R.sgLabels[i] && R.sgLabels[i].isConnected) ? R.sgLabels[i] : b.querySelector('span');
    if (sp && sp.textContent !== t) sp.textContent = t;
    const sn = (R && R.sgCounts[i] && R.sgCounts[i].isConnected) ? R.sgCounts[i] : b.querySelector('.sgn');
    const cStr = String(pillCounts[i]);
    if (sn && sn.textContent !== cStr) sn.textContent = cStr;
  }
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
function showSideEmpty() {
  if (detailMod) detailMod.sideEmpty();
  else loadDetail().then((m) => { if (!ui.openId && isWide()) m.sideEmpty(); });
}

function resetShellRefs() {
  paneMap = null;
  activeEl = null;
  shellRefs = null;
}

function renderAll(pageChanged) {
  if (!hasConfig()) { stopTickTimer(); resetShellRefs(); loadSetup().then((m) => m.renderSetup()); return; }
  if (needWelcome()) { showWelcome().catch(showLoadError); return; }
  const curView = (activeEl && activeEl.isConnected) ? activeEl : document.getElementById('view');
  /* スマホで詳細などを開いている間は、後ろの見えない一覧・裏枠・全社集計をその場で動かさない。
     保存のたびに全社分を計算して裏枠の DOM を壊すと手前の操作が引っかかるため、閉じたときに1回だけ追いつく */
  const hidden = !pageChanged && !isWide() && isSheetOpen() && curView;
  if (hidden) {
    clearTimeout(enterTimer);
    curView.classList.remove('enter');
    dropStashes(true);
    if (ui.openId) {
      if (!store.company(ui.openId)) { ui.openId = null; closeSheet(); }
      else if (detailMod && detailMod.detailShown()) {
        if (isEditing() && editingInDetail()) detailDirty = true;
        else detailMod.renderDetail();
      }
    }
    return;
  }
  const all = store.companies();
  /* 自動のロゴ探しより先に、旧版で手で入れたロゴを写しておく（写すのは最初の1回だけ） */
  importLegacyManual(all);
  ensureShell();
  if (stashesDirty) clearInactivePanes();
  syncPills(all);
  /* 切り替えの直後（0.6秒ほど）に保存などで描き直すと、入場の動きがもう一度流れる。切り替え以外では先に外す */
  if (!pageChanged) { clearTimeout(enterTimer); const v = document.getElementById('view'); if (v) v.classList.remove('enter'); }
  const viewNow = (activeEl && activeEl.isConnected) ? activeEl : document.getElementById('view');
  if (ui.page === 'pass') {
    if (pageChanged && viewNow && viewNow.dataset.pane && viewNow.dataset.pane.startsWith('list:') && !listDirty && viewNow.querySelector('.lanes')) {
      markReadyLogos(viewNow);
      const lanes = viewNow.querySelector('.lanes');
      if (lanes) lanes.classList.remove('filt-in', 'filt-in-b');
      listMeta[viewNow.dataset.pane.slice(5)] = {
        next: viewNow.dataset.next || '', filt: ui.filt, endOpen: ui.endOpen, skipOpen: ui.skipOpen
      };
    } else if (!pageChanged) {
      clearInactivePanes();
      listDirty = true;
      listMeta = Object.create(null);
      passDirty = true;
      passMeta = null;
    }
    const pp = activatePane('pass');
    const canReusePass = pageChanged && !passDirty && passMeta && passMeta.term === ui.term
      && passMeta.day === jstDay() && passMeta.logSig === netlogRaw() && Date.now() < (passMod ? passMod.passportUntil() : 0) && pp && pp.querySelector('.pwrap') && !pp.dataset.passPending;
    passDirty = false;
    if (!canReusePass) {
      passMeta = null;
      if (passMod) passMod.renderPassport(pageChanged);
      else {
        const gen = runGen;
        loadPassport().then((m) => {
          if (gen === runGen && ui.page === 'pass' && document.getElementById('view')?.dataset.pane === 'pass') m.renderPassport(true);
        }).catch(() => toast('記録を読み込めませんでした。もう一度開いてください。'));
      }
    }
  } else {
    if (pageChanged && viewNow && viewNow.dataset.pane) {
      const from = viewNow.dataset.pane;
      if (from === 'pass' && !passDirty && viewNow.querySelector('.pwrap') && !viewNow.dataset.passPending) {
        passMeta = { term: ui.term, day: jstDay(), logSig: netlogRaw() };
      } else if (from.startsWith('list:') && from !== 'list:' + ui.term && !listDirty && viewNow.querySelector('.lanes')) {
        markReadyLogos(viewNow);
        const lanes = viewNow.querySelector('.lanes');
        if (lanes) lanes.classList.remove('filt-in', 'filt-in-b');
        listMeta[from.slice(5)] = {
          next: viewNow.dataset.next || '', filt: ui.filt, endOpen: ui.endOpen, skipOpen: ui.skipOpen
        };
      }
    } else if (!pageChanged) {
      clearInactivePanes();
      listMeta = Object.create(null);
      passDirty = true;
      passMeta = null;
    }
    const lp = activatePane('list:' + ui.term);
    const meta = listMeta[ui.term];
    const nextAt = meta && meta.next ? parseInt(meta.next, 10) : 0;
    const expired = !!(nextAt && nextAt <= Date.now());
    const sameView = meta && meta.filt === ui.filt && meta.endOpen === ui.endOpen && meta.skipOpen === ui.skipOpen;
    const canReuse = pageChanged && !listDirty && sameView && !expired && lp && lp.querySelector('.lanes');
    listDirty = false;
    if (canReuse) {
      tickHero(() => { if (!isEditing()) renderAll(); });
    } else {
      if (expired) resetListCache(lp);
      delete listMeta[ui.term];
      renderList(() => { if (!isEditing()) renderAll(); });
    }
  }
  const sp = document.getElementById('splash');
  if (pageChanged && (!sp || sp.classList.contains('gone'))) enter();
  if (ui.openId) {
    if (!store.company(ui.openId)) { ui.openId = null; if (isWide()) showSideEmpty(); else if (isSheetOpen()) closeSheet(); }
    else if ((detailMod && detailMod.detailShown()) || isWide()) {
      if (isEditing() && editingInDetail()) detailDirty = true;
      else if (detailMod) detailMod.renderDetail();
      else loadDetail().then((m) => { if (ui.openId) m.renderDetail(); });
    }
  } else if (isWide()) showSideEmpty();
  if (lastHydrateRev !== store.rev()) {
    lastHydrateRev = store.rev();
    hydrate(all);
  }
  syncTickTimer();
}

function editingInDetail() {
  /* 選考ルートの行をつかんでいる間は、詳細を描き直すと行が消えて指から外れる */
  if (document.body.classList.contains('route-dragging')) return true;
  const a = document.activeElement;
  return !!(a && a.closest && a.closest('#side, #sheet .card.detail'));
}

function setTerm(i) {
  if (ui.term === TERMS[i]) return;
  /* DOM を書き換えたあとに scrollTo を呼ぶと、その場で強制レイアウトが起きて2回計算になるため先に済ませる */
  if (window.scrollY) window.scrollTo(0, 0);
  ui.term = TERMS[i];
  /* 記録タブは区分ごとに集計が違うので捨て、一覧の枠は2区分ぶんを保って切り替える */
  clearPane('pass');
  passDirty = true;
  passMeta = null;
  saveUi();
  renderAll(true);
}

function setPage(p) {
  if (ui.page === p) return;
  if (window.scrollY) window.scrollTo(0, 0);
  ui.page = p;
  saveUi();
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
    /* 端末内モードで同期を使っていれば、先にクラウドと合わせる（失敗しても端末の分で描く） */
    if (syncEnabled()) {
      const m = await ensureSync().catch(() => null);
      if (m) await m.syncNow(quiet ? '戻った' : '更新');
    }
    await store.refresh();
    lastFetch = Date.now();
    staleHide();
    /* 前に「取り消す」の待ち時間中に閉じて、送れなかった操作があれば送り直す */
    const n = store.replayOutbox();
    if (n) note('送り直し', n + '件');
    return true;
  } catch (e) {
    /* 鍵が違うと言われても、一覧が出ているなら消さない。接続設定へ移るのは、出すものが何も無いときだけ */
    if (e.unauthorized && !store.companies().length) { (await loadSetup()).renderSetup(e.message); return false; }
    /* アプリに戻ったときの裏の取り直しは、一覧が出ていれば黙って次の機会に回す。
       スマホは戻った直後につながっていないことが多く、そのたびに赤い知らせを出すとうるさい */
    if (quiet && !e.unauthorized && store.companies().length) { lastFetch = 0; return false; }
    staleShow(e.unauthorized ? '鍵が違うと言われました。記録タブの下の「接続先を変える」から確かめてください。' : '最新を取得できませんでした。');
    return false;
  }
}

function showLoadError(e) {
  hideSplash();
  setHtml(document.getElementById('app'), html`<div style="color:var(--dim);font-size:13px;line-height:1.9;padding:40px 0">読み込めませんでした。<br>${e && e.message ? e.message : ''}<br><br><button class="gh" data-act="reload">再読み込み</button><button class="gh" style="margin-left:8px" data-act="setup-open">接続設定</button></div>`);
}

async function boot() {
  /* 前から使っている端末には、会社を全部消したあとでも最初の画面を出さない */
  if (isLocal() && (syncEnabled() || localDb.hasData() || (welcomeUnset() && localDb.used()))) setWelcomed(true);
  if (needWelcome()) {
    note('起動', 'はじめて');
    await showWelcome();
    hideSplash(true);
    /* 待たない。連携リンクで開いたときの確かめを、すぐ出せるように */
    warmViewsAfterPaint(true);
    return;
  }
  if (!hasConfig()) {
    note('起動', '接続設定なし');
    const m = await loadSetup();
    hideSplash();
    m.renderSetup();
    return;
  }
  if (isLocal()) { await bootLocal(); return; }
  /* 端末に残っている分を先に出し、裏で最新を取る */
  const cached = store.loadCache();
  note('起動', cached ? '控え ' + store.companies().length + '社' : '控えなし');
  if (cached) {
    /* 控えの描画を待たずに裏の取得を先に出し、描画と通信を並べて進める */
    const syncing = refresh(false);
    hideSplash(true);
    renderAll(true);
    await Promise.all([syncing, warmViewsAfterPaint()]);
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
    hideSplash(true);
    renderAll(true);
    /* 控えが無い起動でも、前に送れなかった操作があれば送り直す */
    const n = store.replayOutbox();
    if (n) note('送り直し', n + '件');
    await warmViewsAfterPaint();
  } catch (e) {
    if (e.unauthorized) { const m = await loadSetup(); hideSplash(); m.renderSetup(e.message); return; }
    showLoadError(e);
  } finally {
    clearTimeout(slow);
  }
}

/* 端末内モードの起動。手元のデータがそのまま最新なので、それを出してから、裏でほかの端末と合わせる */
async function bootLocal() {
  /* 前に GAS で使っていたときなどの控え。もう読まないので、場所を空ける */
  storage.remove('cache');
  try {
    await store.refresh();
  } catch (e) { showLoadError(e); return; }
  lastFetch = Date.now();
  note('起動', '端末内 ' + store.companies().length + '社');
  hideSplash(true);
  renderAll(true);
  /* 送れなかった操作の送り直しは、ほかの端末の変更を取り込んだあとで（refresh の中）。先に送ると、古い画面での操作が勝ってしまう */
  if (syncEnabled()) { await Promise.all([refresh(false), warmViewsAfterPaint()]); return; }
  const n = store.replayOutbox();
  if (n) note('送り直し', n + '件');
  await warmViewsAfterPaint();
}

/* 読み込みの画面に「再読み込み」を出すまでの間 */
let SLOW_MS = 6000;
/* テストで縮めるため */
export function setSlowWait(ms) { SLOW_MS = ms; }

async function connectWith(m) {
  const { err, changed } = m.readSetup();
  if (err) { m.renderSetup(err, true); return; }
  if (changed) {
    /* 別のシートにつなぎ直した。前のシートの会社は id が違うので、手元から捨てる */
    store.clearData();
    resetLogos();
    ui.openId = null;
    dropStashes();
  }
  m.renderConnecting();
  try {
    await store.refresh();
    lastFetch = Date.now();
    resetShellRefs();
    setHtml(document.getElementById('app'), html``);
    renderAll(true);
    await warmViewsAfterPaint();
  } catch (e) {
    m.renderSetup(e.message || '接続できませんでした。');
  }
}

function connect() {
  return setupMod ? connectWith(setupMod) : loadSetup().then(connectWith);
}

// ============================================================
// 操作
// ============================================================

const actions = {
  open: (el) => detailMod ? detailMod.openDetail(el.dataset.id) : loadDetail().then((m) => m.openDetail(el.dataset.id)),
  term: (el) => setTerm(+el.dataset.v),
  'swap-terms': () => { swapTerms(); dropStashes(); renderAll(); toast(TERMS[0] + 'を先に並べました。', true); },
  page: (el) => setPage(el.dataset.v),
  search: () => searchMod ? searchMod.openSearch() : loadSearch().then((m) => m.openSearch()),
  add: () => { if (!isWide()) ui.openId = null; return addMod ? addMod.openAdd() : loadAdd().then((m) => m.openAdd()); },
  filt: (el) => {
    const k = el.dataset.v;
    const prev = ui.filt;
    /* 選んである「すべて」をもう一度押しても、並びは変わらない。入場の動きだけが流れて、全部が出直したように見えるので何もしない */
    if (k === 'all' && prev === 'all') return;
    ui.filt = ui.filt === k && k !== 'all' ? 'all' : k;
    saveUi();
    /* 終了・見送りの欄は絞り込みで開け閉めが変わるので、変わったレーンだけを差し替える */
    const shut = (f) => (f === 'end' && !ui.endOpen) || (f === 'skip' && !ui.skipOpen);
    let ok = true;
    if (shut(prev)) ok = syncCollapsibleLane(prev) && ok;
    if (shut(ui.filt)) ok = syncCollapsibleLane(ui.filt) && ok;
    if (!ok) renderAll();
    applyFilter();
  },
  'toggle-lane': (el) => {
    /* 絞り込み中はその欄しか無いので、閉じさせない */
    if (ui.filt === el.dataset.v) return;
    if (el.dataset.v === 'end') ui.endOpen = !ui.endOpen; else ui.skipOpen = !ui.skipOpen;
    if (!syncCollapsibleLane(el.dataset.v)) renderAll();
    /* 開け閉めした欄だけを動かす。上に並ぶほかの欄のタイルまで出し直すと、押していない所が消えて見える */
    applyFilter(false);
  },
  pick: (el) => {
    const id = el.dataset.id;
    closeThen(() => {
      const c = store.company(id);
      if (!c) return;
      /* 区分が変わらなければ一覧は同じなので、一覧から開いたときと同じく詳細だけを出す（後ろの一覧を出し直さない） */
      if (ui.term === Domain.termOf(c.term)) return actions.open(el);
      ui.term = Domain.termOf(c.term);
      saveUi();
      ui.openId = id;
      ui.tab = 'info';
      renderAll(true);
      /* 広い画面では renderAll が詳細も描くので、もう一度は描かない */
      if (isWide()) return;
      if (detailMod) detailMod.renderDetail();
      else loadDetail().then((m) => m.renderDetail());
    });
  },
  setup: () => connect(),
  'data-open': (el) => {
    dataFrom = el;
    return dataMod ? dataMod.openAccount() : loadData().then((m) => m.openAccount());
  },
  /* 接続設定の画面から、GAS を使わずに端末内保存で始める */
  'use-local': () => { setMode('local'); ['cache', 'outbox'].forEach((k) => { try { window.localStorage.removeItem('sk2_' + k); } catch (e) { /* 何もしない */ } }); return restartData(); },
  'setup-open': () => {
    const open = (m) => { ui.openId = null; dropStashes(); dropSheet(); resetShellRefs(); m.renderSetup('', true); };
    return setupMod ? open(setupMod) : loadSetup().then(open);
  },
  'setup-cancel': () => {
    resetShellRefs();
    setHtml(document.getElementById('app'), html``);
    renderAll(true);
  },
  reload: () => window.location.reload(),
  'reset-cfg': async () => {
    const { ask } = await loadDialog();
    if (!(await ask({ title: '接続設定をやり直しますか？', message: 'この端末に保存した URL と鍵を消して、設定の画面に戻ります。', ok: 'やり直す', tone: 'red' }))) return;
    const reset = (m) => { clearConfig(); stopTickTimer(); store.clearData(); ui.openId = null; dropStashes(); resetShellRefs(); m.renderSetup(); };
    return setupMod ? reset(setupMod) : loadSetup().then(reset);
  }
};

/* 進むボタン（Action Button）は、矢印のしずくが本体に溶け込むのを見せてから進める。
   進むとすぐ詳細が描き直されてボタンが消えるので、待たないと溶ける所が見えない */
const MELT_MS = 240;
function melts(el) {
  if (!el.classList.contains('actbtn') || typeof el.animate !== 'function') return false;
  return !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function onClick(e) {
  const el = e.target.closest ? e.target.closest('[data-act]') : null;
  if (!el) return;
  const name = el.dataset.act;
  if (!Object.prototype.hasOwnProperty.call(actions, name)) return;
  /* 待っている間の幕は指やマウスを止めるが、キーボードは素通りする。同じ操作が2つ走らないよう、ここでも止める */
  if (isBusy()) { e.preventDefault(); return; }
  if (name !== 'open') e.stopPropagation();
  e.preventDefault();
  if (melts(el)) {
    /* 続けて押しても1回だけ進む */
    if (el.classList.contains('merging')) return;
    el.classList.add('merging');
    setTimeout(() => {
      if (!el.isConnected) return;
      try {
        const r = actions[name](el, e);
        if (r && r.catch) r.catch((err) => { busy(false); toast(err.message || 'うまくいきませんでした。'); });
      } catch (err) {
        toast(err.message || 'うまくいきませんでした。');
      }
    }, MELT_MS);
    return;
  }
  try {
    const r = actions[name](el, e);
    if (r && r.catch) r.catch((err) => { busy(false); toast(err.message || 'うまくいきませんでした。'); });
  } catch (err) {
    toast(err.message || 'うまくいきませんでした。');
  }
}

/* ID とパスワードの欄はフォームにして、送信で受ける。ボタンの押下で受けると、
   iPhone や Chrome の「パスワードを保存」が出ず、キーボードの「開く」でも進めない */
function onSubmit(e) {
  const name = e.target.dataset && e.target.dataset.submit;
  if (!name) return;
  e.preventDefault();
  if (!Object.prototype.hasOwnProperty.call(actions, name)) return;
  /* Enter を続けて押しても、前の返事が来るまでは送らない（登録や「ID を決める」が2つ並んで走るため） */
  const form = e.target;
  if (form.dataset.sending) return;
  form.dataset.sending = '1';
  Promise.resolve(actions[name](form, e)).catch((err) => { busy(false); toast(err.message || 'うまくいきませんでした。'); })
    .finally(() => { delete form.dataset.sending; });
}

function onInput(e) {
  const k = e.target.dataset && e.target.dataset.input;
  if (k === 'suggest') {
    const v = e.target.value;
    if (addMod) addMod.suggest(v); else loadAdd().then((m) => m.suggest(v));
  }
  if (k === 'search') {
    const v = e.target.value;
    if (searchMod) searchMod.searchRun(v); else loadSearch().then((m) => m.searchRun(v));
  }
}

function onChange(e) {
  const k = e.target.dataset && e.target.dataset.change;
  if (!k) return;
  if (k.startsWith('d-')) {
    const t = e.target;
    loadData().then((m) => (Object.prototype.hasOwnProperty.call(m.dataChanges, k) ? m.dataChanges[k](t) : undefined))
      .catch((err) => toast(err.message || 'うまくいきませんでした。'));
    return;
  }
  if (detailMod && Object.prototype.hasOwnProperty.call(detailMod.detailChanges, k)) {
    detailMod.detailChanges[k](e.target);
  } else {
    const t = e.target;
    loadDetail().then((m) => {
      if (Object.prototype.hasOwnProperty.call(m.detailChanges, k)) m.detailChanges[k](t);
    });
  }
}

function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    /* 最初の画面・接続設定では、探すものが後ろに無い。アカウントは入力の途中かもしれないので、検索に替えない */
    if (!document.getElementById('view') || document.querySelector('#sheet .dataView')) return;
    if (searchMod) searchMod.openSearch(); else loadSearch().then((m) => m.openSearch());
    return;
  }
  if (e.key === 'Escape') {
    if (isSheetOpen()) closeSheet();
    else if (isWide() && ui.openId && detailMod) detailMod.closeDetail();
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
  let y0 = 0, x0 = 0, pulling = false, watching = false, dist = 0, locked = false, lastScroll = 0, raf = 0;
  /* 指の動きは1コマに何回も届く。そのたびに書くと無駄なので、次の描画の前に1回だけ、そのときの距離で書く */
  const draw = () => {
    raf = 0;
    if (pulling) stalePull(dist);
  };
  const reset = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    stalePullEnd();
  };
  /* 普段のスクロール中に毎フレーム touchmove の処理が走らないよう、一番上から引き始めた間だけ見張りを付ける */
  const unwatchTouch = () => {
    if (!watching) return;
    watching = false;
    document.removeEventListener('touchmove', onMove);
    document.removeEventListener('touchend', onEnd);
    document.removeEventListener('touchcancel', onCancel);
  };
  const onMove = (e) => {
    if (!pulling) { unwatchTouch(); return; }
    if (e.touches.length !== 1) { pulling = false; unwatchTouch(); reset(); return; }
    const dy = e.touches[0].clientY - y0, dx = e.touches[0].clientX - x0;
    if (!locked) {
      if (Math.abs(dx) > Math.abs(dy)) { pulling = false; unwatchTouch(); return; }
      if (Math.abs(dy) < 8) return;
      if (dy <= 0 || window.scrollY > 0) { pulling = false; unwatchTouch(); return; }
      locked = true;
    }
    dist = dy;
    if (dist <= 0 || window.scrollY > 0) { pulling = false; unwatchTouch(); reset(); return; }
    if (!raf) raf = requestAnimationFrame(draw);
  };
  const onCancel = () => {
    pulling = false;
    unwatchTouch();
    reset();
  };
  const onEnd = async () => {
    unwatchTouch();
    if (!pulling) return;
    pulling = false;
    reset();
    if (!(dist > 110 && locked && hasConfig())) return;
    staleShow();
    if (await refresh(true)) toast('最新に更新しました。', true);
    else spinHide();
  };
  listen(window, 'scroll', () => { lastScroll = Date.now(); }, { passive: true });
  listen(document, 'touchstart', (e) => {
    pulling = false; locked = false;
    if (e.touches.length !== 1 || isSheetOpen() || Date.now() - lastScroll < 350 || window.scrollY > 0) { unwatchTouch(); return; }
    if (e.target.closest && e.target.closest('.chiprow,.tabbar,.seg,.tab-pane,#side')) { unwatchTouch(); return; }
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
    pulling = true; dist = 0;
    if (!watching) {
      watching = true;
      document.addEventListener('touchmove', onMove, { passive: true });
      document.addEventListener('touchend', onEnd, { passive: true });
      document.addEventListener('touchcancel', onCancel, { passive: true });
    }
  }, { passive: true });
  cleanups.push(() => { unwatchTouch(); if (raf) cancelAnimationFrame(raf); clearTimeout(resetTimer); });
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
  let kbTimer = 0;
  listen(vv, 'resize', apply);
  listen(vv, 'scroll', apply);
  /* 欄から出たら、キーボードの分を戻す（キーボードが閉じる動きのあとに測り直す） */
  listen(document, 'focusin', apply);
  listen(document, 'focusout', () => { clearTimeout(kbTimer); kbTimer = setTimeout(() => { kbTimer = 0; apply(); }, 0); });
  cleanups.push(() => clearTimeout(kbTimer));
  apply();
}

// ============================================================
// 始める・止める
// ============================================================

/* シートを閉じたあと。開いている間に一覧が変わっていなければ作り直さない（見るだけ・ID のコピーだけで閉じたとき、
   60社分を作り直すと戻った直後のスクロールが止まる）。止めていた秒読みと、その間に過ぎた締切の組み直しだけ追いつく */
function closedSheet() {
  if (document.body) document.body.classList.remove('route-dragging');
  if (!isWide()) ui.openId = null;
  if (listDirty || !document.getElementById('view')) { listDirty = false; renderAll(); focusBack(); return; }
  focusBack();
  syncPills();
  if (ui.page === 'list') tickHero(() => { if (!isEditing()) renderAll(); });
  syncTickTimer();
}

/* URL のフラグメントに同期キーがあれば取り出し、すぐ URL から消す。無ければ空文字 */
function takeSyncHash() {
  const h = window.location.hash || '';
  if (!/(^#|&)sync=/.test(h)) return '';
  try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* 何もしない */ }
  return h;
}

/* 取り出した連携リンクを開く。鍵の入ったリンクはもう URL から消してあるので、読み込めなかったら知らせる。リンクだったら true */
async function openSyncLink(h) {
  try {
    const link = (await ensureSync()).parseLink(h);
    if (!link) return false;
    await (await loadData()).joinSync(link, { opened: true });
  } catch (e) {
    toast('連携リンクを読み込めませんでした。もう一度リンクを開いてください。');
  }
  return true;
}

export function start() {
  runGen++;
  cleanups = [];
  booted = false;
  detailDirty = false;
  listDirty = false;
  listMeta = Object.create(null);
  passDirty = false;
  passMeta = null;
  stashesDirty = false;
  resetShellRefs();
  pillCountKey = '';
  pillCounts = [0, 0];
  lastHydrateRev = -1;
  resetListCache();
  if (passMod) passMod.resetPassportCache();
  clearTimeout(enterTimer);
  clearTimeout(splashTimer);
  clearTimeout(resumeTimer);
  clearTimeout(focusTimer);
  clearTimeout(stashTimer);
  stopTickTimer();
  enterTimer = splashTimer = resumeTimer = focusTimer = stashTimer = 0;
  refreshing = null;
  /* 初めての端末は端末内保存で始める。前から GAS でつないでいた端末は GAS のまま（prefs.js） */
  initPrefs();
  /* 外部サービスが OFF の間は、外の画像を読ませない */
  if (!externalOn()) lockExternalImages();
  /* 連携リンク（#sync=…）は読んだらすぐ URL から消す（履歴やスクリーンショットに鍵を残さない） */
  const syncHash = takeSyncHash();
  syncWiredGen = 0;
  if (syncMod) syncMod.resetSync();
  localDb.reset();
  resetUi();
  store.resetStore();
  resetLogos();
  if (addMod) addMod.resetAdd();
  if (searchMod) searchMod.resetSearch();
  /* iPhone（Chrome も中身は WebKit）だけ、見た目の軽くし方を変える。iPad は Mac のふりをするので、指で触れる数で見分ける */
  const nav = window.navigator;
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  document.documentElement.classList.toggle('ios', ios);

  /* 最初の描画は boot が行う。それより後の変化だけをここで描き直す */
  store.onChange(() => { if (hasConfig() && document.getElementById('view')) renderAll(); });
  store.onError(onStoreError);
  /* ほかの端末の変更を取り込んだら、手元の一覧を読み直して描き直す */
  if (syncMod) wireSync(syncMod, runGen);
  /* 書き換えたら少し待ってから送る。オフラインでも書き換えは端末に残り、次の機会に送る */
  cleanups.push(localDb.onWrite(() => { if (syncEnabled()) ensureSync().then((m) => { if (m) m.schedule(); }).catch(() => {}); }));
  onLogoChange(() => renderAll());
  if (detailMod) detailMod.onDetailRerender((changed) => renderAll(!!changed));
  cleanups.push(initSheet(closedSheet));
  /* 一覧の行は平らな材質なので、押した所から光を広げて、押せたことを見せる */
  cleanups.push(attachPressGlow(document.getElementById('app')));
  /* 選ぶ欄・日時のリール・入力欄のしずく・開け閉めの動きは初回一覧の描画後に裏で読み込んで登録する */
  cleanups.push(() => { if (popoverMod) popoverMod.closeMenu('gone'); if (dialogMod) dialogMod.closeDialog(); });

  listen(document, 'click', onClick);
  listen(document, 'input', onInput);
  listen(document, 'change', onChange);
  listen(document, 'submit', onSubmit);
  listen(document, 'keydown', onKey);
  listen(document, 'toggle', onToggle, true);
  /* ロゴの読み込み。img の load と error は泡立たないので、捕まえる側で受ける */
  listen(document, 'load', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.logo')) logoLoaded(e.target); }, true);
  listen(document, 'error', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.logo')) logoFailed(e.target); }, true);
  /* 入力が終わったら、待たせていた詳細の描き直しをする */
  listen(document, 'focusout', () => {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      focusTimer = 0;
      if (detailDirty && !isEditing()) { detailDirty = false; if (ui.openId && detailMod) detailMod.renderDetail(true); }
    }, 0);
  });
  /* 画面を離れるときは、待たせている保存を送り切る */
  listen(document, 'visibilitychange', () => {
    if (document.hidden) {
      stopTickTimer();
      clearTimeout(resumeTimer);
      resumeTimer = 0;
      /* 「取り消す」の待ち中の操作は端末に控えてあるので送らない（マイページを少し見て戻っても取り消せる）。
         閉じるとき（pagehide）は全部送る */
      store.flush(true, { keepDurable: true });
      /* 裏に回る前に、まだ送っていない変更を送っておく（スマホは裏に回ると止まるため） */
      if (syncEnabled() && localDb.outbox().length) ensureSync().then((m) => { if (m) m.syncNow('裏へ'); }).catch(() => {});
      return;
    }
    syncTickTimer();
    /* 戻ったら、ほかの端末の変更を取りに行く */
    if (syncEnabled()) ensureSync().then((m) => { if (m) m.syncNow('戻った'); }).catch(() => {});
    /* 裏にいる間に止まっていた通信は、時計も止まっていて打ち切られていない。ここで打ち切ってやり直させる */
    abortStale();
    if (!isEditing() && hasConfig() && document.getElementById('view')) {
      /* スマホで詳細シートを開いたままマイページ等から戻ったときは、後ろの一覧を無条件に捨てない（期限切れだけ後で作り直す） */
      if (!isSheetOpen() || isWide()) {
        renderAll();
      } else {
        const v = document.getElementById('view');
        const nextAt = v && v.dataset.next ? parseInt(v.dataset.next, 10) : 0;
        if (nextAt && nextAt <= Date.now()) listDirty = true;
      }
      /* 戻った直後は、スマホの通信がまだつながっていないことが多い。少し置いてから取りに行く。
         使うのは本人だけで、ほかの端末で変えることは少ないので、前に取ってから3分たっていなければ取り直さない（通信を減らす） */
      if (Date.now() - lastFetch > RESUME_FETCH_MS) {
        clearTimeout(resumeTimer);
        resumeTimer = setTimeout(() => { resumeTimer = 0; if (!document.hidden) refresh(true); }, RESUME_WAIT_MS);
      }
    }
  });
  listen(window, 'pagehide', () => store.flush(true));
  /* 開いたまま連携リンクを開いたとき（# の後ろだけ変わるので読み込み直さない）も、読んで URL から消す */
  listen(window, 'hashchange', () => {
    const h = takeSyncHash();
    if (h) openSyncLink(h);
  });
  /* オンラインに戻ったら、すぐ送って取る */
  listen(window, 'online', () => { if (syncEnabled()) ensureSync().then((m) => { if (m) m.syncNow('オンライン'); }).catch(() => {}); });
  let wasWide = isWide();
  listen(window, 'resize', () => {
    if (isWide() === wasWide) return;
    wasWide = isWide();
    /* 最初の画面・接続設定を開いている間は一覧に戻さない（入力の途中が消えるため）。閉じたときに描き直す */
    if (!document.getElementById('view')) return;
    dropStashes();
    if (passMod) passMod.resetPassportCache();
    /* アカウントは、入力の途中が消えないよう開いたままにする */
    if (!document.querySelector('#sheet .dataView')) dropSheet();
    renderAll(true);
  });
  pullToRefresh();
  keyboardWatch();
  syncTickTimer();

  const ready = boot().then(async () => {
    if (syncHash && (await openSyncLink(syncHash))) return undefined;
    /* 控えがあった起動は、さっきの取り直しで同期している。2回走らせない */
    if (syncEnabled()) {
      const m = await ensureSync().catch(() => null);
      if (m && Date.now() - (Number(m.meta().last) || 0) > 5000) m.syncNow('起動');
    }
    return undefined;
  });
  return {
    ready,
    stop() {
      runGen++;
      if (document.body) document.body.classList.remove('route-dragging');
      clearTimeout(enterTimer);
      clearTimeout(splashTimer);
      clearTimeout(resumeTimer);
      clearTimeout(focusTimer);
      clearTimeout(stashTimer);
      stopTickTimer();
      enterTimer = splashTimer = resumeTimer = focusTimer = stashTimer = 0;
      unbindMedia();
      cleanups.forEach((fn) => { try { fn(); } catch (e) { /* 何もしない */ } });
      cleanups = [];
      resetShellRefs();
      resetListCache();
      if (passMod) passMod.resetPassportCache();
      store.resetStore();
      if (syncMod) syncMod.resetSync();
      if (addMod) addMod.resetAdd();
      if (searchMod) searchMod.resetSearch();
      clearNoticeTimers();
    }
  };
}
