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
 * 縁の線。どの板も iPhone の部品と同じく、上下の辺だけに細い光を置き、角を回りながらゆっくり消して、左右には出さない（hairline）。
 * まわりを映す帯（mirror）と縁の光（rim）は、縁だけが明るくなって枠に見えるので使わない。
 * 暗いガラスでは optics.dark が上に重なるので、dark にも同じ線を入れる。CSS で描く部品の線は app.css の --hair
 */
const HAIR = { borderColor: '#ffffff', borderAlpha: 0.8, borderWidth: 0.3 };
const EDGE = { ...HAIR, dark: HAIR, hairline: true, rim: 0, mirror: 0 };
/*
 * ライブラリの部品ごとの値（数字は各部品のファイルのまま。縁だけは上の EDGE にそろえる）。
 * CARD は glass-card.tsx、PANE は glass-dialog.tsx（Card のガラスをさらに曇らせたもの）、FIELD は glass-input.tsx
 */
const CARD_OPTICS = {
  ...EDGE, bendMode: 'radial', frostMix: 1, frostEdge: 1, saturation: 1.5, refraction: 1, bendDepth: 0.7, bendCurve: 12, dispersion: 0,
  magnify: 0, light: 0, cursorLight: false, shadow: 0
};
const CARD_DARK = { tintColor: '#262626', tint: 0.62, ...HAIR };
const PANE = { frostMix: 0.89, frostEdge: 1.15, bendDepth: 0.7, bendCurve: 12 };
const PANE_TINT = 0.6;
const PANE_BLUR = 10.25;
/** GlassCard が Dialog の値をまとめる形（glass-card.tsx の useMemo と同じ順で重ねる） */
const paneOptics = () => ({
  ...CARD_OPTICS, ...PANE,
  dark: { tintColor: '#000000', tint: PANE_TINT, ...HAIR }
});
const FIELD = {
  ...EDGE, inner: 0.25, reflection: 0.25, caustic: 0.25, saturation: 2, shadow: 1.74, shadowSoftness: 4.17, shadowOffset: 1.82, shadowFlush: true
};
/*
 * つまみの乗る溝（下のタブバー・上の区分・詳細のタブ）のふだんの色・濃さと、押した時の濃さ（deepenOnPress）。
 * ふだんはぼかさず、灰色を一律に重ねて後ろの文字の濃さだけを落とす（後ろの明るさは約 27% 残る）。ガラスの透けを残したまま文字が読める。
 * 押している間は 0.94 の暗い青にする。記録の灰色のカードの上でも、ガラスの下の色を暗い青にそろえる値。
 * 押した光は色を足さずに下の色を明るくするだけなので、ここが明るいと電気のような青に光る。
 */
const REST_COLOR = '#161616';
const REST_TINT = 0.73;
const TABS_TINT = 0.82;
const PRESS_TINT = 0.94;
const barOptics = (tint) => ({
  ...EDGE, rest: { color: REST_COLOR, tint, deep: PRESS_TINT },
  refraction: 1.17, dispersion: 0.14, clearBlurEdge: 1.2, bevel: 1.27, inner: 0.4, caustic: 0, saturation: 1.1
});
/** 離してから光が消えるまで濃さを保つ時間・元に戻すのにかける時間・離した知らせが来ないときにあきらめて戻す時間 */
const PRESS_HOLD_MS = 900;
const PRESS_FADE_MS = 700;
const PRESS_GIVE_UP_MS = 3000;
/** トーストは glass-toast.tsx の SLACK */
const TOAST_SLACK = { x: 96, y: 240, fixedWidth: true };

/*
 * 光の段（L1 / L2 / L3）。部品ごとに数字を書かず、どれかの段に乗せる。
 *   L1：いちばん手前の操作とナビゲーション（タブバー・区分・チップ・詳細のタブ・スイッチ・ボタン・お知らせ・札）。
 *       透け・曲がり・光・溶け合い・ばねを全部効かせる
 *   L2：シート・パネル・検索・確認（Dialog）の土台。よく曇らせて暗くし、色は足さない（saturation 1）。
 *       中の文字と L1 の部品が映える舞台にする
 *   L3：主役のカード（次の締切・上の帯・記録のカード）。曲がりを L1 より1段弱めて、ガラスの上にガラスが重なってもうるさくならないようにする
 * 繰り返し並ぶ一覧の行（.row・.coRow）はガラスにしない（CSS の平らな材質。app.css）
 */
/* 各層より手前にある部品。背景として写す必要がなく、それらのスクロールで下層のガラスが撮り直されないように外す */
const TOP_EXCEPT = '#toast, #stale, #busy';
const MENU_EXCEPT = '.dlgwrap, ' + TOP_EXCEPT;
const SHEET_EXCEPT = '.gmenu, .gneck, ' + MENU_EXCEPT;
const BAR_EXCEPT = '.sheet, ' + SHEET_EXCEPT;
const exceptAbove = (el) => (el.closest('.dlgwrap') ? TOP_EXCEPT : el.closest('.gmenu') ? MENU_EXCEPT : SHEET_EXCEPT);

