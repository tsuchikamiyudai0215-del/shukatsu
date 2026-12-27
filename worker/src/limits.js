/*
 * 上限と、値の形の決まり。
 * 上限は wrangler.toml の [vars] で変えられる。書いていないときは DEFAULTS を使う。
 */

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const B64U_RE = /^[A-Za-z0-9_-]+$/;
/* 12 バイトの IV は base64url で 16 文字。空データの暗号文は認証タグ 16 バイトだけで 22 文字 */
export const IV_LEN = 16;
export const EMPTY_CT_LEN = 22;
/* 包んだ同期キー：32 バイト＋認証タグ 16 バイトで 64 文字 */
export const WRAPPED_LEN = 64;
export const MAX_LOGIN_BODY = 2048;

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

export function num(env, k) {
  const v = env && env[k] != null && env[k] !== '' ? Number(env[k]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : DEFAULTS[k];
}
