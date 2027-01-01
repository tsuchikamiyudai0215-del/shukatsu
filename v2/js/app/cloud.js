/*
 * 同期とのつなぎ。同期の中身は sync/engine.js、つなぎ方の画面は views/data.js にある。
 */
import * as store from '../store.js';
import * as localDb from '../local/db.js';
import { syncEnabled } from '../prefs.js';
import { calendarOn, adoptOldCalendar } from '../local/settings.js';
import { folderTodo } from '../local/folders.js';
import { toast } from '../ui/notice.js';
import { runId, onStop } from './run.js';
import { sync, account, calendar, folder } from './mods.js';

/* 同期やカレンダーの登録が止まっているときは、一覧の上の人のアイコンに印を付ける。開かないと気付けないため */
export function syncAcct() {
  const el = document.getElementById('acct');
  if (!el) return;
  const bad = sync.now ? sync.now.status().alert : false;
  const cal = calendar.now ? calendar.now.calendarStatus().alert : false;
  el.classList.toggle('warn', bad || cal);
  el.setAttribute('aria-label', bad ? 'アカウント（同期が止まっています）' : cal ? 'アカウント（カレンダーに登録できていません）' : 'アカウント');
}

/* 同期がうまくいくたびに、カレンダーも合わせる。同期に失敗したときは、手元が古いかもしれないので送らない */
function syncCalendar(m) {
  if (m.status().error || !m.status().last) return;
  adoptOldCalendar();
  if (!calendarOn()) return;
  calendar.load().then((c) => c.sendCalendar()).then(syncAcct).then(makeFolders).catch(() => {});
}

/* カレンダーの登録がうまくいっているときだけ頼む。つなぎ先は同じ GAS なので、登録できないときは頼んでも通らない */
async function makeFolders() {
  if (!folderTodo().length || calendar.now.calendarStatus().error) return;
  const failed = await (await folder.load()).makeFolders();
  if (failed.length) toast(failed[0] + ' の書類フォルダを作れませんでした。会社の設定からリンクを貼れます。');
}

function wire(m) {
  if (!runId()) return;
  m.onStatus(() => { syncAcct(); syncCalendar(m); });
  /* ほかの端末の変更を取り込んだら、手元の一覧を読み直して描き直す */
  m.onRemoteChange(() => { store.refresh().catch(() => {}); });
  /* 止まっている印は読み込む前には分からないので、ここで付け直す */
  syncAcct();
}
sync.whenLoaded(wire);

/** 起動のたびに呼ぶ。前の起動で読み込んだ同期があれば、今の起動につなぎ直す */
export function startCloud() {
  if (sync.now) wire(sync.now);
  /* 書き換えたら少し待ってから送る。オフラインでも書き換えは端末に残り、次の機会に送る。
     裏に回るときに書き終えた分は待たない。スマホは裏に回るとすぐ止まり、待っている間に送れなくなる */
  onStop(localDb.onWrite(() => {
    if (document.hidden) syncSoon('裏へ');
    else if (syncEnabled()) sync.load().then((m) => m.schedule()).catch(() => {});
  }));
}

/** 同期を使っていれば、裏で送って取り込む。失敗しても、ここでは何も出さない（止まったら印で知らせる） */
export function syncSoon(reason) {
  if (syncEnabled()) sync.load().then((m) => m.syncNow(reason)).catch(() => {});
}

/** 起動のあとの同期。控えがあった起動は取り直しで同期しているので、直前に済んでいれば2回は走らせない */
export async function syncAfterBoot() {
  if (!syncEnabled()) return;
  const m = await sync.load().catch(() => null);
  if (m && Date.now() - (Number(m.meta().last) || 0) > 5000) m.syncNow('起動');
}

// ============================================================
// 連携リンク（#sync=…）
// ============================================================

/** URL の # の後ろに同期キーがあれば取り出し、すぐ URL から消す（履歴やスクリーンショットに鍵を残さない）。無ければ空文字 */
export function takeSyncHash() {
  const h = window.location.hash || '';
  if (!/(^#|&)sync=/.test(h)) return '';
  try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) { /* 何もしない */ }
  return h;
}

/** 取り出した連携リンクを開く。鍵の入ったリンクはもう URL から消してあるので、読み込めなかったら知らせる。リンクだったら true */
export async function openSyncLink(h) {
  try {
    const link = (await sync.load()).parseLink(h);
    if (!link) return false;
    await (await account.load()).joinSync(link, { opened: true });
  } catch (e) {
    toast('連携リンクを読み込めませんでした。もう一度リンクを開いてください。');
  }
  return true;
}