const L1 = {
  /*
   * 塗っていないボタン。ライブラリの clear はぼかし無しなので、後ろの縁や線（カードの下の端・タイルのロゴ）が
   * くっきり曲がって映り、置き場所しだいでボタンの上と下で色が割れて見えた。すりガラスにして、どこに置いても同じ灰色にそろえる
   */
  button: (el) => ({ material: 'clear', tint: 0.82, blur: 8, optics: EDGE, except: el ? exceptAbove(el) : SHEET_EXCEPT }),
  /** 塗ったボタン（青など）。色をそのまま見せる。押してほしいので、上下だけの線（EDGE）は付けず、横の縁まで光らせて浮かせる */
  accent: () => ({ material: 'tinted' }),
  /*
   * 溝やまとまった操作の板（タブバー・区分・詳細のタブ）。指で引っぱられて伸びないようにする
   */
  /* 溝は決まった px、つまみは割合でふくらむので、そのままだと横に長い溝では左右の隙間だけが無くなる。同じ割合でふくらませる（even） */
  bar: (tint, extra) => ({ material: 'clear', pull: false, even: true, tint, optics: barOptics(tint), ...extra }),
  /** お知らせ（Toast）。ライブラリの Toast のまま */
  toast: () => ({ material: 'clear', tint: PANE_TINT, blur: PANE_BLUR, swell: false, slack: TOAST_SLACK, optics: paneOptics() }),
  /** 止まった小さな札（更新中のくるくる・取れなかった知らせ） */
  badge: () => ({ material: 'clear', swell: false, optics: FIELD })
};

/*
 * L2。シートは画面のほとんどをおおうので、Dialog の値のままだと後ろが透けすぎる。参加決定の緑のタイルが
 * 色を強める設定（saturation 1.5）で濃くなり、シート全体が緑がかって見えた。後ろは気配だけにして、色は足さない。
 * slackY は上下にどれだけ余裕を持って絵を撮るか（下から上がってくる・指で引かれるシートは画面の高さぶん）
 */
const L2_TINT = 0.84;
const L2_BLUR = 18;
const L2 = (slackY, except = SHEET_EXCEPT, viewport = false) => {
  const o = paneOptics();
  return { material: 'clear', tint: L2_TINT, blur: L2_BLUR, swell: false, atRest: true, slack: slackY ? (viewport ? { y: slackY, viewport: true } : { y: slackY }) : 0, except,
    optics: { ...o, saturation: 1, dark: { ...o.dark, tint: L2_TINT } } };
};
/* シートが上がってくる・引かれる分の余裕。DOM 挿入直後に window.innerHeight を読むと強制レイアウトになるためキャッシュする */
let cachedSlack = 0;
function updateSlack() { cachedSlack = Math.round(Math.min((typeof window !== 'undefined' && window.innerHeight) || 800, 900)); }
const sheetSlack = () => cachedSlack || (updateSlack(), cachedSlack);

/*
 * L3 のガラスが写さないもの。画面に貼り付く部品（上のチップの列・下のタブバーなど）はカードより手前にあるので、
 * 後ろとして写すのは見え方としても違う。写すと、スクロールでカードがその下をくぐるたびに撮り直しになり、スクロールが重くなる。
 * 一覧の行と隣のカードも写さない。行は押すと縮み、カードは押すとふくらむので、そのたびに近くのカードが撮り直しになる。
 * 詳細などのシートも写さない。写すと、シートを閉じたあともカードの中にシートの数字や明るさがしばらく残って、残像に見える。
 * 開いた一覧と確認のポップアップも、同じ理由で写さない
 */
const CARD_EXCEPT = '.row, .hero, .stripitem, .pcard, .chips, #tabbar, #stale, #toast, #busy, #sheet, #side, .sheet, .gmenu, .gneck, .dlgwrap';
/*
 * L3 の曲がり（refraction・bendDepth）は L1 より弱めて、手前の操作の部品が主役に見えるようにする
 */
/* L3 カードは CARD_EXCEPT で周囲・上層の要素をすべて外しているため背後にページの地（#050505）しか残らない。plainBackdrop で drawDom とスクロール監視を省く */
const L3 = () => ({
  material: 'clear', tint: CARD_DARK.tint, blur: 3, pull: false, swell: false, except: CARD_EXCEPT, plainBackdrop: true,
  optics: { ...CARD_OPTICS, refraction: 0.7, bendDepth: 0.55, saturation: 1.2, dark: CARD_DARK }
});

