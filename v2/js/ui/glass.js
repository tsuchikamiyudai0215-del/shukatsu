/*
 * 画面の部品に Liquid Glass UI のガラス（js/glass/ に移したもの）を付け外しする。
 *
 * ・どの部品にどのガラスを当てるかは、下の RULES にだけ書く。テンプレートには書かない
 *   （ガラスが無い端末でも同じ HTML で、今の CSS の見た目のまま動かすため）
 * ・ガラスは描けたコマから出る。それまでと、WebGL2 が無い端末・視差効果を減らす設定・透明度を下げる設定では、
 *   何も付けずに今の CSS の見た目のまま（html に glass-on が付かない）
 * ・部品は描き直しで作り直されるので、#app などの変わり目を見張って、新しく出た部品に付け、消えた部品から外す
 * ・エンジンは大きい（約 300KB）ので、最初の表示が終わってから読む（startGlass を呼んだとき）
 */

/** ガラスを付けてよい端末か。描けるかどうか（WebGL2）は、読んだあとにエンジンが決める */
export function glassAllowed() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
  /* 視差効果を減らす・透明度を下げる設定のときは、今の見た目に近い CSS のまま */
  if (mm('(prefers-reduced-motion: reduce)') || mm('(prefers-reduced-transparency: reduce)')) return false;
  if (typeof WebGL2RenderingContext === 'undefined') return false;
  return true;
}

/*
 * ライブラリの部品ごとの値（数字は各部品のファイルのまま）。
 * CARD は glass-card.tsx、PANE は glass-dialog.tsx（Card のガラスをさらに曇らせたもの）、
 * FIELD は glass-input.tsx、STACKED は glass-button-group.tsx
 */
const CARD_OPTICS = {
  bendMode: 'radial', borderColor: '#000000', borderAlpha: 0, borderWidth: 0.95, outlineColor: '#000000', outlineAlpha: 0,
  outlineWidth: 0.1, frostMix: 1, frostEdge: 1, saturation: 1.5, refraction: 1, bendDepth: 0.7, bendCurve: 12, dispersion: 0,
  magnify: 0, light: 0, cursorLight: false, shadow: 0
};
const CARD_DARK = { tintColor: '#282828', tint: 0.62, borderColor: '#ffffff', borderAlpha: 0.45, outlineColor: '#000000', outlineAlpha: 0.17 };
const PANE = { borderColor: '#000000', borderAlpha: 0.08, borderWidth: 0.3, frostMix: 0.89, frostEdge: 1.15, bendDepth: 0.7, bendCurve: 12 };
const PANE_DARK = { tintColor: '#000000', borderColor: '#ffffff', borderAlpha: 0.79 };
const PANE_TINT = 0.6;
const PANE_BLUR = 10.25;
/*
 * シートは画面のほとんどをおおうので、Dialog の値のままだと後ろが透けすぎる。参加決定の緑のタイルが
 * 色を強める設定（saturation 1.5）で濃くなり、シート全体が緑がかって見えた。後ろは気配だけにして、色は足さない
 */
const SHEET_TINT = 0.84;
const SHEET_BLUR = 18;
const sheetOptics = () => { const o = paneOptics(); return { ...o, saturation: 1, dark: { ...o.dark, tint: SHEET_TINT } }; };
/** GlassCard が Dialog の値をまとめる形（glass-card.tsx の useMemo と同じ順で重ねる） */
const paneOptics = () => ({
  ...CARD_OPTICS, ...PANE,
  dark: {
    tintColor: PANE_DARK.tintColor, tint: PANE_TINT, borderColor: PANE_DARK.borderColor, borderAlpha: PANE_DARK.borderAlpha,
    outlineColor: CARD_DARK.outlineColor, outlineAlpha: CARD_DARK.outlineAlpha
  }
});
const FIELD = {
  outlineColor: '#000000', outlineAlpha: 0.13, outlineWidth: 0.85, inner: 0.25, reflection: 0.25, caustic: 0.25, rim: 0.75,
  mirror: 0.25, saturation: 2, shadow: 1.74, shadowSoftness: 4.17, shadowOffset: 1.82, shadowFlush: true
};
/*
 * タイルのガラスが写さないもの。画面に貼り付く部品（上のチップの列・下のタブバーなど）はタイルより手前にあるので、
 * 後ろとして写すのは見え方としても違う。写すと、スクロールでタイルがその下をくぐるたびに撮り直しになり、スクロールが重くなる。
 * 隣のタイルも写さない。ガラスのタイルは押すとふくらむので大きさが直に書き込まれ、ライブラリは「動くかもしれない」と見て
 * スクロールのたびに撮り直す。タイルの間は 9px あき、縁で曲がって映るのはわずかなので、外しても見た目はほぼ変わらない。
 * 詳細などのシートも写さない。写すと、シートを閉じたあともタイルの中にシートの数字や明るさがしばらく残って、残像に見える
 */
