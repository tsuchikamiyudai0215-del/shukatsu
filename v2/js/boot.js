/*
 * ページから読み込む入口。main.js は読み込んだだけでは動かないので（テストで起動し直すため）、ここで始める。
 */
import { start } from './main.js';

start();
/* ページに直接書いた「始まらなかったとき」の見張りに、始まったことを知らせる */
window.__started = true;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then(() => {
      /* 初回表示と GAS からの最新取得を邪魔しないよう、少し落ち着いてから SW の保存版を裏で最新にする */
      if (navigator.serviceWorker.controller) {
        setTimeout(() => {
          if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage('revalidate');
        }, 3000);
      }
    }).catch(() => {});
  });
}