/*
 * 4段目：開いた一覧（選ぶ欄・日時のリール・会社名の候補）。ライブラリの Select は、首がちぎれたあと
 * Card のすりガラスに落ち着き、光は持たず、柔らかい影で浮かせる。
 * シートの上に重なるので、L2 と同じく後ろはよく曇らせ、色は足さない。中の文字が読めることを先にする
 */
const MENU_TINT = 0.8;
const MENU = () => {
  const o = paneOptics();
  return { material: 'clear', tint: MENU_TINT, blur: 14, swell: false, pull: false, atRest: true, except: MENU_EXCEPT,
    optics: { ...o, saturation: 1, dark: { ...o.dark, tint: MENU_TINT } } };
};
/*
 * つまみを引いて決める（Slide to Confirm）のつまみ。ふだんは白いすりガラスで、引いている間だけ透けて下の文字を曲げる。
 * 指で引くので、ボタンのように指を追って伸びる動き（pull）は切る。位置は dialog.js が動かして、そのたびに測り直させる
 */
const KNOB = () => ({ material: 'clear', tint: 0.86, blur: 6, pull: false, except: TOP_EXCEPT });
/** 進むボタン（Action Button）。矢印をしずくにして本体から離しておき、押すと本体に溶け込む */
const ACTION = (el, accent) => {
  /* 保存で描き直したとき（views/detail/paint.js が中身の動きを止めている）は、しずくも最初から離しておく。毎回くっついた形から離れ直すと、押していないのに動いて見える。
     止めているかは animationName で見る。まとめ書きの animation は、Safari だと none ではなく auto と返る */
  const pane = el.closest('.tab-pane');
  return { ...(accent ? L1.accent() : L1.button(el)), droplet: 'apart', settled: !!pane && pane.style.animationName === 'none' };
};
/* 押した瞬間にしずくを溶かす。押しかけて外へずらしたら離れたしずくに戻す */
function meltOnPress(el, handle) {
  const melt = () => handle.set({ droplet: 'merged' });
  const back = () => { if (!el.classList.contains('merging')) handle.set({ droplet: 'apart' }); };
  el.addEventListener('pointerdown', melt);
  el.addEventListener('pointercancel', back);
  el.addEventListener('pointerleave', back);
  el.addEventListener('click', melt);
  return () => {
    el.removeEventListener('pointerdown', melt);
    el.removeEventListener('pointercancel', back);
    el.removeEventListener('pointerleave', back);
    el.removeEventListener('click', melt);
  };
}

/*
 * 押したときだけガラスを濃くする。光（GLOW）は押してすぐ立ち上がり、0.2 秒ほど保ってから 1 秒ほどで消えるので、
 * 押した瞬間に濃くし、離してから光が消えるまで保ってから、ゆっくり元に戻す。速く戻すと、光が残っているうちに
 * 後ろが透けて白っぽくなる。濃さは毎フレーム読まれるだけなので、変えても撮り直しは起きない。
 * rest は離したあとに戻すふだんの濃さ（部品の props の tint と同じ値を渡す）
 */