const TILE_EXCEPT = '.row, .stripitem, .pcard, .chips, #tabbar, #ptr, #stale, #toast, #busy, #sheet, #side, .sheet';
/* タイルの縁。Card の白い縁（.45）は1枚なら映えるが、タイルが縦に何十枚も並ぶと白い線ばかりが目立つので、うっすらにする */
const TILE_EDGE = { borderAlpha: 0.12 };
/*
 * 塗っていないボタン。ライブラリの clear はぼかし無しなので、後ろの縁や線（カードの下の端・タイルのロゴ）が
 * くっきり曲がって映り、置き場所しだいでボタンの上と下で色が割れて見えた。すりガラスにして、どこに置いても同じ灰色にそろえる
 */
const PLAIN_BUTTON = { material: 'clear', tint: 0.82, blur: 8 };
/** タイルのガラスの色。ふだんは Card の暗い色、参加決定・内定は緑、締切間近は赤に寄せる */
function tileTint(el) {
  const c = el.classList;
  if (c.contains('is-offer')) return '#1E4A2E';
  if (c.contains('is-fixed')) return '#1A3D27';
  if (c.contains('is-hot')) return '#4A2024';
  return CARD_DARK.tintColor;
}
/** 記録のカードのガラスの色。パスポートは青紫、いちばん多い終わり方は赤、結果待ちは青。ほかはタイルと同じ灰色 */
function statTint(el) {
  const c = el.classList;
  if (c.contains('flat')) return CARD_DARK.tintColor;
  if (c.contains('po1')) return '#2A2C78';
  if (c.contains('po2')) return '#5A1C28';
  if (c.contains('po4')) return '#1C3558';
  return CARD_DARK.tintColor;
}
/*
 * 押したときだけガラスを濃くする。光（GLOW）は押してすぐ立ち上がり、0.2 秒ほど保ってから 1 秒ほどで消えるので、
 * 押した瞬間に濃くし、離してから光が消えるまで保ってから、ゆっくり元に戻す。速く戻すと、光が残っているうちに
 * 後ろが透けて白っぽくなる。濃さは毎フレーム読まれるだけなので、変えても撮り直しは起きない
 */
const REST_TINT = 0.6;
const PRESS_TINT = 0.9;
function deepenOnPress(el, handle) {
  let tint = REST_TINT, raf = 0, timer = 0;
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);
  const tween = (to, ms) => {
    cancelAnimationFrame(raf);
    const from = tint, t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      tint = from + (to - from) * ease(k);
      handle.set({ tint });
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };
  /* 濃くするのは一気に。光は押したフレームから立ち上がるので、間に合わないと最初の一瞬だけ白っぽく光る */
  const down = () => { clearTimeout(timer); cancelAnimationFrame(raf); tint = PRESS_TINT; handle.set({ tint }); };
  const up = () => { clearTimeout(timer); timer = setTimeout(() => tween(REST_TINT, 700), 900); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  return () => {
    clearTimeout(timer); cancelAnimationFrame(raf);
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
  };
}
/** トーストは glass-toast.tsx の OPTICS（Dialog と同じ材質）と SLACK */
const TOAST_SLACK = { x: 96, y: 240, fixedWidth: true };

/**
 * 色の付いた（青など）不透明なボタンだけ tinted にする。白や灰色の塗りは clear にそろえる。
 * iPhone の「探す」も、色付きは「再生」のような要のボタンだけで、ほかは透けたガラス。白い板が1枚だけ光ると浮いて見える
 */
export function isAccent(el) {
  const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).backgroundColor || '');
  if (!m) return false;
  const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
  if (p.length >= 4 && p[3] <= 0.5) return false;
  return Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]) > 60;
}

