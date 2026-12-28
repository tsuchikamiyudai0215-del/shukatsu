/*
 * 詳細を画面に出す。開く・描き直す・タブを替える・閉じる。
 * スマホは下から出るシート、幅 1000px 以上は右のパネル。中身の HTML は parts.js が組み立てる。
 */
import { html, join, setHtml } from '../../html.js';
import { ui, isWide } from '../../state.js';
import { keepLogos } from '../../logo.js';
import { showSheet, closeSheet } from '../../ui/sheet.js';
import { canStage, appendHtml, createStage } from '../../ui/stage.js';
import { snapFields, restoreFields } from '../fields.js';
import { viewOf, headHtml, infoParts, settingsHtml, settingsKeyOf, tabHalves, paneParts, KIND_OWN } from './parts.js';
import { current, root, showAllDay } from './common.js';
import { bindRoute } from './route.js';

let rerender = () => {};
export function onDetailRerender(fn) { rerender = fn; }
/** 一覧も含めて描き直す（会社が増えた・減ったとき） */
export function rerenderAll(pageChanged) { rerender(pageChanged); }

/* 後のコマで足す順番。描き直す・タブを替える・閉じるときは、前の続きを捨てる */
const stage = createStage();

/* 前に書いた HTML の控え。同じ中身なら触らずに済ませるために、カードに持たせる。
   空は「今の中身は控えと違う」の意味で、次の描き直しで必ず書き直す */
function remember(card, { pane = '', top = '', setKey = '' }) {
  card._paneHtml = pane;
  card._infoTopHtml = top;
  card._setKey = setKey;
}
function rememberPane(card, p) {
  remember(card, { pane: p.pane.s, top: p.top ? p.top.s : '', setKey: p.setKey });
}

/* 見出しの HTML は、選んだタブの class="on" しか変わらない。見出し全体を組み直さずに控えだけ合わせる */
function rememberTab(card, c, v) {
  card._headHtml = card._headHtml
    ? card._headHtml.replace(/(data-act="tab" data-v="([^"]+)" class=")[^"]*"/g, (_, pre, name) => pre + (name === ui.tab ? 'on' : '') + '"')
    : headHtml(c, v).s;
}

const cardInner = (head, pane) => html`<div class="card-head">${head}</div><div class="tab-pane">${pane}</div>`;

/* 中身は .dbody にだけ書く。カードそのものに書くと、ガラス（js/ui/glass.js）が先頭に置いた canvas まで消えて、
   2社目から板が透明になるため。.dbody は display:contents なので並びは同じ */
function detailBody(card) {
  let b = card.querySelector(':scope > .dbody');
  if (!b) {
    b = document.createElement('div');
    b.className = 'dbody';
    card.appendChild(b);
  }
  return b;
}

/* 描き直しても、予定の書きかけの見た目を戻した値に合わせる。
   種類が「自分で入力…」なら名前の欄を開いたままに、終日なら時刻を隠したままにする */
function keepEventForm(card) {
  const sel = card.querySelector('#evKind'), box = card.querySelector('#evKindOwnWrap');
  if (sel && box && sel.value === KIND_OWN) box.style.display = 'block';
  const all = card.querySelector('#evAll');
  if (all && all.checked) showAllDay(card, true);
}

export function sideEmpty() {
  const el = document.getElementById('side');
  if (!el) return;
  el.dataset.id = '';
  /* もう出ているなら触らない。作り直すと、一覧のタブを切り替えるたびに案内まで薄く出直す */
  if (el.querySelector('#sideEmpty')) return;
  setHtml(el, html`<div id="sideEmpty"><div style="font-size:22px;font-weight:700;letter-spacing:.2em;color:rgba(255,255,255,.14)">就活</div><div>左の一覧から会社を選ぶと<br>ここに詳細が出ます。</div></div>`);
}

// ============================================================
// 描き直す
// ============================================================

/* 同じ会社を描き直すときは、前と同じ HTML なら触らない（保存完了の応答で2回描き直さない）。
   変わった部分も .tab-pane 自体は残して中身だけ差し替える。要素を作り直して scrollTop を書き戻すと強制リフローになるため。
   見出しとタブの中身の動きも止める。保存のたびに流れ直すと、画面が跳ねて見えるので */
