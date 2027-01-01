/*
 * GAS への送り口（js/gas.js）のテスト。鍵をよそへ送らない・一時的な失敗だけを1回やり直す・記録に鍵を残さない。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
global.Domain = require('../shared/domain.js');

const imp = (p) => import(pathToFileURL(path.join(__dirname, p)).href);
const TO = { ep: 'https://script.google.com/macros/s/AAA_b-1/exec', key: 'himitsu-key' };
const realTimeout = global.setTimeout;
let gas, disk, sent;

/* replies の順に答える。関数なら、その結果（投げてもよい）を返す */
function answer(...replies) {
  sent = [];
  window.fetch = async (url, o) => {
    sent.push({ url, o });
    const r = replies[Math.min(sent.length, replies.length) - 1];
    if (typeof r === 'function') return r(o);
    return { ok: true, status: 200, text: async () => r };
  };
}
const call = () => gas.callGas(TO, 'syncCalendar', { companies: [{ name: '秘密の会社' }] });

test.before(async () => { gas = await imp('../js/gas.js'); });
test.beforeEach(() => {
  disk = new Map();
  global.window = { localStorage: { getItem: (k) => (disk.has(k) ? disk.get(k) : null), setItem: (k, v) => disk.set(k, String(v)), removeItem: (k) => disk.delete(k) } };
  /* やり直すまでの間（1秒）と、待つ上限（40秒）を、テストでは一瞬にする */
  global.setTimeout = (f, ms, ...a) => realTimeout(f, ms >= 1000 ? 5 : ms, ...a);
});
test.afterEach(() => { global.setTimeout = realTimeout; });

test('GAS への送り口：Apps Script の URL と手元のほかへは、鍵を送らない', async () => {
  answer('{"ok":true}');
  for (const ep of ['https://evil.example/macros/s/AAA/exec', 'https://script.google.com.evil.example/macros/s/AAA/exec', 'http://script.google.com/macros/s/AAA/exec', '']) {
    await assert.rejects(gas.callGas({ ep, key: 'himitsu-key' }, 'x', {}), /正しくありません/);
  }
  await assert.rejects(gas.callGas({ ep: TO.ep, key: '' }, 'x', {}), /正しくありません/);
  assert.equal(sent.length, 0);
  assert.equal(gas.validEndpoint('http://localhost:8787/api'), true);
  await call();
  assert.equal(sent[0].url, TO.ep);
  assert.equal(JSON.parse(sent[0].o.body).key, 'himitsu-key');
});

test('GAS への送り口：通信切れ・混み合い・エラーのページは1回だけやり直す。それでもだめなら、そのまま出せる文言で投げる', async () => {
  const cut = () => { throw new TypeError('Failed to fetch'); };
  for (const [first, text] of [[cut, /通信できません/], ['<html>error</html>', /GAS でエラー/], ['{"ok":false,"error":"ロックを取れませんでした。"}', /ロック/], [() => ({ ok: false, status: 503 }), /503/]]) {
    answer(first, '{"ok":true,"failed":0}');
    assert.deepEqual(await call(), { ok: true, failed: 0 });
    assert.equal(sent.length, 2);
    answer(first);
    await assert.rejects(call(), text);
    assert.equal(sent.length, 2, '2回でやめる');
  }
});

test('GAS への送り口：鍵違いや決まった失敗は、やり直さずに投げる', async () => {
  answer('{"ok":false,"error":"unauthorized"}');
  await assert.rejects(call(), (e) => e.unauthorized === true && e.message === '鍵が違います。');
  assert.equal(sent.length, 1);
  for (const r of ['{"ok":false,"error":"知らない操作です。"}', 'null', '12', 'こわれた返事']) {
    answer(r);
    await assert.rejects(call(), /知らない操作|形が違います/);
    assert.equal(sent.length, 1);
  }
});

test('GAS への送り口：返事が来なければ打ち切る', async () => {
  answer((o) => new Promise((ok, ng) => o.signal.addEventListener('abort', () => ng(new Error('aborted')))));
  await assert.rejects(call(), /通信できません/);
  assert.equal(sent.length, 2);
});

test('GAS への送り口：記録には時間と結果だけを残し、鍵も会社名も残さない', async () => {
  answer('{"ok":true,"gasMs":1200}');
  await call();
  answer('{"ok":false,"error":"unauthorized"}');
  await assert.rejects(call());
  const log = disk.get('sk2_netlog');
  assert.match(log, /GAS 1\.2秒/);
  assert.match(log, /鍵が違います/);
  for (const s of ['himitsu-key', '秘密の会社', 'AAA_b-1']) assert.ok(!Array.from(disk.values()).join().includes(s), s);
});
