/*
 * 就活ボードの同期サーバー（Cloudflare Workers + D1）。npm のパッケージは使わない。
 *
 * ゼロ知識：サーバーに来るのは、ランダムな id・時刻・IV・暗号文だけ。暗号化鍵は端末の外に出ないので、
 * ここではどの会社を受けているかも、予定か会社かも分からない。
 * ログインを使う人だけ、ID のハッシュ・ログインの印・パスワードから作った鍵で包んだ同期キーも預かる。
 *
 *   POST   /v1/sync   送る（push）と差分を取る（since 以降）を1往復で
 *   DELETE /v1/data   自分のデータを全部、物理的に消す
 *   GET    /v1/login  ログインを決めてあるか
 *   PUT    /v1/login  ログインの ID とパスワードを決める（変える）
 *   DELETE /v1/login  ログインをやめる
 *   POST   /v1/login  ログインする。包んだ同期キーを返す（これだけはトークンが要らない）
 *   GET    /v1/health 生きているか
 *
 * 認証：Authorization: Bearer <トークン>。トークンは端末が同期キーから HKDF で作った 256bit の値。
 *       user_id はトークンの SHA-256。トークンそのものはどこにも残さない。
 * 使える人：ALLOWED_USER_IDS に並べた人だけ。誰でも使えるようにするのは OPEN_REGISTRATION = "1" のときだけで、
 *       そのときも1日に増やせる人数を絞る（ランダムなトークンを作り続けて D1 の枠を使い切られないように）。
 * ログ：ヘッダー・トークン・本文は一切出さない。出すのは何が起きたかの短い印だけ。
 */

const DEFAULTS = {
  MAX_RECORDS: 500,           // 1人あたりの生きているレコード（会社・予定・パスワードの合計）
  MAX_ROWS: 1500,             // 削除の印も含めた行の上限。超えたら古い削除の印から片付ける
  MAX_BODY: 1024 * 1024,      // 本文の上限（1MB）
  MAX_CT: 64 * 1024,          // 1件の暗号文の上限（文字数）
  MAX_PUSH: 200,              // 1回に送れる件数
  PULL_LIMIT: 200,            // 1回に返す件数
  RATE_PER_MIN: 60,           // 1人あたり1分に受ける回数
  IP_RATE_PER_MIN: 120,       // 1つの IP から1分に受ける回数（同期キーを作り替えての連打を止める）
  TOMBSTONE_DAYS: 30,         // 削除の印を残す日数
  CLOCK_SKEW_MS: 10 * 60000,  // 端末の時刻がこれ以上先なら受けない（未来の時刻で勝ち続けるのを防ぐ）
  NEW_USERS_PER_DAY: 20,      // 誰でも使えるようにしたとき、1日に増やせる人数
  LOGIN_IP_PER_MIN: 10,       // 1つの IP から1分にログインを試せる回数
  LOGIN_PER_DAY: 30           // 1つの ID に1日にログインを試せる回数（IP を変えながらの総当たりを止める）
};

/* 手元で試すときの localhost は、wrangler dev が読む .dev.vars で足す（本番には入れない） */
const DEFAULT_ORIGINS = 'https://tsuchikamiyudai0215-del.github.io';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const B64U_RE = /^[A-Za-z0-9_-]+$/;
/* 12 バイトの IV は base64url で 16 文字。空データの暗号文は認証タグ 16 バイトだけで 22 文字 */
const IV_LEN = 16;
const EMPTY_CT_LEN = 22;
/* 包んだ同期キー：32 バイト＋認証タグ 16 バイトで 64 文字 */
const WRAPPED_LEN = 64;
const MAX_LOGIN_BODY = 2048;

function num(env, k) {
  const v = env && env[k] != null && env[k] !== '' ? Number(env[k]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : DEFAULTS[k];
}

// ============================================================
// 道具
// ============================================================

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/* 長さが同じなら、最後まで全部比べてから答える（途中で抜けると、合っている所までの長さが時間で分かってしまう） */
export function timingSafeEqual(a, b) {
  const x = String(a), y = String(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  /* 長さが違っても、長い方の終わりまで回す（NaN | 0 は 0） */
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) | 0) ^ (y.charCodeAt(i) | 0);
  return diff === 0;
}

export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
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