/*
 * 当てる部品の表。sel に合う要素に、kind のガラスを付ける。
 *   layer：GlassLayer（ボタン・バー・シート・お知らせ）。props は glass-layer の引数
 *   lens：GlassLens（選んでいるものの上を滑るつまみ）。options は選択肢、touch は指で横に送れるようにする向き
 *   switch：Switch（input.sw）
 */
const RULES = [
  /* 下のタブバー：まとまった操作を1枚のガラスに（Button Group）。選考／記録のつまみは Tabs のレンズ */
  /* 押したときの光は、色を足さずにガラスの下の色を明るくする。タブバーは記録の灰色のカードの上にあると白っぽく光り、
     その中を黒いつまみが動いて見えた。ふだんは下が透けてゆがむ 0.6 のまま、光っている間だけ紺（CSS の --glass-tint）を
     濃くして、区分の切り替えと同じ青紫に光らせる（deepenOnPress） */
  /* レンズを先に付ける。GlassLayer の canvas は host の最初の子でないといけないので、あとから付けて先頭に置く */
  { sel: '#tabbar', kind: 'lens', options: '#tb-list,#tb-pass' },
  { sel: '#tabbar', kind: 'layer', look: 'bar', wire: deepenOnPress, props: () => ({ material: 'clear', pull: false, tint: REST_TINT }) },
  /* 区分の切り替え（Tabs）。下のタブバーと同じ形にそろえるため、溝もガラス1枚にする（レンズが先、理由はタブバーと同じ） */
  { sel: '#seg', kind: 'lens', options: 'button' },
  { sel: '#seg', kind: 'layer', look: 'bar', alone: true, props: () => ({ material: 'clear', pull: false }) },
  /* 絞り込みチップ（Tabs）。横に送れるよう、指の横の動きはスクロールに渡す */
  /* 横に流れる箱（.chiprow）ではなく、その中の列（.chiptrack）に付ける。箱に付けると、送ったときにつまみが元の位置に残る */
  { sel: '.chiptrack', kind: 'lens', options: 'button[data-v]', role: 'radio', touch: 'pan-x' },
  /* 詳細のタブ（Tabs） */
  { sel: '.tabs .tabseg', kind: 'lens', options: '[data-act="tab"]' },
  /* シート（詳細・追加・設定・検索）：Dialog のガラス。下から上がってくる・指で引かれるので、縦に余裕を持った絵を使う */
  { sel: '.sheet > .card, #side > .card, .sheet .spotbox', kind: 'layer', look: 'pane',
    props: () => ({ material: 'clear', tint: SHEET_TINT, blur: SHEET_BLUR, swell: false, slack: { y: Math.round(Math.min(window.innerHeight || 800, 900)) }, optics: sheetOptics() }) },
  /* ライブラリは近くのガラスのボタンどうしを溶け合わせる。タイルは下をくぐるタブバーとだけ溶け合わせ、タイルどうしはくっつけない
     （apart：何十枚もつながって形が崩れるため）。タブバーは z-index が上なので、溶け合っても自分の地と縁を保つ（engine.js） */
  /* 一覧のタイルと上の帯（Card のガラス）。押すと光り、少しふくらむ。参加決定・内定・締切間近は、その色のガラスにする */
  { sel: '.row, .stripitem', kind: 'layer', look: 'tile', apart: 'tile',
    props: (el) => ({ material: 'clear', tint: CARD_DARK.tint, blur: 3, pull: false, except: TILE_EXCEPT, optics: { ...CARD_OPTICS, dark: { ...CARD_DARK, ...TILE_EDGE, tintColor: tileTint(el) } } }) },
  /* 記録のカード：一覧のタイルと同じ Card のガラスにそろえる。押せないので、ふくらみも光も無し */
  { sel: '.pcard', kind: 'layer', look: 'tile',
    props: (el) => ({ material: 'clear', tint: CARD_DARK.tint, blur: 3, pull: false, swell: false, except: TILE_EXCEPT, optics: { ...CARD_OPTICS, dark: { ...CARD_DARK, ...TILE_EDGE, tintColor: statTint(el) } } }) },
  /* ボタン（Button）：塗ったものは tinted、ほかは clear */
  { sel: '.big', kind: 'layer', look: 'button', props: (el) => (isAccent(el) ? { material: 'tinted' } : { ...PLAIN_BUTTON }) },
  { sel: '.sideclose, .gh', kind: 'layer', look: 'button', props: () => ({ ...PLAIN_BUTTON }) },
  /* 「取り消す」などのお知らせ（Toast のガラス） */
  { sel: '#toast', kind: 'layer', look: 'toast',
    props: () => ({ material: 'clear', tint: PANE_TINT, blur: PANE_BLUR, swell: false, slack: TOAST_SLACK, optics: paneOptics() }) },
  /* 「更新中…」の札（止まったガラスの小さな板） */
  { sel: '#stale', kind: 'layer', look: 'capsule', props: () => ({ material: 'clear', swell: false, optics: FIELD }) },
  /* 切り替えスイッチ（Switch） */
  { sel: 'input.sw', kind: 'switch' }
];

