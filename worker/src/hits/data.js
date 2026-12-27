/*
 * 回数の制限。1分（ログインは1日も）の窓で、送り主と人ごとに数える。
 */
import { HttpError } from '../http.js';

/* 回数を数えるときの、送り主のまとまり。IPv6 は1人に /64（後ろ半分が自由）が丸ごと配られるので、前半分だけを見る。
   全部を見ると、後ろを変えながら送るだけで制限をすり抜けられ、数えの表も増え続ける */
export function ipBlock(ip) {
  const s = String(ip || '').toLowerCase();
  if (!s.includes(':') || s.includes('.')) return s;
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const all = tail === undefined ? h : h.concat(new Array(Math.max(0, 8 - h.length - t.length)).fill('0'), t);
  return all.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}

/* 数えるための文を作る（送るのは呼んだ側。D1 との往復を減らすため、ほかの文と一緒に batch で送る）。1分ごとの窓で数える。Free プランの D1 だけで動く（有料の機能は使わない）。
   daily なら1日ごと。毎日の片付けは古い窓を消すので、途中で数えが消えないよう、窓の値はその日の終わりの時刻にする */
export function hit(env, key, nowMs, daily) {
  const win = daily ? (Math.floor(nowMs / 86400000) + 1) * 1440 : Math.floor(nowMs / 60000);
  return env.DB.prepare(
    'INSERT INTO hits (k, win, n) VALUES (?1, ?2, 1) ON CONFLICT (k, win) DO UPDATE SET n = n + 1 RETURNING n'
  ).bind(key, win);
}
/* batch の1文ぶんの結果から、最初の行 */
export const firstRow = (res) => (res && res.results && res.results[0]) || null;
export function checkHit(res, limit, daily) {
  const row = firstRow(res);
  if (row && Number(row.n) > limit) throw new HttpError(429, 'rate_limited', daily ? 'ログインを試した回数が多すぎます。明日また試してください。' : '少し時間をおいてから試してください。');
}

/* 過ぎた窓の数えを片付ける（毎日の片付け） */
export function pruneHits(env, now) {
  return env.DB.prepare('DELETE FROM hits WHERE win < ?1').bind(Math.floor(now / 60000) - 5).run();
}
