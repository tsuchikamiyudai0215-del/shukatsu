/*
 * ファイルの分け方の見張り。どれも、あとから少しずつ足しているうちに崩れやすい決まり。
 * 落ちたら、テストをゆるめる前に、書く場所が合っているかを見直す（置き場所は RENEWAL_PLAN.md の「画面のファイル分け」）。
 * js/glass/ は外から移してきたコードなので、中の書き方は見ない。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const V2 = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(V2, f), 'utf8').replace(/\r\n/g, '\n');
const walk = (d) => fs.readdirSync(path.join(V2, d), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(d + '/' + e.name) : e.name.endsWith('.js') ? [d + '/' + e.name] : []));

/* 読み込む相手。now：起動で一緒に読む ／ later：あとから読む（import()） */
function importsOf(f) {
  const src = read(f);
  const at = (p) => path.posix.join(path.posix.dirname(f), p);
  return {
    now: [...src.matchAll(/^(?:import|export)\s[^;]*?from '(\.[^']+)'/gm)].map((m) => at(m[1])),
    later: [...src.matchAll(/import\('(\.[^']+)'\)/g)].map((m) => at(m[1]))
  };
}
const screen = walk('js').filter((f) => !f.startsWith('js/glass/'));
const server = walk('../worker/src').map((f) => path.posix.normalize(f));
const graph = new Map([...screen, ...server].map((f) => [f, importsOf(f)]));

test('読み込みが輪になっていない（輪になると、どちらを直しても両方に響く）', () => {
  const state = new Map();
  const visit = (f, trail) => {
    if (state.get(f) === 'done' || !graph.has(f)) return;
    assert.notEqual(state.get(f), 'open', '輪：' + trail.slice(trail.indexOf(f)).concat(f).join(' → '));
    state.set(f, 'open');
    graph.get(f).now.forEach((to) => visit(to, trail.concat(f)));
    state.set(f, 'done');
  };
  for (const f of graph.keys()) visit(f, []);
});

test('読み込みは上から下への一方向だけ（main → app → views → ui・保存と通信）', () => {
  /* 下の層が上を読むと、部品を1つ直すのに画面全体を読むことになる */
  const under = (f, ...dirs) => dirs.some((d) => f === 'js/' + d + '.js' || f.startsWith('js/' + d + '/'));
  const DATA = ['local', 'sync', 'logo', 'api', 'gas', 'calendar', 'folder', 'store', 'prefs', 'storage', 'state', 'e2ee', 'format', 'html', 'qr'];
  for (const [f, { now, later }] of graph) {
    for (const to of now.concat(later)) {
      const why = f + ' → ' + to;
      if (under(f, 'ui')) assert.ok(under(to, 'ui', 'glass', 'html', 'state'), '部品は、画面やデータのことを知らない：' + why);
      if (under(f, ...DATA)) assert.ok(under(to, ...DATA), 'データの側は、画面を触らない：' + why);
      if (under(f, 'views')) assert.ok(!under(to, 'app', 'main'), '画面は、つなぎ役を読まない（main.js が渡す）：' + why);
      if (under(f, 'app')) assert.ok(!under(to, 'main'), why);
    }
  }
});

test('分けたフォルダーの中へは、同じ名前の入り口からだけ入る（中の分け方を、あとで変えられるように）', () => {
  const doors = { 'js/views/detail/': 'js/views/detail.js', 'js/views/data/': 'js/views/data.js', 'js/views/list/': 'js/views/list.js',
    'js/views/passport/': 'js/views/passport.js', 'js/logo/': 'js/logo.js', 'js/sync/': 'js/sync/engine.js' };
  /* つき合わせの決まりは、保存（db.js）と同期の両方で使う */
  const shared = new Set(['js/sync/merge.js', 'js/sync/engine.js']);
  for (const [f, { now, later }] of graph) {
    for (const to of now.concat(later)) {
      const dir = Object.keys(doors).find((d) => to.startsWith(d));
      if (!dir || f.startsWith(dir) || f === doors[dir] || shared.has(to)) continue;
      assert.fail(f + ' は ' + to + ' を直接読まず、' + doors[dir] + ' から読む');
    }
  }
});

test('描く側（parts.js）は HTML を返すだけで、画面を触らない', () => {
  const parts = screen.filter((f) => /\/(parts|lanes)\.js$/.test(f));
  assert.ok(parts.length >= 5);
  for (const f of parts) assert.doesNotMatch(read(f), /\bdocument\.|\bsetHtml\(|\bappendHtml\(|addEventListener/, f);
});

test('保存領域（db.js）には処理を置かず、受付（backend.js・api.js）には SQL や保存を書かない', () => {
  assert.deepEqual(graph.get('js/local/db.js').now.sort(), ['js/storage.js', 'js/sync/merge.js']);
  assert.doesNotMatch(read('js/local/backend.js'), /db\.(put|remove)\(/);
  for (const f of server) if (!f.endsWith('/data.js')) assert.doesNotMatch(read(f), /\.prepare\(/, 'SQL は data.js に書く：' + f);
});

test('1つのファイルに役割を詰め込まない（長くなったら、役割ごとに分ける）', () => {
  for (const f of [...screen, ...server]) {
    const n = read(f).split('\n').length;
    assert.ok(n <= 750, f + ' が ' + n + ' 行ある');
  }
});

test('起動で一緒に読むファイルは、index.html の先読みと boot.js の両方に全部並んでいる（漏れると、1段ずつたどって起動が遅れる）', () => {
  const seen = new Set();
  const visit = (f) => { if (seen.has(f)) return; seen.add(f); importsOf(f).now.forEach(visit); };
  visit('js/boot.js');
  const listed = [...read('index.html').matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual([...listed].sort(), [...seen].sort(), 'index.html の先読み');
  const boot = [...read('js/boot.js').matchAll(/^import '\.\/([^']+)';$/gm)].map((m) => 'js/' + m[1]);
  assert.deepEqual(boot.sort(), [...seen].filter((f) => f !== 'js/boot.js' && f !== 'js/main.js').sort(), 'boot.js の一覧');
});

test('Windows 版に埋め込むファイルの一覧（win/src/js/bundle.rs）が、実際のファイルとそろっている', () => {
  /* ガラス・つまみ・押した光は Windows 版が自分で描き、起動の入り口も別にある */
  const own = /^js\/(boot\.js|fallback\.js|ui\/(glass|liquid|glow)\.js)$/;
  const list = read('../win/src/js/bundle.rs').match(/const FILES: &\[\(&str, &str\)\] = files!\(\n([\s\S]*?)\);/)[1];
  assert.deepEqual([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort(), screen.filter((f) => !own.test(f)).sort());
});

/* ---------- Windows 版（win/src の Rust） ---------- */
const WIN = '../win/src';
const rustFiles = (d = WIN) => fs.readdirSync(path.join(V2, d), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? rustFiles(d + '/' + e.name) : e.name.endsWith('.rs') ? [d + '/' + e.name] : []));
/* 係の名前（page.rs と page/ の中は、どちらも page） */
const partOf = (f) => f.slice(WIN.length + 1).split('/')[0].replace('.rs', '');
/* テストとコメントを除いた中身。試すときだけ使う相手は、つながりに数えない */
const bodyOf = (f) => read(f).split('#[cfg(test)]\nmod tests')[0].replace(/\/\/.*$/gm, '');
const rust = rustFiles();
const parts = new Set(rust.map(partOf));
const uses = new Map([...parts].map((p) => [p, new Set()]));
for (const f of rust) {
  for (const m of bodyOf(f).matchAll(/crate::(\{[^}]*\}|\w+)/g)) {
    for (const to of m[1].match(/\w+/g)) if (parts.has(to) && to !== partOf(f)) uses.get(partOf(f)).add(to);
  }
}

test('Windows 版：係どうしの使い合いが輪になっていない', () => {
  assert.ok(uses.get('page').has('layout') && uses.get('app').has('core'), 'つながりを読めている');
  const state = new Map();
  const visit = (p, trail) => {
    if (state.get(p) === 'done') return;
    assert.notEqual(state.get(p), 'open', '輪：' + trail.slice(trail.indexOf(p)).concat(p).join(' → '));
    state.set(p, 'open');
    uses.get(p).forEach((to) => visit(to, trail.concat(p)));
    state.set(p, 'done');
  };
  for (const p of parts) visit(p, []);
});

test('Windows 版：画面の側は、窓・保存・通信のことを知らない', () => {
  for (const p of ['tree', 'css', 'text', 'layout', 'glass', 'gfx', 'page', 'paint', 'field']) {
    for (const to of ['app', 'core', 'desk', 'net', 'store', 'files', 'bench', 'place']) assert.ok(!uses.get(p).has(to), p + ' → ' + to);
  }
});

test('Windows 版：フォルダーの中へは、入り口のファイルからだけ入る', () => {
  for (const f of rust) assert.doesNotMatch(bodyOf(f), /^\s*pub(\([^)]*\))? mod /m, f + '：外で使う物は、入り口で名前を挙げて出す（pub use）');
});

test('Windows 版：1つのファイルや関数に、役割を詰め込まない', () => {
  for (const f of rust) {
    const lines = read(f).split('\n');
    assert.ok(lines.length <= 400, f + ' が ' + lines.length + ' 行ある');
    lines.forEach((l, i) => {
      const m = l.match(/^( *)(?:pub(?:\([^)]*\))? )?(?:unsafe )?(?:extern "system" )?fn (\S+?)[(<]/);
      if (!m || /\}\s*$/.test(l)) return;
      const n = lines.slice(i).findIndex((x) => x.startsWith(m[1] + '}')) + 1;
      assert.ok(n <= 100, f + ' の ' + m[2] + ' が ' + n + ' 行ある');
    });
  }
});