function deepenOnPress(rest) {
  return (el, handle) => deepen(el, handle, rest);
}
function deepen(el, handle, rest) {
  let tint = rest, raf = 0, timer = 0, sent = rest;
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);
  const tween = (to, ms) => {
    cancelAnimationFrame(raf);
    const from = tint, t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      /* 終わりは目標の値をそのまま入れる。計算だと小数の誤差が残り、元の薄さに戻ったかの比べ（vis）が外れる */
      tint = k < 1 ? from + (to - from) * ease(k) : to;
      /* 見て分からないほどの変わり方では送らない。送るたびにガラスの描画が1コマ起きる */
      if (k >= 1 || Math.abs(tint - sent) >= 0.01) {
        sent = tint;
        handle.set({ tint });
      }
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };
  /*
   * 離した知らせは window で受ける（capture）。el だけで待つと、押したまま外へずらして離したときや、
   * 途中の要素が知らせを止めたときに届かず、濃いまま残る。窓を離れたときも戻す
   */
  let held = false;
  const unlisten = () => {
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
    window.removeEventListener('blur', up);
  };
  function up() {
    if (!held) return;
    held = false;
    unlisten();
    clearTimeout(timer);
    timer = setTimeout(() => tween(rest, PRESS_FADE_MS), PRESS_HOLD_MS);
  }
  /* 濃くするのは一気に。光は押したフレームから立ち上がるので、間に合わないと最初の一瞬だけ白っぽく光る */
  const down = () => {
    clearTimeout(timer); cancelAnimationFrame(raf); tint = PRESS_TINT; handle.set({ tint });
    /* 離した知らせがどこからも来なくても、しばらくしたら戻す */
    timer = setTimeout(up, PRESS_GIVE_UP_MS);
    if (held) return;
    held = true;
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
  };
  /* 裏に回ると rAF が止まり、戻す途中の濃さで残る。表に戻ったら一気に元の薄さにする */
  const vis = () => {
    if (document.hidden || held || tint === rest) return;
    clearTimeout(timer); cancelAnimationFrame(raf); tint = rest; handle.set({ tint });
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('lostpointercapture', up);
  document.addEventListener('visibilitychange', vis);
  return () => {
    clearTimeout(timer); cancelAnimationFrame(raf); unlisten();
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('lostpointercapture', up);
    document.removeEventListener('visibilitychange', vis);
  };
}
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
     その中を黒いつまみが動いて見えた。ふだんは薄く透けて後ろがにじむまま、光っている間だけ紺（CSS の --glass-tint）を
     濃くして、区分の切り替えと同じ青紫に光らせる（deepenOnPress） */
  /* レンズを先に付ける。GlassLayer の canvas は host の最初の子でないといけないので、あとから付けて先頭に置く */
  /*
   * 下のタブバーは画面に貼り付く一番手前の操作なので、下をくぐるカードとは溶け合わせない（alone）。
   * 溶け合うと、下の層は重なった所を空けて描くので、その穴をタブバーが写して中に黒い帯が出る
   */
  { sel: '#tabbar', kind: 'lens', options: '#tb-list,#tb-pass' },
  { sel: '#tabbar', kind: 'layer', look: 'bar', alone: true, wire: deepenOnPress(REST_TINT), props: () => L1.bar(REST_TINT, { except: BAR_EXCEPT }) },
  /* 区分の切り替え（Tabs）。下のタブバーと同じ形にそろえるため、溝もガラス1枚にする（レンズが先、理由はタブバーと同じ） */
  /* 色と濃さも下のタブバーと同じ。縁の線がほぼ無いので、地と同じ黒だと形が見えない */
  { sel: '#seg', kind: 'lens', options: 'button' },
  { sel: '#seg', kind: 'layer', look: 'bar', alone: true, wire: deepenOnPress(REST_TINT), props: () => L1.bar(REST_TINT, { except: BAR_EXCEPT }) },
  /* 絞り込みチップ（Tabs）。横に送れるよう、指の横の動きはスクロールに渡す */
  /* 横に流れる箱（.chiprow）ではなく、その中の列（.chiptrack）に付ける。箱に付けると、送ったときにつまみが元の位置に残る */
  { sel: '.chiptrack', kind: 'lens', options: 'button[data-v]', role: 'radio', touch: 'pan-x' },
  /*
   * 詳細のタブ（Tabs）。区分の切り替えと同じく溝もガラス1枚にする（レンズが先）。
   * シートの中なので、すぐ上の会社名や下の日付が強い屈折で枠の中に引き込まれて写る。すりガラスにして色だけ拾う
   */
  { sel: '.tabs .tabseg', kind: 'lens', options: '[data-act="tab"]' },
  { sel: '.tabs .tabseg', kind: 'layer', look: 'bar', alone: true, wire: deepenOnPress(TABS_TINT), props: () => L1.bar(TABS_TINT, { blur: 8, except: SHEET_EXCEPT }) },
  /* L2：下から上がってくる・指で引かれるシートはビューポート内を1回だけ撮って使い回す。縦に動かない右パネルと検索箱は slack 0 */
  { sel: '.sheet > .card', kind: 'layer', look: 'pane', props: () => L2(sheetSlack(), SHEET_EXCEPT, true) },
  { sel: '#side > .card, .sheet .spotbox', kind: 'layer', look: 'pane', props: () => L2(0, SHEET_EXCEPT) },
  /* L2：確かめるためのポップアップ（Dialog、5段目）。真ん中で少しふくらんで止まるだけなので、上下の余裕は要らない */
  { sel: '.dlg', kind: 'layer', look: 'pane', alone: true, props: () => L2(0, TOP_EXCEPT) },
  /* 4段目：開いた一覧（Popover・Dropdown Menu・Select の一覧・日時のリール） */
  { sel: '.gmenu', kind: 'layer', look: 'menu', alone: true, props: () => MENU() },
  /* L1：つまみを引いて決める（Slide to Confirm）のつまみ */
  { sel: '.slide-knob', kind: 'layer', look: 'knob', alone: true, props: () => KNOB() },
  /* L3：次の締切。並んでいる行や帯と動きをそろえるため、ふくらませない。近くのガラス（下をくぐるタブバーなど）とは溶け合わせない */
  { sel: '.hero', kind: 'layer', look: 'card', alone: true, props: () => L3() },
  /*
   * L3：上の帯。ライブラリの Card と同じく、指やマウスの下でふくらませない。ふくらんだガラスは当たり判定より大きく、
   * PC でカードの端にマウスを乗せると出たり入ったりして引っかかって見えた。押した手ごたえは CSS の縮みで返す
   */
  { sel: '.stripitem', kind: 'layer', look: 'card', alone: true, props: () => L3() },
  /* L3：記録のカード。押せないので、ふくらみも光も無し。色付きのカードの色は CSS の --glass-tint（app.css の --stat）から取る */
  { sel: '.pcard', kind: 'layer', look: 'card', alone: true, props: () => L3() },
  /*
   * L1：ボタン（Button）。塗ったものは tinted、ほかは clear。
   * ひとつで立つボタンは、近くのガラスと溶け合わせない（alone）。溶け合うと端が尖って形が崩れる。
   * いくつかを1枚にまとめたいときは .btngroup（Button Group）を使う
   */
  { sel: '.big:not(.actbtn)', kind: 'layer', look: 'button', alone: true, props: (el, accent) => (accent ? L1.accent() : L1.button(el)) },
  /* L1：進むボタン（Action Button）。矢印（data-glass-drop）がしずくとして離れ、押すと本体に溶け込む。1画面に1つだけ */
  { sel: '.big.actbtn', kind: 'layer', look: 'button', alone: true, wire: meltOnPress, props: (el, accent) => ACTION(el, accent) },
  { sel: '.sideclose, .gh', kind: 'layer', look: 'button', alone: true, props: (el) => L1.button(el) },
  /* 隣の区分の溝と同じ色と濃さで透かす。ふつうのボタンの灰色だと、並んだときにここだけ透けていない板に見える。
     後ろはいつもページの地だけなので、写さずに済ませる（シートの中をスクロールするたびに撮り直しになるため） */
  { sel: '.acct', kind: 'layer', look: 'button', alone: true, props: () => ({ ...L1.button(), tint: REST_TINT, blur: 0, except: BAR_EXCEPT, plainBackdrop: true }) },
  /* L1：まとまった操作はガラス1枚に（Button Group）。中のボタンは素のまま並べ、どれを押しても全体がふくらむ */
  { sel: '.btngroup', kind: 'layer', look: 'button', alone: true, props: (el) => L1.button(el) },
  /*
   * L1：「取り消す」などのお知らせ（Toast のガラス）と上の更新の札（止まったガラスの小さな板）。
   * 今はふくらまない設定なので溶け合いの対象外だが、ふくらむ設定に戻してもほかのガラスと溶けないように alone にしておく
   */
  { sel: '#toast', kind: 'layer', look: 'toast', alone: true, props: () => L1.toast() },
  { sel: '#stale', kind: 'layer', look: 'capsule', alone: true, props: () => L1.badge() },
  /* 切り替えスイッチ（Switch） */
  { sel: 'input.sw', kind: 'switch' }
];

