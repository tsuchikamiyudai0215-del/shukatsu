/*
 * 「アカウント」の画面と、はじめて開いたときの画面（ログイン・登録・この端末だけで使う）の入り口。
 * アカウントは、一覧の上の人のアイコンか、記録タブの下から開く。
 *
 * data/parts.js   HTML を組み立てる
 * data/paint.js   画面に出す（開く・描き直す・QR）
 * data/login.js   ログインの処理（ログイン・登録・ログアウト）
 * data/link.js    ほかの端末とのつなぎの処理（同期を始める・リンクや QR でつなぐ・クラウドのデータを消す）
 * data/calendar.js  Google カレンダーへの自動登録の処理
 * data/place.js   データの置き場所の処理（端末内と GAS の切り替え・取り込み・書き出しと読み込み・外部サービス）
 * data/ask.js     この端末の分と、つなぐ先・読み込む分の合わせ方を聞く
 * data/common.js  処理で共通に使うもの
 */
import { renderWelcome, closeQr } from './data/paint.js';
import { hooks } from './data/common.js';
import { loginActions, loginChanges } from './data/login.js';
import { linkActions } from './data/link.js';
import { calendarActions } from './data/calendar.js';
import { placeActions, placeChanges } from './data/place.js';

export { setDataHooks } from './data/common.js';
export { openAccount, renderData, renderWelcome } from './data/paint.js';
export { joinSync } from './data/link.js';

export const dataActions = {
  'd-close': () => { closeQr(); hooks.close(); },
  'w-signup': () => renderWelcome(true),
  'w-login': () => renderWelcome(),
  'w-skip': () => hooks.restart(),
  ...loginActions,
  ...linkActions,
  ...calendarActions,
  ...placeActions
};

export const dataChanges = { ...loginChanges, ...placeChanges };
