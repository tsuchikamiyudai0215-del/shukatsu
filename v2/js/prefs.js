/*
 * この端末の使い方の設定。
 *   welcomed … 最初の画面で、どれかを選んだか
 *   ext      … 外部サービス（ロゴ探し・会社名の候補）を使うか。志望する会社のドメインや名前が外へ伝わるので、初めは OFF
 */
import * as storage from './storage.js';

/* 最初の画面（ログイン・登録・この端末だけで使う）で、どれかを選んだか */
export function welcomed() { return storage.get('welcomed', '') === '1'; }

/* まだ最初の画面を出したことも無いか。出したあと（'0'）と分けるのは、消してログアウトした端末を「前から使っている」と見間違えないため */
export function welcomeUnset() { return storage.get('welcomed', '') === ''; }

export function setWelcomed(on) { storage.set('welcomed', on ? '1' : '0'); }

export function externalOn() { return storage.get('ext', '0') === '1'; }

export function setExternal(on) { storage.set('ext', on ? '1' : '0'); }

/* クラウド同期が有効か。起動時に sync/engine.js（と e2ee.js）を読み込まずに判定するためにここに置く */
export function syncEnabled() {
  return !!storage.get('sync_ep', '') && !!storage.get('sync_key', '');
}
