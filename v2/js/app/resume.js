/*
 * アプリを離れる・戻る・オンラインに戻る。離れるときは保存を送り切り、戻ったら最新に追いつく。
 */
import * as store from '../store.js';
import * as localDb from '../local/db.js';
import { hasConfig, abortStale } from '../api.js';
import { syncEnabled } from '../prefs.js';
import { isWide } from '../state.js';
import { isSheetOpen } from '../ui/sheet.js';
import { isEditing } from '../ui/editing.js';
import { listen, onStop } from './run.js';
import { syncSoon } from './cloud.js';
import { stopTick } from './tick.js';
import { markListDirty } from './panes.js';
import { renderAll, resumeTick } from './render.js';
import { refresh, sinceFetch } from './refresh.js';

/* アプリに戻ってから最新を取りに行くまでの間 */
const WAIT_MS = 800;
/* アプリに戻ったときに取り直すのは、前に取ってからこれだけたっているときだけ */
const FETCH_MS = 180000;

let timer = 0;
const stopWaiting = () => { clearTimeout(timer); timer = 0; };

function leave() {
  stopTick();
  stopWaiting();
  /* 「取り消す」の待ち中の操作は端末に控えてあるので送らない（マイページを少し見て戻っても取り消せる）。
     閉じるとき（pagehide）は全部送る */
  store.flush(true, { keepDurable: true });
  /* 裏に回る前に、まだ送っていない変更を送っておく（スマホは裏に回ると止まるため） */
  if (syncEnabled() && localDb.outbox().length) syncSoon('裏へ');
}

function comeBack() {
  resumeTick();
  /* ほかの端末の変更を取りに行く */
  syncSoon('戻った');
  /* 裏にいる間に止まっていた通信は、時計も止まっていて打ち切られていない。ここで打ち切ってやり直させる */
  abortStale();
  const view = document.getElementById('view');
  if (isEditing() || !hasConfig() || !view) return;
  /* スマホで詳細シートを開いたままマイページ等から戻ったときは、後ろの一覧を無条件に捨てない（期限切れだけ後で作り直す） */
  if (!isSheetOpen() || isWide()) renderAll();
  else {
    const nextAt = parseInt(view.dataset.next, 10) || 0;
    if (nextAt && nextAt <= Date.now()) markListDirty();
  }
  /* 戻った直後は、スマホの通信がまだつながっていないことが多い。少し置いてから取りに行く。
     使うのは本人だけで、ほかの端末で変えることは少ないので、前に取ってから3分たっていなければ取り直さない（通信を減らす） */
  if (sinceFetch() <= FETCH_MS) return;
  stopWaiting();
  timer = setTimeout(() => { timer = 0; if (!document.hidden) refresh(true); }, WAIT_MS);
}

export function watchResume() {
  listen(document, 'visibilitychange', () => { if (document.hidden) leave(); else comeBack(); });
  listen(window, 'pagehide', () => store.flush(true));
  /* オンラインに戻ったら、すぐ送って取る */
  listen(window, 'online', () => syncSoon('オンライン'));
  onStop(stopWaiting);
}