let mods = null;
let started = false;
let mo = null;
let warmIdle = 0;
let warmTimer = 0;
/* 最後に触った・スクロールした時刻。その直後は予熱をしない */
let touchedAt = 0;
const TOUCH_KINDS = ['pointerdown', 'scroll', 'keydown'];
const TOUCH_REST_MS = 700;
function onTouched() { touchedAt = performance.now(); }
function cancelWarm() {
  TOUCH_KINDS.forEach((k) => document.removeEventListener(k, onTouched, true));
  if (warmIdle && typeof cancelIdleCallback === 'function') cancelIdleCallback(warmIdle);
  clearTimeout(warmTimer);
  warmIdle = 0;
  warmTimer = 0;
}
/* 初めて詳細やアカウントのシートを開くコマで、Canvas2D の日本語グリフ生成・フォント計測・SVG デコードが
   一気に 100ms 以上重ならないよう、起動後の空き時間に画面を3つの帯に分けて1回だけ小さく予熱する */
function scheduleWarmSnapshot(drawDom) {
  cancelWarm();
  if (typeof document === 'undefined' || !drawDom) return;
  const bands = 3;
  let step = 0;
  let c1 = null, c2 = null, ctx1 = null, ctx2 = null;
  TOUCH_KINDS.forEach((k) => document.addEventListener(k, onTouched, { capture: true, passive: true }));
  const release = () => {
    cancelWarm();
    if (c1) c1.width = c1.height = 0;
    if (c2) c2.width = c2.height = 0;
    c1 = c2 = ctx1 = ctx2 = null;
  };
  const next = (delay) => {
    if (typeof requestIdleCallback === 'function') warmIdle = requestIdleCallback(run, { timeout: delay });
    else warmTimer = setTimeout(run, delay);
  };
  const run = () => {
    warmIdle = 0;
    warmTimer = 0;
    if (!started || !mods || document.hidden || document.querySelector('#sheet .sheet')) { release(); return; }
    if (document.getElementById('splash')) {
      warmTimer = setTimeout(() => { warmTimer = 0; next(1000); }, 200);
      return;
    }
    /* 1つの帯で数十ms かかる。触っている最中に走ると指に付いてこなくなるので、手が止まるまで待つ */
    if (performance.now() - touchedAt < TOUCH_REST_MS) { warmTimer = setTimeout(() => { warmTimer = 0; next(1000); }, TOUCH_REST_MS); return; }
    const vw = window.innerWidth || 440;
    const vh = window.innerHeight || 900;
    const bh = Math.ceil(vh / bands);
    const y0 = step * bh;
    const y1 = Math.min(vh, y0 + bh);
    if (y0 >= vh) { release(); return; }
    const pw = Math.max(2, Math.ceil(vw * 0.5));
    const ph = Math.max(2, Math.ceil((y1 - y0) * 0.5));
    if (!c1) {
      c1 = document.createElement('canvas');
      c2 = document.createElement('canvas');
      ctx1 = c1.getContext('2d');
      ctx2 = c2.getContext('2d');
      if (!ctx1 || !ctx2) { release(); return; }
    }
    if (c1.width !== pw || c1.height !== ph) { c1.width = pw; c1.height = ph; c2.width = pw; c2.height = ph; }
    ctx1.setTransform(1, 0, 0, 1, 0, 0);
    ctx1.clearRect(0, 0, pw, ph);
    ctx1.setTransform(pw / vw, 0, 0, ph / Math.max(1, y1 - y0), 0, 0);
    try {
      drawDom(ctx1, document.body, {
        origin: { left: 0, top: y0 },
        region: { left: 0, top: y0, right: vw, bottom: y1 },
        skip: (el) => el.hasAttribute('data-glass-skip') || el.matches(SHEET_EXCEPT)
      });
      ctx2.drawImage(c1, 0, 0);
    } catch (e) { release(); return; }
    step++;
    if (step < bands) next(800);
    else {
      release();
      /* 予定タブや設定を初めて開くコマでスイッチ用 WebGL2 の生成（約 40ms）が止まらないよう、空き時間に予熱しておく */
      const warmSw = () => {
        warmIdle = 0;
        warmTimer = 0;
        if (!started || !mods || document.hidden) return;
        import('../glass/glass-switch.js').then((sw) => {
          if (!started || !mods) return;
          mods.sw = sw;
          return import('../glass/controls/runtime.js').then((rt) => {
            if (started && mods) return rt.getGlassRuntime();
          });
        }).catch(() => {});
      };
      if (typeof requestIdleCallback === 'function') warmIdle = requestIdleCallback(warmSw, { timeout: 1200 });
      else warmTimer = setTimeout(warmSw, 300);
    }
  };
  /* 起動幕が消え終わったあとの空き時間に始める */
  warmTimer = setTimeout(() => { warmTimer = 0; next(1500); }, 420);
}
/** 付けたもの：要素 → [{ rule, handle, undo }] */
const mounted = new Map();

