/*
 * 受け取り方と返し方。断るときの形・オリジンの確かめ・本文の読み取り。
 */

/* 手元で試すときの localhost は、wrangler dev が読む .dev.vars で足す（本番には入れない） */
const DEFAULT_ORIGINS = 'https://tsuchikamiyudai0215-del.github.io';

export class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/* 許すオリジン。「http://localhost:*」のように、ポートだけ * にできる */
export function originAllowed(origin, env) {
  if (!origin) return false;
  const list = String((env && env.ALLOWED_ORIGINS) || DEFAULT_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean);
  return list.some((p) => {
    if (p.endsWith(':*')) {
      const base = p.slice(0, -2);
      return origin === base || (origin.startsWith(base + ':') && /^\d{1,5}$/.test(origin.slice(base.length + 1)));
    }
    return origin === p;
  });
}

export function corsHeaders(origin, env) {
  if (!originAllowed(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, PUT, DELETE, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin'
  };
}

export function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    }, extra || {})
  });
}

/* 本文を上限まで読む。Content-Length が無くても、読みながら数えて超えたら止める */
async function readCapped(request, max) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > max) throw new HttpError(413, 'too_large', '送る量が多すぎます（1MB まで）。');
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      try { await reader.cancel(); } catch (e) { /* 何もしない */ }
      throw new HttpError(413, 'too_large', '送る量が多すぎます（1MB まで）。');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

/* 本文を JSON として読む。空なら {} */
export async function readJson(request, max) {
  const text = await readCapped(request, max);
  try { return JSON.parse(text || '{}'); } catch (e) { throw new HttpError(400, 'bad_request', '送る形が違います。'); }
}
