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
  /* お知らせも、ボタンと同じくぼかさない */
  assert.ok(!log.layer.find((l) => l.host.id === 'toast').props.blur);
  /* 一覧の行は平らな材質で、ガラスを付けない（60社分の絵を描かない） */
  assert.equal(log.layer.some((l) => l.host.classList && l.host.classList.contains('row')), false);
  assert.equal(document.querySelector('.row[data-glass-host]'), null);
  /* L3：次の締切・上の帯・記録のカード。曲がりは L1 より控えめ */
  const card = (id) => log.layer.find((l) => l.host.id === id);
  for (const id of ['hero', 'st1', 'p1', 'p3']) {
    const o = card(id).props.optics;
    assert.ok(o.hairline && o.mirror === 0 && o.rim === 0 && o.dark.borderAlpha > 0 && o.dark.borderWidth <= 0.3, id);
    assert.ok(o.refraction < 1 && o.bendDepth < 0.7, id);
  }
  /* 上の帯と記録のカードは Card と同じくふくらまない（帯は PC でマウスの下で引っかかって見えたため） */
  /* 上のタイルだけふくらむと、並んでいる行や帯と動きがそろわない */
  assert.equal(card('hero').props.swell, false);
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
  assert.ok(log.layer.find((l) => l.host.id === 'tabbar').props.optics.borderAlpha > 0);
  /* タブバーはぼかさず、灰色を一律に重ねて後ろを暗くする */
  const barProps = log.layer.find((l) => l.host.id === 'tabbar').props;
  assert.ok(!barProps.blur && barProps.tint >= 0.6 && barProps.tint <= 0.8);
  /* 縁はほぼ見えない：上下の辺の細い光にして、まわりを映す帯と縁の光は使わない */
  for (const o of [barProps.optics, seg.props.optics]) assert.ok(o.hairline && o.mirror === 0 && o.rim === 0 && o.borderWidth <= 0.3);
  /* 押すと紺へ移って青紫に光る。移り終わりは押した濃さと同じ */
  assert.equal(barProps.optics.rest.tint, barProps.tint);
  assert.ok(barProps.optics.rest.deep > 0.9);
  /* 縁の線がほぼ無いので、区分の溝も下のタブバーと同じ灰色にして、黒い地の上でも形を見せる */
  assert.equal(seg.props.tint, barProps.tint);
  assert.deepEqual(seg.props.optics.rest, barProps.optics.rest);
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

  /* あとから出た部品（詳細のシート）にも付く */
  const n0 = G.glassCount();
  document.getElementById('sheet').insertAdjacentHTML('beforeend',
    '<div class="sheet"><div class="card"><div class="tabs"><span class="tabseg"><button data-act="tab" data-v="info" class="on">概要</button><button data-act="tab" data-v="events">予定</button></span></div>' +
    '<div class="primary"><button class="big">完了</button></div><button class="big" id="mypage">マイページ</button><button class="gh">保存</button><button class="sideclose">×</button><button class="acct">人</button><input type="checkbox" class="sw"></div></div>');
  await tick();
  const sheet = document.querySelector('#sheet .card');
  assert.ok(G.glassCount() > n0);
  /* L2：シートの土台は色を足さず（saturation 1）、縁までよくぼかす。濃さは Windows 版と比べるテストで見る */
  const pane = log.layer.find((l) => l.host === sheet).props;
  assert.equal(pane.optics.saturation, 1);
  assert.ok(pane.optics.frostMix === 1 && pane.blur >= 10);
  /* 詳細のタブは、つまみ（lens）と溝（layer）。溝は下のタブバーと同じ色と濃さで、ぼかさずに透かす。溝の canvas は先頭 */
  const tabseg = sheet.querySelector('.tabseg');
  assert.ok(log.lens.includes(tabseg));
  const tsl = log.layer.find((l) => l.host === tabseg);
  assert.ok(tsl && !tsl.props.blur && tsl.props.tint === seg.props.tint);
  assert.ok(tsl.props.optics.hairline && tsl.props.optics.rest.tint === tsl.props.tint);
  assert.equal(tabseg.firstElementChild.tagName, 'CANVAS');
  /* ひとつで立つボタンにも、それぞれガラスが付く */
  for (const sel of ['.primary .big', '#mypage', '.gh', '.sideclose', '.acct']) assert.ok(log.layer.some((l) => l.host === sheet.querySelector(sel)), sel);
  /* 板はぼかし、その上のボタンはぼかさずに薄い灰色で透かす */
  for (const sel of ['#mypage', '.gh', '.sideclose']) { const b = log.layer.find((l) => l.host === sheet.querySelector(sel)).props; assert.ok(!b.blur && b.tint < 0.5, sel); }
  /* アカウントのボタンは、隣の区分の溝と同じ濃さで透かす。灰色が濃いと、ここだけ板に見える */
  const ac = log.layer.find((l) => l.host === sheet.querySelector('.acct')).props;
  assert.ok(ac.tint === seg.props.tint && !ac.blur);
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

test('タブバーと区分の切り替え：押すと同じ濃さにして、外で離しても・離した知らせが来なくても元の薄さに戻る', async (t) => {
  const w = page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /* 戻す動き（rAF）は1コマで終わらせる */
  global.requestAnimationFrame = (f) => setTimeout(() => f(performance.now() + 1e6), 0);
  global.cancelAnimationFrame = (id) => clearTimeout(id);
  const { log, mods } = fakes();
  document.getElementById('app').insertAdjacentHTML('beforeend', '<div class="seg" id="seg"><span class="pill"></span><button class="on">A</button><button>B</button></div>');
  G.startGlassWith(mods);
  try {
    /* 上と下で押した光の鮮やかさをそろえるため、押している間の濃さは同じ */
    for (const id of ['tabbar', 'seg']) {
      const bar = document.getElementById(id);
      const tints = () => log.sets.filter((s) => s.host === bar && 'tint' in s.p).map((s) => s.p.tint);
      const last = () => tints().slice(-1)[0];
      const rest = log.layer.find((l) => l.host === bar).props.tint;
      /* 押した部品の外（body）で離す */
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
      assert.equal(last(), rest, id);
    }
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

/* Windows 版は、重ねた塗りを1色にならして描く（win/src/paint/color.rs の flat）。画面側だけに濃淡を付けると、2つのアプリで見え方がずれる */
test('平らな部品：一覧の行と、同じ材質の部品は、面の中に濃淡を付けない', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const name of ['--surface', '--surface-hi']) assert.match(new RegExp(name + ':([^;]+);').exec(css)[1], /^rgba\([\d.,]+\)$/, name);
  const rows = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, sel]) => sel.split(',').some((s) => /(^|\s)\.row(\.[\w-]+|:active|:hover)*$/.test(s.trim())));
  const fills = rows.flatMap(([, sel, body]) => [...body.matchAll(/(?:^|;)\s*background(?:-image)?:([^;]+)/g)].map((m) => [sel.trim(), m[1].trim()]));
  assert.ok(fills.length >= 6, String(fills.length));
  for (const [sel, fill] of fills) assert.match(fill, /^(var\(--surface(-hi)?\)|rgba\([\d.,]+\))$/, sel);
});

