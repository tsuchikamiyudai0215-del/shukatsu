/*
 * 「アカウント」と最初の画面の HTML を組み立てる。今の様子を読んで html`` を返すだけで、画面には触らない。
 * いつ出すかは paint.js が決める。入力された値は、そのまま HTML に入れない（html.js が文字に直す）。
 */
import { html } from '../../html.js';
import { section, rowBtn } from '../ig.js';
import { externalOn } from '../../prefs.js';
import { calendarStatus } from '../../calendar.js';
import * as sync from '../../sync/engine.js';
import { LOGIN_PW_MIN } from '../../e2ee.js';
import { makeQr, qrPath } from '../../qr.js';
import { iosTab, hasLogin } from './common.js';

const fmtTime = (ms) => {
  const d = new Date(ms);
  const p = (v) => ('0' + v).slice(-2);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

const note = (t) => html`<div class="dnote">${t}</div>`;
const bad = (t) => html`<div class="dnote derr" role="alert">${t}</div>`;
const body = (...l) => html`<div class="ig-body">${l}</div>`;

function qrBlock() {
  const link = sync.linkFor(window.location.href);
  let m;
  try { m = makeQr(link); } catch (e) { return note('QR を作れませんでした。リンクをコピーして送ってください。'); }
  const n = m.length + 8;
  return html`<div class="dqr"><svg viewBox="0 0 ${n} ${n}" role="img" aria-label="連携用の QR コード" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${qrPath(m)}" fill="#000"/></svg></div><div class="ig-body">${note('つなぎたい端末のカメラで読みます。開いたページで「つなぐ」を押せば終わりです。')}${note('この QR を人に見せたり写真に撮られたりすると、データを全部読まれます。3分たつとしまいます。')}${note('iPhone でホーム画面のアプリを使っているときは、カメラで開いたページで「リンクをコピー」を選び、アプリの「アカウント」→「くわしい設定」で「コピーしたリンクでつなぐ」を押します。')}</div>`;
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

/* 押すと中が開く行。説明と入力の欄は、開いてから見せる。key は、描き直しても開いたままにするための名前（paint.js）。
   val は右に出す今の様子 */
const more = (key, title, inner, val) => html`<details class="dmore acc" data-key="${key}"><summary><span class="dttl">${title}</span>${val && html`<span class="dval">${val}</span>`}</summary>${inner}</details>`;

/* 見出しの無いまとまり。行だけを並べる */
const plain = (inner) => html`<section class="ig plain">${inner}</section>`;

const account = (title, inner) => section('person', 'var(--go)', title, inner);

/* ログインしていないとき */
function signedOut(error) {
  const lead = 'ログインすると、ほかの端末と同じデータが出ます。データはこの端末で暗号化してから送るので、サーバーにも中身は読めません。';
  return account('ログインと同期', html`${body(note(lead), iosNote(), error && bad(error), epField())}${loginForm('d-login', { main: true, ok: 'ログイン' })}${sync.signupOpen() && more('signup', '新しく登録する', signupForm())}${more('join', 'くわしい設定', html`${rowBtn('d-sync-new', '同期キーを作って始める', 'blue')}${body(note('ID を使わずにつなぐときは、同期している端末の「ほかの端末をつなぐ」で QR を出して、この端末のカメラで読みます。'))}${joinRows()}`)}`);
}

/* 今の様子の1行。うまくいっていないときだけ赤くして、理由とすることを出す */
function stateLine(st, cal) {
  if (st.error) return bad(st.error);
  if (cal.on && cal.error) return bad(cal.error);
  if (!st.last) return note('まだ同期していません。');
  if (st.pending) return note('まだ送っていない変更が ' + st.pending + ' 件あります。');
  return note((cal.on && cal.at ? '同期もカレンダーも最新です。' : '同期は最新です。') + fmtTime(st.last));
}

/* つながっているとき。ふだん見るのは、だれで入っているかと、うまくいっているかだけ */
function signedIn(st) {
  const id = sync.loginId();
  const title = id ? 'ログイン中：' + id : hasLogin() ? 'ログイン中' : '同期しています';
  /* まだ聞いていない（loginSet が空の）間は、決めてあるのに「決める」と出さないよう、何も出さない */
  const first = !id && sync.loginSet() === '0' && more('login', 'ID とパスワードを決める', html`${body(note('決めると、ほかの端末ではログインするだけで同じデータが出ます。'), pwNotes())}${loginForm('d-login-set', { fresh: true, id, ok: '決める' })}`);
  return account(title, html`${body(stateLine(st, calendarStatus()))}${rowBtn('d-sync-now', '今すぐ合わせる', 'blue')}${first}`);
}

export function syncSection() {
  const st = sync.status();
  return st.enabled ? signedIn(st) : signedOut(st.error);
}

/* Google カレンダーへの自動登録。同期している端末にだけ出す（理由は local/settings.js） */
function calendarRow() {
  const s = calendarStatus();
  const inner = s.on
    ? html`${body(note('締切と予定を変えるたびに、どの端末からもカレンダーへ登録します。' + (s.at ? '最後に合わせた時刻：' + fmtTime(s.at) : '')), note('会社を足すと、Google ドライブに書類フォルダも作ります。'))}${rowBtn('d-cal-off', '自動登録をやめる', 'red')}`
    : html`${body(note('締切と予定を変えるたびに、カレンダーへ自動で登録します。1台で始めれば、つないであるほかの端末でも動きます。'), note('会社を足すと、Google ドライブに書類フォルダも作ります。'), note('登録は自分の GAS がします。会社名・日時・マイページの URL・ログイン ID が自分の Google に渡ります。パスワードは渡しません。'), html`<div class="lab">ウェブアプリの URL</div><input class="f" id="dCalEp" aria-label="ウェブアプリの URL" inputmode="url" autocomplete="off" placeholder="https://script.google.com/macros/s/.../exec"><div class="lab">鍵</div><input class="f" id="dCalKey" type="password" aria-label="鍵" autocomplete="off" placeholder="スクリプトのプロパティの API_KEY">`)}${rowBtn('d-cal-on', 'カレンダーに自動で登録する', 'blue')}`;
  return more('calendar', 'カレンダーに自動で登録', inner, s.on ? 'ON' : 'OFF');
}

/* ほかの端末をつなぐ。qrOpen は QR を出している間 */
function otherRow(qrOpen) {
  const how = hasLogin() ? 'つなぎたい端末で、同じ ID とパスワードでログインします。QR かリンクでもつなげます。' : 'つなぎたい端末のカメラで QR を読むか、その端末へリンクを送ります。';
  return more('other', 'ほかの端末をつなぐ', html`${body(note(how))}${rowBtn('d-sync-qr', qrOpen ? 'QR をしまう' : 'つなぐ QR を出す', 'blue')}${qrOpen && qrBlock()}${rowBtn('d-sync-link', 'つなぐリンクをコピー', 'blue')}`);
}

const extRow = () => html`<label class="ig-row ichk"><span>ロゴと会社名を外で探す</span><input type="checkbox" class="sw" data-change="d-ext"${externalOn() ? html` checked` : ''}></label>`;

const backupRow = () => more('backup', 'バックアップ', html`${body(note('全部のデータを JSON のファイルに書き出します。ファイルは暗号化されないので、置き場所に気をつけてください。'), html`<label class="dcheck"><span>パスワードも含める</span><input type="checkbox" class="sw" id="dPwExport"></label>`)}${rowBtn('d-export', 'JSON で書き出す', 'blue')}${rowBtn('d-import', 'JSON を読み込む', 'blue')}<input type="file" id="dFile" accept="application/json,.json" data-change="d-file" hidden>`);

/* めったに使わないもの */
function deepRow() {
  const change = hasLogin() && html`${body(note('ID やパスワードを変えると、前のものでは入れなくなります。つないである端末はそのまま使えます。パスワードを忘れたときも、ここで決め直せます。'))}${loginForm('d-login-set', { fresh: true, id: sync.loginId(), ok: 'この内容に変える' })}${rowBtn('d-login-remove', 'ID とパスワードを消す', 'red')}`;
  return more('deep', 'くわしい設定', html`${change}${body(note('同期先：' + sync.syncConfig().ep), note('同期サーバーを自分で置いたときは、サーバーの ALLOWED_USER_IDS にこの端末の user_id を入れると使えるようになります（中身も鍵も分からない値です）。'))}${rowBtn('d-uid', 'user_id をコピー', 'blue')}${rowBtn('d-cloud-delete', 'クラウド上のデータを完全に消す', 'red')}`);
}

/* 設定の行。説明と入力の欄は、行を押したときだけ出す */
export function rowsSection(qrOpen) {
  const on = sync.enabled();
  return plain(html`${on && calendarRow()}${on && otherRow(qrOpen)}${extRow()}${backupRow()}${on && deepRow()}${more('about', '説明と免責', html`<div class="ig-body dabout">${aboutText()}</div>`)}`);
}

export const leaveSection = () => (sync.enabled() ? plain(rowBtn('d-sync-stop', 'ログアウト', 'red')) : html``);

/* 説明と免責。最初の画面（登録する前）でも読めるようにする */
const aboutText = () => html`<p>データは最初、この端末のブラウザの保存領域にだけ置きます。パスワードも含めて暗号化せずに置くので、この端末を使える人には見られることがあります。ブラウザのデータを消す・アプリを消す・端末をなくすと、データも消えます。ときどき JSON で書き出してください。</p><p>同期を使うと、データはこの端末で AES-256-GCM で暗号化してから送ります。暗号化の鍵は同期キーから作り、端末の外には出しません。同期先のサーバーが受け取るのは、ランダムな id・時刻・暗号文と、使う人を見分けるための値（同期キーから作りますが、暗号化の鍵は分かりません）です。通信なので、IP アドレスも同期先に伝わります。</p><p>ログインの ID とパスワードを決めると、ID を変換した値、パスワードから作ったログインの印、パスワードから作った鍵で包んだ同期キーも同期先に置きます。パスワードそのものは送りません。ただし、当てられやすいパスワードだと、サーバーの中身を手に入れた人にデータを読まれるおそれがあります。</p><p>ログインの ID とパスワード、または同期キー（連携リンク）を知っている人は、データを全部読めます。自分だけで使ってください。パスワードを忘れても、つないである端末があれば決め直せます。つないである端末が1台も無く、パスワードも同期キーも分からなくなると、クラウドの暗号文から元に戻す方法はありません（運営者にも戻せません）。</p><p>「クラウド上のデータを完全に消す」は、暗号文と削除の印をサーバーから消します。サーバーの会社（Cloudflare）の復元用の控えには最長7日ほど残ることがありますが、中身は暗号文のままです。使えなくした印として、使う人を見分ける値だけは残します。ログインの ID とパスワードも消え、その同期キーはもう使えなくなり、ほかの端末も次に同期したときに止まります。この端末のデータは残ります。</p><p>人から送られた連携リンクではつながないでください。リンクを作った人に、そのあと入れたデータを読まれます。</p><p>このアプリは、作った人が自分で使うためのものです。データの消失や、同期先のサービスの止まりなどについて保証はしません。わざと、または重い不注意で損害を与えたときなど、法律で責任を負う場合は別です。</p>`;

const mark = (text) => html`<div class="setupMark" role="heading" aria-level="1" tabindex="-1">${text}</div>`;

/* はじめて開いたときの画面。ログインの欄をそのまま出し、1画面で終わるようにする */
export function welcomeBody(signup) {
  const open = sync.signupOpen();
  return signup
    ? html`${mark('就活')}<div class="setupLead">ID とパスワードを決めるだけで始められます。</div>${iosNote()}${epField()}${signupForm(true)}<button type="button" class="gh setupLocal" data-act="w-login">ログインに戻る</button><div class="wabout"><details class="dabout acc"><summary>説明と免責</summary>${aboutText()}</details></div>`
    : html`${mark('就活')}<div class="setupLead">選考の予定と締切を、まとめて管理します。</div>${iosNote()}${epField()}${loginForm('d-login', { main: true, ok: 'ログイン' })}<div class="wor">または</div>${open && html`<button type="button" class="big dclose" data-act="w-signup">新しく登録</button>`}<button type="button" class="big dclose" data-act="w-skip">${open ? '登録せずに使う' : 'この端末だけで使う'}</button><div class="setupLead">データはこの端末の中にだけ置きます。<br>あとからログインもできます。</div>`;
}
