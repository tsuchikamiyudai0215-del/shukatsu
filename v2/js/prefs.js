/*
 * この端末の使い方の設定。
 *   mode … 'local'（端末内に保存。初めての端末はこれ）か 'gas'（今までの Apps Script につなぐ互換モード）
 *   ext  … 外部サービス（ロゴ探し・会社名の候補）を使うか。志望する会社のドメインや名前が外へ伝わるので、
 *           新しく使い始める端末は OFF。前から GAS でつないでいた端末は、見た目が急に変わらないよう ON のまま始める
 */
import * as storage from './storage.js';

/* 起動したときに一度だけ決めて控える。あとから接続設定を消しても、勝手に端末内モードへ移らないように */
export function initPrefs() {
  const hadGas = !!storage.get('ep', '');
  if (!storage.get('mode', '')) storage.set('mode', hadGas ? 'gas' : 'local');
  if (storage.get('ext', '') === '') storage.set('ext', hadGas ? '1' : '0');
}

export function mode() {
  const m = storage.get('mode', '');
  if (m === 'gas' || m === 'local') return m;
  return storage.get('ep', '') ? 'gas' : 'local';
}

export function isLocal() { return mode() === 'local'; }

export function setMode(m) { storage.set('mode', m === 'gas' ? 'gas' : 'local'); }

/* 最初の画面（ログイン・登録・この端末だけで使う）で、どれかを選んだか */
export function welcomed() { return storage.get('welcomed', '') === '1'; }

/* まだ最初の画面を出したことも無いか。出したあと（'0'）と分けるのは、消してログアウトした端末を「前から使っている」と見間違えないため */
export function welcomeUnset() { return storage.get('welcomed', '') === ''; }

export function setWelcomed(on) { storage.set('welcomed', on ? '1' : '0'); }

export function externalOn() { return storage.get('ext', '0') === '1'; }

export function setExternal(on) { storage.set('ext', on ? '1' : '0'); }

/* クラウド同期が有効か。起動時に sync/engine.js（と e2ee.js）を読み込まずに判定するためにここに置く */
export function syncEnabled() {
  return isLocal() && !!storage.get('sync_ep', '') && !!storage.get('sync_key', '');
}

/* 端末内保存で、Google カレンダーへの自動登録を使っているか（js/calendar.js）。同期しているときだけにするのは、
   ログアウトして古くなっていく端末が、ほかの端末の入れた予定を昔の中身に戻さないように */
export function calendarOn() { return syncEnabled() && storage.get('cal', '') === '1'; }