/*
 * 画面に貼り付いたガラス（下のタブバー）は、ライブラリの作りでは自分が動いたり大きさが変わったりしたときしか
 * 後ろを撮り直さない。絞り込みや区分・記録の切り替えで後ろが入れ替わっても前の絵のままになり、消えた緑のタイルが
 * 縁に残ったり、記録に替えたのに一覧の黒い地のままで真っ黒に見えたりした。出入りの動きが終わってひと息ついた所で、
 * 一度だけ撮り直しを頼む（glass-measure はライブラリが用意している頼み方）。
 * 毎秒変わるカウントダウンでは頼まない（タブバーの後ろには無く、頼むと毎秒描き直すため）
 */
const PINNED = ['#tabbar'];
const PIN_SETTLE_MS = 160;
let pinTimer = 0;
let appMo = null;
function refreshPinned() {
  clearTimeout(pinTimer);
  pinTimer = setTimeout(() => {
    pinTimer = 0;
    const Ev = (typeof window !== 'undefined' && window.Event) || Event;
    for (const sel of PINNED) {
      const el = document.querySelector(sel);
      if (el && mounted.has(el)) el.dispatchEvent(new Ev('glass-measure'));
    }
  }, PIN_SETTLE_MS);
}
function inApp(n) {
  const e = n && (n.nodeType === 1 ? n : n.parentElement);
  return !!e && !!e.closest('#app') && !e.closest('.cd,[data-hero]');
}
function onSettleEvent(e) { if (inApp(e.target)) refreshPinned(); }
/* 付け外ししても撮り直さなくてよい印。ロゴが読めた印（rdy）と押した光（glow-a・glow-b）は、
   動きが終わったときの transitionend・animationend で撮り直すので、付けた瞬間には要らない。
   入場の印（enter・filt-in）も、外すのは動きが終わったあとなので見た目は変わらない。ここで撮り直すと、止まってだいぶたってからバーの中だけが変わる */