let mods = null;
let started = false;
let mo = null;
/** 付けたもの：要素 → [{ rule, handle, undo }] */
const mounted = new Map();

/** 選んでいる子（.on）の中へ、つまみの元になる板（data-glass-highlight）を移す。動いたら true */
function placeHighlight(root, rule) {
  const opts = root.querySelectorAll(rule.options);
  let on = null;
  for (let i = 0; i < opts.length; i++) if (opts[i].classList.contains('on')) { on = opts[i]; break; }
  let hl = root.querySelector(':scope [data-glass-highlight]');
  if (!on) { if (hl) { hl.remove(); return true; } return false; }
  if (!hl) { hl = document.createElement('span'); hl.setAttribute('data-glass-highlight', ''); hl.setAttribute('aria-hidden', 'true'); }
  if (hl.parentNode === on) return false;
  on.insertBefore(hl, on.firstChild);
  return true;
}

function mountLens(root, rule) {
  const opts = root.querySelectorAll(rule.options);
  const role = rule.role || 'tab';
  for (let i = 0; i < opts.length; i++) {
    if (!opts[i].hasAttribute('role')) { opts[i].setAttribute('role', role); opts[i].dataset.glassRole = '1'; }
    if (role === 'tab') opts[i].setAttribute('aria-selected', opts[i].classList.contains('on') ? 'true' : 'false');
    else opts[i].setAttribute('aria-checked', opts[i].classList.contains('on') ? 'true' : 'false');
  }
  placeHighlight(root, rule);
  if (rule.touch) root.dataset.glassTouch = rule.touch;
  root.dataset.glassLens = '';
  const handle = mods.lens.glassLens(root);
  /* アプリは .on を付け替えるだけなので、それを見て板を移し、つまみを滑らせる */
  const watch = new MutationObserver(() => {
    const o = root.querySelectorAll(rule.options);
    for (let i = 0; i < o.length; i++) {
      const sel = o[i].classList.contains('on') ? 'true' : 'false';
      if (role === 'tab') { if (o[i].getAttribute('aria-selected') !== sel) o[i].setAttribute('aria-selected', sel); }
      else if (o[i].getAttribute('aria-checked') !== sel) o[i].setAttribute('aria-checked', sel);
      if (!o[i].hasAttribute('role')) { o[i].setAttribute('role', role); o[i].dataset.glassRole = '1'; }
    }
    if (placeHighlight(root, rule)) handle.sync();
  });
  watch.observe(root, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
  return {
    handle,
    undo() {
      watch.disconnect();
      handle.destroy();
      const hl = root.querySelector('[data-glass-highlight]');
      if (hl) hl.remove();
      delete root.dataset.glassLens;
      delete root.dataset.glassTouch;
      root.querySelectorAll('[data-glass-role]').forEach((o) => { o.removeAttribute('role'); o.removeAttribute('aria-selected'); o.removeAttribute('aria-checked'); delete o.dataset.glassRole; });
    }
  };
}

function mountOne(el, rule) {
  let list = mounted.get(el);
  if (list && list.some((m) => m.rule === rule)) return;
  let m = null;
  if (rule.kind === 'layer') {
    el.setAttribute('data-glass-host', '');
    /* 板の下に貼り付くボタンや alone の部品は、近くのガラスと溶け合わせない（engine.js の cohere） */
    if (rule.alone || el.closest('.primary')) el.setAttribute('data-glass-alone', '');
    if (rule.apart) el.dataset.glassApart = rule.apart;
    if (rule.look) el.dataset.glassLook = rule.look;
    /* clear にしたボタンは、元の塗りに合わせた文字色（白い板の黒など）だと読めないので、CSS で白にそろえる。
       data-glass-tone はライブラリが自分で書き換えるので、別の印を使う */
    if (rule.look === 'button' && !isAccent(el)) el.setAttribute('data-glass-plain', '');
    const handle = mods.layer.glassLayer(el, rule.props(el));
    const unwire = rule.wire ? rule.wire(el, handle) : null;
    m = { rule, handle, undo() { if (unwire) unwire(); handle.destroy(); el.removeAttribute('data-glass-host'); el.removeAttribute('data-glass-alone'); delete el.dataset.glassApart; delete el.dataset.glassLook; el.removeAttribute('data-glass-plain'); } };
  } else if (rule.kind === 'lens') {
    m = { rule, ...mountLens(el, rule) };
  } else if (rule.kind === 'switch') {
    const handle = mods.sw.glassSwitch(el);
    m = { rule, handle, undo() { handle.destroy(); } };
  }
  if (!m) return;
  if (!list) mounted.set(el, (list = []));
  list.push(m);
}

/** root の中（root 自身も）で、表に合う部品に付ける */
export function mountGlass(root) {
  if (!mods || !root || root.nodeType !== 1) return;
  for (const rule of RULES) {
    if (root.matches(rule.sel)) mountOne(root, rule);
    const found = root.querySelectorAll(rule.sel);
    for (let i = 0; i < found.length; i++) mountOne(found[i], rule);
  }
}

/** 画面から外れた部品のガラスを外す（エンジンの見張り・canvas を残さない） */
function sweep() {
  for (const [el, list] of mounted) {
    if (el.isConnected) continue;
    for (const m of list) { try { m.undo(); } catch (e) { /* 消えた要素なので気にしない */ } }
    mounted.delete(el);
  }
}

function onMutations(records) {
  let removed = false;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const add = r.addedNodes;
    for (let j = 0; j < add.length; j++) if (add[j].nodeType === 1) mountGlass(add[j]);
    if (!removed) {
      const rem = r.removedNodes;
      for (let j = 0; j < rem.length; j++) if (rem[j].nodeType === 1) { removed = true; break; }
    }
  }
  if (removed) sweep();
}

