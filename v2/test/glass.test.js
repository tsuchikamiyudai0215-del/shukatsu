/*
 * ガラス（js/ui/glass.js・js/glass/）のテスト。
 * jsdom には WebGL2 が無いので、本物のエンジンは動かない。ここでは
 * ・描けない端末・設定では何も付けない（今の見た目のまま）こと
 * ・偽の部品を差し込んで、表（RULES）どおりに付き、部品が消えたら外れること
 * ・お知らせの文字を書き換えても、ガラスの canvas が消えないこと
 * を確かめる。見た目と動きは WebKit で確かめる（npm run webkit）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const PAGE = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const mod = (p) => import(pathToFileURL(path.join(__dirname, '..', p)).href);
const tick = () => new Promise((r) => setTimeout(r, 0));

function page(media = {}) {
  const dom = new JSDOM(PAGE, { url: 'https://example.github.io/shukatsu/v2/', pretendToBeVisual: true });
  const w = dom.window;
  w.matchMedia = (q) => ({ matches: !!media[q], addEventListener() {}, removeEventListener() {} });
  global.window = w;
  global.document = w.document;
  global.MutationObserver = w.MutationObserver;
  global.getComputedStyle = w.getComputedStyle.bind(w);
  global.Node = w.Node;
  return w;
}

/* 偽のガラス：付けた・外したを数えるだけ */
function fakes() {
  const log = { layer: [], lens: [], sw: [], destroyed: 0, synced: 0 };
  const layer = {
    GLASS_CSS: '[data-glass-host]{}',
    glassLayer(host, props) {
      const canvas = document.createElement('canvas');
      host.insertBefore(canvas, host.firstChild);
      log.layer.push({ host, props });
      return { canvas, set() {}, destroy() { canvas.remove(); log.destroyed++; } };
    }
  };
  const lens = { glassLens(root) { log.lens.push(root); return { sync() { log.synced++; }, destroy() { log.destroyed++; } }; } };
  const sw = { glassSwitch(input) { log.sw.push(input); return { destroy() { log.destroyed++; } }; } };
  return { log, mods: { engine: { getGlassEngine: () => ({}) }, layer, lens, sw } };
}

test('ガラス：WebGL2 が無い端末では付けない（今の見た目のまま）', async () => {
  page();
  delete global.WebGL2RenderingContext;
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  assert.equal(G.glassAllowed(), false);
  assert.equal(await G.startGlass(), false);
  assert.equal(document.documentElement.classList.contains('glass-on'), false);
  assert.equal(G.glassCount(), 0);
  G.stopGlass();
});

test('ガラス：視差効果を減らす・透明度を下げる設定では付けない', async () => {
  const G = await mod('js/ui/glass.js');
  global.WebGL2RenderingContext = function () {};
  try {
    page({ '(prefers-reduced-motion: reduce)': true });
    assert.equal(G.glassAllowed(), false);
    page({ '(prefers-reduced-transparency: reduce)': true });
    assert.equal(G.glassAllowed(), false);
    page();
    assert.equal(G.glassAllowed(), true);
  } finally {
    delete global.WebGL2RenderingContext;
  }
});

