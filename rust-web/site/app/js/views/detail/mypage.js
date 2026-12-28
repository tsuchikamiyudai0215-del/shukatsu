/*
 * マイページを開くリンク。「マイページを Chrome で開く」を選んでいるときは、Chrome へ渡す URL に置き換える。
 */
import { html, safeUrl } from '../../html.js';
import { ui } from '../../state.js';

/* ホーム画面のアイコンから全画面で開いているか。window が変わらない限り結果は同じなので1回だけ調べる */
let standaloneWin = null;
let standaloneVal = false;
function standalone() {
  if (standaloneWin === window) return standaloneVal;
  standaloneWin = window;
  try {
    standaloneVal = window.navigator.standalone === true
      || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  } catch (e) { standaloneVal = false; }
  return standaloneVal;
}

/* もう Chrome のタブの中にいるか。そのときは Chrome 行きの URL にしても、自分宛てなので何も起きない */
function inChromeTab(ua) {
  if (standalone()) return false;
  if (/CriOS/i.test(ua)) return true;
  return /Android/i.test(ua) && /Chrome\//i.test(ua) && !/; wv\)|SamsungBrowser|EdgA|OPR|YaBrowser/i.test(ua);
}

/* マイページを Chrome で開く URL に置き換える。iOS は googlechrome(s)://、Android は intent:// */
function extHref(url) {
  if (!ui.openInChrome || !url) return url;
  const ua = window.navigator.userAgent || '';
  if (inChromeTab(ua)) return url;
  if (/iPhone|iPad|iPod/i.test(ua)) {
    if (/^https:\/\//i.test(url)) return 'googlechromes://' + url.slice(8);
    if (/^http:\/\//i.test(url)) return 'googlechrome://' + url.slice(7);
    return url;
  }
  if (/Android/i.test(ua)) {
    /* URL の中に intent の指示が書いてあると、開くアプリを変えられるかもしれないので、置き換えずにふつうに開く */
    if (/#Intent;/i.test(url)) return url;
    const m = url.match(/^https?:\/\/(.+)$/i);
    if (!m) return url;
    return 'intent://' + m[1] + '#Intent;scheme=' + (/^https/i.test(url) ? 'https' : 'http') + ';package=com.android.chrome;end';
  }
  return url;
}

/* 別のアプリ（Chrome）へ渡す URL は、同じ画面のまま開く。新しいタブにすると、ホーム画面のアイコンからは何も起きないことがある */
export function myPageLink(url) {
  const href = extHref(url);
  const toApp = !/^https?:/i.test(href);
  return html`<a class="big" style="flex:1;margin:0;background:#fff;color:#000"${toApp ? '' : html` target="_blank"`} rel="noopener noreferrer" href="${safeUrl(href)}">マイページ</a>`;
}
