/*
 * 記録タブの入り口。数字はすべて Domain.tally で出し、画面では並べるだけにする。
 *
 * passport/parts.js  HTML を組み立てる（カード1枚が1つの関数）
 * passport/paint.js  画面に出す
 */
export { renderPassport, resetPassportCache, passportUntil } from './passport/paint.js';