test('ガラス：表どおりに付き、部品が消えたら外れる', async () => {
  page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  /* 一覧の上の区分・チップ・タイル、詳細のタブ・ボタン・スイッチを置く */
  document.getElementById('app').insertAdjacentHTML('beforeend',
    '<div class="seg" id="seg"><span class="pill"></span><button id="sg0" class="on">A</button><button id="sg1">B</button></div>' +
    '<div class="chiprow"><div class="chiptrack"><button data-v="all" class="on">すべて</button><button data-v="todo">予定</button></div></div>' +
    '<div class="row is-offer" data-id="c1"></div><div class="row" data-id="c2"></div>' +
    '<div class="pcard po1" id="p1"></div><div class="pcard po3 flat" id="p3"></div>');
  G.startGlassWith(mods);
  assert.ok(document.documentElement.classList.contains('glass-on'));
  assert.ok(document.getElementById('glass-css'));
  /* 下のタブバーは、つまみ（lens）とガラス1枚（layer）。区分とチップはつまみ */
  const lensRoots = log.lens.map((r) => r.id || r.className);
  assert.ok(lensRoots.includes('tabbar'));
  assert.ok(lensRoots.includes('seg'));
  assert.ok(lensRoots.includes('chiptrack'));
  assert.ok(log.layer.some((l) => l.host.id === 'tabbar'));
  assert.ok(log.layer.some((l) => l.host.id === 'toast'));
  /* タイルは Card のガラス。参加決定は緑のガラス */
  const tile = (id) => log.layer.find((l) => l.host.dataset && l.host.dataset.id === id);
  assert.ok(tile('c1') && tile('c2'));
  assert.equal(tile('c1').props.optics.dark.tintColor, '#1E4A2E');
  assert.equal(tile('c2').props.optics.dark.tintColor, '#282828');
  /* 記録のカードもタイルと同じガラス。パスポートは青紫、ほかは灰色 */
  const card = (id) => log.layer.find((l) => l.host.id === id);
  assert.equal(card('p1').props.optics.dark.tintColor, '#2A2C78');
  assert.equal(card('p3').props.optics.dark.tintColor, '#282828');
  /* タイルの縁はうっすら。区分の切り替えは下のタブバーと同じくガラス1枚の溝を持つ */
  assert.ok(tile('c1').props.optics.dark.borderAlpha < 0.2);
  assert.ok(log.layer.some((l) => l.host.id === 'seg'));
  /* タブバーと下をくぐるタイルは溶け合う。タイルどうしは溶け合わない（同じ data-glass-apart） */
  assert.ok(!document.getElementById('tabbar').hasAttribute('data-glass-alone'));
  assert.equal(document.querySelector('.row[data-id="c1"]').dataset.glassApart, 'tile');
  assert.equal(document.querySelector('.row[data-id="c2"]').dataset.glassApart, 'tile');
  assert.equal(document.getElementById('seg').firstElementChild.tagName, 'CANVAS');
  /* GlassLayer の canvas は先頭の子：タブバーはつまみより後に付けて先頭に置く */
  assert.equal(document.getElementById('tabbar').firstElementChild.tagName, 'CANVAS');
  /* 選んでいるボタンにつまみの板が入り、役割（role）と選択の状態が付く */
  const chip = document.querySelector('.chiptrack');
  assert.equal(chip.dataset.glassTouch, 'pan-x');
  assert.ok(chip.querySelector('button.on > [data-glass-highlight]'));
  assert.equal(chip.querySelector('button.on').getAttribute('role'), 'radio');
  assert.equal(chip.querySelector('button.on').getAttribute('aria-checked'), 'true');
  assert.equal(document.getElementById('sg0').getAttribute('aria-selected'), 'true');

  /* 選ぶものが変わったら板が移り、つまみを滑らせる */
  const synced = log.synced;
  document.getElementById('sg0').classList.remove('on');
  document.getElementById('sg1').classList.add('on');
  await tick();
  assert.ok(document.querySelector('#sg1 > [data-glass-highlight]'));
  assert.equal(document.querySelector('#sg0 > [data-glass-highlight]'), null);
  assert.equal(document.getElementById('sg1').getAttribute('aria-selected'), 'true');
  assert.ok(log.synced > synced);

  /* あとから出た部品（詳細のシート）にも付く。.primary の中のボタンは溶け合わせない */
  const n0 = G.glassCount();
  document.getElementById('sheet').insertAdjacentHTML('beforeend',
    '<div class="card"><div class="tabs"><span class="tabseg"><button data-act="tab" data-v="info" class="on">概要</button><button data-act="tab" data-v="events">予定</button></span></div>' +
    '<div class="primary"><button class="big">完了</button></div><button class="gh">保存</button><input type="checkbox" class="sw"></div>');
  await tick();
  const sheet = document.querySelector('#sheet .card');
  assert.ok(G.glassCount() > n0);
  assert.ok(log.lens.includes(sheet.querySelector('.tabseg')));
  assert.ok(sheet.querySelector('.big').hasAttribute('data-glass-alone'));
  /* 塗りの無いボタンは文字を白にそろえる印。data-glass-tone はライブラリが書き換えるので使わない */
  assert.ok(sheet.querySelector('.gh').hasAttribute('data-glass-plain'));
  assert.equal(sheet.querySelector('.gh').hasAttribute('data-glass-alone'), false);
  assert.ok(log.sw.includes(sheet.querySelector('input.sw')));

  /* 消えたら外す（エンジンの見張り・canvas を残さない） */
  const d0 = log.destroyed;
  sheet.remove();
  await tick();
  assert.ok(log.destroyed - d0 >= 4);
  assert.equal(G.glassCount(), n0);

  /* 止めたら全部元に戻る */
  G.stopGlass();
  assert.equal(G.glassCount(), 0);
  assert.equal(document.documentElement.classList.contains('glass-on'), false);
  assert.equal(chip.querySelector('[data-glass-highlight]'), null);
  assert.equal(chip.querySelector('button').hasAttribute('role'), false);
  assert.equal(chip.hasAttribute('data-glass-lens'), false);
});

