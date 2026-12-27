/*
 * スマホ連携のリンク。作ると読むを1か所に置く。
 */
import { parseSyncKey } from '../e2ee.js';
import { defaultEndpoint, validSyncEndpoint } from './endpoint.js';
import { syncConfig } from './state.js';

/* 連携用のリンク。鍵は # のあと（フラグメント）に置き、サーバーにも Referer にも出ないようにする */
export function linkFor(base) {
  const { ep, key } = syncConfig();
  return linkOf(base, ep, key);
}

export function linkOf(base, ep, key) {
  if (!ep || !key) return '';
  return String(base).replace(/#.*$/, '') + '#sync=' + key + (ep === defaultEndpoint() ? '' : '&ep=' + encodeURIComponent(ep));
}

/* URL のフラグメントから同期キーを読む。形の違うものは null */
export function parseLink(hash) {
  const h = String(hash || '').replace(/^#/, '');
  if (!/(^|&)sync=/.test(h)) return null;
  const p = {};
  h.split('&').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) { try { p[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { /* 読めない値は無視 */ } }
  });
  try { parseSyncKey(p.sync); } catch (e) { return { error: e.message }; }
  const ep = String(p.ep || defaultEndpoint()).replace(/\/+$/, '');
  if (!validSyncEndpoint(ep)) return { error: '同期先の URL が正しくありません。' };
  return { key: p.sync, ep };
}