function corsHeaders(origin, env) {
  if (!originAllowed(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, PUT, DELETE, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin'
  };
}

function json(body, status, extra) {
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
function hit(env, key, nowMs, daily) {
  const win = daily ? (Math.floor(nowMs / 86400000) + 1) * 1440 : Math.floor(nowMs / 60000);
  return env.DB.prepare(
    'INSERT INTO hits (k, win, n) VALUES (?1, ?2, 1) ON CONFLICT (k, win) DO UPDATE SET n = n + 1 RETURNING n'
  ).bind(key, win);
}
/* batch の1文ぶんの結果から、最初の行 */
const firstRow = (res) => (res && res.results && res.results[0]) || null;
function checkHit(res, limit, daily) {
  const row = firstRow(res);
  if (row && Number(row.n) > limit) throw new HttpError(429, 'rate_limited', daily ? 'ログインを試した回数が多すぎます。明日また試してください。' : '少し時間をおいてから試してください。');
}

// ============================================================
// 入力の確かめ
// ============================================================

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

// ============================================================
// 処理
// ============================================================

const ROW_COLS = 'id, updated_at, deleted_at, iv, ct, server_updated_at';

function rowOut(r) {
  return { id: r.id, updated_at: Number(r.updated_at), deleted_at: r.deleted_at == null ? null : Number(r.deleted_at),
    iv: r.iv, ct: r.ct, server_updated_at: Number(r.server_updated_at) };
}

/* 古い削除の印を片付ける。片付けた所までを pruned_sut に控え、それより前の目印の端末には全件を取り直させる */
async function pruneTombstones(env, userId, before) {
  const top = await env.DB.prepare(
    'SELECT MAX(server_updated_at) AS m FROM records WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at < ?2'
  ).bind(userId, before).first();
  if (!top || top.m == null) return 0;
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pruned_sut = MAX(pruned_sut, ?2) WHERE user_id = ?1').bind(userId, Number(top.m)),
    env.DB.prepare('DELETE FROM records WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at < ?2').bind(userId, before)
  ]);
  return 1;
}

/* 行が上限を超えそうなら、古い削除の印から片付ける（日数に満たなくても） */
async function makeRoom(env, userId, nowMs) {
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id = ?1').bind(userId).first();
  if (Number(cnt.n) < num(env, 'MAX_ROWS')) return;
  const keepDays = num(env, 'TOMBSTONE_DAYS');
  await pruneTombstones(env, userId, nowMs - keepDays * 86400000);
  const again = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id = ?1').bind(userId).first();
  if (Number(again.n) < num(env, 'MAX_ROWS')) return;
  /* まだ多ければ、いちばん古い削除の印の半分を片付ける */
  const mid = await env.DB.prepare(
    'SELECT deleted_at FROM records WHERE user_id = ?1 AND deleted_at IS NOT NULL ORDER BY deleted_at LIMIT 1 OFFSET ?2'
  ).bind(userId, Math.floor(num(env, 'MAX_ROWS') / 4)).first();
  if (mid) await pruneTombstones(env, userId, Number(mid.deleted_at) + 1);
}

/* 受付の値。今までの最大（片付けた分も含む）＋1 と今の時刻の大きい方。
   片付けで最大の行が消えても後ろに戻らないよう、users.pruned_sut も最大に入れる（戻ると、配った目印と同じ値を2度付けてしまう） */
const NEXT_SUT = '(SELECT MAX(MAX(COALESCE((SELECT MAX(server_updated_at) FROM records WHERE user_id = ?1), 0), ' +
  'COALESCE((SELECT pruned_sut FROM users WHERE user_id = ?1), 0)) + 1, ?7))';

/* 1件を書く。新しいときだけ書き（DO UPDATE の WHERE）、生きているレコードを増やすときは同じ文の中で数を確かめる。
   数えるのと書くのを別の文にすると、同じ人の同時の送信で上限をすり抜けられるため。
   「増やすかどうか」も前に読んだ値ではなく、この文の中で決める（消す ／ 今生きている行の書き換え ／ それ以外は数を見る） */
const UPSERT =
  'INSERT INTO records (user_id, id, updated_at, deleted_at, server_updated_at, iv, ct) ' +
  'SELECT ?1, ?2, ?3, ?4, ' + NEXT_SUT + ', ?5, ?6 ' +
  'WHERE CASE WHEN ?4 IS NOT NULL THEN 1 ' +
  'WHEN EXISTS (SELECT 1 FROM records WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL) THEN 1 ' +
  'ELSE (SELECT COUNT(*) FROM records WHERE user_id = ?1 AND deleted_at IS NULL) < ?8 END ' +
  'ON CONFLICT (user_id, id) DO UPDATE SET updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, ' +
  'server_updated_at = excluded.server_updated_at, iv = excluded.iv, ct = excluded.ct ' +
  'WHERE excluded.updated_at > records.updated_at RETURNING server_updated_at';

