/*
 * 「アカウント」の画面と、はじめて開いたときの画面（ログイン・登録・この端末だけで使う）。
 * アカウントは、一覧の上の人のアイコンか、記録タブの下から開く。
 *   ・データの置き場所（端末内／GAS の互換モード）と、GAS からの取り込み・GAS への戻し
 *   ・同期（エンドツーエンド暗号化）：同期キーを作る・ほかの端末をつなぐ（ログイン・QR・リンク）・やめる・クラウドのデータを消す
 *   ・外部サービス（ロゴ探し・会社名の候補）の ON / OFF
 *   ・JSON の書き出しと読み込み
 *   ・説明と免責
 * 画面は html.js のテンプレートで組み、入力された値はそのまま HTML に入れない。
 */
import { html, setHtml } from '../html.js';
import { section, rowBtn } from './ig.js';
import { ask } from '../ui/dialog.js';
import { toast, busy, copyText } from '../ui/notice.js';
import { showSheet } from '../ui/sheet.js';
import * as storage from '../storage.js';
import * as db from '../local/db.js';
import * as store from '../store.js';
import { parseImport, importInto, exportData } from '../local/transfer.js';
import { isLocal, setMode, externalOn, setExternal } from '../prefs.js';
import { isEditing } from '../ui/editing.js';
import { hasGasConfig, callGas } from '../api.js';
import * as sync from '../sync/engine.js';
import { newLoginPassword, LOGIN_PW_MIN } from '../e2ee.js';
import { copyFileLogosById, lockExternalImages } from '../logo.js';
import { makeQr, qrPath } from '../qr.js';

/* main.js から受け取る。画面を作り直す・閉じる・読み込み直す */
let hooks = { restart: async () => {}, close: () => {}, reload: () => {} };
export function setDataHooks(h) { hooks = Object.assign({}, hooks, h); }

