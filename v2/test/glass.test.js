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
  const log = { layer: [], lens: [], sw: [], sets: [], measured: [], destroyed: 0, synced: 0 };
  const layer = {
    GLASS_CSS: '[data-glass-host]{}',
    glassLayer(host, props) {
      const canvas = document.createElement('canvas');
      host.insertBefore(canvas, host.firstChild);
      log.layer.push({ host, props });
      const onMeasure = () => log.measured.push(host);
      host.addEventListener('glass-measure', onMeasure);
      return { canvas, set(p) { log.sets.push({ host, p }); }, destroy() { host.removeEventListener('glass-measure', onMeasure); canvas.remove(); log.destroyed++; } };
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
  /* 一覧の上の区分・帯・次の締切・チップ・行、詳細のタブ・ボタン・スイッチを置く */
  document.getElementById('app').insertAdjacentHTML('beforeend',
    '<div class="seg" id="seg"><span class="pill"></span><button id="sg0" class="on">A</button><button id="sg1">B</button></div>' +
    '<div class="strip"><button class="stripitem" id="st1"></button></div><div class="hero" id="hero"></div>' +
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
  /* 一覧の行は平らな材質で、ガラスを付けない（60社分の絵を描かない） */
  assert.equal(log.layer.some((l) => l.host.classList && l.host.classList.contains('row')), false);
  assert.equal(document.querySelector('.row[data-glass-host]'), null);
  /* L3：次の締切・上の帯・記録のカード。縁と曲がりは L1 より控えめで、近くのガラスと溶け合わない */
  const card = (id) => log.layer.find((l) => l.host.id === id);
  for (const id of ['hero', 'st1', 'p1', 'p3']) {
    const o = card(id).props.optics;
    assert.ok(o.dark.borderAlpha <= 0.14, id);
    assert.ok(o.refraction < 1 && o.bendDepth < 0.7, id);
    assert.ok(document.getElementById(id).hasAttribute('data-glass-alone'), id);
  }
  /* 次の締切は押すとふくらむ。上の帯と記録のカードは Card と同じくふくらまない（帯は PC でマウスの下で引っかかって見えたため） */
  assert.notEqual(card('hero').props.swell, false);
  assert.equal(card('st1').props.swell, false);
  assert.equal(card('p1').props.swell, false);
  /* 記録のカードの色：JS では決めず、色付きは CSS の --glass-tint（--stat）から、ほかは灰色（CSS の --n-3 と同じ） */
  assert.equal(card('p1').props.optics.tintColor, undefined);
  assert.equal(card('p1').props.optics.dark.tintColor, '#262626');
  assert.equal(card('p3').props.optics.dark.tintColor, '#262626');
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  assert.match(css, /\.pcard\.po1:not\(\.flat\)\{--stat:#2A2C78/);
  assert.match(css, /\.pcard:is\(\.po1,\.po2,\.po4\):not\(\.flat\)\{--glass-tint:var\(--stat\)/);
  /* 区分の切り替えは下のタブバーと同じくガラス1枚の溝を持ち、黒い地でも上の辺が消えない細い線を持つ */
  const seg = log.layer.find((l) => l.host.id === 'seg');
  assert.ok(seg);
  assert.ok(seg.props.optics.borderAlpha > 0 && seg.props.optics.dark.borderAlpha > 0);
  /* 下のタブバーは下をくぐるカードと溶け合わない（溶けると、相手が空けた穴を写して黒い帯が出る） */
  assert.ok(document.getElementById('tabbar').hasAttribute('data-glass-alone'));
  assert.ok(log.layer.find((l) => l.host.id === 'tabbar').props.optics.borderAlpha > 0);
  /* タブバーはふだん薄く透けて、後ろが軽くにじむ（濃いと真ん中が黒い帯に見える） */
  const barProps = log.layer.find((l) => l.host.id === 'tabbar').props;
  assert.ok(barProps.tint >= 0.25 && barProps.tint <= 0.4 && barProps.blur >= 2 && barProps.blur <= 6);
  /* お知らせと札も alone */
  assert.ok(document.getElementById('toast').hasAttribute('data-glass-alone'));
  assert.ok(document.getElementById('stale').hasAttribute('data-glass-alone'));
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
    '<div class="sheet"><div class="card"><div class="tabs"><span class="tabseg"><button data-act="tab" data-v="info" class="on">概要</button><button data-act="tab" data-v="events">予定</button></span></div>' +
    '<div class="primary"><button class="big">完了</button></div><button class="big" id="mypage">マイページ</button><button class="gh">保存</button><button class="sideclose">×</button><input type="checkbox" class="sw"></div></div>');
  await tick();
  const sheet = document.querySelector('#sheet .card');
  assert.ok(G.glassCount() > n0);
  /* L2：シートの土台は色を足さず（saturation 1）、暗く曇らせる */
  const pane = log.layer.find((l) => l.host === sheet).props;
  assert.equal(pane.optics.saturation, 1);
  assert.ok(pane.optics.dark.tint >= 0.8 && pane.blur >= 16);
  /* 詳細のタブは、つまみ（lens）と、すりガラスの溝（layer）。溝の canvas は先頭 */
  const tabseg = sheet.querySelector('.tabseg');
  assert.ok(log.lens.includes(tabseg));
  const tsl = log.layer.find((l) => l.host === tabseg);
  assert.ok(tsl && tsl.props.blur > 0 && tabseg.hasAttribute('data-glass-alone'));
  assert.equal(tabseg.firstElementChild.tagName, 'CANVAS');
  /* ひとつで立つボタンは、近くのガラス（シートの後ろのタイルなど）と溶け合わせない。溶けると端が尖る */
  for (const sel of ['.primary .big', '#mypage', '.gh', '.sideclose']) assert.ok(sheet.querySelector(sel).hasAttribute('data-glass-alone'), sel);
  /* 塗りの無いボタンは文字を白にそろえる印。data-glass-tone はライブラリが書き換えるので使わない */
  assert.ok(sheet.querySelector('.gh').hasAttribute('data-glass-plain'));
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

test('タブバー：押して濃くしたあと、外で離しても・離した知らせが来なくても元の薄さに戻る', async (t) => {
  const w = page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /* 戻す動き（rAF）は1コマで終わらせる */
  global.requestAnimationFrame = (f) => setTimeout(() => f(performance.now() + 1e6), 0);
  global.cancelAnimationFrame = (id) => clearTimeout(id);
  const { log, mods } = fakes();
  G.startGlassWith(mods);
  const bar = document.getElementById('tabbar');
  const tints = () => log.sets.filter((s) => s.host === bar && 'tint' in s.p).map((s) => s.p.tint);
  const last = () => tints().slice(-1)[0];
  const rest = log.layer.find((l) => l.host === bar).props.tint;
  try {
    /* 押したタブバーの外（body）で離す */
    bar.dispatchEvent(new w.Event('pointerdown'));
    assert.ok(last() > 0.9);
    document.body.dispatchEvent(new w.Event('pointerup', { bubbles: true }));
    for (let i = 0; i < 20; i++) t.mock.timers.tick(100);
    assert.equal(last(), rest);
    /* 離した知らせがどこからも来ない */
    bar.dispatchEvent(new w.Event('pointerdown'));
    assert.ok(last() > 0.9);
    t.mock.timers.tick(2000);
    assert.ok(last() > 0.9);
    for (let i = 0; i < 30; i++) t.mock.timers.tick(100);
    assert.equal(last(), rest);
  } finally {
    G.stopGlass();
    t.mock.timers.reset();
  }
});

test('タブバー：一覧の中身が入れ替わって落ち着いたら、貼り付いたガラスに一度だけ撮り直しを頼む（秒読みでは頼まない）', async (t) => {
  page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  /* 撮り直しの頼みはページの Event で出す */
  const NodeEvent = global.Event;
  global.Event = window.Event;
  t.after(() => { global.Event = NodeEvent; });
  G.startGlassWith(mods);
  const bar = document.getElementById('tabbar');
  const app = document.getElementById('app');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    app.insertAdjacentHTML('beforeend', '<div class="row" data-id="a"></div><div class="cd" data-hero="1"><b>1</b></div>');
    app.querySelector('.row').classList.add('gone');
    await wait(250);
    const n = log.measured.filter((h) => h === bar).length;
    assert.equal(n, 1);
    /* 秒読みの数字が変わるだけなら頼まない */
    app.querySelector('.cd b').textContent = '2';
    app.querySelector('.cd').classList.add('tick');
    await wait(250);
    assert.equal(log.measured.filter((h) => h === bar).length, n);
  } finally {
    G.stopGlass();
  }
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

test('一覧の行：押した所から光る印を付け、続けて押すと別の印に替わり、終わると外れる', async () => {
  const w = page();
  const { attachPressGlow } = await mod('js/ui/glow.js');
  const app = document.getElementById('app');
  app.insertAdjacentHTML('beforeend', '<div class="row" data-id="r1"><span class="name">A</span></div>');
  const row = app.querySelector('.row');
  row.getBoundingClientRect = () => ({ left: 10, top: 100, width: 300, height: 80, right: 310, bottom: 180 });
  const off = attachPressGlow(app);
  const press = (type, x, y, pointerType = 'mouse') => {
    const ev = new w.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperty(ev, 'pointerType', { value: pointerType });
    row.querySelector('.name').dispatchEvent(ev);
  };
  /* マウスは押したその場で光る。座標は行の左上からの位置 */
  press('pointerdown', 40, 130);
  assert.equal(row.style.getPropertyValue('--gx'), '30px');
  assert.equal(row.style.getPropertyValue('--gy'), '30px');
  assert.ok(row.classList.contains('glow-a'));
  /* 続けて押すと、もう一方の印に替わる（動きが最初から流れる） */
  press('pointerdown', 50, 140);
  assert.ok(row.classList.contains('glow-b'));
  assert.equal(row.classList.contains('glow-a'), false);
  /* 光の動きが終わったら印を外す。ほかの動き（入ってくる動き）では外さない */
  const done = (name) => { const ev = new w.Event('animationend', { bubbles: true }); Object.defineProperty(ev, 'animationName', { value: name }); row.dispatchEvent(ev); };
  done('enterUp');
  assert.ok(row.classList.contains('glow-b'));
  done('pressGlowB');
  assert.equal(row.classList.contains('glow-b'), false);
  /* 指で触ってすぐスクロールに変わった（pointercancel）なら光らせない */
  press('pointerdown', 40, 130, 'touch');
  press('pointercancel', 40, 130, 'touch');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(row.classList.contains('glow-a') || row.classList.contains('glow-b'), false);
  /* すばやいタップは、待たずに離した所で光る */
  press('pointerdown', 40, 130, 'touch');
  press('pointerup', 40, 130, 'touch');
  assert.ok(row.classList.contains('glow-a') || row.classList.contains('glow-b'));
  off();
});

test('見た目の土台：面の色は無彩色の段、重なりは6段の変数、等幅の数字は変わる数字だけ', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  /* 青紺の材質を直書きしない（ガラスがあっても無くても同じ無彩色にする） */
  for (const navy of ['rgba(44,54,75', 'rgb(44,54,75)', '#2A2F3D', 'rgba(70,82,108', 'rgba(186,206,238', 'rgba(40,49,68', '#1C1C1E']) {
    assert.equal(css.includes(navy), false, '青紺や iOS の灰色が残っている: ' + navy);
  }
  /* z-index は段の変数か、部品の中の小さな数（-1〜5）だけ */
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const zs = [...code.matchAll(/z-index:\s*([^;}]+)/g)].map((m) => m[1].trim());
  for (const z of zs) assert.ok(/^var\(--z-[a-z]+\)$/.test(z) || /^-?[0-5]$/.test(z) || z === 'auto', 'z-index の直書き: ' + z);
  const order = ['list', 'sticky', 'bar', 'sheet', 'menu', 'dialog', 'notice', 'busy', 'splash']
    .map((k) => Number((new RegExp('--z-' + k + ':\\s*(-?\\d+)')).exec(css)[1]));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  /* 本文の数字は字ごとの幅。等幅は毎秒変わる数字などにだけ */
  assert.equal(/body\{[^}]*tabular-nums/.test(css), false);
  assert.match(css, /\.cd,[^{]*\{font-variant-numeric:tabular-nums\}/);
  /* キーボードで選んだ所の輪がある */
  assert.match(css, /:focus-visible\{\s*outline:2px solid var\(--focus-ring\)/);
});

test('アイコン：v2 だけの置き場（icons/）を指し、ファイルがそろっている', () => {
  const root = path.join(__dirname, '..');
  const htmlText = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const hrefs = [...htmlText.matchAll(/<link\s+rel="(?:apple-touch-icon|icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 3);
  for (const h of hrefs.concat(manifest.icons.map((i) => i.src))) {
    assert.ok(h.startsWith('icons/'), '一番上（旧版と共用）の画像を指している: ' + h);
    assert.ok(fs.existsSync(path.join(root, h)), '無いファイル: ' + h);
  }
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
});
