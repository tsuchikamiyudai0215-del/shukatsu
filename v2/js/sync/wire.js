/*
 * 送る形と受け取る形。レコードを1件ずつ暗号化して包み、届いた物を開いて形を確かめる。
 */
import * as db from '../local/db.js';
import { seal, open } from '../e2ee.js';

/* 1回に送る件数と量。サーバーの本文の上限（1MB）に収まるように、量でも区切る */
const PUSH_BATCH = 100;
const PUSH_BYTES = 700 * 1024;
const KINDS = new Set(['c', 'e', 'p', 'l', 's']);
/* 読める種類の控え。種類を足した版に変わったときに、前は読めなかった分を取り直すため（run.js） */
export const READABLE = Array.from(KINDS).join('');

/* サーバーから来た1件を開く。kind は暗号文の中にだけ入れてある（サーバーに種類も見せないため） */
export async function unwrap(encKey, w) {
  const r = await open(encKey, w);
  let kind = null, data = null;
  if (!r.deleted_at) {
    const d = r.data;
    if (!d || !KINDS.has(d.k) || !d.v || typeof d.v !== 'object' || d.v.id !== r.id) {
      throw new Error('中身の形が違います。');
    }
    kind = d.k;
    data = d.v;
  }
  return { id: r.id, kind, data, updated_at: r.updated_at, deleted_at: r.deleted_at, sut: Number(w.server_updated_at) || 0 };
}

async function wrap(encKey, rec) {
  return seal(encKey, { id: rec.id, updated_at: rec.updated_at, deleted_at: rec.deleted_at,
    data: rec.deleted_at ? null : { k: rec.kind, v: rec.data } });
}

/* 送る分を暗号化して、件数と量の上限まで詰める。この同期で断られた id（skip）は送らない */
export async function nextBatch(encKey, skip) {
  const push = [];
  let bytes = 0;
  for (const r of db.outbox()) {
    if (skip.has(r.id)) continue;
    const w = await wrap(encKey, r);
    const size = JSON.stringify(w).length + 1;
    if (push.length && bytes + size > PUSH_BYTES) break;
    push.push(w);
    bytes += size;
    if (push.length >= PUSH_BATCH) break;
  }
  return push;
}