/* 初めての人を覚える。誰でも使える設定のときは、1日に増やせる人数を絞る。
   数えるのと足すのを1つの文でやる（分けると、同時に来たときに上限を超える）。
   今日消した人も数える。始めてすぐ消すのを繰り返して、人数の上限をすり抜けられないように */
async function addUser(env, userId, nowMs) {
  const open = openRegistration(env) && !String(env.ALLOWED_USER_IDS || '').trim();
  const day = Math.floor(nowMs / 86400000) * 86400000;
  const row = await env.DB.prepare(
    'INSERT INTO users (user_id, created_at, last_seen, pruned_sut) SELECT ?1, ?2, ?2, 0 ' +
    'WHERE ?3 = 0 OR EXISTS (SELECT 1 FROM users WHERE user_id = ?1) OR ' +
    '(SELECT COUNT(*) FROM users WHERE created_at >= ?4) + (SELECT COUNT(*) FROM revoked WHERE at >= ?4) < ?5 ' +
    'ON CONFLICT (user_id) DO UPDATE SET last_seen = ?2 RETURNING user_id'
  ).bind(userId, nowMs, open ? 1 : 0, day, num(env, 'NEW_USERS_PER_DAY')).first();
  if (!row) throw new HttpError(429, 'busy', '今日はこれ以上、新しく同期を始められません。明日また試してください。');
}

async function sync(env, userId, body, nowMs, known) {
  const { since: asked, push, full } = checkSyncBody(body, env);
  if (!known) await addUser(env, userId, nowMs);
  if (push.length) await makeRoom(env, userId, nowMs);

  const accepted = [];
  const rejected = [];
  const invalid = [];
  const mine = new Set();
  const max = num(env, 'MAX_RECORDS');
  const good = [];
  for (const r of push) {
    const why = checkRecord(r, nowMs, env);
    if (why) invalid.push({ id: r && typeof r.id === 'string' ? r.id.slice(0, 64) : '', error: why });
    else good.push(r);
  }
  /* 何件あっても batch で1回にまとめる。Free プランの D1 は1回の呼び出しで 50 回までしか問い合わせられず、
     1件ずつ書くと、件数の多い同期（最初の同期など）が途中で落ちる。batch は1回と数えられ、全体が1つのトランザクションになる */
  const lost = [];
  const limit = num(env, 'PULL_LIMIT');
  const pull = (from) => env.DB.prepare(
    'SELECT ' + ROW_COLS + ' FROM records WHERE user_id = ?1 AND server_updated_at > ?2 ORDER BY server_updated_at LIMIT ?3'
  ).bind(userId, from, limit + 1);
  /* 生きているレコードを新しく増やすときだけ、上限を見る（消す・書き換えるのは上限に関係なく受ける。判定は UPSERT の中） */
  const up = env.DB.prepare(UPSERT);
  /* 書いたあとの分をそのまま取れるよう、取る文も同じ batch の後ろに並べる（D1 との往復が1回で済む）。
     片付けた所（pruned_sut）も同じトランザクションの中で読む。別に読むと、間に入った片付けを知らずに目印を進めさせてしまう */
  const done = await env.DB.batch([
    env.DB.prepare('UPDATE users SET last_seen = ?2 WHERE user_id = ?1 RETURNING pruned_sut').bind(userId, nowMs),
    ...good.map((r) => up.bind(userId, r.id, r.updated_at, r.deleted_at == null ? null : r.deleted_at, r.iv, r.ct, nowMs, max)),
    pull(asked)
  ]);
  const user = firstRow(done[0]);
  const floor = user ? Number(user.pruned_sut) : 0;
  good.forEach((r, i) => {
    const row = firstRow(done[i + 1]);
    if (!row) { lost.push(r); return; }
    accepted.push({ id: r.id, updated_at: r.updated_at, server_updated_at: Number(row.server_updated_at) });
    mine.add(r.id);
  });
  /* 書けなかった分だけ、サーバーにある方を読む。そちらが新しいか同じなら返し、そうでなければ上限で断った */
  if (lost.length) {
    const sel = env.DB.prepare('SELECT ' + ROW_COLS + ' FROM records WHERE user_id = ?1 AND id = ?2');
    const cur = await env.DB.batch(lost.map((r) => sel.bind(userId, r.id)));
    lost.forEach((r, i) => {
      const row = cur[i].results && cur[i].results[0];
      if (row && Number(row.updated_at) >= r.updated_at) rejected.push(rowOut(row));
      else invalid.push({ id: r.id, error: 'limit' });
    });
  }

  /* 目印が、片付けた削除の印より前なら、全部を取り直させる。
     取り直しの途中（full）なら、目印が floor より前なのは当たり前なので戻さない。途中で新しく片付けたときだけ、始めからやり直させる */
  let since = asked;
  let reset = false;
  if (full != null) {
    if (floor > full) { since = 0; reset = true; }
  } else if (since > 0 && since < floor) { since = 0; reset = true; }
  /* 先に取った分は、頼まれた目印からのもの。始めからになったときだけ取り直す */
  const rows = (since === asked ? done[done.length - 1] : await pull(since).all()).results || [];
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  let cursor = page.length ? Number(page[page.length - 1].server_updated_at) : since;
  /* 最後まで渡し終えたら、目印を片付けた所まで進める。残っている行は全部渡したので、飛ばすものは無い。
     進めないと、片付けた所より前で止まった端末が、毎回全件を取り直すことになる */
  if (!more) cursor = Math.max(cursor, floor);
  /* この往復で自分が送った分は返さない（もう手元にある）。目印はその分も越えて進める */
  const records = page.filter((r) => !mine.has(r.id)).map(rowOut);
  return { ok: true, now: nowMs, accepted, rejected, invalid, records, cursor, more, reset, floor };
}

