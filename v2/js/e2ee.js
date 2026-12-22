/*
 * 同期のエンドツーエンド暗号化（E2EE）。Web Crypto API だけを使い、外の暗号ライブラリは読まない。
 *
 * 同期キー：getRandomValues で作る 32 バイト（256bit）のでたらめな値だけ。人が考えた合言葉は受け付けない
 *   （短い合言葉はサーバーに渡ったトークンから総当たりで当てられてしまうため）。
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