const QUIET_CLASSES = new Set(['rdy', 'glow-a', 'glow-b', 'enter', 'filt-in', 'filt-in-b']);
export function quietClassChange(r) {
  if (r.type !== 'attributes' || r.attributeName !== 'class' || r.oldValue == null) return false;
  const was = new Set(String(r.oldValue).split(/\s+/).filter(Boolean));
  const now = new Set(r.target.classList);
  for (const c of was) if (!now.has(c) && !QUIET_CLASSES.has(c)) return false;
  for (const c of now) if (!was.has(c) && !QUIET_CLASSES.has(c)) return false;
  return true;
}
function watchPinned() {
  appMo = new MutationObserver((rs) => { for (const r of rs) if (inApp(r.target) && !quietClassChange(r)) { refreshPinned(); return; } });
  appMo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  document.addEventListener('animationend', onSettleEvent, true);
  document.addEventListener('transitionend', onSettleEvent, true);
  /* スクロールは止まって 160ms たったところで1回だけ、縁に写す周りの絵を撮り直す */
  window.addEventListener('scroll', refreshPinned, { passive: true });
}
function unwatchPinned() {
  if (appMo) appMo.disconnect();
  appMo = null;
  document.removeEventListener('animationend', onSettleEvent, true);
  document.removeEventListener('transitionend', onSettleEvent, true);
  window.removeEventListener('scroll', refreshPinned);
  clearTimeout(pinTimer);
  pinTimer = 0;
}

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

/** 閉じた <details> の中身（<summary> 以外）は開くまで見えないので、ガラスを付けない */
function inClosedDetails(el) {
  const d = el.closest && el.closest('details:not([open])');
  return !!d && !el.closest('summary');
}

/* 全ルールのセレクタを1本にまとめ、DOM が足されるたびに21回見て回るのを1回に減らす */
const ALL_SEL = [...new Set(RULES.map((r) => r.sel))].join(',');

/*
 * el を載せている板と、その後ろの暗幕。開くときは薄い所から出てくるので、途中の濃さで写すと、
 * 暗くなる前の明るい画面がガラスに残り、止まったあとの撮り直しで段をつけて暗くなる。開ききった濃さで写させる
 */
function carriers(el) {
  const wrap = el.closest('.dlgwrap');
  const list = [el.closest('.sheet'), el.closest('.sheet > .card, .spotbox'), el.closest('.dlg'), wrap && wrap.querySelector('.dlgveil')];
  return list.filter((x) => x && x !== el);
}

/*
 * 板（詳細・追加・確認の小窓・開いた一覧）の上に乗るガラスは、乗っている板だけを写す。
 * ページ全体を写すと、スマホでは板を入れている箱（#sheet）の高さが0なので板が写らず、後ろの一覧がじかに透けて残る
 */
const PLATES = '.dlg, .gmenu, .spotbox, .sheet > .card, #side > .card';

function mountOne(el, rule, accentMap) {
  let list = mounted.get(el);
  if (list && list.some((m) => m.rule === rule)) return;
  if (inClosedDetails(el)) return;
  let m = null;
  if (rule.kind === 'layer') {
    const accent = rule.look === 'button' && rule.props.length >= 2
      ? (accentMap && accentMap.has(el) ? accentMap.get(el) : isAccent(el))
      : false;
    el.setAttribute('data-glass-host', '');
    /* alone の部品は、近くのガラスと溶け合わせない（engine.js の cohere） */
    if (rule.alone) el.setAttribute('data-glass-alone', '');
    if (rule.look) el.dataset.glassLook = rule.look;
    /* clear にしたボタンは、元の塗りに合わせた文字色（白い板の黒など）だと読めないので、CSS で白にそろえる。
       data-glass-tone はライブラリが自分で書き換えるので、別の印を使う */
    if (rule.look === 'button' && !accent) el.setAttribute('data-glass-plain', '');
    const props = rule.props(el, accent);
    const full = carriers(el);
    if (full.length) props.full = full;
    if (el.parentElement && el.parentElement.closest(PLATES)) props.backdrop = PLATES;
    const handle = mods.layer.glassLayer(el, props);
    const unwire = rule.wire ? rule.wire(el, handle) : null;
    m = { rule, handle, undo() { if (unwire) unwire(); handle.destroy(); el.removeAttribute('data-glass-host'); el.removeAttribute('data-glass-alone'); delete el.dataset.glassLook; el.removeAttribute('data-glass-plain'); } };
  } else if (rule.kind === 'lens') {
    m = { rule, ...mountLens(el, rule) };
  } else if (rule.kind === 'switch') {
    if (mods.sw) {
      const handle = mods.sw.glassSwitch(el);
      m = { rule, handle, undo() { handle.destroy(); } };
    } else {
      /* スイッチ（input.sw）は閉じた設定欄にしかないため、最初に必要になったときにだけ読み込む */
      let handle = null, dead = false;
      m = { rule, handle: null, undo() { dead = true; if (handle) handle.destroy(); } };
      import('../glass/glass-switch.js').then((sw) => {
        if (dead || !mods || !el.isConnected) return;
        mods.sw = sw;
        handle = sw.glassSwitch(el);
        m.handle = handle;
      }).catch(() => {});
    }
  }
  if (!m) return;
  if (!list) mounted.set(el, (list = []));
  list.push(m);
}

