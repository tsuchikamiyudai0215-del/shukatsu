/*
 * 同期のエンドツーエンド暗号化（E2EE）。Web Crypto API だけを使い、外の暗号ライブラリは読まない。
 *
 * 同期キー：getRandomValues で作る 32 バイト（256bit）のでたらめな値だけ。人が考えた合言葉は受け付けない
 *   （短い合言葉はサーバーに渡ったトークンから総当たりで当てられてしまうため）。
 *   ログインのパスワードは人が決めるので、データの鍵には使わず、同期キーを包むのにだけ使う（下の「ログイン」）。
 * 同期キーから HKDF-SHA-256 で2つを分けて作る。
 *   ・認証用のトークン：サーバーへ送る。サーバーはこれをさらに SHA-256 にかけて利用者を見分ける
 *   ・データの暗号化鍵：AES-256-GCM。extractable:false にして、ブラウザの外へ取り出せないようにする
 * info を変えて作るので、トークンから暗号化鍵は逆算できない。
 *
 * 1件ごとに新しい 96bit の IV で暗号化し、(id, updated_at, deleted_at) を AAD に入れる。
 * サーバーが時刻や削除の印を書き換えたり、別のレコードの暗号文と差し替えたりすると、復号で失敗する。
 */

const te = new TextEncoder();
const td = new TextDecoder();

/* この端末の Web Crypto。無ければ同期は使えない（端末内の保存だけで動く） */
function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('この端末では暗号化が使えません。');
  return c.subtle;
}

export function b64u(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(str) {
  const s = String(str == null ? '' : str);
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('形が違います。');
  const pad = s.length % 4 === 2 ? '==' : s.length % 4 === 3 ? '=' : s.length % 4 === 1 ? null : '';
  if (pad == null) throw new Error('形が違います。');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* 同期キーの長さ。32 バイトを base64url にすると 43 文字 */
const KEY_BYTES = 32;
export const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export function newSyncKey() {
  const raw = new Uint8Array(KEY_BYTES);
  globalThis.crypto.getRandomValues(raw);
  return b64u(raw);
}

/* 形だけでなく、ほぼ同じ文字の並び（「AAAA…」など、人が打った値）も弾く。でたらめに作った鍵ではまず起きない */
export function parseSyncKey(s) {
  const k = String(s == null ? '' : s).trim();
  if (!KEY_RE.test(k)) throw new Error('同期キーの形が違います。自動で作った鍵をそのまま使ってください。');
  const raw = fromB64u(k);
  if (raw.length !== KEY_BYTES) throw new Error('同期キーの形が違います。');
  if (new Set(raw).size < 12) throw new Error('同期キーが単純すぎます。自動で作った鍵を使ってください。');
  return raw;
}

/* HKDF の塩と info。版を上げるときは名前を変える（古い鍵の派生と混ざらないように） */
const SALT = te.encode('shukatsu-board/e2ee/v1');
const INFO_AUTH = te.encode('shukatsu-board/auth-token');
const INFO_ENC = te.encode('shukatsu-board/record-key/aes-256-gcm');

/**
 * 同期キーから、サーバーへ送るトークンと、取り出せない暗号化鍵を作る。
 * 同期キーそのものは、ここから先へは渡さない
 */
export async function deriveKeys(syncKey) {
  const raw = parseSyncKey(syncKey);
  const s = subtle();
  const base = await s.importKey('raw', raw, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const bits = await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO_AUTH }, base, 256);
  const encKey = await s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO_ENC }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { token: b64u(bits), encKey };
}

// ============================================================
// ログイン（ID とパスワードから、同期キーを取り出す）
// ============================================================

/*
 * パスワードはサーバーへ送らない。PBKDF2 でわざと時間をかけて伸ばし、HKDF で2つに分ける。
 *   ・ログインの印：サーバーへ送る。合っていれば、包んだ同期キーが返ってくる
 *   ・包む鍵：端末の外に出さない。これで同期キーを開く
 * サーバーの控えが漏れると、パスワードを1つずつ試すことはできてしまう。だから時間のかかる計算にし、弱いパスワードも断る。
 * ID を塩に入れるので、同じパスワードの人がいても、別の値になる。
 */
const LOGIN_ITER = 600000;
const LOGIN_SALT = 'shukatsu-board/login/v1/';
const INFO_LOGIN_AUTH = te.encode('shukatsu-board/login-auth');
const INFO_LOGIN_WRAP = te.encode('shukatsu-board/login-wrap/aes-256-gcm');
export const LOGIN_PW_MIN = 12;

/* 大文字・全角の打ち間違いで別の ID にならないようにそろえる（iPhone は頭を大文字にしがち） */
export function parseLoginId(s) {
  const id = String(s == null ? '' : s).normalize('NFKC').trim().toLowerCase();
  if (!/^\S{3,64}$/.test(id)) throw new Error('ID は3〜64文字で、空白を入れずに決めてください。');
  return id;
}

const normPw = (s) => String(s == null ? '' : s).normalize('NFKC').trim();

/* 決めるときの確かめ。ログインのときは見ない（決まりを変えても、前に決めた人が入れるように） */
export function checkLoginPassword(id, pw) {
  const p = normPw(pw);
  if (p.length < LOGIN_PW_MIN) throw new Error('パスワードは' + LOGIN_PW_MIN + '文字以上にしてください。');
  const low = p.toLowerCase();
  if (new Set(low).size < 6 || low.includes(id) || /password|passw0rd|qwerty|123456|abcdef|shukatsu|syukatsu/.test(low)) {
    throw new Error('当てられやすいパスワードです。「強いパスワードを作る」を使ってください。');
  }
}

