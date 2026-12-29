/*
 * push の直前の検査。だめなら 1 で終わり、git が push をやめる。
 *
 * push すると GitHub Pages にそのまま出て、秘密は消しても履歴に残る。なので、出る前に機械で止める。
 *   1. これから送る commit に、鍵や ID が混ざっていないか（途中の commit で入れて、あとで消した分も見る）
 *   2. テストが通るか（.md だけの変更なら回さない。win/ を変えたら Windows 版も）
 *   3. 画面のファイルを変えたら、iPhone の大きさの WebKit で開いて、崩れやエラーが無いか（scripts/webkit-check.mjs）
 *
 * 使えるようにするのは、v2/ で npm run hooks（git の設定はリポジトリに入らないので、置いた先ごとに1回）。
 * 公開してよいと確かめた値（公開されている試験の値など）は、同じ行に「秘密ではない」と書けば通る。
 * 見つけた値そのものは出さない。画面の記録に残ると、そこから漏れるため。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const NONE = /^0+$/;
const CODE = ['v2', 'worker', 'win'];
/* 変えると、画面の見え方や動きが変わりうるもの。確かめの台本を変えたときも、動くかを見る */
export const isScreen = (f) => /^v2\/(index\.html$|css\/|js\/|shared\/|scripts\/webkit-check\.mjs$)/.test(f);