/* 板の中の欄には白い線を付ける規則があるので、青い縁の規則がそれに負けると、青のすぐ内側に白い線が残る（Windows 版は win/src/page.rs のテスト） */
test('縁の細い線：入力中の欄と開いている欄は、青い縁だけにして白い線を残さない', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const body = (sel) => [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((m) => m[1].split(/,(?![^(]*\))/).some((s) => s.trim() === sel)).map((m) => m[2]).join(';');
  for (const host of ['.card', '#side']) {
    assert.match(body(host + ' .f'), /box-shadow:var\(--hair\)/);
    const on = body(host + ' .f:is(:focus,.menu-open)');
    assert.match(on, /border-color:var\(--blue\)/, host);
    assert.match(on, /box-shadow:inset 0 \.6px 0 -\.25px transparent,inset 0 -\.6px 0 -\.25px transparent/, host);
  }
});

/* 点の真ん中の位置だけで明るさを決めると、角を回るところで光ったり消えたりしてギザギザに見える */
test('縁の細い線：縁が画面の点のどこを通っても、足した明るさは同じ', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/glass/engine.js'), 'utf8');
  const body = /float hair\(float d, float w\) \{ return (.+?); \}/.exec(src)[1];
  const hair = new Function('d', 'w', 'const { exp, min } = Math; return ' + body);
  for (const w of [0.3, 0.45, 0.9]) {
    for (let at = 0; at < 1; at += 0.1) {
      let sum = 0;
      for (let i = -30; i <= 2; i++) sum += hair(i + at, w);
      assert.ok(Math.abs(sum - w) < 1e-6, w + ' ' + at);
      assert.equal(hair(0.5 + at, w), 0);
    }
  }
  assert.match(src, /hair\(dist \/ aa/);
  /* Windows 版の板と、止まったカードも同じ式 */
  for (const p of ['glass/glass.wgsl', 'shape.wgsl']) assert.ok(fs.readFileSync(path.join(__dirname, '../../win/src', p), 'utf8').includes('fn hair(d: f32, w: f32) -> f32 { return ' + body + '; }'), p);
});

test('縁の細い線：Windows 版の線の光の量は、app.css の --hair と同じ', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  const [, down, thin, white] = /--hair:inset 0 ([\d.]+)px 0 -([\d.]+)px rgba\(255,255,255,([\d.]+)\)/.exec(src('v2/css/app.css')).map(Number.parseFloat);
  const rs = src('win/src/glass/mod.rs'), num = (text, name) => Number(new RegExp('const ' + name + ': f32 = ([\\d.]+);').exec(text)[1]);
  assert.ok(Math.abs(num(rs, 'HAIR') * num(rs, 'HAIR_DEPTH') - (down - thin) * white) < 0.005);
  /* 止まったカードや行（shape.wgsl）と、ガラスの板（glass/）で、薄れる深さを変えない。変えると、動き始めた瞬間に線の太さが変わる */
  assert.equal(num(src('win/src/shape.wgsl'), 'HAIR_DEPTH'), num(rs, 'HAIR_DEPTH'));
  /* 一番濃い所は、画面側のガラスと同じ */
  assert.equal(num(rs, 'HAIR'), Number(/const HAIR = \{[^}]*borderAlpha: ([\d.]+)/.exec(src('v2/js/ui/glass.js'))[1]));
});

test('透かす部品（溝・灰色のボタン）の濃さは、Windows 版と同じ', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  const v2 = src('v2/js/ui/glass.js'), win = (f) => src('win/src/glass/' + f);
  const mine = (name) => Number(new RegExp('const ' + name + ' = ([\\d.]+);').exec(v2)[1]);
  /* 濃さと、ぼかし（どれも 0） */
  const theirs = (text, head) => { const m = new RegExp(head + '[^}]*?tint: ([\\d.]+), blur: ([\\d.]+)').exec(text); return [Number(m[1]), Number(m[2])]; };
  assert.deepEqual(theirs(win('plate.rs'), 'const TRACK: Look = '), [mine('REST_TINT'), 0]);
  assert.deepEqual(theirs(win('plate.rs'), '_ => Plate::new\\(Look \\{'), [mine('BUTTON_TINT'), 0]);
});

test('溝を押したときの色・濃さと、灰色に戻すまでの時間は、Windows 版と同じ', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  const v2 = src('v2/js/ui/glass.js'), rs = src('win/src/glass/plate.rs');
  const mine = (name) => Number(new RegExp('const ' + name + ' = ([\\d.]+);').exec(v2)[1]);
  const theirs = (name) => Number(new RegExp('const ' + name + ': f32 = ([\\d.]+);').exec(rs)[1]);
  const [, r, g, b, deep] = /const PRESSED: [^=]*= \(\[([\d.]+) \/ 255\.0, ([\d.]+) \/ 255\.0, ([\d.]+) \/ 255\.0\], ([\d.]+)\);/.exec(rs).map(Number);
  const hex = /--press-tint:#([0-9A-F]{6})/i.exec(src('v2/css/app.css'))[1];
  assert.deepEqual([r, g, b], hex.match(/../g).map((v) => parseInt(v, 16)));
  assert.equal(deep, mine('PRESS_TINT'));
  assert.equal(theirs('KEEP') * 1000, mine('PRESS_HOLD_MS'));
  assert.equal(theirs('RETURN') * 1000, mine('PRESS_FADE_MS'));
});