const fmtTime = (ms) => {
  if (!ms) return 'まだ';
  const d = new Date(ms);
  const p = (v) => ('0' + v).slice(-2);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

const note = (t) => html`<div class="dnote">${t}</div>`;

/* iPhone・iPad のブラウザのタブで開いているか。ホーム画面のアプリとは保存領域が別なので、つなぐ場所を聞く */
function iosTab() {
  try {
    const nav = window.navigator;
    const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    const app = nav.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    return ios && !app;
  } catch (e) { return false; }
}

/* QR を出している間だけ true。写真に撮られないよう、しばらくしたらしまう */
let qrOpen = false;
let qrTimer = 0;
const QR_MS = 3 * 60 * 1000;
function closeQr() {
  qrOpen = false;
  clearTimeout(qrTimer);
  document.removeEventListener('visibilitychange', hideQr);
}
/* アプリが裏に回ったらしまう。iPhone のアプリの切り替え画面などに、鍵の入った QR の絵が残らないように */
function hideQr() {
  if (!document.hidden || !qrOpen) return;
  closeQr();
  update();
}

function qrBlock() {
  const link = sync.linkFor(window.location.href);
  let m;
  try { m = makeQr(link); } catch (e) { return note('QR を作れませんでした。リンクをコピーして送ってください。'); }
  const n = m.length + 8;
  return html`<div class="dqr"><svg viewBox="0 0 ${n} ${n}" role="img" aria-label="連携用の QR コード" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${qrPath(m)}" fill="#000"/></svg></div><div class="ig-body">${note('つなぎたい端末のカメラで読みます。開いたページで「つなぐ」を押せば終わりです。')}${note('この QR を人に見せたり写真に撮られたりすると、データを全部読まれます。3分たつとしまいます。')}${note('iPhone でホーム画面のアプリを使っているときは、カメラで開いたページで「リンクをコピー」を選び、アプリの「アカウント」→「くわしい設定」で「コピーしたリンクでつなぐ」を押します。')}</div>`;
}

function placeSection() {
  const local = isLocal();
  const now = local ? 'この端末の中（端末内保存）' : 'Google スプレッドシート（GAS の互換モード）';
  const rows = local
    ? html`${rowBtn('d-to-gas', hasGasConfig() ? 'GAS の互換モードに戻す' : 'GAS の互換モードにする', 'blue')}`
    : html`${rowBtn('d-to-local', 'GAS のデータを取り込んで端末内に切り替える', 'blue')}`;
  return section('building', 'var(--blue)', 'データの置き場所', html`<div class="ig-body">${note('今の置き場所：' + now)}${local && note('この端末だけで使うなら、ログインも接続設定も要りません。オフラインでも追加・編集・削除ができます。カレンダーへの自動登録と Drive のフォルダ作りは、GAS の互換モードだけの機能です。')}${!local && html`<label class="dcheck"><span>パスワードも取り込む（1社ずつ取りに行くので時間がかかります）</span><input type="checkbox" class="sw" id="dPwImport"></label>`}</div>${rows}`);
}

/* 連携リンクでつなぐ行 */
const joinRows = () => html`${rowBtn('d-sync-paste', 'コピーしたリンクでつなぐ', 'blue')}<div class="ig-body"><div class="lab">連携リンクを貼ってつなぐ</div><input class="f" id="dLink" type="password" aria-label="連携リンク" autocomplete="off" placeholder="https://…#sync=…"></div>${rowBtn('d-sync-join', 'この端末をつなぐ', 'blue')}`;

/* 同期先の URL の欄。決まった同期先があるときは出さない */
const epField = () => !sync.defaultEndpoint() && html`<div class="lab">同期先（Cloudflare Workers の URL）</div><input class="f" id="dEp" aria-label="同期先の URL" inputmode="url" autocomplete="off" placeholder="https://〜.workers.dev" value="${sync.syncConfig().ep}">`;
const epValue = () => (val('dEp') || sync.defaultEndpoint()).replace(/\/+$/, '');

/* ID とパスワードの欄。name と autocomplete は、端末のパスワード保存に「ログインの欄」と分かってもらうために付ける。
   同じ画面にログインと登録が並ぶことがあるので、欄の id は k で分ける。
   青いボタンは画面に1つだけにしたいので、main を渡したものだけ塗る（たたんだ中のものは灰色のガラス） */
const loginForm = (act, o) => html`<form class="ig-body dform" data-submit="${act}"><input class="f" id="d${o.k || 'Login'}Id" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" aria-label="ID" placeholder="${o.fresh ? 'ID（3文字以上）' : 'ID'}" value="${o.id || ''}"><input class="f" id="d${o.k || 'Login'}Pw" name="password" type="password" autocomplete="${o.fresh ? 'new-password' : 'current-password'}" aria-label="パスワード" placeholder="${o.fresh ? 'パスワード（' + LOGIN_PW_MIN + '文字以上）' : 'パスワード'}"><label class="dcheck"><span>パスワードを表示する</span><input type="checkbox" class="sw" name="show" data-change="d-pwshow"></label>${o.fresh && html`<button type="button" class="dgen" data-act="d-login-gen">強いパスワードを作る</button>`}<button type="submit" class="big ${o.main ? '' : 'dsub'}"${o.main ? html` style="background:var(--blue);color:#fff"` : ''}>${o.ok}</button></form>`;

const iosNote = () => iosTab() && note('ホーム画面のアプリで使うなら、ここではなく、アプリの中で進めてください。');
const pwNotes = () => html`${note('パスワードを知っている人は、データを全部読めます。「強いパスワードを作る」で作るのがいちばん安全です。ほかで使っているものは使わないでください。')}${note('運営者もパスワードを知りません。忘れたときに決め直せるのは、ログインしている端末だけです。')}`;

const signupForm = (main) => html`<div class="ig-body">${pwNotes()}</div>${loginForm('d-signup', { k: 'New', fresh: true, main, ok: '登録する' })}`;

/* ふだんは要らないものを、たたんでおく */
const more = (title, body, open) => html`<details class="dmore acc"${open ? html` open` : ''}><summary>${title}</summary>${body}</details>`;

/* ID とパスワードを決めてあるか（この端末が知っている限りで） */
const hasLogin = () => !!sync.loginId() || sync.loginSet() === '1';

const account = (body) => section('person', 'var(--go)', 'ログインと同期', body);

/* ログインしていないとき */
function signedOut(error) {
  /* GAS の互換モードの端末でも、入る口は出す。ここが無いと、先に GAS から取り込むしかない。
     すると同じ会社が別の id で入り、統合で二重になる */
  const local = isLocal();
  const lead = local
    ? 'ログインすると、ほかの端末と同じデータが出ます。データはこの端末で暗号化してから送るので、サーバーにも中身は読めません。'
    : 'ログインすると、この端末は端末内保存に切り替わり、ログインした先のデータになります。';
  return account(html`<div class="ig-body">${note(lead)}${iosNote()}${error && html`<div class="dnote derr" role="alert">${error}</div>`}${epField()}</div>${loginForm('d-login', { main: true, ok: 'ログイン' })}${local && sync.signupOpen() && more('新しく登録する', signupForm())}${more('くわしい設定', html`${local && rowBtn('d-sync-new', '同期キーを作って始める', 'blue')}<div class="ig-body">${note('ID を使わずにつなぐときは、同期している端末の「つなぐ QR を出す」を、この端末のカメラで読みます。')}</div>${joinRows()}`)}`);
}

/* つながっているとき。入力の欄は出さず、変えたいときだけ開く所に入れる */
function signedIn(st) {
  const id = sync.loginId();
  const set = sync.loginSet();
  const who = id ? 'ログイン中：' + id : hasLogin() ? 'ログインの ID は決めてあります。この端末はつながっています。' : 'この端末はつながっています。';
  const form = (ok) => loginForm('d-login-set', { fresh: true, id, ok });
  /* まだ聞いていない（set が空の）間は、決めてあるのに「決める」と出さないよう、何も出さない */
  const first = !id && set === '0' && more('ID とパスワードを決める', html`<div class="ig-body">${note('決めると、ほかの端末ではログインするだけで同じデータが出ます。')}${pwNotes()}</div>${form('決める')}`);
  const change = hasLogin() && html`<div class="ig-body">${note('ID やパスワードを変えると、前のものでは入れなくなります。つないである端末はそのまま使えます。パスワードを忘れたときも、ここで決め直せます。')}</div>${form('この内容に変える')}${rowBtn('d-login-remove', 'ID とパスワードを消す', 'red')}`;
  const c = sync.syncConfig();
  return account(html`<div class="ig-body">${note(who)}${note('未送信：' + st.pending + '件　最後の同期：' + fmtTime(st.last))}${st.error && html`<div class="dnote derr" role="alert">${st.error}</div>`}</div>${rowBtn('d-sync-now', '今すぐ同期する', 'blue')}${first}${more('くわしい設定', html`${change}${rowBtn('d-sync-qr', qrOpen ? 'QR をしまう' : 'ほかの端末をつなぐ QR を出す', 'blue')}${qrOpen && qrBlock()}${rowBtn('d-sync-link', 'ほかの端末をつなぐリンクをコピー', 'blue')}<div class="ig-body">${note('同期先：' + c.ep)}${note('同期サーバーを自分で置いたときは、サーバーの ALLOWED_USER_IDS にこの端末の user_id を入れると使えるようになります（中身も鍵も分からない値です）。')}</div>${rowBtn('d-uid', 'user_id をコピー', 'blue')}${rowBtn('d-cloud-delete', 'クラウド上のデータを完全に消す', 'red')}`, qrOpen)}${rowBtn('d-sync-stop', 'ログアウト', 'red')}`);
}

function syncSection() {
  const st = sync.status();
  return st.enabled ? signedIn(st) : signedOut(st.error);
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

const mark = (text) => html`<div class="setupMark" role="heading" aria-level="1" tabindex="-1">${text}</div>`;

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

/* はじめて開いたときの画面。ログインの欄をそのまま出し、1画面で終わるようにする */
export function renderWelcome(signup) {
  const open = sync.signupOpen();
  showBox('welcome', signup
    ? html`${mark('就活')}<div class="setupLead">ID とパスワードを決めるだけで始められます。</div>${iosNote()}${epField()}${signupForm(true)}<button type="button" class="gh setupLocal" data-act="w-login">ログインに戻る</button><div class="wabout">${aboutDetails('説明と免責')}</div>`
    : html`${mark('就活')}<div class="setupLead">選考の予定と締切を、まとめて管理します。</div>${iosNote()}${epField()}${loginForm('d-login', { main: true, ok: 'ログイン' })}<div class="wor">または</div>${open && html`<button type="button" class="big dclose" data-act="w-signup">新しく登録</button>`}<button type="button" class="big dclose" data-act="w-skip">${open ? '登録せずに使う' : 'この端末だけで使う'}</button><div class="setupLead">データはこの端末の中にだけ置きます。<br>あとからログインもできます。</div>`);
}

function extSection() {
  const on = externalOn();
  return section('photo', 'var(--wait)', '外部サービス', html`<div class="ig-body">${note('ロゴを探すときと、会社名の候補を出すときに、Wikidata・Wikipedia・会社のサイトへ問い合わせます。志望する会社の名前やドメインが相手に伝わるので、最初は OFF です。OFF の間は頭文字のアイコンを出します。')}${note('今：' + (on ? 'ON' : 'OFF'))}</div>${rowBtn('d-ext', on ? 'OFF にする' : 'ON にする', 'blue')}`);
}

function backupSection() {
  return section('list', 'var(--indigo)', 'バックアップ', html`<div class="ig-body">${note('全部のデータを JSON のファイルに書き出します。ファイルは暗号化されないので、置き場所に気をつけてください。')}<label class="dcheck"><span>パスワードも含める</span><input type="checkbox" class="sw" id="dPwExport"></label></div>${rowBtn('d-export', 'JSON で書き出す', 'blue')}${rowBtn('d-import', 'JSON を読み込む', 'blue')}<input type="file" id="dFile" accept="application/json,.json" data-change="d-file" hidden>`);
}

/* 説明と免責。最初の画面（登録する前）でも読めるようにする */
const aboutDetails = (title) => html`<details class="dabout acc"><summary>${title}</summary><p>データは最初、この端末のブラウザの保存領域にだけ置きます。パスワードも含めて暗号化せずに置くので、この端末を使える人には見られることがあります。ブラウザのデータを消す・アプリを消す・端末をなくすと、データも消えます。ときどき JSON で書き出してください。</p><p>同期を使うと、データはこの端末で AES-256-GCM で暗号化してから送ります。暗号化の鍵は同期キーから作り、端末の外には出しません。同期先のサーバーが受け取るのは、ランダムな id・時刻・暗号文と、使う人を見分けるための値（同期キーから作りますが、暗号化の鍵は分かりません）です。通信なので、IP アドレスも同期先に伝わります。</p><p>ログインの ID とパスワードを決めると、ID を変換した値、パスワードから作ったログインの印、パスワードから作った鍵で包んだ同期キーも同期先に置きます。パスワードそのものは送りません。ただし、当てられやすいパスワードだと、サーバーの中身を手に入れた人にデータを読まれるおそれがあります。</p><p>ログインの ID とパスワード、または同期キー（連携リンク）を知っている人は、データを全部読めます。自分だけで使ってください。パスワードを忘れても、つないである端末があれば決め直せます。つないである端末が1台も無く、パスワードも同期キーも分からなくなると、クラウドの暗号文から元に戻す方法はありません（運営者にも戻せません）。</p><p>「クラウド上のデータを完全に消す」は、暗号文と削除の印をサーバーから消します。サーバーの会社（Cloudflare）の復元用の控えには最長7日ほど残ることがありますが、中身は暗号文のままです。使えなくした印として、使う人を見分ける値だけは残します。ログインの ID とパスワードも消え、その同期キーはもう使えなくなり、ほかの端末も次に同期したときに止まります。この端末のデータは残ります。</p><p>人から送られた連携リンクではつながないでください。リンクを作った人に、そのあと入れたデータを読まれます。</p><p>このアプリは、作った人が自分で使うためのものです。データの消失や、同期先のサービスの止まりなどについて保証はしません。わざと、または重い不注意で損害を与えたときなど、法律で責任を負う場合は別です。</p></details>`;

function aboutSection() {
  return section('flag', 'var(--n-8)', '説明と免責', html`<div class="ig-body">${aboutDetails('読む')}</div>`);
}

/* 開いている「アカウント」の中身の箱。閉じる動きの途中なら null */
const dataBody = () => document.querySelector('#sheet .sheet:not(.out) > .dataView > .dataBox');

let dataChunkRaf = 0;
let dataChunkTimer = 0;
function cancelDataChunk() {
  if (dataChunkRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(dataChunkRaf);
  clearTimeout(dataChunkTimer);
  dataChunkRaf = 0;
  dataChunkTimer = 0;
}

/* 詳細や追加と同じシートで出す。×・下へのスワイプ・外側を押す・Esc で一覧に戻れる。
   もう開いていれば中身だけを差し替える（シートごと作り直すと、下から出る動きがもう一度流れる） */
export function renderData(msg) {
  cancelDataChunk();
  const box = dataBody();
  /* 押したボタンごと描き直すと、読み上げやキーボードの位置がページの先頭に戻ってしまう。見出しに移しておく */
  const move = !box || box.contains(document.activeElement);
  const sheetBox = document.getElementById('sheet');
  const canStage = !box && sheetBox && typeof sheetBox.animate === 'function' && typeof requestAnimationFrame === 'function';
  if (canStage) {
    /* スマホでアカウントのシートを新規に開く1コマ目は先頭の「ログインと同期」だけ配置し、
       上がり始める続く2コマで残りのセクションを差し込んで初回レイアウトを軽くする */
    const first = html`${msg && html`<div class="setupErr" role="alert">${msg}</div>`}${syncSection()}`;
    showSheet(html`<div class="sheet"><div class="card dataView"><div class="grab"></div><button type="button" class="sideclose" data-act="d-close" aria-label="閉じる"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button><div class="dhead" role="heading" aria-level="1" tabindex="-1">アカウント</div><div class="add-in dataBox">${first}</div></div></div>`);
    const openedBox = dataBody();
    if (!openedBox) return;
    const appendPart = (h) => {
      const tmp = document.createElement('div');
      setHtml(tmp, h);
      while (tmp.firstChild) openedBox.appendChild(tmp.firstChild);
    };
    const nextFrame = (fn) => {
      dataChunkRaf = requestAnimationFrame(() => {
        dataChunkRaf = 0;
        dataChunkTimer = setTimeout(() => { dataChunkTimer = 0; fn(); }, 0);
      });
    };
    const queue = [placeSection, extSection, backupSection, aboutSection];
    let focused = false;
    const pump = () => {
      if (!openedBox.isConnected || dataBody() !== openedBox) return;
      if (!focused) {
        focused = true;
        /* DOM を追加する前に既存の .dhead へフォーカスを移し、追加直後の強制レイアウトを避ける */
        const head = move && document.querySelector('#sheet .dhead');
        if (head) head.focus({ preventScroll: true });
      }
      const fn = queue.shift();
      if (fn) appendPart(fn());
      if (queue.length) nextFrame(pump);
    };
    nextFrame(pump);
    return;
  }
  const body = html`${msg && html`<div class="setupErr" role="alert">${msg}</div>`}${syncSection()}${placeSection()}${extSection()}${backupSection()}${aboutSection()}`;
  if (box) {
    const top = box.scrollTop;
    setHtml(box, body);
    box.scrollTop = top;
  } else {
    showSheet(html`<div class="sheet"><div class="card dataView"><div class="grab"></div><button type="button" class="sideclose" data-act="d-close" aria-label="閉じる"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l8 8M10 2l-8 8"/></svg></button><div class="dhead" role="heading" aria-level="1" tabindex="-1">アカウント</div><div class="add-in dataBox">${body}</div></div></div>`);
  }
  const head = move && document.querySelector('#sheet .dhead');
  if (head) head.focus({ preventScroll: true });
}

/* 開いているときだけ描き直す。待っている間に閉じていたら、開き直さない */
function update(msg) {
  if (dataBody()) renderData(msg);
}

function val(id) {
  const el = document.getElementById(id);
  return el ? String(el.value || '').trim() : '';
}
function showPw(form, on) {
  form.elements.password.type = on ? 'text' : 'password';
  const sw = form.elements.show;
  if (sw.checked === on) return;
  sw.checked = on;
  /* ガラスのスイッチは change を見てつまみを動かすので、コードから変えたときも知らせる */
  sw.dispatchEvent(new window.Event('change', { bubbles: true }));
}
/* フォームの ID とパスワード。どちらかが空なら知らせて null */
function readLogin(form) {
  const id = form.elements.username.value.trim(), pw = form.elements.password.value.trim();
  if (id && pw) return { id, pw };
  toast('ID とパスワードを入れてください。');
  return null;
}
/* 「取り消す」を待っている操作は、まだ端末内の保存に入っていない。先に書き込まないと、消すときに数え落とす。
   storage の控えも見るのは、別のタブで待っている分があるため */
const waiting = () => store.hasPending() || storage.getJson('outbox', []).length > 0;

/* 端末のデータを消しても戻せるか。送り切れない・圏外・ログインが無いときは戻せないので、消させない */
async function safeToWipe() {
  busy(true);
  try {
    await store.settle(3000);
    return await sync.canRestore() && !waiting();
  } catch (e) {
    return false;
  } finally { busy(false); }
}

async function logout() {
  const safe = await safeToWipe();
  /* 確かめたら、ほかの端末でクラウドのデータが消されていて同期が止まった。やめるものがもう無いので、理由だけ出す */
  if (!sync.enabled()) { update(); return; }
  let wipe = false;
  if (safe && db.hasData()) {
    const keep = await ask({ title: 'ログアウトしますか？', message: 'この端末のデータを残すか、消すかを選んでください。クラウドのデータとほかの端末はそのままで、またログインすれば戻ります。', ok: '残してログアウト', cancel: '消してログアウト', dismiss: null });
    if (keep === null) return;
    wipe = !keep;
    const logos = Object.keys(storage.getJson('file_logos', {})).length ? 'ロゴに選んだ画像はこの端末にしか無いので、戻りません。' : '';
    if (wipe && !(await ask({ title: 'この端末のデータを消しますか？', message: 'この端末から会社・予定・パスワードを消します。クラウドには残っているので、ID とパスワードでログインすれば戻ります。' + logos, slide: '引いて消してログアウト', tone: 'red' }))) return;
  } else {
    const left = db.outbox().length;
    const back = hasLogin() ? '' : 'ID とパスワードを決めていないので、連携リンクを控えていなければ、もうつなぎ直せません。';
    /* 消す方を出さない理由が分からないと、壊れたように見える */
    const why = !safe && db.hasData() && !left && !back ? '今はクラウドに全部あるかを確かめられないので、端末のデータを消す方は選べません。' : '';
    const ok = await ask({ title: 'ログアウトしますか？', message: 'この端末のデータは残ります。クラウドのデータとほかの端末はそのままです。' + (left ? 'まだ送れていない変更が ' + left + ' 件あり、ほかの端末には出ません。' : '') + why + back, ok: 'ログアウト', tone: 'red' });
    if (!ok) return;
  }
  /* 選んでいる間に、別のタブで変えたりクラウドが消されたりしたかもしれない。消すと戻せないので、直前にもう一度確かめる */
  if (wipe && !(await safeToWipe())) {
    update();
    toast('クラウドに全部あるかを確かめられなかったので、消しませんでした。もう一度試してください。');
    return;
  }
  sync.clearSync();
  closeQr();
  if (!wipe) { update(); return; }
  db.wipe();
  dropModeCaches();
  /* 選んだ画像も、その会社を見ていた跡なので残さない */
  storage.remove('file_logos');
  await hooks.restart({ fresh: true });
}
let leaving = false;

/* 貼られた文字から連携リンクを読む。URL ごとでも、# の後ろだけでもよい */
function readLink(text) {
  const i = text.indexOf('#');
  return sync.parseLink(i >= 0 ? text.slice(i) : text);
}
function checked(id) {
  const el = document.getElementById(id);
  return !!(el && el.checked);
}

/* 前のモードの控え（一覧の控え・待たせた操作）は、id の形が違うので持ち越さない */
function dropModeCaches() {
  ['cache', 'outbox'].forEach(storage.remove);
}

/**
 * この端末にデータがあるときに、つなぐ先・読み込む分とどう合わせるかを聞く。
 * 'merge' / 'replace' / null（やめる）
 */
async function askHow(what) {
  db.reset();
  if (!db.hasData()) return 'replace';
  const a = await ask({ title: 'この端末のデータをどうしますか？', message: '「統合」はこの端末の分も残して' + what + 'と合わせます。「置き換え」はこの端末の分を消して、' + what + 'の分だけにします。', ok: '統合する', cancel: '置き換える', dismiss: null });
  if (a === null) return null;
  if (a) return 'merge';
  const sure = await ask({ title: 'この端末のデータを消しますか？', message: 'この端末にある会社・予定・パスワードが消え、元には戻せません。先に JSON で書き出しておくと安心です。', slide: '引いて置き換え', tone: 'red' });
  return sure ? 'replace' : null;
}

/**
 * 連携リンク（#sync=…）でつなぐ。main.js が起動時にフラグメントを読んで呼ぶ
 */
export async function joinSync(link, opts) {
  if (!link || link.error) { toast((link && link.error) || '連携リンクを読めませんでした。'); return false; }
  /* iPhone では、カメラで読むと Safari が開く。ホーム画面のアプリとは保存領域が別なので、ここでつなぐとアプリには入らない */
  if (opts && opts.opened && iosTab()) {
    const where = await ask({ title: 'ホーム画面のアプリでつなぎますか？', message: 'iPhone では、ホーム画面のアプリと Safari でデータを別々に置きます。アプリで使うなら、リンクをコピーして、アプリの「アカウント」→「くわしい設定」で「コピーしたリンクでつなぐ」を押してください。', ok: 'リンクをコピー', cancel: 'このページでつなぐ', dismiss: null });
    if (where === null) return false;
    if (where) {
      const base = window.location.origin + window.location.pathname;
      copyText(sync.linkOf(base, link.ep, link.key), '連携リンク');
      return false;
    }
  }
  /* 自分で ID とパスワードを入れたとき（opts.login）は、つなぐ先を自分で選んでいるので聞かない。
     リンクを開いただけでつながないよう、必ずつなぐ先を見せて確かめる。人から送られたリンクでつなぐと、
     そのあと入れる会社やパスワードが、リンクを作った人の鍵で暗号化されて、その人のサーバーへ送られてしまう */
  const cur = sync.syncConfig();
  const switching = sync.enabled() && (cur.ep !== link.ep || cur.key !== link.key);
  const go = (opts && opts.login) || await ask({
    title: 'この同期先につなぎますか？',
    message: 'つなぐ先：' + link.ep + '。これからのデータは、このリンクの同期キーで暗号化してここへ送ります。自分の端末で作ったリンクでなければ、つながないでください（作った人にデータを全部読まれます）。' +
      (switching ? '今の同期（' + cur.ep + '）はやめます。' : ''),
    ok: 'つなぐ',
    tone: switching ? 'red' : undefined
  });
  if (!go) return false;
  if (!isLocal()) {
    const ok = await ask({ title: '端末内保存に切り替えてつなぎますか？', message: '今は GAS の互換モードです。GAS の接続設定は残すので、あとで「アカウント」から戻せます。', ok: '切り替えてつなぐ' });
    if (!ok) return false;
  }
  const local = isLocal();
  const how = await askHow(opts && opts.login ? 'クラウド' : 'つなぐ先');
  if (!how) return false;
  db.reset();
  /* 手元を消すのは、つなぐ先に代わりのデータがあると分かってから。使えない鍵や空の先につなぐと、手元の分まで無くなる */
  if (how === 'replace' && db.hasData()) {
    busy(true);
    let why = '';
    try {
      if (!(await sync.peek(link.ep, link.key))) why = 'つなぐ先に、この鍵で読めるデータがありません。';
    } catch (e) { why = e.message; } finally { busy(false); }
    if (why) { toast(why + 'この端末のデータはそのままです。'); return false; }
  }
  if (!local) { setMode('local'); dropModeCaches(); }
  /* 統合は、送る印を付け切ってからつなぐ（付け切れなければ、つながずに止まる）。置き換えは、つないでから消す */
  if (how !== 'replace') db.markAllDirty();
  sync.setSync(link.ep, link.key);
  if (link.id) sync.keepLoginId(link.id);
  if (how === 'replace') { db.wipe(); dropModeCaches(); }
  /* 置き換えたら、同じ同期先のつなぎ直しでも、前の続きからではなく全部を取り直す（でないと手元が空のまま） */
  if (how === 'replace') sync.restartCursor();
  toast('つなぎました。同期しています…', true);
  /* restart が同期を始めるので、それを待つ（ここでもう1回呼ぶと、同じ同期が2回走る） */
  await hooks.restart();
  await sync.whenIdle();
  return true;
}

const acts = {
  'd-close': () => { closeQr(); hooks.close(); },

  'd-to-gas': async () => {
    const ok = await ask({ title: 'GAS の互換モードに戻しますか？', message: '端末内のデータはこの端末に残ります。端末内で変えた分は、スプレッドシートには入っていません。', ok: '戻す' });
    if (!ok) return;
    closeQr();
    setMode('gas');
    dropModeCaches();
    await hooks.restart();
  },

  'd-to-local': async () => {
    const withPw = checked('dPwImport');
    if (!hasGasConfig()) { setMode('local'); dropModeCaches(); await hooks.restart(); return; }
    const ok = await ask({ title: '端末内に切り替えますか？', message: 'GAS のデータを取り込んで、この端末に保存します。GAS の接続設定は残すので、あとで戻せます（端末内で変えた分はシートには入りません）。', ok: '取り込んで切り替える' });
    if (!ok) return;
    busy(true);
    let parsed;
    /* パスワードを取れなかった会社。黙って飛ばすと、移したつもりで GAS を片付けたときに無くなる */
    const missed = [];
    try {
      const r = await callGas('getData', {}, { retry: 2, expect: 'companies', hedge: true });
      const passwords = [];
      if (withPw) {
        /* 1社ずつ。パスワードは一覧には載らないので、押したときと同じ口から取る */
        for (const c of r.companies || []) {
          try {
            const p = await callGas('getPassword', { id: c.id }, { retry: 1 });
            if (p && p.pw) passwords.push({ companyId: c.id, pw: p.pw });
          } catch (e) { missed.push(c.name); }
        }
      }
      parsed = parseImport({ companies: r.companies, events: r.events, passwords });
    } catch (e) {
      busy(false);
      toast('GAS から取り込めませんでした：' + e.message);
      return;
    }
    busy(false);
    if (missed.length && !(await ask({ title: 'パスワードを取れなかった会社があります', message: missed.length + '社（' + missed.slice(0, 5).join('、') + (missed.length > 5 ? ' ほか' : '') + '）のパスワードを取れませんでした。このまま切り替えると、その分は端末内に入りません（スプレッドシートには残っています）。', ok: 'このまま切り替える' }))) return;
    const how = await askHow('GAS のデータ');
    if (!how) return;
    const res = importInto(parsed, how);
    copyFileLogosById(parsed.idMap);
    setMode('local');
    dropModeCaches();
    await hooks.restart();
    toast(res.added + '社を取り込みました。' + (res.dup ? '同じ名前の' + res.dup + '社は足しませんでした。' : ''), true);
  },

  'd-sync-new': async () => {
    const ep = epValue();
    if (!sync.validSyncEndpoint(ep)) { toast('同期先の URL は https://〜.workers.dev の形です。'); return; }
    const ok = await ask({ title: '同期を始めますか？', message: '新しい同期キーを作り、この端末のデータを暗号化して送ります。同期キーをなくすと、クラウドから元に戻す方法はありません。始めたら、ID とパスワードを決めてください。', ok: '始める' });
    if (!ok) return;
    const done = sync.startNew(ep);
    update();
    await done;
    /* 待っている間に閉じていたら出さない（失敗は人のアイコンの印で分かる） */
    update(sync.status().error);
  },

  'w-signup': () => renderWelcome(true),
  'w-login': () => renderWelcome(),
  'w-skip': () => hooks.restart(),

  'd-login': async (form) => {
    const f = readLogin(form);
    if (!f) return;
    busy(true);
    let link;
    try { link = await sync.login(epValue(), f.id, f.pw); } finally { busy(false); }
    const done = await joinSync(link, { login: true });
    /* うまくいったら、そのまま一覧でデータを見せる。だめなら理由をこの画面に出す */
    if (done && sync.status().error) renderData(sync.status().error);
  },

  'd-signup': async (form) => {
    const f = readLogin(form);
    if (!f) return;
    showPw(form, false);
    busy(true);
    try { await sync.signUp(epValue(), f.id, f.pw); } finally { busy(false); }
    await hooks.restart({ synced: true });
    toast('登録しました。ほかの端末でもログインできます。', true);
  },

  'd-login-set': async (form) => {
    const f = readLogin(form);
    if (!f) return;
    /* 表示したままだと、端末のパスワード保存が「パスワードの欄」と気付かない */
    showPw(form, false);
    busy(true);
    try { await sync.setLogin(f.id, f.pw); } finally { busy(false); }
    update();
    toast('決めました。ほかの端末でログインできます。', true);
  },

  'd-login-gen': (el) => {
    const form = el.closest('form');
    form.elements.password.value = newLoginPassword();
    showPw(form, true);
    toast('作りました。忘れないように控えてください。', true);
  },

  'd-login-remove': async () => {
    const ok = await ask({ title: 'ID とパスワードを消しますか？', message: 'この ID とパスワードでは、もうログインできなくなります。つないである端末の同期とデータはそのままです。', ok: '消す', tone: 'red' });
    if (!ok) return;
    busy(true);
    try { await sync.removeLogin(); } finally { busy(false); }
    update();
  },

  'd-sync-join': async () => {
    const link = readLink(val('dLink'));
    if (!link) { toast('連携リンクを貼ってください。'); return; }
    const done = await joinSync(link);
    if (done) openAccount(sync.status().error);
  },

  'd-sync-paste': async () => {
    let raw = '';
    try { raw = String(await window.navigator.clipboard.readText() || '').trim(); } catch (e) { /* 読めなければ欄に貼ってもらう */ }
    const link = readLink(raw);
    if (!link) { toast('コピーした連携リンクが見つかりません。下の欄に貼ってください。'); return; }
    const done = await joinSync(link);
    if (done) openAccount(sync.status().error);
  },

  'd-sync-qr': () => {
    if (qrOpen) { closeQr(); update(); return; }
    qrOpen = true;
    clearTimeout(qrTimer);
    document.addEventListener('visibilitychange', hideQr);
    qrTimer = setTimeout(() => { closeQr(); update(); }, QR_MS);
    update();
  },

  'd-uid': () => copyText(sync.userId(), 'user_id'),

  'd-sync-now': async () => {
    await sync.syncNow('手で');
    update(sync.status().error);
    if (!sync.status().error) toast('同期しました。', true);
  },

  'd-sync-link': async () => {
    const ok = await ask({ title: 'リンクをコピーしますか？', message: 'このリンクを知っている人は、データを全部読めます。自分の端末にだけ送ってください（メッセージアプリやメールに残らないよう、送ったら消してください）。', ok: 'コピーする' });
    if (!ok) return;
    copyText(sync.linkFor(window.location.href), '連携リンク');
  },

  'd-sync-stop': async () => {
    /* 続けて押すと、2つ目の確かめが1つ目を閉じてしまう */
    if (leaving) return;
    leaving = true;
    try { await logout(); } finally { leaving = false; }
  },

  'd-cloud-delete': async () => {
    const ok = await ask({ title: 'クラウド上のデータを完全に消しますか？', message: '暗号文と削除の印をサーバーから消し、この端末の同期も止めます。サーバーの会社の復元用の控えには最長7日ほど残ることがありますが、中身は暗号文のままです。この端末のデータは残ります。この同期キーとログインの ID・パスワードはもう使えなくなり、ほかの端末も次に同期したときに止まります。元には戻せません。', slide: '引いて完全に消す', tone: 'red' });
    if (!ok) return;
    busy(true);
    try {
      await sync.deleteCloud();
      sync.clearSync();
      closeQr();
      busy(false);
      update();
      toast('クラウド上のデータを消しました。', true);
    } catch (e) {
      busy(false);
      toast('消せませんでした：' + e.message);
    }
  },

  'd-ext': async () => {
    if (externalOn()) {
      setExternal(false);
      lockExternalImages();
      /* 前に読んだロゴの控えも捨てる（OFF の間に、控えから外の画像を出さないように） */
      try { const sw = navigator.serviceWorker && navigator.serviceWorker.controller; if (sw) sw.postMessage('clearLogoCache'); } catch (e) { /* 何もしない */ }
      update();
      toast('外部サービスを OFF にしました。', true);
      return;
    }
    const ok = await ask({ title: '外部サービスを使いますか？', message: 'ロゴを探すときと会社名の候補を出すときに、志望する会社の名前やドメインが Wikidata・Wikipedia・会社のサイトに伝わります。ON にすると読み込み直します。', ok: '使う' });
    if (!ok) return;
    setExternal(true);
    hooks.reload();
  },

  'd-export': async () => {
    const withPw = checked('dPwExport');
    if (withPw) {
      const ok = await ask({ title: 'パスワードも書き出しますか？', message: 'ファイルは暗号化されません。パスワードがそのまま入ります。', ok: '書き出す' });
      if (!ok) return;
    }
    const data = isLocal() ? exportData(withPw) : null;
    if (!data) { toast('GAS の互換モードでは、先に端末内に切り替えてから書き出してください。'); return; }
    const text = JSON.stringify(data, null, 2);
    const d = new Date();
    const p = (v) => ('0' + v).slice(-2);
    const name = 'shukatsu-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.json';
    if (typeof Blob !== 'function' || !window.URL || typeof window.URL.createObjectURL !== 'function') { toast('この端末では書き出せませんでした。'); return; }
    const U = window.URL;
    const url = U.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    /* 保存が始まる前に消すと落とせない端末があるので、少し待ってから片付ける */
    setTimeout(() => { if (typeof U.revokeObjectURL === 'function') U.revokeObjectURL(url); }, 1000);
    toast(data.companies.length + '社を書き出しました。', true);
  },

  'd-import': () => {
    const el = document.getElementById('dFile');
    if (el) el.click();
  }
};

/* ファイルを選んだら読む（main.js の change から呼ぶ） */
export async function importFile(input) {
  const file = input && input.files && input.files[0];
  if (input) input.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { toast('ファイルが大きすぎます（5MBまで）。'); return; }
  let parsed;
  try {
    const text = await file.text();
    parsed = parseImport(JSON.parse(text));
  } catch (e) {
    toast('読み込めませんでした：' + (e instanceof SyntaxError ? 'JSON の形が違います。' : e.message));
    return;
  }
  if (!isLocal()) {
    const ok = await ask({ title: '端末内保存に切り替えて読み込みますか？', message: '今は GAS の互換モードです。読み込んだデータは、この端末の中に保存します。', ok: '切り替えて読み込む' });
    if (!ok) return;
  }
  const how = await askHow('読み込むファイル');
  if (!how) return;
  const res = importInto(parsed, how);
  if (!isLocal()) setMode('local');
  dropModeCaches();
  await hooks.restart();
  toast(res.added + '社を読み込みました。' + (res.dup ? '同じ名前の' + res.dup + '社は足しませんでした。' : ''), true);
}

/* main.js の data-act の表に足す */
export const dataActions = acts;

export const dataChanges = { 'd-file': (el) => importFile(el), 'd-pwshow': (el) => showPw(el.form, el.checked) };