/* 全部を消し、その user_id をもう使えなくする。消したあと、同期をやめていないほかの端末から
   また送られてきて、知らないうちにデータが戻るのを防ぐため。残すのはトークンの SHA-256 だけ */
async function deleteAll(env, userId, nowMs) {
  /* 使っていた人（users にいる人）だけを控える。知らないトークンで消すのを繰り返して、表をふくらませられないように */
  const res = await env.DB.batch([
    env.DB.prepare('INSERT INTO revoked (user_id, at) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM users WHERE user_id = ?1) ' +
      'ON CONFLICT (user_id) DO NOTHING').bind(userId, nowMs),
    env.DB.prepare('DELETE FROM records WHERE user_id = ?1').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE user_id = ?1').bind(userId),
    /* 残すと、もう使えない同期キーを受け取るログインになってしまう */
    env.DB.prepare('DELETE FROM logins WHERE user_id = ?1').bind(userId)
  ]);
  const r = res[1] || {};
  return { ok: true, deleted: Number((r.meta && r.meta.changes) || 0) };
}

// ============================================================
// ログイン（ID とパスワードで、包んだ同期キーを受け取る）
// ============================================================

const isStr = (v, re, len) => typeof v === 'string' && re.test(v) && (!len || v.length === len);

/* ID とパスワードを決める。前に決めた分は置き換える。
   ほかの人の ID は奪えない（ON CONFLICT の WHERE）。取れなかったときは、前の自分の分も消さない。
   users にいることも同じ文の中で見る。別に見ると、同時に「完全に消す」を押したときに、消した人のログインが残る */
async function setLogin(env, userId, b, nowMs) {
  if (!b || !isStr(b.name, TOKEN_RE) || !isStr(b.auth, TOKEN_RE) || !isStr(b.iv, B64U_RE, IV_LEN) || !isStr(b.ct, B64U_RE, WRAPPED_LEN)) {
    throw new HttpError(400, 'bad_request', '送る形が違います。');
  }
  const res = await env.DB.batch([
    env.DB.prepare('INSERT INTO logins (name, user_id, verifier, iv, ct, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6 ' +
      'WHERE EXISTS (SELECT 1 FROM users WHERE user_id = ?2) ' +
      'ON CONFLICT (name) DO UPDATE SET verifier = excluded.verifier, iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at ' +
      'WHERE logins.user_id = excluded.user_id RETURNING name').bind(b.name, userId, await sha256Hex(b.auth), b.iv, b.ct, nowMs),
    env.DB.prepare('DELETE FROM logins WHERE user_id = ?1 AND name <> ?2 AND EXISTS (SELECT 1 FROM logins WHERE name = ?2 AND user_id = ?1)').bind(userId, b.name),
    env.DB.prepare('SELECT 1 AS x FROM users WHERE user_id = ?1').bind(userId)
  ]);
  if (res[0].results && res[0].results.length) return { ok: true };
  if (!(res[2].results && res[2].results.length)) throw new HttpError(409, 'sync_first', '先に1回同期してから決めてください。');
  throw new HttpError(409, 'taken', 'この ID は使われています。別の ID にしてください。');
}