/** root の中（root 自身も）で、表に合う部品に付ける */
export function mountGlass(root) {
  if (!mods || !root || root.nodeType !== 1) return;
  if (root.tagName === 'CANVAS' || root.hasAttribute('data-glass-highlight')) return;
  if (inClosedDetails(root)) return;
  const targets = [];
  if (root.matches(ALL_SEL)) targets.push(root);
  const found = root.querySelectorAll(ALL_SEL);
  for (let i = 0; i < found.length; i++) targets.push(found[i]);
  if (!targets.length) return;
  /* 属性書き込み・canvas 挿入の前にボタンの色判定（getComputedStyle）をまとめて済ませ、ボタンごとにスタイルを計算し直さないようにする */
  const work = [];
  const accentMap = new Map();
  for (let i = 0; i < targets.length; i++) {
    const el = targets[i];
    if (inClosedDetails(el)) continue;
    const list = mounted.get(el);
    for (let r = 0; r < RULES.length; r++) {
      const rule = RULES[r];
      if (!el.matches(rule.sel)) continue;
      if (list && list.some((m) => m.rule === rule)) continue;
      work.push([el, rule]);
      if (rule.kind === 'layer' && rule.look === 'button' && rule.props.length >= 2 && !accentMap.has(el)) {
        accentMap.set(el, isAccent(el));
      }
    }
  }
  for (let i = 0; i < work.length; i++) mountOne(work[i][0], work[i][1], accentMap);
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

function onDetailsToggle(e) {
  const el = e.target;
  if (el && el.tagName === 'DETAILS' && el.open) mountGlass(el);
}

function begin(m) {
  mods = m;
  updateSlack();
  window.addEventListener('resize', updateSlack, { passive: true });
  const style = document.createElement('style');
  style.id = 'glass-css';
  style.textContent = m.layer.GLASS_CSS || '';
  document.head.appendChild(style);
  document.documentElement.classList.add('glass-on');
  mountGlass(document.body);
  mo = new MutationObserver(onMutations);
  mo.observe(document.body, { childList: true, subtree: true });
  document.body.addEventListener('toggle', onDetailsToggle, true);
  watchPinned();
}

/** テスト用：WebGL2 の無い所で、偽の部品（layer・lens・sw）を使って付け外しを確かめる */
export function startGlassWith(m) {
  started = true;
  begin(m);
}

/**
 * ガラスを始める。最初の表示が終わってから呼ぶ。描けない端末では何もしない（false を返す）。
 * 何度呼んでもよい。got は、もう読んである部品（engine・layer・lens・snapshot の順）。無ければここで読む。
 */
export function startGlass(got) {
  if (started) return Promise.resolve(!!mods);
  started = true;
  if (!glassAllowed()) return Promise.resolve(false);
  return (got ? Promise.resolve(got) : Promise.all([
    import('../glass/engine.js'),
    import('../glass/glass-layer.js'),
    import('../glass/glass-lens.js'),
    import('../glass/dom-snapshot.js')
  ])).then(async ([engine, layer, lens, snap]) => {
    /* エンジンが作れない（WebGL2 が無い・作れなかった）なら、今の見た目のまま */
    const eng = engine.getGlassEngine();
    if (!eng) return false;
    /* 並列シェーダーリンクが終わってから glass-on を付け、未描画の透明抜けを防ぐ */
    if (eng.ready && !(await eng.ready())) return false;
    if (!started) return false;
    begin({ engine, layer, lens, sw: null });
    scheduleWarmSnapshot(snap.drawDom);
    return true;
  }, (e) => {
    try { console.warn('glass', e); } catch (x) { /* 何もしない */ }
    return false;
  });
}

/** 描くと決まっているガラスを、次のコマを待たずに今描く。大きさは並べ終えたときに決まるので、そのあとで呼ぶ */
export function drawGlassNow() {
  if (mods && mods.engine) mods.engine.getGlassEngine().drawNow();
}

/** テスト用：付けたものを全部外す */
export function stopGlass() {
  cancelWarm();
  if (mo) mo.disconnect();
  mo = null;
  if (typeof window !== 'undefined') window.removeEventListener('resize', updateSlack);
  if (document.body) document.body.removeEventListener('toggle', onDetailsToggle, true);
  unwatchPinned();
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
