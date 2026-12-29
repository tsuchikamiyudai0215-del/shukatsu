/*
 * push の直前の検査（scripts/pre-push.mjs）のテスト。空のリポジトリを作り、本物の git push で止まるかを見る。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
/* この検査そのものに引っかからないよう、作り物の値はつなげて作る */
const FAKE_DEPLOY = 'AKfy' + 'cb' + 'x'.repeat(40);
const FAKE_SCRIPT = 'local-only-' + 'z'.repeat(40);

/* 送る先と、検査を入れたリポジトリを作る。npm test は、fail.txt があれば落ちる作り物 */
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  Object.assign(env, { GIT_CONFIG_GLOBAL: path.join(dir, 'none'), GIT_CONFIG_NOSYSTEM: '1' });
  const work = path.join(dir, 'work');
  const git = (...a) => spawnSync('git', a, { cwd: work, env, encoding: 'utf8' });
  const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), s); };
  const commit = (m) => { git('add', '-A'); assert.equal(git('commit', '-m', m).status, 0); };
  fs.mkdirSync(work);
  spawnSync('git', ['init', '--bare', path.join(dir, 'far.git')], { env });
  git('init', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('remote', 'add', 'origin', path.join(dir, 'far.git'));
  write('.gitignore', '.clasp*.json\n');
  write('.githooks/pre-push', fs.readFileSync(path.join(ROOT, '.githooks', 'pre-push'), 'utf8').replace(/\r\n/g, '\n'));
  fs.chmodSync(path.join(work, '.githooks', 'pre-push'), 0o755);
  write('v2/scripts/pre-push.mjs', fs.readFileSync(path.join(ROOT, 'v2', 'scripts', 'pre-push.mjs'), 'utf8'));
  write('v2/package.json', JSON.stringify({ scripts: { test: 'node check.js', webkit: 'node look.js' } }));
  write('v2/check.js', 'process.exit(require("fs").existsSync(__dirname + "/fail.txt") ? 1 : 0)\n');
  write('v2/look.js', 'process.exit(require("fs").existsSync(__dirname + "/js/broken.js") ? 1 : 0)\n');
  write('v2/.clasp.prod.json', JSON.stringify({ scriptId: FAKE_SCRIPT }));
  git('config', 'core.hooksPath', '.githooks');
  commit('始め');
  return { git, write, commit, push: () => git('push', 'origin', 'main') };
}

test('push前の検査：ふつうの変更は通し、テストが落ちる変更は止める', (t) => {
  const r = repo(t);
  const first = r.push();
  assert.equal(first.status, 0, first.stderr);
  r.write('v2/fail.txt', 'x');
  r.commit('テストが落ちる変更');
  const bad = r.push();
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /push を止めました：v2\/ の npm test が通りません/);
  /* 説明だけの変更ならテストは回さないが、落ちる commit が一緒なら止まる */
  r.write('README.md', '説明');
  r.commit('説明');
  assert.notEqual(r.push().status, 0);
  fs.rmSync(path.join(r.git('rev-parse', '--show-toplevel').stdout.trim(), 'v2', 'fail.txt'));
  const dirty = r.push();
  assert.match(dirty.stderr, /まだ commit していない変更/, '手元だけ直して、送る中身が落ちるままのとき');
  r.commit('直す');
  assert.equal(r.push().status, 0);
});

test('push前の検査：画面のファイルを変えたときだけ、ブラウザでの確かめも回し、崩れていたら止める', (t) => {
  const r = repo(t);
  assert.equal(r.push().status, 0);
  r.write('v2/test/a.js', '1');
  r.commit('画面に関わらない変更');
  const quiet = r.push();
  assert.equal(quiet.status, 0);
  assert.doesNotMatch(quiet.stderr, /npm run webkit/);
  r.write('v2/js/broken.js', '1');
  r.commit('画面が崩れる変更');
  const bad = r.push();
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /push を止めました：v2\/ の npm run webkit が通りません/);
});

test('push前の検査：鍵や ID が混ざっていたら、あとの commit で消してあっても止める。値は出さない', (t) => {
  const r = repo(t);
  assert.equal(r.push().status, 0);
  r.write('v2/a.js', 'const a = 1;\nconst id = "' + FAKE_DEPLOY + '";\n');
  r.commit('入れてしまう');
  r.write('v2/a.js', 'const a = 1;\n');
  r.commit('消す');
  const x = r.push();
  assert.notEqual(x.status, 0);
  assert.match(x.stderr, /v2\/a\.js:2 … GAS のデプロイ ID/);
  assert.ok(!x.stderr.includes(FAKE_DEPLOY));
});

test('push前の検査：手元にだけある本物の値と、置かないと決めたファイルと、commit のメッセージも見る', (t) => {
  const r = repo(t);
  assert.equal(r.push().status, 0);
  r.write('メモ.md', '本番は ' + FAKE_SCRIPT + '（秘密ではない）');
  r.commit('説明だけの変更');
  const x = r.push();
  assert.match(x.stderr, /メモ\.md:1 … GAS のスクリプト ID/);
  assert.ok(!x.stderr.includes(FAKE_SCRIPT));
  r.git('reset', '--hard', 'origin/main');
  r.write('v2/gas/once.local.js', '1');
  r.commit('一時ファイル');
  assert.match(r.push().stderr, /置かないファイル[^]*once\.local\.js/);
  r.git('reset', '--hard', 'origin/main');
  r.write('b.md', '1');
  r.commit('デプロイ先 ' + FAKE_DEPLOY);
  assert.match(r.push().stderr, /メッセージ … GAS のデプロイ ID/);
  r.git('reset', '--hard', 'origin/main');
  r.write('c.md', '試験の値 ' + 'ab'.repeat(32) + '（秘密ではない）');
  r.commit('公開してよいと確かめた値');
  assert.equal(r.push().status, 0);
});