/* 見間違えやすい文字（i・l・o・0・1）を抜いた 31 文字から 20 文字（約 99bit） */
export function newLoginPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  while (s.length < 20) {
    for (const b of globalThis.crypto.getRandomValues(new Uint8Array(32))) {
      /* 31 で割り切れない端の値を捨てる。そのまま余りを取ると、前の方の文字が出やすくなる */
      if (b < 248 && s.length < 20) s += abc[b % 31];
    }
  }
  return s.match(/.{4}/g).join('-');
}

/* サーバーへ送る ID の代わりの値 */
export async function loginName(loginId) {
  return b64u(await subtle().digest('SHA-256', te.encode(LOGIN_SALT + 'name/' + parseLoginId(loginId))));
}

/* ID とパスワードから、サーバーへ送る名前と印、取り出せない「包む鍵」を作る */
export async function deriveLogin(loginId, password) {
  const id = parseLoginId(loginId);
  const pw = normPw(password);
  if (!pw) throw new Error('パスワードを入れてください。');
  const s = subtle();
  const name = await loginName(id);
  const pwKey = await s.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const master = await s.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(LOGIN_SALT + 'pw/' + id), iterations: LOGIN_ITER }, pwKey, 256);
  const base = await s.importKey('raw', master, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const auth = await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO_LOGIN_AUTH }, base, 256);
  const wrapKey = await s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO_LOGIN_WRAP }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { id, name, auth: b64u(auth), wrapKey };
}

/* 包んだ同期キーを、どの ID のものかと結び付ける（別の ID の分と差し替えられたら開けないように） */
const loginAad = (name) => te.encode(JSON.stringify(['sk2l1', name]));

export async function wrapSyncKey(login, syncKey) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: loginAad(login.name), tagLength: 128 }, login.wrapKey, parseSyncKey(syncKey));
  return { iv: b64u(iv), ct: b64u(ct) };
}

export async function unwrapSyncKey(login, box) {
  let key;
  try {
    key = b64u(await subtle().decrypt({ name: 'AES-GCM', iv: fromB64u(box.iv), additionalData: loginAad(login.name), tagLength: 128 },
      login.wrapKey, fromB64u(box.ct)));
  } catch (e) {
    throw new Error('同期キーを開けませんでした（書き換えられているかもしれません）。');
  }
  parseSyncKey(key);
  return key;
}

/* AAD。どのレコードの、どの時点の、消したかどうかを暗号文に結び付ける */
export function aadOf(id, updatedAt, deletedAt) {
  return te.encode(JSON.stringify(['sk2r1', String(id), Number(updatedAt), deletedAt ? Number(deletedAt) : 0]));
}

/*
 * 暗号化する前に、中身を 512 バイト単位の長さまで空白で埋める（JSON は後ろの空白を読み飛ばす）。
 * 埋めないと、暗号文の長さから「短いからパスワード」「長いから会社」と見当を付けられるため。
 * 512 までは全部 512 にそろうので、予定・パスワード・ロゴと、短い会社は見分けられない
 */
export const PAD_UNIT = 512;
function padded(json) {
  const raw = te.encode(json);
  const len = Math.max(PAD_UNIT, Math.ceil(raw.length / PAD_UNIT) * PAD_UNIT);
  const out = new Uint8Array(len).fill(0x20);
  out.set(raw);
  return out;
}

/**
 * 1件を暗号化して、サーバーへ送る形にする。消したレコードは中身を空にする（空データの暗号文＝認証タグだけ）。
 * rec は { id, updated_at, deleted_at, data }
 */
export async function seal(encKey, rec) {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const del = rec.deleted_at ? Number(rec.deleted_at) : null;
  const body = del ? new Uint8Array(0) : padded(JSON.stringify(rec.data));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aadOf(rec.id, rec.updated_at, del), tagLength: 128 }, encKey, body);
  return { id: String(rec.id), updated_at: Number(rec.updated_at), deleted_at: del, iv: b64u(iv), ct: b64u(ct) };
}

/**
 * サーバーから来た1件を復号する。暗号文・IV・AAD（id・時刻・削除の印）のどれかが変えられていれば投げる。
 * 消したレコードは data: null で返す。消したのに中身が入っているものも、改ざんとみなす
 */
export async function open(encKey, wire) {
  if (!wire || typeof wire.id !== 'string' || !Number.isFinite(Number(wire.updated_at))) throw new Error('レコードの形が違います。');
  const iv = fromB64u(wire.iv);
  if (iv.length !== 12) throw new Error('IV の長さが違います。');
  const del = wire.deleted_at ? Number(wire.deleted_at) : null;
  let plain;
  try {
    plain = await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: aadOf(wire.id, wire.updated_at, del), tagLength: 128 },
      encKey, fromB64u(wire.ct));
  } catch (e) {
    throw new Error('復号できませんでした（鍵が違うか、書き換えられています）。');
  }
  const bytes = new Uint8Array(plain);
  if (del) {
    if (bytes.length) throw new Error('消したレコードに中身があります。');
    return { id: wire.id, updated_at: Number(wire.updated_at), deleted_at: del, data: null };
  }
  let data;
  try { data = JSON.parse(td.decode(bytes)); } catch (e) { throw new Error('中身の形が違います。'); }
  return { id: wire.id, updated_at: Number(wire.updated_at), deleted_at: null, data };
}