/* 決めてあるか。リンクでつないだ端末や、ほかの端末で決め直したあとに、画面の出し分けに使う。返す name は ID のハッシュ */
const loginOf = (env, userId) => env.DB.prepare('SELECT name FROM logins WHERE user_id = ?1').bind(userId);

async function removeLogin(env, userId) {
  await env.DB.prepare('DELETE FROM logins WHERE user_id = ?1').bind(userId).run();
  return { ok: true };
}

/* ログインする。ID が無いのかパスワードが違うのかは答えない（ID を探し当てる手がかりにさせない）。
   回数は、合っているかを見る前に数える（同時にたくさん送って、数える前に試されるのを防ぐ） */
async function login(env, b, nowMs) {
  if (!b || !isStr(b.name, TOKEN_RE) || !isStr(b.auth, TOKEN_RE)) throw new HttpError(400, 'bad_request', '送る形が違います。');
  const r = await env.DB.batch([
    hit(env, 'ln:' + b.name, nowMs, true),
    env.DB.prepare('SELECT user_id, verifier, iv, ct FROM logins WHERE name = ?1').bind(b.name)
  ]);
  checkHit(r[0], num(env, 'LOGIN_PER_DAY'), true);
  const row = firstRow(r[1]);
  const same = timingSafeEqual(row ? row.verifier : '0'.repeat(64), await sha256Hex(b.auth));
  if (!row || !same) throw new HttpError(401, 'login_failed', 'ID かパスワードが違います。');
  if (!userAllowed(env, row.user_id)) throw new HttpError(403, 'forbidden', 'この同期先は使えません。');
  return { ok: true, iv: row.iv, ct: row.ct };
}

const openRegistration = (env) => String((env && env.OPEN_REGISTRATION) || '') === '1';

/* 誰が使えるか。ALLOWED_USER_IDS（user_id の16進をカンマで並べる）に入っている人だけ。
   空のときは、OPEN_REGISTRATION = "1" を明示したときだけ誰でも（上限とレート制限つき）。うっかり開けっぱなしで置かないように */