const SHAPES = [
  ['GAS のデプロイ ID', /AKfycb[\w-]{20,}/],
  ['Google の API キー', /AIza[\w-]{30,}/],
  ['カレンダーの ID', /[0-9a-z]{20,}@group\.calendar\.google\.com/],
  ['Drive やシートの ID', /(?:drive|docs)\.google\.com\/[^\s"'`]*[\w-]{25,}/],
  ['秘密鍵', /-----BEGIN [A-Z ]*PRIVATE KEY/],
  ['アクセス用のトークン', /\b(?:gh[pousr]_\w{30,}|github_pat_\w{30,}|sk-ant-[\w-]{20,})/],
  ['メールアドレス', /[\w.+-]+@gmail\.com/]
];
/* 同期サーバーの user_id と同じ形（SHA-256）。lock ファイルには、部品の確かめの値として同じ形が並ぶので見ない */
const HASH = /\b[0-9a-f]{64}\b/;
const FORBIDDEN = /(^|\/)(legacy-logos\.json|\.dev\.vars|\.clasp[^/]*\.json|\.env)$|\.local\.js$|(^|\/)\.wrangler\//;

/* 足した行から、混ざっている物を探す。known は、この PC にだけある本物の値 */
export function findSecrets(added, known) {
  const out = [];
  for (const { file, line, text } of added) {
    const where = file + (line ? ':' + line : '');
    /* この PC の本物の値と同じなら、印があっても通さない */
    for (const [name, value] of known) if (text.includes(value)) out.push(where + ' … ' + name);
    if (text.includes('秘密ではない')) continue;
    for (const [name, re] of SHAPES) if (re.test(text)) out.push(where + ' … ' + name);
    if (!/\.lock$|package-lock\.json$/.test(file) && HASH.test(text)) out.push(where + ' … user_id と同じ形の値');
  }
  return [...new Set(out)];
}

export const forbiddenFiles = (files) => files.filter((f) => FORBIDDEN.test(f));

/* git log -p の出力から、足した行だけを取り出す。commit のメッセージも公開されるので一緒に見る */
export function addedLines(log) {
  const out = [];
  let file = '', line = 0, body = false;
  for (const s of log.split('\n')) {
    if (s.startsWith('\0')) { file = 'commit ' + s.slice(1) + ' のメッセージ'; line = 0; body = false; continue; }
    if (s.startsWith('diff --git ')) { body = false; file = ''; continue; }
    if (!body && s.startsWith('+++ ')) { file = s.slice(4).replace(/^"?b\//, '').replace(/"?\t?$/, ''); continue; }
    const at = /^@@ -\S+ \+(\d+)/.exec(s);
    if (at && file && !file.startsWith('commit ')) { line = Number(at[1]); body = true; continue; }
    if (body && s.startsWith('+')) { out.push({ file, line: line++, text: s.slice(1) }); continue; }
    if (file.startsWith('commit ')) out.push({ file, line: 0, text: s });
  }
  return out;
}

/* git に入れていない手元のファイルにある、本物の値 */
function knownValues(root) {
  const out = [];
  for (const f of ['.clasp.json', '.clasp.dev.json', '.clasp.prod.json']) {
    try { out.push(['GAS のスクリプト ID', JSON.parse(fs.readFileSync(path.join(root, 'v2', f), 'utf8')).scriptId]); } catch (e) { /* 無ければ見ない */ }
  }
  try {
    for (const l of fs.readFileSync(path.join(root, 'worker', '.dev.vars'), 'utf8').split(/\r?\n/)) {
      const m = /^(\w+)\s*=\s*["']?(.*?)["']?\s*$/.exec(l);
      if (m) out.push(['worker/.dev.vars の ' + m[1], m[2]]);
    }
  } catch (e) { /* 無ければ見ない */ }
  /* 短い値（1 や localhost）は、ふつうの行にも出てくる */
  return out.filter(([, v]) => typeof v === 'string' && v.length >= 16 && !/localhost/.test(v));
}

function main() {
  /* git がフックに渡す GIT_DIR などを引き継ぐと、テストの中の git がこのリポジトリを触ってしまう */
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', env, maxBuffer: 1 << 30 });
  const root = git('rev-parse', '--show-toplevel').trim();
  const stop = (why, list = []) => {
    console.error('\npush を止めました：' + why + list.map((x) => '\n  ' + x).join('') + '\n');
    process.exit(1);
  };
  const has = (sha) => spawnSync('git', ['cat-file', '-e', sha + '^{commit}'], { env }).status === 0;

  const refs = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')).filter((r) => !NONE.test(r[1]));
  if (!refs.length) return;
  const files = new Set();
  const found = [];
  for (const [, local, , remote] of refs) {
    /* 向こうに無い枝や、手元に無い版のときは、向こうのどの枝にも無い commit を全部見る */
    const range = !NONE.test(remote) && has(remote) ? [remote + '..' + local] : [local, '--not', '--remotes'];
    const log = ['-c', 'core.quotePath=false', 'log', '-m', '--no-renames'];
    git(...log, '--format=', '--name-only', ...range).split('\n').filter(Boolean).forEach((f) => files.add(f));
    found.push(...findSecrets(addedLines(git(...log, '-p', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--format=%x00%h%n%B', ...range)), knownValues(root)));
  }
  const names = forbiddenFiles([...files]);
  if (names.length) stop('公開リポジトリに置かないファイルが入っています。', names);
  if (found.length) stop('秘密かもしれない値が入っています（値は出しません）。直すときは、入れた commit から作り直します。', found);

  if ([...files].every((f) => f.endsWith('.md'))) return;
  /* テストは、いま手元にあるファイルで動く。送る中身と違うと、通っても確かめたことにならない */
  const head = git('rev-parse', 'HEAD').trim();
  if (refs.some((r) => git('rev-parse', r[1] + '^{commit}').trim() !== head)) stop('今開いている版と違う commit は、テストできません。その版を開いてから push します。');
  const dirty = git('-C', root, 'status', '--porcelain', '--', ...CODE).split('\n').filter(Boolean);
  if (dirty.length) stop('まだ commit していない変更があり、送る中身をテストできません。', dirty);

  const jobs = [['v2', 'npm test']];
  /* 早く終わるので先に回す */
  if ([...files].some(isScreen)) jobs.unshift(['v2', 'npm run webkit']);
  if ([...files].some((f) => f.startsWith('win/'))) jobs.push(['win', 'cargo test'], ['win', 'node --test test/notify.test.mjs']);
  for (const [dir, cmd] of jobs) {
    console.error('push の前に ' + dir + '/ で ' + cmd + ' を回しています。');
    const r = spawnSync(cmd, { cwd: path.join(root, dir), env, shell: true, encoding: 'utf8', maxBuffer: 1 << 30 });
    if (r.status === 0) continue;
    console.error((r.stdout + r.stderr).split('\n').slice(-80).join('\n'));
    stop(dir + '/ の ' + cmd + ' が通りません。');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
