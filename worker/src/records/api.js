/*
 * レコードの受付。送られてきた形を確かめて、処理（data.js）へ渡す。
 */
import { HttpError, readJson } from '../http.js';
import { num, UUID_RE, B64U_RE, IV_LEN, EMPTY_CT_LEN } from '../limits.js';
import { gateUser } from '../gate.js';
import { deleteAll } from '../users/data.js';
import { sync } from './data.js';

/* 送られてきた1件を確かめる。だめなら理由の印を返す */
export function checkRecord(r, nowMs, env) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'shape';
  if (typeof r.id !== 'string' || !UUID_RE.test(r.id)) return 'id';
  if (!Number.isSafeInteger(r.updated_at) || r.updated_at < 1e12) return 'updated_at';
  if (r.updated_at > nowMs + num(env, 'CLOCK_SKEW_MS')) return 'clock';
  if (r.deleted_at != null && (!Number.isSafeInteger(r.deleted_at) || r.deleted_at < 1e12 || r.deleted_at > r.updated_at)) return 'deleted_at';
  if (typeof r.iv !== 'string' || r.iv.length !== IV_LEN || !B64U_RE.test(r.iv)) return 'iv';
  if (typeof r.ct !== 'string' || !B64U_RE.test(r.ct) || r.ct.length < EMPTY_CT_LEN) return 'ct';
  if (r.ct.length > num(env, 'MAX_CT')) return 'ct_too_large';
  /* 消したレコードは中身を持たない（空データの暗号文だけ）。消したのに中身を残すのを防ぐ */
  if (r.deleted_at != null && r.ct.length !== EMPTY_CT_LEN) return 'tombstone_not_empty';
  return '';
}

export function checkSyncBody(b, env) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'bad_request', '送る形が違います。');
  const since = b.since == null ? 0 : b.since;
  if (!Number.isSafeInteger(since) || since < 0) throw new HttpError(400, 'bad_request', 'since の形が違います。');
  /* full：全件を取り直している途中の印。値は取り直しを始めたときの floor（片付けた所） */
  const full = b.full == null ? null : b.full;
  if (full != null && (!Number.isSafeInteger(full) || full < 0)) throw new HttpError(400, 'bad_request', 'full の形が違います。');
  const push = b.push == null ? [] : b.push;
  if (!Array.isArray(push)) throw new HttpError(400, 'bad_request', 'push の形が違います。');
  if (push.length > num(env, 'MAX_PUSH')) throw new HttpError(413, 'too_many', '一度に送る件数が多すぎます。');
  const ids = new Set();
  for (const r of push) {
    if (r && typeof r.id === 'string') {
      if (ids.has(r.id)) throw new HttpError(400, 'bad_request', '同じ id が2つあります。');
      ids.add(r.id);
    }
  }
  return { since, push, full };
}

/* POST /v1/sync：送ると取るを1往復で */
export async function postSync(request, env, now) {
  const { userId, known } = await gateUser(request, env, now);
  const { since, push, full } = checkSyncBody(await readJson(request, num(env, 'MAX_BODY')), env);
  const invalid = [];
  const good = [];
  for (const r of push) {
    const why = checkRecord(r, now, env);
    if (why) invalid.push({ id: r && typeof r.id === 'string' ? r.id.slice(0, 64) : '', error: why });
    else good.push(r);
  }
  return sync(env, userId, { since, full, good, invalid, pushed: push.length > 0 }, now, known);
}

/* DELETE /v1/data：自分のデータを全部消す */
export async function deleteData(request, env, now) {
  const { userId } = await gateUser(request, env, now, { evenRevoked: true });
  return deleteAll(env, userId, now);
}
