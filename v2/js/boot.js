/*
 * ページから読み込む入口。main.js は読み込んだだけでは動かないので（テストで起動し直すため）、ここで始める。
 */
import { start } from './main.js';

const app = start();
/* 「始まらなかったとき」の見張り（js/fallback.js）に、始まったことを知らせる */
window.__started = true;

if ('serviceWorker' in navigator) {
  const loaded = document.readyState === 'complete'
    ? Promise.resolve()
    : new Promise((r) => window.addEventListener('load', r, { once: true }));
  /* 初回の一覧フレームが画面に描かれ、GAS からの取得も終わってから登録する。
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