function paintInto(card, c, force) {
  stage.cancel();
  const v = viewOf(c);
  const head = headHtml(c, v);
  const same = card.dataset.id === c.id;
  const headEl = same ? card.querySelector('.card-head') : null;
  const paneEl = same ? card.querySelector('.tab-pane') : null;
  if (!headEl || !paneEl) {
    const p = paneParts(c, v);
    keepLogos(card, () => setHtml(detailBody(card), cardInner(head, p.pane)));
    card._headHtml = head.s;
    rememberPane(card, p);
    bindRoute(card);
    card.dataset.id = c.id;
    keepEventForm(card);
    return;
  }

  if (headEl.style.animation !== 'none') headEl.style.animation = 'none';
  if (paneEl.style.animation !== 'none') paneEl.style.animation = 'none';
  const headSame = !force && card._headHtml === head.s;
  const paintHead = () => {
    if (headSame) return;
    keepLogos(headEl, () => setHtml(headEl, head));
    card._headHtml = head.s;
  };

  /* 概要で設定欄（#setwrap）の中身が変わっていないときは、要素の多い設定欄を作り直さず、
     今ある #setwrap をそのまま残して上だけを差し替える */
  const oldSet = ui.tab === 'info' && !force ? paneEl.querySelector('#setwrap') : null;
  if (oldSet && card._setKey === settingsKeyOf(c)) {
    const top = join(infoParts(c, v));
    const topSame = card._infoTopHtml === top.s;
    if (headSame && topSame) return;
    oldSet.remove();
    const snap = snapFields(card);
    paintHead();
    /* 中身の全体はもう前と違うので、次の比べで「同じ」と取り違えないよう pane の控えは捨てる */
    if (!topSame) {
      setHtml(paneEl, top);
      remember(card, { top: top.s, setKey: card._setKey });
    }
    paneEl.appendChild(oldSet);
    restoreFields(card, snap);
    return;
  }

  const p = paneParts(c, v);
  const paneSame = !force && card._paneHtml === p.pane.s;
  if (headSame && paneSame) return;
  const snap = snapFields(card);
  paintHead();
  if (!paneSame) {
    setHtml(paneEl, p.pane);
    rememberPane(card, p);
    bindRoute(paneEl);
  }
  restoreFields(card, snap);
  keepEventForm(card);
}

// ============================================================
// 開く・閉じる
// ============================================================

const sheetOf = (c, inner) => html`<div class="sheet"><div class="card detail" data-id="${c.id}"><div class="dbody">${inner}</div></div></div>`;
const sheetCard = () => document.querySelector('#sheet .sheet .card.detail');

function openSheet(c) {
  const v = viewOf(c);
  const head = headHtml(c, v);
  if (ui.tab !== 'info' || !canStage(document.getElementById('sheet'))) {
    const p = paneParts(c, v);
    showSheet(sheetOf(c, cardInner(head, p.pane)));
    const card = sheetCard();
    if (!card) return;
    card._headHtml = head.s;
    rememberPane(card, p);
    return;
  }
  /* 1コマ目は、見出しと先頭の主カードだけを置いて初回のレイアウトを軽くする。
     シートは2コマ目に下から上がり始めるので、残りを続く2コマで足しても見え方は変わらない */
  const parts = infoParts(c, v);
  const setKey = settingsKeyOf(c);
  showSheet(sheetOf(c, cardInner(head, parts[0] || '')));
  const card = sheetCard();
  if (!card) return;
  card._headHtml = head.s;
  remember(card, {});
  const pane = card.querySelector('.tab-pane');
  const id = c.id;
  stage.run([
    () => appendHtml(pane, join(parts.slice(1, 3))),
    () => {
      const set = settingsHtml(c), top = join(parts);
      appendHtml(pane, html`${join(parts.slice(3))}${set}`);
      remember(card, { pane: top.s + set.s, top: top.s, setKey });
    }
  ], { alive: () => card.isConnected && !card.closest('.sheet.out') && ui.openId === id && ui.tab === 'info' });
}

