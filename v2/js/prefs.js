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

export function externalOn() { return storage.get('ext', '0') === '1'; }

export function setExternal(on) { storage.set('ext', on ? '1' : '0'); }
