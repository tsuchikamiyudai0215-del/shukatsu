/*
 * 「アカウント」と最初の画面を出す。開く・描き直す・QR を出し入れする。
 */
import { html, setHtml } from '../../html.js';
import { showSheet } from '../../ui/sheet.js';
import { canStage, appendHtml, createStage } from '../../ui/stage.js';
import { isEditing } from '../../ui/editing.js';
import * as sync from '../../sync/engine.js';
import { syncSection, calendarSection, placeSection, extSection, backupSection, aboutSection, welcomeBody } from './parts.js';

/* 開いている「アカウント」の中身の箱。閉じる動きの途中なら null */
const dataBody = () => document.querySelector('#sheet .sheet:not(.out) > .dataView > .dataBox');

const accountSheet = (body) => html`<div class="sheet"><div class="card dataView"><div class="grab"></div><button type="button" class="sideclose" data-act="d-close" aria-label="閉じる"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button><div class="dhead" role="heading" aria-level="1" tabindex="-1">アカウント</div><div class="add-in dataBox">${body}</div></div></div>`;

function focusHead() {
  const head = document.querySelector('#sheet .dhead');
  if (head) head.focus({ preventScroll: true });
}

/* 後のコマで足す順番。描き直すときは、前の続きを捨てる */
const stage = createStage();

/* 詳細や追加と同じシートで出す。×・下へのスワイプ・外側を押す・Esc で一覧に戻れる。
   もう開いていれば中身だけを差し替える（シートごと作り直すと、下から出る動きがもう一度流れる） */
export function renderData(msg) {
  stage.cancel();
  const box = dataBody();
  const top = html`${msg && html`<div class="setupErr" role="alert">${msg}</div>`}${syncSection(qrOpen)}`;
  const rest = [calendarSection, placeSection, extSection, backupSection, aboutSection];
  if (box) {
    /* 押したボタンごと描き直すと、読み上げやキーボードの位置がページの先頭に戻ってしまう。見出しに移しておく */
    const move = box.contains(document.activeElement);
    const at = box.scrollTop;
    setHtml(box, html`${top}${rest.map((part) => part())}`);
    box.scrollTop = at;
    if (move) focusHead();
    return;
  }
  if (!canStage(document.getElementById('sheet'))) {
    showSheet(accountSheet(html`${top}${rest.map((part) => part())}`));
    focusHead();
    return;
  }
  /* 新しく開く1コマ目は、先頭の「ログインと同期」だけを置く。残りは、シートが上がり始める次のコマから足す */
  showSheet(accountSheet(top));
  const opened = dataBody();
  if (!opened) return;
  const steps = rest.map((part) => () => appendHtml(opened, part()));
  /* 中身を足す前に見出しへ移す。足した直後に移すと、その場でレイアウトの計算が起きる */
  steps[0] = () => { focusHead(); appendHtml(opened, rest[0]()); };
  stage.run(steps, { alive: () => opened.isConnected && dataBody() === opened });
}

/* 開いているときだけ描き直す。待っている間に閉じていたら、開き直さない */
export function update(msg) {
  if (dataBody()) renderData(msg);
}

/* 画面を開く。ほかの端末で ID を決めた・変えたかもしれないので、開いたときに1回だけ聞く */
export function openAccount(msg) {
  /* 下へ引いて閉じたときも、開き直したら QR はしまっておく */
  if (!dataBody()) closeQr();
  renderData(msg);
  /* つながらなくても、前に聞いた分で出してあるので黙っておく */
  sync.checkLogin().then((changed) => {
    if (!changed || !dataBody() || isEditing()) return;
    /* 見ている間に描き直すので、開いた所は開いたままにする */
    const opened = Array.from(document.querySelectorAll('.dataView details[open] > summary'), (s) => s.textContent);
    renderData(msg);
    document.querySelectorAll('.dataView details > summary').forEach((s) => { if (opened.includes(s.textContent)) s.parentElement.open = true; });
  }).catch(() => {});
}

// ============================================================
// QR
// ============================================================

/* QR を出している間だけ true。写真に撮られないよう、しばらくしたらしまう */
let qrOpen = false;
let qrTimer = 0;
const QR_MS = 3 * 60 * 1000;
export function closeQr() {
  qrOpen = false;
  clearTimeout(qrTimer);
  document.removeEventListener('visibilitychange', hideQr);
}

export function toggleQr() {
  if (qrOpen) { closeQr(); update(); return; }
  qrOpen = true;
  clearTimeout(qrTimer);
  document.addEventListener('visibilitychange', hideQr);
  qrTimer = setTimeout(() => { closeQr(); update(); }, QR_MS);
  update();
}

/* アプリが裏に回ったらしまう。iPhone のアプリの切り替え画面などに、鍵の入った QR の絵が残らないように */
function hideQr() {
  if (!document.hidden || !qrOpen) return;
  closeQr();
  update();
}

// ============================================================
// 最初の画面
// ============================================================

/* 下のタブバーと右の板をしまって、板を1枚だけ出す */
function showBox(cls, body) {
  const dock = document.getElementById('tabbar');
  if (dock) dock.style.display = 'none';
  const side = document.getElementById('side');
  if (side) setHtml(side, html``);
  const app = document.getElementById('app');
  /* 押したボタンごと描き直すと、読み上げやキーボードの位置がページの先頭に戻ってしまう。見出しに移しておく */
  const move = app.contains(document.activeElement);
  setHtml(app, html`<div class="setup ${cls}"><div class="setupBox dataBox">${body}</div></div>`);
  const head = move && app.querySelector('.setupMark');
  if (head) head.focus({ preventScroll: true });
}

export function renderWelcome(signup) { showBox('welcome', welcomeBody(signup)); }
