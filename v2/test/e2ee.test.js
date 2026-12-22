/*
 * エンドツーエンド暗号化（js/e2ee.js）のテスト。Node の Web Crypto（ブラウザと同じ API）で本物の暗号を回す。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let E;
test.before(async () => { E = await import(pathToFileURL(path.join(__dirname, '../js/e2ee.js')).href); });

const ID = '0b6c1a1e-6a4f-4d3b-9c7e-2f1d8a7b6c5d';

test('E2EE：同期キーは 256bit のでたらめな値。毎回ちがい、人が考えた合言葉は受け付けない', () => {
  const a = E.newSyncKey(), b = E.newSyncKey();
  assert.match(a, E.KEY_RE);
  assert.notEqual(a, b);
  assert.equal(E.parseSyncKey(a).length, 32);
  for (const bad of ['password', 'shukatsu2026', '', 'A'.repeat(43), 'a'.repeat(44), a.slice(0, 42), a.slice(0, 42) + '!']) {
    assert.throws(() => E.parseSyncKey(bad), /同期キー/, bad);
  }
});

test('E2EE：HKDF でトークンと暗号化鍵を分けて作る。同じキーなら同じトークン、鍵は取り出せない', async () => {
  const key = E.newSyncKey();
  const k1 = await E.deriveKeys(key), k2 = await E.deriveKeys(key);
  assert.equal(k1.token, k2.token);
  assert.match(k1.token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(k1.token, key, 'トークンは同期キーそのものではない');
  assert.notEqual((await E.deriveKeys(E.newSyncKey())).token, k1.token);
  assert.equal(k1.encKey.extractable, false);
  assert.equal(k1.encKey.algorithm.name, 'AES-GCM');
  assert.equal(k1.encKey.algorithm.length, 256);
  assert.deepEqual([...k1.encKey.usages].sort(), ['decrypt', 'encrypt']);
  await assert.rejects(() => crypto.subtle.exportKey('raw', k1.encKey));
  /* トークンから暗号化鍵は作れない（別の info で作っている）：トークンを鍵として使っても開けない */
  const sealed = await E.seal(k1.encKey, { id: ID, updated_at: 1.8e12, deleted_at: null, data: { a: 1 } });
  const fake = await crypto.subtle.importKey('raw', E.fromB64u(k1.token), 'AES-GCM', false, ['decrypt']);
  await assert.rejects(() => E.open(fake, sealed));
});

test('E2EE：暗号化して開ける。書くたびに新しい 96bit の IV を使い、中身は暗号文に出ない', async () => {
  const { encKey } = await E.deriveKeys(E.newSyncKey());
  const data = { k: 'c', v: { id: ID, name: '株式会社ひみつ商事', memo: 'パスワードは書かない' } };
  const a = await E.seal(encKey, { id: ID, updated_at: 1.8e12, deleted_at: null, data });
  const b = await E.seal(encKey, { id: ID, updated_at: 1.8e12, deleted_at: null, data });
  assert.equal(E.fromB64u(a.iv).length, 12);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
  assert.ok(!JSON.stringify(a).includes('ひみつ'));
  assert.ok(!Buffer.from(E.fromB64u(a.ct)).toString('utf8').includes('ひみつ'));
  const back = await E.open(encKey, a);
  assert.deepEqual(back.data, data);
  assert.equal(back.deleted_at, null);
});

test('E2EE：暗号文・IV・AAD（id・updated_at・deleted_at）のどれを書き換えても開けない', async () => {
  const { encKey } = await E.deriveKeys(E.newSyncKey());
  const w = await E.seal(encKey, { id: ID, updated_at: 1.8e12, deleted_at: null, data: { k: 'c', v: { id: ID } } });
  const flip = (s) => { const u = E.fromB64u(s); u[0] ^= 1; return E.b64u(u); };
  const cases = {
    ct: Object.assign({}, w, { ct: flip(w.ct) }),
    iv: Object.assign({}, w, { iv: flip(w.iv) }),
    id: Object.assign({}, w, { id: 'ffffffff-6a4f-4d3b-9c7e-2f1d8a7b6c5d' }),
    updated_at: Object.assign({}, w, { updated_at: w.updated_at + 1 }),
    deleted_at: Object.assign({}, w, { deleted_at: w.updated_at }),
    truncated: Object.assign({}, w, { ct: w.ct.slice(0, -4) })
  };
  for (const [k, bad] of Object.entries(cases)) await assert.rejects(() => E.open(encKey, bad), Error, k);
  /* 別の鍵でも開けない */
  const other = (await E.deriveKeys(E.newSyncKey())).encKey;
  await assert.rejects(() => E.open(other, w), /復号できません/);
  /* そのままなら開ける */
  assert.ok(await E.open(encKey, w));
});

test('E2EE：消したレコードは空データの暗号文（認証タグだけ）。削除の印も改ざんを見分ける', async () => {
  const { encKey } = await E.deriveKeys(E.newSyncKey());
  const t = await E.seal(encKey, { id: ID, updated_at: 1.8e12, deleted_at: 1.8e12, data: { k: 'c', v: { name: '残らない' } } });
  assert.equal(E.fromB64u(t.ct).length, 16);
  assert.equal(t.ct.length, 22);
  const back = await E.open(encKey, t);
  assert.equal(back.data, null);
  assert.equal(back.deleted_at, 1.8e12);
  /* 削除の印を外して「生きている」と見せかけても開けない */
  await assert.rejects(() => E.open(encKey, Object.assign({}, t, { deleted_at: null })));
  /* 消したのに中身を持つものは受け付けない（中身を残したまま消したふりをさせない） */
  const live = await E.seal(encKey, { id: ID, updated_at: 1.8e12, deleted_at: null, data: { a: 1 } });
  await assert.rejects(() => E.open(encKey, Object.assign({}, live, { deleted_at: 1.8e12 })));
});

test('E2EE：base64url の読み書き', () => {
  const u = new Uint8Array([0, 255, 250, 1, 2, 3, 62, 63]);
  assert.deepEqual(E.fromB64u(E.b64u(u)), u);
  assert.doesNotMatch(E.b64u(u), /[+/=]/);
  assert.throws(() => E.fromB64u('ab+c'));
  assert.throws(() => E.fromB64u('a'));
});
