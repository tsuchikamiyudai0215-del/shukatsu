/*
 * ページから読み込む入口。main.js は読み込んだだけでは動かないので（テストで起動し直すため）、ここで始める。
 */

/* 起動で使うファイルを、ここで全部並べて読む。iPhone の Safari と同じ種類のブラウザは、読み込みを1段たどるごとに
   待ちが入るので、main.js から順にたどらせると、ファイルを分けた分だけ起動が遅くなる。
   漏れても動くが遅くなるので、test/structure.test.js がそろっているかを見る */
import './storage.js';
import './state.js';
import './prefs.js';
import './sync/merge.js';
import './local/db.js';
import './local/records.js';
import './local/settings.js';
import './local/folders.js';
import './local/companies.js';
import './local/events.js';
import './local/backend.js';
import './api.js';
import './store.js';
import './logo/state.js';
import './logo/domain.js';
import './logo/find.js';
import './html.js';
import './logo/show.js';
import './logo/save.js';
import './logo.js';
import './ui/notice.js';
import './ui/sheet.js';
import './ui/glow.js';
import './format.js';
import './views/list/lanes.js';
import './views/list/parts.js';
import './views/list/chips.js';
import './views/list/countdown.js';
import './views/list/filter.js';
import './views/list/paint.js';
import './views/list.js';
import './app/run.js';
import './app/mods.js';
import './app/cloud.js';
import './app/splash.js';
import './app/tick.js';
import './app/panes.js';
import './ui/liquid.js';
import './app/shell.js';
import './ui/editing.js';
import './app/gate.js';
import './app/detail-sync.js';
import './app/render.js';
import './app/refresh.js';
import './app/startup.js';
import './app/connect.js';
import './app/actions.js';
import './app/events.js';
import './app/pull.js';
import './app/keyboard.js';
import './app/resume.js';

import { start } from './main.js';

const app = start();
/* 「始まらなかったとき」の見張り（js/fallback.js）に、始まったことを知らせる */
window.__started = true;

if ('serviceWorker' in navigator) {
  const loaded = document.readyState === 'complete'
    ? Promise.resolve()
    : new Promise((r) => window.addEventListener('load', r, { once: true }));
  /* 初回の一覧フレームが画面に描かれ、データの読み込みも終わってから登録する。
     最初の描画より前に始めると、アイコン等の保存通信が一覧の表示と回線を取り合うため */
  Promise.all([app.ready.catch(() => {}), loaded]).then(() => {
    const reg = () => {
      navigator.serviceWorker.register('./sw.js').then(() => {
        if (navigator.serviceWorker.controller) {
          setTimeout(() => {
            if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage('revalidate');
          }, 3000);
        }
      }).catch(() => {});
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(reg, 60));
    else setTimeout(reg, 60);
  });
}