export function renderDetail(force) {
  const c = current();
  if (!c) {
    stage.cancel();
    ui.openId = null;
    if (isWide()) sideEmpty(); else closeSheet();
    return;
  }
  if (isWide()) {
    const side = document.getElementById('side');
    let card = side.querySelector('.card');
    if (!card) {
      setHtml(side, html`<div class="card"><div class="dbody"></div></div>`);
      card = side.querySelector('.card');
    }
    side.dataset.id = c.id;
    paintInto(card, c, force);
    return;
  }
  const card = document.querySelector('#sheet .sheet .card');
  if (card && card.classList.contains('detail')) { paintInto(card, c, force); return; }
  stage.cancel();
  openSheet(c);
}

/* 詳細を開く。同じ会社を開き直したときも、開いたときの動きは見せる */
export function openDetail(id) {
  const card = isWide() ? document.querySelector('#side .card') : null;
  /* 右に出ている会社をもう一度押したときは、概要のタブへ戻すだけにする。組み立て直すと、同じ中身が丸ごと出直して見える */
  if (card && ui.openId === id && card.dataset.id === id) { showTab('info'); return; }
  ui.openId = id;
  ui.tab = 'info';
  if (card) card.dataset.id = '';
  renderDetail();
}

export function closeDetail() {
  stage.cancel();
  if (isWide()) { ui.openId = null; sideEmpty(); rerenderAll(false); } else closeSheet();
}

/* 詳細が今、画面に出ているか（スマホでは、ほかのシートが出ていることもある） */
export function detailShown() {
  if (!ui.openId) return false;
  if (isWide()) return true;
  return !!document.querySelector('#sheet .card.detail');
}

// ============================================================
// タブを替える
// ============================================================

export function showTab(name) {
  const r = root();
  /* 今のタブをもう一度押しても、中身は同じなので作り直さない（後から足している途中なら、そのまま続ける） */
  if (ui.tab === name && r && r.querySelector('.tab-pane')) return;
  stage.cancel();
  ui.tab = name;
  if (!r) return;
  const pane = r.querySelector('.tab-pane');
  const c = current();
  /* DOM を書き換える前にスクロール位置を戻す。setHtml の直後に scrollTop を触ると強制リフローになるため */
  if (pane && pane.scrollTop) pane.scrollTop = 0;
  /* タブのボタンだけを付け直す（同じ列の「本選考へ ›」の見た目は変えない） */
  r.querySelectorAll('.tabs [data-act="tab"]').forEach((b) => { b.classList.toggle('on', b.dataset.v === name); });
  if (!pane || !c) return;
  const card = r.classList.contains('card') ? r : r.querySelector('.card');
  const v = viewOf(c);
  if (card) rememberTab(card, c, v);
  if (name !== 'info' && canStage(pane)) paintHalves(pane, card, c, v);
  else {
    const p = paneParts(c, v);
    setHtml(pane, p.pane);
    if (card) rememberPane(card, p);
  }
  bindRoute(pane);
  slideIn(pane);
}

/* 1コマ目は上半分だけを描き、画面の下に隠れる追加の欄や履歴は次のコマで足す */
function paintHalves(pane, card, c, v) {
  const name = ui.tab, id = c.id;
  const [top, tail] = tabHalves(name, c, v);
  setHtml(pane, top);
  if (card) remember(card, {});
  stage.run([() => {
    appendHtml(pane, tail);
    if (card) remember(card, { pane: top.s + tail.s });
  }], { alive: () => pane.isConnected && !pane.closest('.sheet.out') && ui.openId === id && ui.tab === name });
}

/* 中身が横から入る動きを流し直す。swap と swap-b を交互に付ける（app.css）。
   保存で描き直したときに付けた「動かさない」（animation:none）は外す。残っているとタブの動きも止まる */
function slideIn(pane) {
  pane.style.animation = '';
  const next = pane.classList.contains('swap') ? 'swap-b' : 'swap';
  pane.classList.remove('swap', 'swap-b');
  pane.classList.add(next);
}
