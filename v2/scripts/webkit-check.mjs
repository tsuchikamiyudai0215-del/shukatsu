/*
 * WebKit（Safari の仲間）で、手元のサーバーの画面をひととおり触って確かめる。
 * Windows の WebKit は iPhone の Safari と描き方や速さが違うので、見るのは「崩れないか・エラーが出ないか・CSS が効くか」だけ。
 *
 * 使い方：npm run webkit
 *   node scripts/webkit-check.mjs [画像を置くフォルダ]
 * 画面のファイルを変えた push の前にも、自動で回る（scripts/pre-push.mjs）。
 * 手元のサーバーは自分で立てて、終わったら止める。BASE=http://localhost:8788/v2/ のように書けば、立ててあるものを使う
 */
import { webkit, devices } from 'playwright';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(os.tmpdir(), 'shukatsu-webkit');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => results.push({ name, ok: !!ok, note });
function finish() {
  for (const r of results) console.log((r.ok ? '○ ' : '× ') + r.name + (r.note ? '（' + r.note + '）' : ''));
  console.log('画像: ' + OUT);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
/* 押す物が無いなどで途中で止まっても、そこまでの結果を出す。どこで崩れたかの手がかりになる */
process.on('uncaughtException', (e) => {
  const none = /Executable doesn't exist/.test(e.message);
  check('最後まで動く', false, none ? 'WebKit が入っていない。v2/ で npx playwright install webkit' : errors.concat(e.message.replace(/\x1b\[\d+m/g, '').split('\n').slice(0, 3)).join(' / '));
  finish();
});
const errors = [];

/* 空いている番号で立てる。決まった番号だと、画面を手元で開いている間に動かせない */
async function serve() {
  const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const p = spawn(process.execPath, [fileURLToPath(new URL('dev-server.js', import.meta.url))], { env: { ...process.env, PORT: port }, stdio: ['ignore', 'pipe', 'inherit'] });
  process.on('exit', () => p.kill());
  await new Promise((r, no) => { p.stdout.once('data', r); p.once('exit', () => no(new Error('手元のサーバーが立たない'))); });
  return 'http://localhost:' + port + '/v2/';
}
const BASE = process.env.BASE || await serve();
const HOME = new URL(BASE).origin;

const browser = await webkit.launch();
/* 外のロゴなどは取りに行かない。相手の不調や圏外で、画面は正しいのに落ちてしまうため。
   Service Worker が間に入ると止められないので、それも使わない */
const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block' });
const mine = (url) => !/^https?:/.test(url) || url.startsWith(HOME + '/');
await ctx.route((url) => !mine(url.href), (r) => r.abort());
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
/* ガラス（js/glass/engine.js）は、ほかの所のロゴが絵に使えるかを getImageData で試して、だめなら外す。
   WebKit はその試しをエラーとして出すが、例外は受け止めていて害は無いので数えない */
const PROBE = /canvas has been tainted by cross-origin data/;
page.on('console', (m) => { if (m.type() === 'error' && !PROBE.test(m.text()) && mine(m.location().url || '')) errors.push('console: ' + m.text()); });
/* どのファイルで失敗したかが分からないと直せないので、URL も残す */
page.on('response', (r) => { if (r.status() >= 400) errors.push(r.status() + ': ' + r.url()); });
page.on('requestfailed', (r) => mine(r.url()) && errors.push('failed: ' + r.url() + ' ' + (r.failure() || {}).errorText));

/* 画像を撮る所で、主な部品が横にはみ出していないかも一緒に見る。
   はみ出した分は隠れる作りなので、ページの幅を測っても分からない。部品の位置を1つずつ見る */
const PARTS = '#seg, #tabbar, #view .row, #view .pcard, #sheet .card, #addCard, .spotbox, .reelmenu, .selmenu, .dlg';
const shot = async (name) => {
  const over = await page.evaluate((parts) => [...document.querySelectorAll(parts)].filter((e) => {
    const b = e.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && (b.left < -1 || b.right > innerWidth + 1);
  }).map((e) => (e.id ? '#' + e.id : '.' + e.classList[0])), PARTS);
  check('横にはみ出さない（' + name + '）', !over.length, [...new Set(over)].join('、'));
  await page.screenshot({ path: path.join(OUT, name + '.png') });
};
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(BASE);
/* 最初の画面は「登録せずに使う」で抜け、作り物の会社（Windows 版の試しと同じ物）をこのブラウザの中にだけ入れる。同期先にはつながない */
await page.click('[data-act="w-skip"]', { timeout: 20000 });
const demo = fs.readFileSync(fileURLToPath(new URL('../../win/js/demo.js', import.meta.url)), 'utf8').replace('export function', 'function');
await page.evaluate(`(async () => { ${demo}; const B = await import('./js/local/backend.js'); fill(B.route); })()`);
await page.reload();
await page.waitForSelector('#view .row', { timeout: 20000 });
await wait(800);

const env = await page.evaluate(() => ({
  ios: document.documentElement.classList.contains('ios') || document.body.classList.contains('ios'),
  cvHidden: CSS.supports('content-visibility', 'hidden'),
  clip: CSS.supports('overflow', 'clip'),
  mask: CSS.supports('mask-image', 'linear-gradient(#000,transparent)') || CSS.supports('-webkit-mask-image', 'linear-gradient(#000,transparent)'),
  ua: navigator.userAgent
}));
check('iPhone 用の見た目（.ios）が効いている', env.ios);
check('content-visibility:hidden が使える', true, env.cvHidden ? '使える' : '使えない（display:none に落ちる）');
check('overflow:clip が使える', true, env.clip ? '使える' : '使えない（hidden に落ちる）');
check('チップの右端を薄くする mask が使える', env.mask);
await shot('01-list');

/* 行の見た目：横並びで、高さがつぶれていない */
const row = await page.evaluate(() => {
  const r = document.querySelector('#view .row').getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
});
check('一覧の行が正しい大きさ', row.w > 300 && row.h > 60, row.w + '×' + row.h);

/* ガラス：最初の表示のあとに読むので、描けるまで少し待つ */
await page.waitForFunction(() => document.documentElement.classList.contains('glass-on') && document.querySelector('#tabbar[data-glass-ready]'), null, { timeout: 8000 }).catch(() => {});
const glass = await page.evaluate(() => ({
  on: document.documentElement.classList.contains('glass-on'),
  bar: !!document.querySelector('#tabbar[data-glass-ready]'),
  lens: document.querySelectorAll('[data-glass-lens]').length,
  pill: getComputedStyle(document.querySelector('#seg .pill')).display
}));
check('ガラスが付く（WebGL2）', glass.on, glass.on ? '' : '付いていない（WebGL2 が無い・視差効果を減らす設定なら正しい）');
if (glass.on) {
  check('下のタブバーがガラスで描ける', glass.bar);
  check('つまみ（区分・タブバー・チップ）がガラス', glass.lens >= 3, glass.lens + '個');
  check('元のつまみ（.pill）は隠れる', glass.pill === 'none', glass.pill);
}
await shot('01-glass');

/* 絞り込み：選んだチップの数字が黒、ほかのレーンが隠れる */
await page.click('.chiprow [data-v="todo"]');
await wait(500);
const filt = await page.evaluate(() => ({
  color: getComputedStyle(document.querySelector('.chiprow [data-v="todo"] b')).color,
  lanes: [...document.querySelectorAll('#view .lane')].filter((l) => l.getBoundingClientRect().height > 0).length
}));
/* ガラスのときは選んだチップの板が暗いので、数字は種類の色（予定は青）にしている */
if (glass.on) check('選んだチップの数字が種類の色', filt.color === 'rgb(10, 132, 255)', filt.color);
else check('選んだチップの数字が黒', filt.color === 'rgb(0, 0, 0)', filt.color);
check('絞り込むと1つのレーンだけ見える', filt.lanes === 1, filt.lanes + 'レーン');
await page.click('.chiprow [data-v="wait"]');
await wait(900);
const chip = await page.evaluate(() => {
  const row = document.querySelector('.chiprow'), b = row.querySelector('[data-v="wait"]').getBoundingClientRect(), r = row.getBoundingClientRect();
  return { left: Math.round(b.left - r.left), right: Math.round(r.right - b.right) };
});
check('端のチップを押すと見える所へ寄る', chip.left >= 0 && chip.right >= 28, '左 ' + chip.left + 'px・右 ' + chip.right + 'px');
await shot('02-filter-wait');
await page.click('.chiprow [data-v="all"]');
await wait(600);
const all = await page.evaluate(() => [...document.querySelectorAll('#view .lane')].filter((l) => l.getBoundingClientRect().height > 0).length);
check('「すべて」で全部のレーンが戻る', all > 1, all + 'レーン');

/* 区分の切り替えと記録タブ。#view が1つだけで、裏の枠が見えていない */
const rows0 = await page.locator('#view .row').count();
await page.click('#sg1');
await wait(600);
await page.click('#sg0');
await wait(600);
const rows1 = await page.locator('#view .row').count();
check('区分を行き来しても一覧が同じ', rows0 === rows1, rows0 + '→' + rows1 + '行');
await page.click('[data-act="page"][data-v="pass"]');
await wait(800);
const pass = await page.evaluate(() => ({
  cards: document.querySelectorAll('#view .pcard').length,
  ids: document.querySelectorAll('#view').length,
  stash: [...document.querySelectorAll('.view-stash')].map((e) => Math.round(e.getBoundingClientRect().height))
}));
check('記録タブが出る', pass.cards > 0, pass.cards + '枚');
check('裏の枠が見えていない', pass.ids === 1 && pass.stash.every((h) => h === 0), '高さ ' + pass.stash.join(','));
await shot('03-pass');
await page.click('[data-act="page"][data-v="list"]');
await wait(800);
check('一覧へ戻れる', (await page.locator('#view .row').count()) === rows0);

/* 詳細：開く・タブ・締切を保存・閉じる */
await page.click('#view .lane .row[data-act="open"]');
await page.waitForSelector('#sheet .card.detail', { timeout: 5000 });
await wait(700);
check('詳細が開く', true);
check('詳細を開くと下のタブバーが隠れる', await page.evaluate(() => document.getElementById('tabbar').classList.contains('sheet-hidden')));
if (glass.on) {
  await page.waitForSelector('#sheet .card.detail[data-glass-ready]', { timeout: 5000 }).catch(() => {});
  check('詳細のシートがガラスで描ける', await page.locator('#sheet .card.detail[data-glass-ready]').count() === 1);
  check('詳細のタブがガラスのつまみ', await page.locator('#sheet .tabseg[data-glass-lens]').count() === 1);
}
await shot('04-detail');
for (const t of ['events', 'route', 'info']) {
  await page.click(`.tabs [data-act="tab"][data-v="${t}"]`);
  await wait(400);
}
check('詳細のタブを切り替えられる', await page.locator('#sheet .tab-pane').count() === 1);
/* 層の高さ：開いた一覧・リール（4段目）＜確認（5段目）＜お知らせ（6段目）。シート（3段目）より上 */
const zOf = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? +getComputedStyle(e).zIndex || 0 : null; }, sel);
/* 締切：日付のボタンからリールを開き、すぐ選べるボタンで入れて保存する。iPhone では押す動きを click で送る */
const dueBtn = page.locator('#coDueWrap .dtf-btn');
if (await dueBtn.count()) {
  await dueBtn.dispatchEvent('click');
  await page.waitForSelector('.reelmenu', { timeout: 3000 }).catch(() => {});
  await wait(500);
  const reel = await page.evaluate(() => {
    const m = document.querySelector('.reelmenu');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return { wheels: m.querySelectorAll('.wheel').length, quick: [...m.querySelectorAll('.rq')].map((b) => b.textContent), inView: r.top >= 0 && r.bottom <= innerHeight + 1 && r.height > 120 };
  });
  check('締切のリールが開く', reel && reel.wheels === 3, reel ? reel.wheels + '本の輪' : '開かない');
  check('リールが画面の中に収まる', reel && reel.inView);
  await shot('04b-reel');
  const zSheet = await zOf('#sheet'), zMenu = await zOf('.reelmenu');
  check('リールはシートより上（4段目）', zMenu > zSheet, zSheet + '＜' + zMenu);
  await page.locator('.reelmenu .rq', { hasText: '明日 23:59' }).dispatchEvent('click');
  await wait(400);
  await page.locator('.reelmenu .rdone').dispatchEvent('click');
  await wait(400);
  const due = (await page.textContent('#coDueWrap .dtf-btn')) || '';
  check('リールを閉じると欄に日時が出る', /23:59/.test(due), due.trim());
  await page.locator('#sheet [data-act="set-due"]').dispatchEvent('click');
  await wait(1500);
  const toast = await page.textContent('#toast');
  check('締切を保存できる', /保存しました/.test(toast || ''), toast);
  check('保存のあとも設定の欄が残る', await page.locator('#setwrap #coPw').count() === 1);
  /* 会社の削除はつまみを引く確認。確認はリールより上（5段目）、お知らせはさらに上（6段目） */
  const del = page.locator('#sheet [data-act="delete-company"]');
  if (await del.count()) {
    await del.dispatchEvent('click');
    await page.waitForSelector('.dlgwrap .dlg', { timeout: 3000 }).catch(() => {});
    await wait(500);
    const zDlg = await zOf('.dlgwrap'), zToast = await zOf('#toast');
    check('確認の板が出る（5段目）', zDlg > zMenu && zToast > zDlg, zMenu + '＜' + zDlg + '＜' + zToast);
    check('消す確認はつまみを引く形', (await page.locator('.dlgwrap .slide-knob').count()) === 1 && (await page.locator('.dlgwrap .dlg-ok').count()) === 0);
    check('確認の間は後ろのシートを押せない', await page.evaluate(() => document.getElementById('sheet').hasAttribute('inert')));
    await shot('04c-dialog');
    await page.locator('.dlgwrap .dlg-no').dispatchEvent('click');
    await wait(500);
    check('「キャンセル」で確認が閉じ、詳細は残る', (await page.locator('.dlgwrap').count()) === 0 && (await page.locator('#sheet .card.detail').count()) === 1);
  }
  /* 業種の選ぶ欄：ボタンから一覧が開く */
  await page.evaluate(() => { const d = document.getElementById('setwrap'); if (d && !d.open) d.open = true; });
  await wait(300);
  const ind = page.locator('#setwrap .gsel-btn').first();
  if (await ind.count()) {
    await ind.scrollIntoViewIfNeeded();
    await wait(400);
    await ind.dispatchEvent('click');
    await page.waitForSelector('.selmenu .gopt', { timeout: 3000 }).catch(() => {});
    await wait(400);
    check('選ぶ欄の一覧が開く', await page.locator('.selmenu .gopt').count() > 1);
    await shot('04d-select');
    await page.keyboard.press('Escape');
    await wait(400);
    check('Esc で一覧だけ閉じる', (await page.locator('.selmenu').count()) === 0 && (await page.locator('#sheet .card.detail').count()) === 1);
  }
}
await page.click('#sheet [data-act="close-detail"]');
await wait(900);
check('閉じると下のタブバーが戻る', await page.evaluate(() => !document.getElementById('tabbar').classList.contains('sheet-hidden')));

/* 検索と追加（あとから読む部品） */
await page.click('[data-act="search"]');
await wait(800);
check('検索が開く', await page.locator('#qres, .spotbox').count() > 0);
await shot('05-search');
await page.keyboard.press('Escape');
await wait(600);
await page.click('[data-act="add"]');
await wait(800);
check('追加が開く', await page.locator('#addCard').count() > 0);
await shot('06-add');

check('エラーが出ていない', errors.length === 0, errors.slice(0, 5).join(' / '));
await browser.close();

console.log('WebKit: ' + env.ua);
finish();