test('途中まで送ったカード：見える範囲の四隅を、2つのアプリで同じ丸さに切る。見出しは送る箱の外に置く', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8').replace(/\r\n/g, '\n');
  const css = src('v2/css/app.css');
  const box = /\n\.card > \.add-in\{([^}]*)\}/.exec(css)[1];
  const [, side, round] = /\n\.card > \.add-in\{clip-path:inset\(0 (\d+)px round (\d+)px\)\}/.exec(src('win/src/win.css')).map(Number);
  const d = round * 2 + 'px';
  assert.ok(box.includes('mask-size:' + Array(4).fill(d + ' ' + d).join(',') + ',calc(100% - ' + (side * 2 + round * 2) + 'px) 100%,100% calc(100% - ' + d + '),' + side + 'px 100%,' + side + 'px 100%;'));
  assert.ok(box.includes('mask-position:left ' + side + 'px top 0,right ' + side + 'px top 0,left ' + side + 'px bottom 0,right ' + side + 'px bottom 0,'));
  /* カードより丸いと、止まっているときに最初のカードの角を削る */
  assert.ok(round < Number(/--r-in-sheet:(\d+)px;/.exec(css)[1]));
  /* 見出しが箱の中にあると、丸い角で頭の文字が欠ける */
  assert.match(src('v2/js/views/add.js'), /<div class="dhead"[^>]*>選考を追加<\/div><div class="add-in">/);
  assert.match(src('v2/js/views/data/paint.js'), /<div class="dhead"[^>]*>[^`]*<\/div><div class="add-in/);
  /* 右の板は、後ろが画面の地だけなので影を付けない（黒に近い地の上で、うっすら枠に見える） */
  assert.match(css, /#side:not\(:has\(> \.card\)\)\{[^}]*box-shadow:var\(--hair\);/);
});

test('ぼかす板（板・一覧）と、お知らせ・更新中の札は、Windows 版と同じ数字で、同じ暗さに見える', async () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  const v2 = src('v2/js/ui/glass.js'), rs = src('win/src/glass/pane.rs');
  const nums = (text, keys) => Object.fromEntries(keys.map((k) => [k, Number(new RegExp('\\b' + k + ': ([\\d.]+)').exec(text)[1])]));
  const keys = ['tint', 'blur', 'bright', 'pull', 'curve'];
  for (const [mine, theirs] of [['pane', 'PANE'], ['menu', 'MENU'], ['toast', 'TOAST'], ['badge', 'BADGE']]) {
    const a = nums(new RegExp('\\n  ' + mine + ': \\{([^}]*)\\}').exec(v2)[1], keys);
    assert.deepEqual(a, nums(new RegExp('pub const ' + theirs + ': Haze = Haze \\{([^}]*)\\}').exec(rs)[1], keys), mine);
  }
  /* 後ろを明るくしてから暗くする Windows 版と、暗くするだけの画面側で、残る明るさが同じ */
  assert.match(v2, /const veil = 1 - \(1 - tint\) \* bright;/);
});

test('押した青紫のタブの上に一覧を開いても、青紫が一覧の後ろに残らない。ふつうに開くときは写し直しを増やさない', async () => {
  const layer = fs.readFileSync(path.join(__dirname, '../js/glass/glass-layer.js'), 'utf8');
  /* 押した色でいるあいだだけ写し直す。暗幕のある板まで広げると、「＋」で開くたびに十数回写して重い */
  assert.match(layer, /if \(atRest && !full\) for \(const el of document\.querySelectorAll\('\[data-glass-deep\]'\)\)/);
  assert.match(layer, /\{ retake\(120\); break \}/);
  const ui = fs.readFileSync(path.join(__dirname, '../js/ui/glass.js'), 'utf8');
  assert.match(ui, /toggleAttribute\('data-glass-deep', tint !== rest\); handle\.set\(\{ tint \}\)/);
  /* 濃さを送る所は、印を付ける send だけ */
  assert.equal(ui.split('handle.set({ tint })').length - 1, 1);
});

test('スマホの板の暗幕は、開く途中でも開ききった色でガラスに写し、その色を中のカードへは引き継がない', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const css = read('css/app.css');
  /* 箱があると高さが0になり、ガラスの後ろの絵から、板と暗幕が丸ごと抜ける */
  assert.match(css, /\n#sheet\{display:contents\}/);
  assert.match(css, /\.sheet:not\(\.spot\)\{--glass-rest:rgba\(0,0,0,\.7\)/);
  assert.match(css, /\.sheet\.is-active:not\(\.spot\)\{background:var\(--glass-rest\)\}/);
  assert.match(css, /\.sheet:not\(\.spot\) > \*\{--glass-rest:initial\}/);
  assert.match(read('js/glass/dom-snapshot.js'), /full\?\.includes\(element\) && style\.getPropertyValue\('--glass-rest'\)/);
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
  /* 使っていない refractionMap.js を外したので 9 本 */
  assert.ok(files.length >= 9);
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
  /* 指で開いたときは出さない。iPhone では、小窓のつまみ・一覧の項目・リールに、押していないのに白い輪が出る */
  assert.match(css, /:root\[data-by-hand\] :focus-visible:not\(input,textarea\)\{outline:none\}/);
  for (const m of css.matchAll(/([^{}]*:focus-visible)\{[^}]*box-shadow:[^}]*--focus/g)) assert.match(m[1], /:root:not\(\[data-by-hand\]\)/, m[1]);
});

test('つまみ：ふつうに押したくらいでは長押しと見なさず、いつも元の所からすべる', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/glass/glass-lens.js'), 'utf8');
  /* 押してから離すまでは 0.1〜0.25 秒かかる。これより短いと、押し方しだいで押した所に急に出る */
  assert.ok(Number(/const HOLD = (\d+)/.exec(src)[1]) >= 300);
  assert.match(src, /holdTimer \? PULL_OTHER : PULL/);
});

test('つまみ：止まったあとに色が変わって見えない', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/glass/glass-lens.js'), 'utf8');
  /* 着いた瞬間に光らせない。板の色へは、着く前から戻し始める */
  assert.doesNotMatch(src, /engine\.light\(/);
  assert.ok(Number(/const ARRIVE = ([\d.]+)/.exec(src)[1]) >= 0.2);
  /* 半透明の板へは、1コマで入れ替えずに薄くしながら移す */
  assert.match(src, /delay: veil \? MELT_WAIT : 0, duration: veil \? MELT : LAND/);
  /* 透けていない板へも、光が消えるのを待たずに、目に見える動きが終わったところで薄くしながら渡す */
  assert.match(src, /const near = !veil && !open && press\.x < 0\.02/);
  assert.ok(Number(/const LAND = (\d+)/.exec(src)[1]) >= 150);
  /* 文字の色は押すたびに読む。付けた直後の黒を覚えたままだと、着いた文字が黒から白へ急に変わる */
  const down = src.slice(src.indexOf('const onDown ='), src.indexOf('const onKey ='));
  assert.ok(down.includes('readColor()') && down.indexOf('readColor()') < down.indexOf('start()'));
});

test('下のタブバー：文字はつまみが滑っている間も白のまま（灰色に変わると、切り替えのたびにちらつく）', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'css/app.css'), 'utf8');
  assert.match(css, /\.tabbar\[data-glass-ready\] button,\.tabbar\[data-glass-ready\] \[role="tab"\]\.on\{color:#fff\}/);
});

test('つまみの乗る溝：中身と同じ割合でふくらませ、つまみとの隙間を片側だけ無くさない', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('js/ui/glass.js'), /bar: \(tint, extra\) => \(\{[^}]*even: true/);
  assert.match(read('js/glass/glass-layer.js'), /const grow = even \? 0 :/);
  /* 溝は host を拡大せずに描くので、平らな板（CSS）と動くつまみ（glass-lens.js）も、同じ割合を受け取ってふくらむ */
  assert.match(read('js/glass/glass-layer.js'), /if \(even\) host\.glassZoom = zoomNow/);
  assert.match(read('css/app.css'), /\[data-glass-lens\] \[data-glass-highlight\]\{scale:var\(--glass-zoom,1\);transform-origin:var\(--glass-lens-at,50% 50%\)\}/);
  assert.match(read('js/glass/glass-lens.js'), /hx \*= zx\r?\n\s*hy \*= zy/);
});

test('押したガラスがふくらんでも、上の文字と印の大きさは変えない', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  /* ふくらむのはガラスの絵だけ。host に scale を書くと、文字ごと大きくなる */
  assert.match(read('js/glass/glass-layer.js'), /steady: true/);
  assert.match(read('js/glass/engine.js'), /if \(!v\.steady\) host\.style\.scale = scaled/);
  assert.match(read('css/app.css'), /\.glass-on \.tabbar \.ico:active\{transform:none\}/);
  /* 中のボタンを押したとき、まわりの板は明るくしない。押し始めた要素で見分ける */
  assert.match(read('js/glass/engine.js'), /const on = beam\.from instanceof Node/);
});

test('下のバーのつまみ：動き始めも、透けた楕円から1コマで入れ替えない', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/glass/glass-lens.js'), 'utf8');
  assert.ok(Number(/const RISE = (\d+)/.exec(src)[1]) >= 100);
  assert.match(src, /if \(!hl \|\| !veil \|\| !canvas\.animate\) return/);
  /* 敷いた写しは、つまみの絵の中（曲げて見せる文字の下）には入れない */
  assert.match(src, /el\.hasAttribute\('data-glass-ghost'\)\) return/);
});

test('下のバー：板を開くと薄くなって下がり、閉じると戻る。ガラスが付いても1コマで切り替えない', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  assert.match(css, /\.tabbar\[data-glass-ready\]\{transition:opacity \.3s [^}]*transform \.4s/);
  assert.doesNotMatch(/\.tabbar\.sheet-hidden\{([^}]*)\}/.exec(css)[1], /scale/);
  /* 開いた瞬間に写す後ろの絵に、消える途中のバーを入れない。入れると、板の中にバーが残って見える */
  const src = fs.readFileSync(path.join(__dirname, '../js/ui/glass.js'), 'utf8');
  assert.match(src, /const paneExcept = \(\) => SHEET_EXCEPT \+[^\n]*#tabbar\.sheet-hidden/);
  assert.match(src, /L2\(sheetSlack\(\), paneExcept\(\), true\)/);
});

test('出る動きは、終わったあとも値をつかみ続けない（both ではなく backwards）。消える動きと、開いたままの首だけは残す', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const names = [...css.matchAll(/animation:([^;}]*)/g)].flatMap((m) => m[1].split(/,(?![^(]*\))/)).filter((a) => /\bboth\b/.test(a)).map((a) => a.trim().split(' ')[0]);
  assert.deepEqual([...new Set(names)].sort(), ['accRowsOut', 'dlgOut', 'dlgShrink', 'dlgVeilOut', 'fneckBack', 'fneckSnap', 'menuOut', 'menuShrink', 'neckBack', 'neckSnap', 'veilStuck']);
});

test('下から出るカード：開くときも閉じるときも暗幕の色だけを変え、カードは薄くしない。片付けは動きが終わってから', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  const wrap = /@media \(max-width:819\.98px\)\{\s*(\.sheet:not\(\.spot\)\{[\s\S]*?)\n\}/.exec(css)[1];
  /* 開くときも同じ。カードは初めから透かさず、暗幕の色だけを濃くする */
  assert.match(wrap, /\.sheet:not\(\.spot\)\{--glass-rest:rgba\(0,0,0,\.7\);opacity:1;background:rgba\(0,0,0,0\);transition:background-color/);
  assert.match(wrap, /\.sheet\.is-active:not\(\.spot\)\{background:var\(--glass-rest\)\}/);
  const out = /\.sheet\.out:not\(\.spot\)\{([^}]*)\}/.exec(wrap)[1];
  assert.match(out, /opacity:1/);
  assert.match(out, /transition:background-color/);
  const move = Number(/\.sheet\.out \.card\{[^}]*transition:transform \.(\d)s/.exec(css)[1]) * 100;
  const src = fs.readFileSync(path.join(__dirname, '../js/ui/sheet.js'), 'utf8');
  assert.ok(Number(/st\.closeTimer = setTimeout\([\s\S]*?\}, (\d+)\);/.exec(src)[1]) > move);
});

test('急に変わらない：PC の板・待つ幕・お知らせ・引いて削除の光は、出るときも消えるときも途中の姿がある', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  /* PC の板は閉じるときに薄くなる（スマホは下へ送り出す） */
  assert.match(css, /\.sheet\.out \.card\{[^}]*opacity:0;[^}]*opacity \.2s/);
  /* 待つ幕は display で切り替えない */
  assert.match(css, /#busy\{[^}]*opacity:0;visibility:hidden[^}]*transition:opacity \.2s[^,}]*,visibility \.2s/);
  assert.doesNotMatch(css, /#busy\.on\{[^}]*display/);
  /* 終わったあとも値をつかむ動き（both）を残すと、外したときの transition が始まらない */
  const on = /\.glass-on #toast\.on\{([^}]*)\}/.exec(css)[1];
  assert.match(on, /glassToastIn[^,;]*backwards/);
  assert.doesNotMatch(on, /\bboth\b|\bforwards\b/);
  /* 光の帯は、繰り返しの終わりまで文字の上に残す */
  assert.match(css, /@keyframes slideShimmer\{from\{background-position:100% 0\}67%,to\{background-position:0 0\}\}/);
});

test('板が広がりながら出るとき：文字は大きさを変えず、後ろのガラスだけを広げる', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const frames = (name) => { const m = new RegExp('@keyframes ' + name + '\\{((?:[^{}]*\\{[^{}]*\\})*)').exec(css); assert.ok(m, name + ' が無い'); return m[1]; };
  /* ガラスの付いた板そのものは、薄れと移動だけ */
  const hosts = [...css.matchAll(/([^{}]*\[data-glass-host\](?:\.on)?)\{([^{}]*)\}/g)].filter((m) => /\.spotbox|\.dlg|\.card|\.gmenu|#toast/.test(m[1]));
  assert.ok(hosts.length >= 8, '板の規則が ' + hosts.length + ' 個しか無い');
  for (const [, sel, body] of hosts) {
    assert.doesNotMatch(body, /scale/, sel.trim() + ' が文字ごと広がる');
    const name = /animation(?:-name)?:(\w+)/.exec(body);
    if (name) assert.doesNotMatch(frames(name[1]), /scale/, name[1] + ' が文字ごと広がる');
  }
  /* 広がるのは、先頭の canvas */
  for (const sel of ['.glass-on :is(.spotbox,.dlg)', '.glass-on #toast.on', '.gmenu.opening', '.gmenu.closing', '.dlgwrap.out .dlg', '.sheet.out .card:not(.fly)', '.sheet:not(.is-active):not(.out) .card']) {
    const m = css.split(sel + ' > canvas[data-glass-grows]{')[1];
    assert.ok(m, sel + ' のガラスが広がらない');
    const body = m.split('}')[0];
    const name = /animation:(\w+)/.exec(body);
    assert.match(name ? frames(name[1]) : body, /scale\(/, sel);
  }
  /* 印の付け忘れと、広がる中心のずれ、上のボタンに途中の大きさが写るのを防ぐ */
  const layer = fs.readFileSync(path.join(__dirname, '../js/glass/glass-layer.js'), 'utf8');
  assert.match(layer, /const grows = !swell && !plainBackdrop\r?\n\s*if \(grows\) canvas\.dataset\.glassGrows = ''/);
  assert.match(layer, /getComputedStyle\(host\)\.transformOrigin/);
  assert.match(fs.readFileSync(path.join(__dirname, '../js/glass/dom-snapshot.js'), 'utf8'), /'glassGrows' in element\.dataset/);
});

test('貼り付くボタンの後ろの帯：地より明るくせず、欄の下の端まで延ばす', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  assert.match(css, /\[data-glass-look="pane"\]\{--l2-veil:rgba\(0,0,0,/);
  assert.match(css, /\.primary::before\{bottom:-\d+px;animation:veilStuck/);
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

test('残りの部品：確認の板・開いた一覧・つまみ・進むボタンにガラスを付け、進むボタンは押すとしずくを溶かす', async () => {
  const w = page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  document.body.insertAdjacentHTML('beforeend',
    '<div class="dlgwrap"><div class="dlgveil"></div><div class="dlg" id="dl"><div class="slide red"><button class="slide-knob" id="kn"></button></div>' +
    '<div class="dlg-btns"><button class="big dlg-no" id="no">いいえ</button></div></div></div>' +
    '<div class="gmenu selmenu" id="mn"><button class="gopt">A</button></div><div class="gneck" id="nk"></div>' +
    '<button class="big actbtn blue strong" id="ab"><span class="ab-l">進む</span><span class="ab-drop" data-glass-drop></span></button>' +
    '<button class="big blue" id="pl">ふつう</button>');
  G.startGlassWith(mods);
  const at = (id) => log.layer.find((l) => l.host.id === id);
  /* 4段目・5段目の板と、つまみにもガラスが付く */
  for (const id of ['dl', 'mn', 'kn', 'ab', 'pl']) {
    assert.ok(at(id), id);
  }
  /* 首（gneck）と暗幕はガラスにしない（CSS のしずくで足りる） */
  assert.equal(at('nk'), undefined);
  /* 開いた一覧は Card と同じくふくらまない */
  assert.equal(at('mn').props.swell, false);
  /* 進むボタンだけ、矢印のしずくを離しておく */
  assert.equal(at('ab').props.droplet, 'apart');
  assert.equal(at('pl').props.droplet, undefined);
  document.getElementById('ab').dispatchEvent(new w.Event('pointerdown'));
  assert.deepEqual(log.sets.filter((s) => s.host.id === 'ab').map((s) => s.p.droplet), ['merged']);
  document.getElementById('ab').dispatchEvent(new w.Event('pointerleave'));
  assert.deepEqual(log.sets.filter((s) => s.host.id === 'ab').map((s) => s.p.droplet), ['merged', 'apart']);
  G.stopGlass();
});

test('描き直した直後の1コマも、ガラスが描けたあとと同じ見た目にする（白い板や明るい塗りをチカッと出さない）', async () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  assert.match(css, /\.glass-on \[data-glass-plain\]\[data-glass-host\]:not\(\[data-glass-ready\]\)\{background:#[0-9A-F]{6} !important/);
  assert.match(css, /\.glass-on :is\(\.hero,\.stripitem,\.pcard\)\[data-glass-host\]:not\(\[data-glass-ready\]\)\{background:/);
  /* 選んだチップの文字は、つまみが付く前（data-glass-lens の前）から白にする */
  assert.match(css, /\.glass-on \.chiptrack button\.on\{color:#fff\}/);
  assert.doesNotMatch(css, /\.chiptrack\[data-glass-lens\] button\.on\{color/);

  /* 進むボタンのしずく：開いたときは離れる動きを見せ、保存で描き直したとき（中身の動きを止めている）は離れた形から始める */
  page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  document.getElementById('app').insertAdjacentHTML('beforeend',
    '<div class="tab-pane"><button class="big actbtn" id="fresh">進む</button></div>' +
    '<div class="tab-pane" style="animation-name:none"><button class="big actbtn" id="redraw">進む</button></div>');
  G.startGlassWith(mods);
  const at = (id) => log.layer.find((l) => l.host.id === id).props;
  assert.equal(at('fresh').settled, false);
  assert.equal(at('redraw').settled, true);
  G.stopGlass();
});

test('下から上がってくる板は、止まったときの位置で後ろの絵を写す（止まった瞬間に、黒い地が1コマで透けた地へ変わらないように）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/glass/glass-layer.js'), 'utf8');
  assert.match(src, /const base = !atRest \? null : host\.offsetParent \? host\.offsetParent\.getBoundingClientRect\(\) : \{ left: 0, top: 0 \}/);
  assert.match(src, /const ly = base \? base\.top \+ host\.offsetTop : /);
});

test('開くときに薄い所から出てくる暗幕と板は、開ききったときの濃さでガラスに写す（止まったあとに段をつけて暗くならないように）', () => {
  const layer = fs.readFileSync(path.join(__dirname, '../js/glass/glass-layer.js'), 'utf8');
  const snap = fs.readFileSync(path.join(__dirname, '../js/glass/dom-snapshot.js'), 'utf8');
  const ui = fs.readFileSync(path.join(__dirname, '../js/ui/glass.js'), 'utf8');
  assert.match(snap, /const opacity = parentOpacity \* \(full\?\.includes\(element\) \? 1 : Number\(style\.opacity\)\)/);
  assert.match(layer, /\n\s+full,\r?\n\s+onStale:/);
  /* 板・小窓・検索（L2）と、一覧・リール（MENU）の両方が、止まったときの位置で写す */
  assert.equal(ui.split('atRest: true').length - 1, 2);
  assert.match(ui, /el\.closest\('\.sheet'\), el\.closest\('\.sheet > \.card, \.spotbox'\), el\.closest\('\.dlg'\), wrap && wrap\.querySelector\('\.dlgveil'\)/);
});

test('残りの部品の重なり：一覧とリールは4段目、確認は5段目。透明度を下げる設定では不透明にする', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  assert.match(css, /\.gmenu\{[^}]*z-index:var\(--z-menu\)/);
  assert.match(css, /\.gneck\{[^}]*z-index:var\(--z-menu\)/);
  assert.match(css, /\.dlgwrap\{[^}]*z-index:var\(--z-dialog\)/);
  /* 不透明にする規則は、部品の規則より後ろに置く（同じ強さなので、前に置くと負ける） */
  const blocks = [...css.matchAll(/@media \(prefers-reduced-transparency:reduce\)\{([\s\S]*?)\n\}/g)];
  for (const sel of ['.gmenu{', '.dlg{', '.dlgveil{', '.gneck{']) {
    const at = blocks.find((m) => m[1].includes(sel));
    assert.ok(at, sel);
    assert.ok(at.index > css.lastIndexOf('\n' + sel), sel + ' の不透明の規則が部品の規則より前にある');
  }
  /* squircle は同じ半径だと丸より尖って見えるので、角の形が効くときだけ大きくする。部品の規則より後ろに置く */
  const sq = css.lastIndexOf('@supports (corner-shape: squircle){');
  assert.ok(sq > css.lastIndexOf('\n.ig{') && sq > css.lastIndexOf('\n.gmenu{'), 'squircle の大きさ合わせが部品の規則より前にある');
  assert.match(css.slice(sq), /\.ig\{border-radius:var\(--r-in-sheet-sq\)\}/);
  /* 板・検索・小窓・開いた一覧は、一覧のカードと同じ丸さ（iPhone のウィジェット） */
  for (const sel of ['.card', '.spotbox', '.pcard', '.dlg', '.gmenu']) {
    assert.match(css, new RegExp('\\n\\' + sel + '\\{[^}]*border-radius:var\\(--r-widget\\)'), sel);
  }
  /* 入力欄は iPhone の検索の候補と同じ丸さ。板の中では塗りを縁の内側で止める（はみ出すと角が二重に見える） */
  assert.match(css, /\n\.f\{[^}]*border-radius:var\(--r-input\)/);
  /* 角の大きさを決めた部品は、その大きさに合う角の形の一覧に必ず入れる（入れ忘れると、そこだけ角が違って見える） */
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const last = (s) => s.replace(/\((?:[^()]|\([^()]*\))*\)/g, '').trim().split(/\s*>\s*|\s+/).pop().replace(/[:[].*$/, '');
  const inShape = (shape) => new Set([...plain.matchAll(/([^{}]+)\{\s*corner-shape:([^;}]+)/g)].filter((m) => m[2].trim() === shape).flatMap((m) => m[1].split(',').map(last)));
  const sized = (v) => [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => new RegExp('border-radius:' + v).test(m[2])).flatMap((m) => m[1].split(',').filter((q) => !/scrollbar/.test(q)).map(last));
  const squircle = inShape('squircle');
  const soft = inShape('superellipse(1.38)');
  for (const s of [...sized('var\\(--r-(?:widget|tile)\\)'), ...sized('var\\(--r-in-sheet-sq\\)')]) assert.ok(squircle.has(s), s + ' が squircle の一覧に無い');
  for (const s of [...sized('var\\(--r-input\\)'), ...sized('calc\\(var\\(--r-input\\)')]) assert.ok(soft.has(s), s + ' が入力欄の角の一覧に無い');
  /* 縁の線は上下だけ。入力欄の枠で、横に線を出さない */
  assert.match(css, /\n\.f\{[^}]*border:1px solid transparent[^}]*box-shadow:var\(--hair\)/);
  const pill = inShape('superellipse(1.12)');
  const circle = inShape('round');
  for (const s of [...sized('999px'), ...sized('var\\(--r-chip\\)')]) {
    /* 切り替えスイッチは、中の丸いつまみと同心の、ただの半円の端 */
    if (s === '.sw' || s === '.glass-sw') continue;
    assert.ok(pill.has(s) || circle.has(s), s + ' が丸い端の一覧に無い');
  }
  assert.match(css, /\ndetails\.acc > summary\{[^}]*border-radius:var\(--r-input\)/);
  /* 接続設定・最初の画面の板はカードと同じ丸さ。ボタンと上の帯は、ガラスが付く前から丸い端 */
  assert.match(css, /\n\.setupBox\{[^}]*border-radius:var\(--r-widget\)/);
  for (const s of ['big', 'stripitem']) assert.match(css, new RegExp('\\n\\.' + s + '\\{[^}]*border-radius:999px'), s);
  for (const m of css.matchAll(/\n(?:\.card|\.glass-on \[data-glass-look="pane"\])[^{}]* \.f(?::focus)?\{([^}]*background:[^}]*)\}/g)) assert.match(m[1], /padding-box/, m[0]);
  /* 動きを減らす設定では、ふくらむ・しずくの動きも止まる（全体の animation・transition を止める規則がある） */
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\s*\*,\*::before,\*::after\{animation-duration:\.01ms !important/);
});

test('開いた一覧の板：角の丸みは動かさず、縦横同じ倍率で広げる。閉じる動きは別の名前にし、スクロールは中の箱でする', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8');
  const frames = (name) => {
    const m = new RegExp('@keyframes ' + name + '\\{([\\s\\S]*?)\\}\\}').exec(css);
    assert.ok(m, name + ' が無い');
    return m[1];
  };
  for (const name of ['menuIn', 'menuOut']) {
    const k = frames(name);
    /* 角を動かすと、ガラスが途中で楕円になり、終わりで角丸の四角へ急に替わる */
    assert.equal(/radius/.test(k), false, name + ' が角の丸みを動かしている');
    /* scale(x,y) の縦横別の倍率は角を潰すので使わない */
    assert.equal(/scale\([^)]*,/.test(k), false, name + ' が縦横別の倍率を使っている');
  }
  /* 同じ名前の reverse に替えるだけだと、ブラウザは動きを流し直さず、終わった形へ飛ぶ */
  assert.match(css, /\.gmenu\.closing\{animation:menuOut /);
  assert.match(css, /\.gneck\.closing\{animation:neckBack /);
  assert.equal(/animation:[^;}]*\breverse\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), false);
  /* 板そのものはスクロールさせない。スクロールバーの溝にはガラスが描かれず、角に直角の四角が出る。スクロールは中の箱でする */
  assert.match(css, /\.gmenu\{[^}]*overflow:clip/);
  assert.equal(/\.gmenu\{[^}]*overflow-y:auto/.test(css), false);
  assert.match(css, /\.gmenu-in\{[^}]*overflow-y:auto/);
});

test('スクロールバー：縦は細い丸いつまみ、横はどこでも出さない', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
  /* Edge・Chrome は scrollbar-width があると ::-webkit-scrollbar を無視して太くなるので、標準の指定は Firefox 向けの囲みの中だけ */
  const ff = css.indexOf('@supports not selector(::-webkit-scrollbar){');
  assert.ok(ff > 0);
  const ffEnd = css.indexOf('}\n}', ff);
  for (const m of css.matchAll(/scrollbar-width:thin/g)) assert.ok(m.index > ff && m.index < ffEnd, 'scrollbar-width:thin が囲みの外にある');
  assert.match(css, /\.add-in::-webkit-scrollbar\{width:6px;height:0\}/);
  assert.match(css, /\.add-in::-webkit-scrollbar-thumb\{background:rgba\(255,255,255,\.2\);border-radius:999px\}/);
  /* ガラスを付けた板はスクロールさせない（canvas が中身と一緒に動いて、枠がずれる）。スクロールは中の箱でする */
  assert.equal(/#addCard\{[^}]*overflow-y:auto/.test(css), false);
  assert.match(css, /\.card > \.add-in\{[^}]*overflow-y:auto/);
  /* 横に送る所は、バーを出さない */
  for (const m of css.matchAll(/([^{}]+)\{[^}]*overflow-x:(auto|scroll)[^}]*\}/g)) {
    assert.match(m[0], /scrollbar-width:none/, m[1].trim() + ' に横のバーが出る');
  }
});

test('文字用のカーソルと文字の選択は、入力欄だけにする', () => {
  const css = fs.readFileSync(path.join(__dirname, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\nbody\{cursor:default;-webkit-user-select:none;user-select:none\}/);
  /* iPhone では、入力欄を text に戻しておかないと打てなくなることがある */
  assert.match(css, /\ninput,textarea\{-webkit-user-select:text;user-select:text\}/);
});

test('軽量化：閉じた details の中身にはガラスを付けず、開いたとき（toggle）に遅延で付ける', async () => {
  const w = page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  document.getElementById('sheet').insertAdjacentHTML('beforeend',
    '<div class="sheet"><div class="card"><details id="setwrap"><summary>設定</summary>' +
    '<button class="gh" id="inDet">保存</button><input type="checkbox" class="sw" id="swDet"></details>' +
    '<button class="gh" id="outDet">外</button></div></div>');
  G.startGlassWith(mods);
  try {
    assert.ok(log.layer.some((l) => l.host.id === 'outDet'));
    assert.equal(log.layer.some((l) => l.host.id === 'inDet'), false);
    assert.equal(log.sw.some((el) => el.id === 'swDet'), false);
    /* 開いたら toggle で中身にガラスが付く */
    const det = document.getElementById('setwrap');
    det.open = true;
    det.dispatchEvent(new w.Event('toggle'));
    assert.ok(log.layer.some((l) => l.host.id === 'inDet'));
    assert.ok(log.sw.some((el) => el.id === 'swDet'));
  } finally {
    G.stopGlass();
  }
});

test('軽量化：L2 の slack・上層 except と L3 の単色背景（plainBackdrop）がルールどおりに渡る', async () => {
  page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  document.getElementById('app').insertAdjacentHTML('beforeend',
    '<div class="hero" id="h1"></div><div class="pcard po1" id="p1"></div>');
  document.getElementById('side').insertAdjacentHTML('beforeend', '<div class="card" id="sideCard"></div>');
  document.getElementById('sheet').insertAdjacentHTML('beforeend',
    '<div class="sheet"><div class="card" id="mobCard"><div class="tabs"><div class="tabseg" id="mobTabs"><button data-act="tab">概要</button></div></div><button class="gh" id="mobBtn">A</button></div></div>' +
    '<div class="sheet spot"><div class="spotbox" id="spotCard"></div></div>');
  document.body.insertAdjacentHTML('beforeend',
    '<div class="dlgwrap"><div class="dlg" id="dl"><button class="big dlg-no" id="dlBtn">閉じる</button></div></div>');
  G.startGlassWith(mods);
  try {
    const propsOf = (id) => log.layer.find((l) => l.host.id === id).props;
    /* モバイルシートだけ viewportSlack を持ち、縦に動かない右パネル・検索箱・確認ダイアログは slack 0 */
    assert.equal(propsOf('mobCard').slack.viewport, true);
    assert.ok(propsOf('mobCard').slack.y > 0);
    assert.equal(propsOf('sideCard').slack, 0);
    assert.equal(propsOf('spotCard').slack, 0);
    assert.equal(propsOf('dl').slack, 0);
    /* ダイアログ内のボタンは自身の祖先 .dlgwrap を except に含めない（背景が消えない） */
    assert.equal(propsOf('dlBtn').except.includes('.dlgwrap'), false);
    assert.ok(propsOf('mobBtn').except.includes('.gmenu'));
    /* 板の上のガラスは、乗っている板だけを写す。ページの始めから写すと、板が上がる途中で撮った一覧が、止まったあとも中に残る */
    const plate = (id) => document.getElementById(id).closest(propsOf(id).backdrop);
    assert.equal(plate('mobTabs'), document.getElementById('mobCard'));
    assert.equal(plate('mobBtn'), document.getElementById('mobCard'));
    assert.equal(plate('dlBtn'), document.getElementById('dl'));
    /* 板そのものは、後ろのページを写す */
    for (const id of ['mobCard', 'sideCard', 'spotCard', 'dl']) assert.equal(propsOf(id).backdrop, undefined);
    /* L3 カードは単色背景省略（plainBackdrop）を使う */
    assert.equal(propsOf('h1').plainBackdrop, true);
    assert.equal(propsOf('p1').plainBackdrop, true);
  } finally {
    G.stopGlass();
  }
});

/*
 * ガラスの側（js/glass）は、このアプリが使う設定だけを読む。読まない設定を渡してもエラーにならず、
 * 黙って効かないだけなので、渡している設定を全部読んでいることをここで見張る
 */
test('ガラスの部品が渡す設定は、ガラスの側が全部読んでいる', async () => {
  page();
  const G = await mod('js/ui/glass.js');
  G.stopGlass();
  const { log, mods } = fakes();
  document.getElementById('app').insertAdjacentHTML('beforeend',
    '<div class="seg" id="seg"><button>A</button><button>B</button></div>' +
    '<div class="hero"></div><div class="stripitem"></div><div class="pcard"></div>' +
    '<button class="big">A</button><button class="big actbtn">進む<span data-glass-drop>→</span></button>' +
    '<button class="gh">B</button><button class="acct"></button><button class="sideclose">×</button><div class="btngroup"><button>C</button></div>');
  document.getElementById('side').insertAdjacentHTML('beforeend', '<div class="card"></div>');
  document.getElementById('sheet').insertAdjacentHTML('beforeend',
    '<div class="sheet"><div class="card"><div class="tabs"><div class="tabseg"><button data-act="tab">T</button></div></div></div></div>' +
    '<div class="sheet spot"><div class="spotbox"></div></div>');
  document.body.insertAdjacentHTML('beforeend',
    '<div class="gmenu"></div><div class="dlgwrap"><div class="dlg"><div class="slide-knob"></div></div></div>');
  G.startGlassWith(mods);
  try {
    const layered = new Set(log.layer.map((l) => l.host));
    /* RULES のガラスの板（layer）が、この並びにすべて付いていること（新しい規則を足したら上の並びにも足す） */
    const src = fs.readFileSync(path.join(__dirname, '../js/ui/glass.js'), 'utf8');
    const layerRules = [...src.matchAll(/\{ sel: '([^']+)', kind: 'layer'/g)].map((m) => m[1]);
    for (const sel of layerRules) assert.ok([...document.querySelectorAll(sel)].some((el) => layered.has(el)), `${sel} に付いていない`);
    /* 受け取っているのは、glassLayer の引数の分け取りと、`o?.名前`・`line?.名前` などで読む所 */
    const layerSrc = fs.readFileSync(path.join(__dirname, '../js/glass/glass-layer.js'), 'utf8');
    const taken = /export function glassLayer\(host, props = \{\}\) \{\n  const \{([\s\S]*?)\} = props/.exec(layerSrc.replace(/\r\n/g, '\n'))[1].replace(/\/\/.*/g, '');
    const reads = (name) => new RegExp('\\.' + name + '\\b').test(layerSrc);
    for (const { host, props } of log.layer) {
      const at = host.className || host.id;
      for (const k of Object.keys(props)) assert.ok(new RegExp('\\b' + k + '\\b').test(taken), `${at} の ${k} を glassLayer が受け取っていない`);
      const o = props.optics || {};
      for (const part of [o, o.dark || {}, o.rest || {}, typeof props.slack === 'object' ? props.slack : {}]) {
        for (const k of Object.keys(part)) assert.ok(reads(k), `${at} の ${k} を glass-layer.js が読んでいない`);
      }
    }
    /* 曲げ方は radial だけ（ほかの値を渡しても、ふつうの曲げになる） */
    for (const { props } of log.layer) assert.ok([undefined, 'radial'].includes(props.optics?.bendMode));
  } finally {
    G.stopGlass();
  }
  /* しずくはボタン1つに1個まで。ガラスの側は、1個ぶんの形しか描けない */
  for (const dir of ['../js/views', '../js/ui']) {
    for (const f of fs.readdirSync(path.join(__dirname, dir)).filter((n) => n.endsWith('.js'))) {
      const text = fs.readFileSync(path.join(__dirname, dir, f), 'utf8');
      for (const line of text.split('\n')) assert.ok((line.match(/data-glass-drop/g) || []).length <= 1, `${f}：しずくが2個以上`);
    }
  }
});

test('軽量化：onScroll・restyle・resolveColor 高速化・非同期シェーダーの実装制約が保たれている', () => {
  const engineSrc = fs.readFileSync(path.join(__dirname, '../js/glass/engine.js'), 'utf8');
  const layerSrc = fs.readFileSync(path.join(__dirname, '../js/glass/glass-layer.js'), 'utf8');
  const domSrc = fs.readFileSync(path.join(__dirname, '../js/glass/dom-snapshot.js'), 'utf8');
  const uiGlassSrc = fs.readFileSync(path.join(__dirname, '../js/ui/glass.js'), 'utf8');
  assert.match(engineSrc, /KHR_parallel_shader_compile/);
  assert.match(engineSrc, /const fastColor = /);
  assert.equal(/glanceOf\(around\.canvas\)/.test(engineSrc), false);
  assert.match(uiGlassSrc, /await eng\.ready\(\)/);
  assert.match(layerSrc, /host\.contains\(box\)/);
  assert.match(layerSrc, /restyleRef/);
  assert.match(domSrc, /glassClean/);
});

test('軽量化：手が空いたときに共有 canvas とすりガラスの下書きを先に作り、初めて詳細を開くコマで GPU を待たない', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/glass/engine.js'), 'utf8');
  const at = src.indexOf('const warmUp = () => {');
  assert.ok(at > 0, 'warmUp が無い');
  const body = src.slice(at, src.indexOf('\n  }\n', at));
  /* 画面の大きさ（devicePixelRatio は描くときと同じく 2 まで）ぶん伸ばし、下書きは半分の大きさで作る */
  assert.match(body, /Math\.min\(window\.devicePixelRatio \|\| 1, 2\)/);
  assert.match(body, /if \(glCanvas\.width < w\) glCanvas\.width = w/);
  assert.match(body, /if \(glCanvas\.height < h\) glCanvas\.height = h/);
  assert.match(body, /frostRoom\(Math\.ceil\(w \/ 2\) \+ 1, Math\.ceil\(h \/ 2\) \+ 1\)/);
  /* 消えたエンジンでは何もしない。描いている途中の束縛を崩さない */
  assert.match(body, /if \(dead\) return/);
  /* 束縛していた下書きを作り替えて消したときは、戻さない（消えた絵を束縛すると WebGL の警告が出る） */
  assert.match(body, /gl\.bindTexture\(gl\.TEXTURE_2D, gl\.isTexture\(held\) \? held : null\)/);
  assert.match(body, /gl\.activeTexture\(unit\)/);
  /* 手が空いたときに回す。requestIdleCallback が無いブラウザ（Safari）は少し待ってから */
  assert.match(src, /window\.requestIdleCallback\(warmUp, \{ timeout: 3000 \}\)/);
  assert.match(src, /else window\.setTimeout\(warmUp, 1000\)/);
  /* frostRoom と dead より後ろで組み立てる（呼ぶ前に中身がそろっている） */
  assert.ok(src.indexOf('const frostRoom = ') < at && src.indexOf('let dead = false') < at);
  /* 移植ファイルの頭の一覧に書いてある */
  assert.match(src.slice(0, 3600), /足した所（「就活ボード：」の印）/);
  assert.match(src.slice(0, 3600), /warmUp/);
});

test('WebGL を失ったら、engine がページ全体に付けた見張りを外す（作り直しで二重にしない）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'glass', 'engine.js'), 'utf8');
  const body = src.slice(src.indexOf('const off = new AbortController()'));
  /* 見張りはすべて on() か keep() を通す。直接 window に付けたものが残っていたら、外し忘れになる */
  const setup = body.slice(0, body.indexOf("glCanvas.addEventListener('webglcontextlost'"));
  assert.doesNotMatch(setup, /window\.addEventListener\(|documentElement\.addEventListener\(|\n\s*new MutationObserver\(/);
  const lost = body.slice(body.indexOf("glCanvas.addEventListener('webglcontextlost'"));
  assert.match(lost.slice(0, 400), /off\.abort\(\)/);
  assert.match(lost.slice(0, 400), /mo\.disconnect\(\)/);
});

test('スイッチを引いて離した直後に外されたら、外した input には change を出さない', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'glass', 'glass-switch.js'), 'utf8');
  assert.match(src, /setTimeout\(\(\) => \{\n\s*\/\/ 就活ボード：[^\n]*\n\s*if \(disposed\) return/);
  assert.match(src.slice(0, 1500), /3か所だけ足した/);
});

test('貼り付いたガラスの見張り：ロゴが読めた印や押した光の付け外しだけでは撮り直さない', async () => {
  page();
  const G = await mod('js/ui/glass.js');
  const el = document.createElement('div');
  el.className = 'logo';
  const rec = (old) => ({ type: 'attributes', attributeName: 'class', oldValue: old, target: el });
  el.className = 'logo rdy';
  assert.equal(G.quietClassChange(rec('logo')), true);
  el.className = 'logo rdy glow-a';
  assert.equal(G.quietClassChange(rec('logo rdy glow-b')), true);
  /* 入場の印を外しても、動きは終わっているので撮り直さない */
  el.className = 'logo';
  assert.equal(G.quietClassChange(rec('logo enter')), true);
  /* ほかの印が変わったら撮り直す */
  el.className = 'logo on';
  assert.equal(G.quietClassChange(rec('logo')), false);
  assert.equal(G.quietClassChange({ type: 'childList', target: el }), false);
});

test('スイッチの描画：WebGL が戻ったら並列コンパイルの拡張を取り直し、リンクが終わるまで createView は返さない', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'glass', 'controls', 'runtime.js'), 'utf8');
  const restored = src.slice(src.indexOf("addEventListener('webglcontextrestored'"));
  assert.match(restored.slice(0, 600), /parallel = gl\.getExtension\('KHR_parallel_shader_compile'\)/);
  const create = src.slice(src.indexOf('async createView('));
  assert.match(create.slice(0, 1500), /if \(!\(await whenReady\(\)\)\)/);
  assert.match(src.slice(0, 1200), /4か所だけ足した/);
});