function userAllowed(env, userId) {
  const list = String((env && env.ALLOWED_USER_IDS) || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return openRegistration(env);
  let ok = false;
  for (const x of list) if (timingSafeEqual(x, userId)) ok = true;   // 見つかっても最後まで比べる
  return ok;
}

async function authenticate(request, env) {
  const h = request.headers.get('Authorization') || '';
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(h);
  if (!m || !TOKEN_RE.test(m[1])) throw new HttpError(401, 'unauthorized', '同期キーが正しくありません。');
  const userId = await sha256Hex(m[1]);
  if (!userAllowed(env, userId)) throw new HttpError(403, 'forbidden', 'この同期先は使えません。');
  return userId;
}

export async function handle(request, env, nowMs) {
  const now = nowMs || Date.now();
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || '';
  const cors = corsHeaders(origin, env);
  /* ブラウザからで、許していないオリジンなら何もしない（よそのページから同期キーを使わせない） */
  if (origin && !originAllowed(origin, env)) return json({ ok: false, error: 'origin', message: 'このページからは使えません。' }, 403);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    if (url.pathname === '/v1/health' && request.method === 'GET') return json({ ok: true, service: 'shukatsu-sync' }, 200, cors);
    const isSync = url.pathname === '/v1/sync' && request.method === 'POST';
    const isDelete = url.pathname === '/v1/data' && request.method === 'DELETE';
    const isLogin = url.pathname === '/v1/login' && ['GET', 'POST', 'PUT', 'DELETE'].includes(request.method);
    if (!isSync && !isDelete && !isLogin) throw new HttpError(404, 'not_found', '見つかりません。');

    /* IP はそのまま残さず、ハッシュにして数えるだけに使う */
    const ip = ipBlock(request.headers.get('CF-Connecting-IP'));
    const ipKey = ip ? (await sha256Hex('ip:' + ip)).slice(0, 32) : '';
    const isTry = isLogin && request.method === 'POST';
    /* ログインはこのアプリの画面からしか試さない。ブラウザは必ず Origin を付けるので、無いもの（簡単な道具での総当たり）は数える前に断る */
    if (isTry && !origin) throw new HttpError(403, 'origin', 'このページからは使えません。');
    const gate = ipKey ? [hit(env, 'ip:' + ipKey, now)] : [];
    const readJson = async (max) => {
      const text = await readCapped(request, max);
      try { return JSON.parse(text || '{}'); } catch (e) { throw new HttpError(400, 'bad_request', '送る形が違います。'); }
    };
    const checkIp = (res) => { if (ipKey) checkHit(res[0], num(env, 'IP_RATE_PER_MIN')); };
    if (isTry) {
      if (ipKey) {
        const res = await env.DB.batch(gate.concat(hit(env, 'li:' + ipKey, now)));
        checkIp(res);
        checkHit(res[1], num(env, 'LOGIN_IP_PER_MIN'));
      }
      return json(await login(env, await readJson(MAX_LOGIN_BODY), now), 200, cors);
    }
    let userId;
    try {
      userId = await authenticate(request, env);
    } catch (e) {
      /* 使えない鍵を試し続けるのも、IP ごとに数える */
      if (ipKey) checkIp(await env.DB.batch(gate));
      throw e;
    }
    /* どの操作でも要る問い合わせを、D1 との往復1回で済ませる */
    const isAsk = isLogin && request.method === 'GET';
    const res = await env.DB.batch(gate.concat(
      hit(env, 'u:' + userId, now),
      env.DB.prepare('SELECT 1 AS x FROM revoked WHERE user_id = ?1').bind(userId),
      env.DB.prepare('SELECT 1 AS x FROM users WHERE user_id = ?1').bind(userId),
      isAsk ? loginOf(env, userId) : []
    ));
    checkIp(res);
    const [counted, revoked, known, named] = res.slice(gate.length);
    checkHit(counted, num(env, 'RATE_PER_MIN'));

    if (isDelete) return json(await deleteAll(env, userId, now), 200, cors);
    if (isLogin && request.method === 'DELETE') return json(await removeLogin(env, userId), 200, cors);

    if (firstRow(revoked)) {
      throw new HttpError(410, 'revoked', 'この同期キーのデータは消されています。');
    }
    if (isAsk) return json({ ok: true, name: firstRow(named) ? firstRow(named).name : null }, 200, cors);
    if (isLogin) return json(await setLogin(env, userId, await readJson(MAX_LOGIN_BODY), now), 200, cors);
    const body = await readJson(num(env, 'MAX_BODY'));
    return json(await sync(env, userId, body, now, !!firstRow(known)), 200, cors);
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.message }, e.status, cors);
    /* 中身（SQL の値など）が混ざりうるので、メッセージは出さない */
    console.error('internal_error', e && e.name);
    return json({ ok: false, error: 'internal', message: 'サーバーで問題が起きました。' }, 500, cors);
  }
}

/* 毎日の片付け：古いレート制限の数えと、古い削除の印 */
export async function cleanup(env, nowMs) {
  const now = nowMs || Date.now();
  await env.DB.prepare('DELETE FROM hits WHERE win < ?1').bind(Math.floor(now / 60000) - 5).run();
  const before = now - num(env, 'TOMBSTONE_DAYS') * 86400000;
  /* 1人ずつ片付けると、人数が増えたときに1回の呼び出しで打てる回数（Free プランは 50）を超えるので、全員分を1つの batch で */
  const old = 'deleted_at IS NOT NULL AND deleted_at < ?1';
  const res = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM records WHERE ' + old).bind(before),
    env.DB.prepare('UPDATE users SET pruned_sut = MAX(pruned_sut, (SELECT MAX(server_updated_at) FROM records ' +
      'WHERE records.user_id = users.user_id AND ' + old + ')) ' +
      'WHERE user_id IN (SELECT user_id FROM records WHERE ' + old + ')').bind(before),
    env.DB.prepare('DELETE FROM records WHERE ' + old).bind(before)
  ]);
  return Number(res[0].results[0].n);
}

export default {
  fetch(request, env) { return handle(request, env); },
  scheduled(event, env, ctx) { ctx.waitUntil(cleanup(env)); }
};
