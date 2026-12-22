-- 就活ボードの同期サーバー（Cloudflare D1）。
-- サーバーには暗号文しか置かない。会社名・メモ・種類（会社か予定か）は暗号文の中にあり、ここからは読めない。
--
-- user_id は、端末が送る認証トークンをサーバーでさらに SHA-256 にかけた値（16進）。トークンそのものは保存しない。

CREATE TABLE IF NOT EXISTS records (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,                        -- 端末で作ったランダムな UUID
  updated_at INTEGER NOT NULL,             -- 書いた端末の時刻（ミリ秒）。どちらが新しいか（LWW）を決める
  deleted_at INTEGER,                      -- 論理削除の時刻。消したレコードは ct が空データの暗号文（認証タグだけ）
  server_updated_at INTEGER NOT NULL,      -- サーバーが受け付けた順の値。差分を取る目印（since）はこれだけを見る
  iv TEXT NOT NULL,                        -- 96bit の IV（base64url）
  ct TEXT NOT NULL,                        -- AES-256-GCM の暗号文（base64url）
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS records_by_cursor ON records (user_id, server_updated_at);

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  pruned_sut INTEGER NOT NULL DEFAULT 0    -- ここまでの削除の印は片付けた。これより前の目印の端末には全件を取り直させる
);

-- レート制限の数え。1分ごとの窓で数え、古い窓は毎日の片付けで消す
CREATE TABLE IF NOT EXISTS hits (
  k TEXT NOT NULL,
  win INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (k, win)
);

-- ログイン（ID とパスワード）で同期キーを受け取るための控え。1人に1つ。
-- ID もパスワードも端末でハッシュや鍵に変えてから届くので、そのままの形ではどこにも無い。
CREATE TABLE IF NOT EXISTS logins (
  name TEXT PRIMARY KEY,                   -- ID の SHA-256（端末で計算した base64url）
  user_id TEXT NOT NULL,
  verifier TEXT NOT NULL,                  -- パスワードから作った「ログインの印」の SHA-256（16進）
  iv TEXT NOT NULL,                        -- 同期キーを包んだときの IV
  ct TEXT NOT NULL,                        -- パスワードから作った鍵で包んだ同期キー。サーバーには開けない
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS logins_by_user ON logins (user_id);

-- 「クラウド上のデータを完全に消す」で消した user_id。同期をやめていない端末から送られても、データを作り直さない
CREATE TABLE IF NOT EXISTS revoked (
  user_id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