/* スイッチの描き手（シェーダーの組み立て）は作るのに 0.1 秒ほどかかる。詳細を開いた瞬間に払わないよう、手の空いたときに先に作っておく */
function warmSwitch() {
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 300));
  idle(() => {
    import('../glass/controls/runtime.js').then((r) => r.getGlassRuntime()).catch(() => {});
  });
}

function begin(m) {
  mods = m;
  const style = document.createElement('style');
  style.id = 'glass-css';
  style.textContent = m.layer.GLASS_CSS || '';
  document.head.appendChild(style);
  document.documentElement.classList.add('glass-on');
  mountGlass(document.body);
  mo = new MutationObserver(onMutations);
  mo.observe(document.body, { childList: true, subtree: true });
}

/** テスト用：WebGL2 の無い所で、偽の部品（layer・lens・sw）を使って付け外しを確かめる */
export function startGlassWith(m) {
  started = true;
  begin(m);
}

/**
 * ガラスを始める。最初の表示が終わってから呼ぶ。描けない端末では何もしない（false を返す）。
 * 何度呼んでもよい。
 */
export function startGlass() {
  if (started) return Promise.resolve(!!mods);
  started = true;
  if (!glassAllowed()) return Promise.resolve(false);
  return Promise.all([
    import('../glass/engine.js'),
    import('../glass/glass-layer.js'),
    import('../glass/glass-lens.js'),
    import('../glass/glass-switch.js')
  ]).then(([engine, layer, lens, sw]) => {
    /* エンジンが作れない（WebGL2 が無い・作れなかった）なら、今の見た目のまま */
    if (!engine.getGlassEngine()) return false;
    begin({ engine, layer, lens, sw });
    warmSwitch();
    return true;
  }, (e) => {
    try { console.warn('glass', e); } catch (x) { /* 何もしない */ }
    return false;
  });
}

/** テスト用：付けたものを全部外す */
export function stopGlass() {
  if (mo) mo.disconnect();
  mo = null;
  for (const [, list] of mounted) for (const m of list) { try { m.undo(); } catch (e) { /* 何もしない */ } }
  mounted.clear();
  document.documentElement.classList.remove('glass-on');
  const st = document.getElementById('glass-css');
  if (st) st.remove();
  mods = null;
  started = false;
}

/** テスト用：今付いている部品の数 */
export function glassCount() {
  let n = 0;
  for (const [, list] of mounted) n += list.length;
  return n;
}