test('お知らせ：文字を書き換えても、先頭に置いたガラスの canvas は残る', async () => {
  page();
  const N = await mod('js/ui/notice.js');
  const t = document.getElementById('toast');
  const canvas = document.createElement('canvas');
  t.insertBefore(canvas, t.firstChild);
  N.toast('保存しました。', true);
  assert.equal(t.firstElementChild, canvas);
  assert.match(t.textContent, /保存しました/);
  assert.equal(t.dataset.tone, 'ok');
  N.toastUndo('削除しました。', () => {}, 50);
  assert.equal(t.firstElementChild, canvas);
  assert.ok(t.querySelector('.nbody button'));
  assert.equal(t.dataset.tone, undefined);
  N.toast('保存できませんでした。', false);
  assert.equal(t.dataset.tone, 'ng');
  assert.equal(t.querySelector('button'), null);

  const s = document.getElementById('stale');
  const sc = document.createElement('canvas');
  s.insertBefore(sc, s.firstChild);
  N.staleShow('つながりません。');
  assert.equal(s.firstElementChild, sc);
  assert.match(s.textContent, /つながりません/);
});

test('つまみ：ガラスのつまみが付いているときは、元の持ち上げる動きをしない', async () => {
  const w = page();
  global.requestAnimationFrame = (f) => setTimeout(f, 0);
  global.cancelAnimationFrame = (t) => clearTimeout(t);
  const { attachLiquid } = await mod('js/ui/liquid.js');
  const host = document.getElementById('tabbar');
  const off = attachLiquid(host, ['tb-list', 'tb-pass'], () => {}, (i) => i === 0);
  host.setAttribute('data-glass-lens', '');
  const ev = new w.Event('pointerdown');
  Object.assign(ev, { pointerType: 'touch', button: 0, clientX: 10 });
  host.dispatchEvent(ev);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(host.classList.contains('lifted'), false);
  host.removeAttribute('data-glass-lens');
  host.dispatchEvent(ev);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(host.classList.contains('lifted'));
  off();
});

test('ライブラリを使ったファイルには、MIT の著作権表示がある', () => {
  const dir = path.join(__dirname, '../js/glass');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(dir).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 10);
  for (const f of files) assert.match(fs.readFileSync(f, 'utf8').slice(0, 800), /MIT License — Copyright \(c\) 2026 Bilal Abdullah Gürşen/, f);
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /MIT License/);
});

test('ボタン：色付き（青など）だけ tinted、白や灰色の塗りは clear にそろえる', async () => {
  page();
  const G = await mod('js/ui/glass.js');
  const b = (bg) => { const e = document.createElement('button'); e.style.background = bg; document.body.appendChild(e); return e; };
  assert.equal(G.isAccent(b('rgb(10, 132, 255)')), true);
  assert.equal(G.isAccent(b('#fff')), false);
  assert.equal(G.isAccent(b('rgb(58, 58, 60)')), false);
  assert.equal(G.isAccent(b('rgba(10, 132, 255, 0.2)')), false);
});
