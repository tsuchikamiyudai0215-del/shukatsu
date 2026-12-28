/*
 * 会社ロゴ。
 *
 * 優先順：この端末で選んだ画像ファイル → シートの logo 列（手動の URL か、自動で見つけたもの）→ ドメインのファビコン。
 * logo 列が空の会社は、裏で次の順に探して保存する。どれも無ければ頭文字にする。
 *   Wikidata の公式ロゴ → サイト直下の favicon.ico → Wikipedia のロゴらしい画像
 * DuckDuckGo と Google のアイコンは、アイコンの無いサイトにも代わりの絵（地球儀など）を返し、
 * 本物かどうかを画面から見分けられないので、探すときには使わない
 * 採用管理システムのドメインは別の会社の印になるので、ロゴ探しに使わない。
 * Wikidata などへ一度に投げすぎないよう、同時に探すのは3件まで。
 *
 * logo/domain.js  会社のドメインと、アイコンの URL
 * logo/show.js    どの画像を使うかを決めて出す
 * logo/find.js    外へ問い合わせて探す
 * logo/save.js    決めて保存する
 * logo/state.js   この起動の間だけの控え
 */
import { resetState } from './logo/state.js';
import { resetFind } from './logo/find.js';

export { onLogoChange } from './logo/state.js';
export { logoDomains } from './logo/domain.js';
export { lockExternalImages, logoUrl, manualValue, logo, markReadyLogos, collectLogos, keepLogos, logoLoaded, logoFailed } from './logo/show.js';
export { cleanName, wdSuggest, wdClaims, wdLogoAndSite, resolveBest } from './logo/find.js';
export { EXT_OFF_MSG, hydrate, setManualUrl, refetch, fromFile, importLegacyManual, copyFileLogo, copyFileLogosById, forgetLogo } from './logo/save.js';

export function resetLogos() { resetState(); resetFind(); }
