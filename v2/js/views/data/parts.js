/*
 * 「アカウント」と最初の画面の HTML を組み立てる。今の様子を読んで html`` を返すだけで、画面には触らない。
 * いつ出すかは paint.js が決める。入力された値は、そのまま HTML に入れない（html.js が文字に直す）。
 */
import { html } from '../../html.js';
import { section, rowBtn } from '../ig.js';
import { isLocal, externalOn, syncEnabled } from '../../prefs.js';
import { hasGasConfig, config } from '../../api.js';
import { calendarStatus } from '../../calendar.js';
import * as sync from '../../sync/engine.js';
import { LOGIN_PW_MIN } from '../../e2ee.js';
import { makeQr, qrPath } from '../../qr.js';
import { iosTab, hasLogin } from './common.js';

const fmtTime = (ms) => {
  if (!ms) return 'まだ';
  const d = new Date(ms);
  const p = (v) => ('0' + v).slice(-2);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

const note = (t) => html`<div class="dnote">${t}</div>`;

function qrBlock() {
  const link = sync.linkFor(window.location.href);
  let m;
  try { m = makeQr(link); } catch (e) { return note('QR を作れませんでした。リンクをコピーして送ってください。'); }
  const n = m.length + 8;
  return html`<div class="dqr"><svg viewBox="0 0 ${n} ${n}" role="img" aria-label="連携用の QR コード" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${qrPath(m)}" fill="#000"/></svg></div><div class="ig-body">${note('つなぎたい端末のカメラで読みます。開いたページで「つなぐ」を押せば終わりです。')}${note('この QR を人に見せたり写真に撮られたりすると、データを全部読まれます。3分たつとしまいます。')}${note('iPhone でホーム画面のアプリを使っているときは、カメラで開いたページで「リンクをコピー」を選び、アプリの「アカウント」→「くわしい設定」で「コピーしたリンクでつなぐ」を押します。')}</div>`;
}

export function placeSection() {
  const local = isLocal();
  const now = local ? 'この端末の中（端末内保存）' : 'Google スプレッドシート（GAS の互換モード）';
  const rows = local
    ? html`${rowBtn('d-to-gas', hasGasConfig() ? 'GAS の互換モードに戻す' : 'GAS の互換モードにする', 'blue')}`
    : html`${rowBtn('d-to-local', 'GAS のデータを取り込んで端末内に切り替える', 'blue')}`;
  return section('building', 'var(--blue)', 'データの置き場所', html`<div class="ig-body">${note('今の置き場所：' + now)}${local && note('この端末だけで使うなら、ログインも接続設定も要りません。オフラインでも追加・編集・削除ができます。Drive のフォルダ作りは、GAS の互換モードだけの機能です。')}${!local && html`<label class="dcheck"><span>パスワードも取り込む（1社ずつ取りに行くので時間がかかります）</span><input type="checkbox" class="sw" id="dPwImport"></label>`}</div>${rows}`);
}

/* 連携リンクでつなぐ行 */
const joinRows = () => html`${rowBtn('d-sync-paste', 'コピーしたリンクでつなぐ', 'blue')}<div class="ig-body"><div class="lab">連携リンクを貼ってつなぐ</div><input class="f" id="dLink" type="password" aria-label="連携リンク" autocomplete="off" placeholder="https://…#sync=…"></div>${rowBtn('d-sync-join', 'この端末をつなぐ', 'blue')}`;

/* 同期先の URL の欄。決まった同期先があるときは出さない */
const epField = () => !sync.defaultEndpoint() && html`<div class="lab">同期先（Cloudflare Workers の URL）</div><input class="f" id="dEp" aria-label="同期先の URL" inputmode="url" autocomplete="off" placeholder="https://〜.workers.dev" value="${sync.syncConfig().ep}">`;

/* ID とパスワードの欄。name と autocomplete は、端末のパスワード保存に「ログインの欄」と分かってもらうために付ける。
   同じ画面にログインと登録が並ぶことがあるので、欄の id は k で分ける。
   青いボタンは画面に1つだけにしたいので、main を渡したものだけ塗る（たたんだ中のものは灰色のガラス） */
const loginForm = (act, o) => html`<form class="ig-body dform" data-submit="${act}"><input class="f" id="d${o.k || 'Login'}Id" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" aria-label="ID" placeholder="${o.fresh ? 'ID（3文字以上）' : 'ID'}" value="${o.id || ''}"><input class="f" id="d${o.k || 'Login'}Pw" name="password" type="password" autocomplete="${o.fresh ? 'new-password' : 'current-password'}" aria-label="パスワード" placeholder="${o.fresh ? 'パスワード（' + LOGIN_PW_MIN + '文字以上）' : 'パスワード'}"><label class="dcheck"><span>パスワードを表示する</span><input type="checkbox" class="sw" name="show" data-change="d-pwshow"></label>${o.fresh && html`<button type="button" class="dgen" data-act="d-login-gen">強いパスワードを作る</button>`}<button type="submit" class="big ${o.main ? '' : 'dsub'}"${o.main ? html` style="background:var(--blue);color:#fff"` : ''}>${o.ok}</button></form>`;

const iosNote = () => iosTab() && note('ホーム画面のアプリで使うなら、ここではなく、アプリの中で進めてください。');
const pwNotes = () => html`${note('パスワードを知っている人は、データを全部読めます。「強いパスワードを作る」で作るのがいちばん安全です。ほかで使っているものは使わないでください。')}${note('運営者もパスワードを知りません。忘れたときに決め直せるのは、ログインしている端末だけです。')}`;

const signupForm = (main) => html`<div class="ig-body">${pwNotes()}</div>${loginForm('d-signup', { k: 'New', fresh: true, main, ok: '登録する' })}`;

/* ふだんは要らないものを、たたんでおく */
const more = (title, body, open) => html`<details class="dmore acc"${open ? html` open` : ''}><summary>${title}</summary>${body}</details>`;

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

/* つながっているとき。入力の欄は出さず、変えたいときだけ開く所に入れる。qrOpen は QR を出している間 */
function signedIn(st, qrOpen) {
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

export function syncSection(qrOpen) {
  const st = sync.status();
  return st.enabled ? signedIn(st, qrOpen) : signedOut(st.error);
}

/* Google カレンダーへの自動登録。同期している端末にだけ出す（理由は prefs.js の calendarOn） */
export function calendarSection() {
  if (!syncEnabled()) return html``;
  const s = calendarStatus();
  if (s.on) {
    const left = s.left.length > 0 && note('前に作った予定のうち、今のアプリに会社が無い分はカレンダーに残しています：' + s.left.slice(0, 8).join('、') + (s.left.length > 8 ? ' ほか' : '') + '。要らなければカレンダーで消してください。');
    return section('day', 'var(--hot)', 'Google カレンダー', html`<div class="ig-body">${note('締切と予定を、カレンダーに自動で登録しています。最後に合わせた時刻：' + fmtTime(s.at))}${s.error && html`<div class="dnote derr" role="alert">${s.error}</div>`}${left}</div>${rowBtn('d-cal-now', '今すぐカレンダーを合わせる', 'blue')}${rowBtn('d-cal-off', '自動登録をやめる', 'red')}`);
  }
  const c = config();
  return section('day', 'var(--hot)', 'Google カレンダー', html`<div class="ig-body">${note('締切と予定を変えるたびに、カレンダーへ自動で登録します。登録は自分の GAS がします。会社名・日時・マイページの URL・ログイン ID が自分の Google に渡ります。パスワードは渡しません。')}<div class="lab">ウェブアプリの URL</div><input class="f" id="dCalEp" aria-label="ウェブアプリの URL" inputmode="url" autocomplete="off" placeholder="https://script.google.com/macros/s/.../exec" value="${c.ep}"><div class="lab">鍵</div><input class="f" id="dCalKey" type="password" aria-label="鍵" autocomplete="off" placeholder="${c.key ? '保存済み（変えるときだけ入力）' : 'スクリプトのプロパティの API_KEY'}"></div>${rowBtn('d-cal-on', 'カレンダーに自動で登録する', 'blue')}`);
}

export function extSection() {
  const on = externalOn();
  return section('photo', 'var(--wait)', '外部サービス', html`<div class="ig-body">${note('ロゴを探すときと、会社名の候補を出すときに、Wikidata・Wikipedia・会社のサイトへ問い合わせます。志望する会社の名前やドメインが相手に伝わるので、最初は OFF です。OFF の間は頭文字のアイコンを出します。')}${note('今：' + (on ? 'ON' : 'OFF'))}</div>${rowBtn('d-ext', on ? 'OFF にする' : 'ON にする', 'blue')}`);
}

export function backupSection() {
  return section('list', 'var(--indigo)', 'バックアップ', html`<div class="ig-body">${note('全部のデータを JSON のファイルに書き出します。ファイルは暗号化されないので、置き場所に気をつけてください。')}<label class="dcheck"><span>パスワードも含める</span><input type="checkbox" class="sw" id="dPwExport"></label></div>${rowBtn('d-export', 'JSON で書き出す', 'blue')}${rowBtn('d-import', 'JSON を読み込む', 'blue')}<input type="file" id="dFile" accept="application/json,.json" data-change="d-file" hidden>`);
}

/* 説明と免責。最初の画面（登録する前）でも読めるようにする */
const aboutDetails = (title) => html`<details class="dabout acc"><summary>${title}</summary><p>データは最初、この端末のブラウザの保存領域にだけ置きます。パスワードも含めて暗号化せずに置くので、この端末を使える人には見られることがあります。ブラウザのデータを消す・アプリを消す・端末をなくすと、データも消えます。ときどき JSON で書き出してください。</p><p>同期を使うと、データはこの端末で AES-256-GCM で暗号化してから送ります。暗号化の鍵は同期キーから作り、端末の外には出しません。同期先のサーバーが受け取るのは、ランダムな id・時刻・暗号文と、使う人を見分けるための値（同期キーから作りますが、暗号化の鍵は分かりません）です。通信なので、IP アドレスも同期先に伝わります。</p><p>ログインの ID とパスワードを決めると、ID を変換した値、パスワードから作ったログインの印、パスワードから作った鍵で包んだ同期キーも同期先に置きます。パスワードそのものは送りません。ただし、当てられやすいパスワードだと、サーバーの中身を手に入れた人にデータを読まれるおそれがあります。</p><p>ログインの ID とパスワード、または同期キー（連携リンク）を知っている人は、データを全部読めます。自分だけで使ってください。パスワードを忘れても、つないである端末があれば決め直せます。つないである端末が1台も無く、パスワードも同期キーも分からなくなると、クラウドの暗号文から元に戻す方法はありません（運営者にも戻せません）。</p><p>「クラウド上のデータを完全に消す」は、暗号文と削除の印をサーバーから消します。サーバーの会社（Cloudflare）の復元用の控えには最長7日ほど残ることがありますが、中身は暗号文のままです。使えなくした印として、使う人を見分ける値だけは残します。ログインの ID とパスワードも消え、その同期キーはもう使えなくなり、ほかの端末も次に同期したときに止まります。この端末のデータは残ります。</p><p>人から送られた連携リンクではつながないでください。リンクを作った人に、そのあと入れたデータを読まれます。</p><p>このアプリは、作った人が自分で使うためのものです。データの消失や、同期先のサービスの止まりなどについて保証はしません。わざと、または重い不注意で損害を与えたときなど、法律で責任を負う場合は別です。</p></details>`;

export function aboutSection() {
  return section('flag', 'var(--n-8)', '説明と免責', html`<div class="ig-body">${aboutDetails('読む')}</div>`);
}

const mark = (text) => html`<div class="setupMark" role="heading" aria-level="1" tabindex="-1">${text}</div>`;

/* はじめて開いたときの画面。ログインの欄をそのまま出し、1画面で終わるようにする */
export function welcomeBody(signup) {
  const open = sync.signupOpen();
  return signup
    ? html`${mark('就活')}<div class="setupLead">ID とパスワードを決めるだけで始められます。</div>${iosNote()}${epField()}${signupForm(true)}<button type="button" class="gh setupLocal" data-act="w-login">ログインに戻る</button><div class="wabout">${aboutDetails('説明と免責')}</div>`
    : html`${mark('就活')}<div class="setupLead">選考の予定と締切を、まとめて管理します。</div>${iosNote()}${epField()}${loginForm('d-login', { main: true, ok: 'ログイン' })}<div class="wor">または</div>${open && html`<button type="button" class="big dclose" data-act="w-signup">新しく登録</button>`}<button type="button" class="big dclose" data-act="w-skip">${open ? '登録せずに使う' : 'この端末だけで使う'}</button><div class="setupLead">データはこの端末の中にだけ置きます。<br>あとからログインもできます。</div>`;
}
