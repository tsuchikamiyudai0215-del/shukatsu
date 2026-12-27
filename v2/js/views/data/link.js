/*
 * ほかの端末とのつなぎの処理。同期を始める・連携リンクや QR でつなぐ・クラウドのデータを消す。
 */
import { ask } from '../../ui/dialog.js';
import { toast, busy, copyText } from '../../ui/notice.js';
import * as db from '../../local/db.js';
import { isLocal, setMode } from '../../prefs.js';
import * as sync from '../../sync/engine.js';
import { hooks, val, epValue, iosTab, dropModeCaches } from './common.js';
import { askHow } from './ask.js';
import { update, openAccount, closeQr, toggleQr } from './paint.js';

/* 貼られた文字から連携リンクを読む。URL ごとでも、# の後ろだけでもよい */
function readLink(text) {
  const i = text.indexOf('#');
  return sync.parseLink(i >= 0 ? text.slice(i) : text);
}
/**
 * 連携リンク（#sync=…）でつなぐ。app/cloud.js が起動時にフラグメントを読んで呼ぶ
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
  if (how !== 'replace') sync.markAllDirty();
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

export const linkActions = {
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

  'd-sync-qr': () => toggleQr(),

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
  }
};
