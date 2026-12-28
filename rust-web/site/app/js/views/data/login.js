/*
 * ログインの処理。ログイン・登録・ID とパスワードの決め直し・ログアウト。
 */
import { ask } from '../../ui/dialog.js';
import { toast, busy } from '../../ui/notice.js';
import * as storage from '../../storage.js';
import * as db from '../../local/db.js';
import * as store from '../../store.js';
import * as sync from '../../sync/engine.js';
import { newLoginPassword } from '../../e2ee.js';
import { hooks, epValue, hasLogin, dropModeCaches } from './common.js';
import { update, renderData, closeQr } from './paint.js';
import { joinSync } from './link.js';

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

export const loginActions = {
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

  'd-sync-stop': async () => {
    /* 続けて押すと、2つ目の確かめが1つ目を閉じてしまう */
    if (leaving) return;
    leaving = true;
    try { await logout(); } finally { leaving = false; }
  }
};

/* change で動くもの */
export const loginChanges = { 'd-pwshow': (el) => showPw(el.form, el.checked) };
