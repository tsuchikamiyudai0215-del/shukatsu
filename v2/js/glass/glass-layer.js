/* eslint-disable */
// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen — https://github.com/bilalgursen/liquid-glass 全文は同じフォルダの LICENSE にある。
// 就活ボードへの移植：Liquid Glass UI の glass-layer.tsx を React 抜きで動くようにしたもの。
// useEffect の本体はそのまま使い、React の殻（props・ref・<canvas>）だけを glassLayer() に置き換えた。
// 型は Node の stripTypeScriptTypes で外しただけ。見た目の数字は1つも変えていない。このアプリで使わない機能（しずくの列・脈打ち・動く中身の写し直し）は入れていない。
// 12か所だけ足した（「就活ボード：」の印）：
// 1. host の CSS の corner-shape が squircle なら、エンジンに squircle を渡す
//    （engine.js の uSquircle）。描けたあとの角を、描ける前の CSS の角と同じ連続曲線にするため。
// 2. 自分の内側のスクロールや except に含まれる上層のスクロール・画面外のガラスでは、背景の撮り直しを起こさない（onScroll / ignoresScroll）。
// 3. opacity: 0 で静止している非表示のガラス（#toast・#stale・シート下の #tabbar など）や .view-stash 配下は休止し、表示に戻ったときだけ起こす。
// 4. handle.set({ tint }) のように濃さだけ変える更新は、背景の再撮影・テクスチャ再転送を起こさずシェーダーの uniform だけを更新する（restyle）。
// 5. slack.viewport で固定シートの背景撮影をビューポート内に収め（772×4864 → 772×1728）、plainBackdrop で単色背景のみの L3 カードの drawDom を省略する。
// 6. 破棄時に canvas と page.canvas のサイズを 0 にして Canvas2D バッキングストアを即時解放し、tinted / plainBackdrop では page.canvas を作らない。
// 7. optics.hairline（縁の線を上下の辺だけの細い光にする）と optics.rest（ふだんの色。濃くするにつれて --glass-tint の色へ移す）を渡せる
// 8. settled：付けた瞬間から、しずく（droplet）が離れ終わった形で出す
// 9. atRest：動きながら出てくる板・一覧で、今の位置ではなく止まったときの位置で後ろの絵を写す
// 10. full：薄く出てくる途中の要素（自分の後ろの暗幕など）を、開ききったときの濃さで写す
// 11. ふくらまない板では、canvas の広がる中心を host の中心（transform-origin）に合わせる。広がりながら出る板で、canvas だけを CSS で広げるため
// 12. 暗幕のない atRest の板（一覧・リール）は、すぐ下のタブが押した色（data-glass-deep）でいるあいだだけ、元の色に戻るまで後ろの絵を写し直す
//
// 元の説明：
// GlassLayer — turns any positioned element (a button, a link, a pill) into liquid glass.
// Put it as the FIRST child of the host and mark the host with `data-glass-host`:
//
//   <a data-glass-host href="/start" className="… rounded-full px-6 h-12">
//     <GlassLayer material="clear" />
//     Get started <ArrowRight />
//   </a>
//
// The host keeps its own CSS look until the first glass frame is drawn, then the layer
// sets `data-glass-ready` and the host drops its background, border and shadow (the
// glass now draws them). Without WebGL2 nothing changes: the CSS look stays. Clear glass
// also sets `data-glass-tone="light" | "dark"` from the colour it ends up, for the text.
//
// Hover swells the glass with wobbly springs and press grows it (the host scales with it);
// `swell: false` keeps it still, as a card's glass is. `blur` frosts what clear glass shows.
// The gooey droplet: the host's direct child marked
// `data-glass-drop` sits at the end, and the glass separates around it (`apart`) or melts
// back into one body (`merged`). Switching between the two animates, and the glass swells
// once as it does under the pointer. With more than one such child (GlassSearch's layers) they
// Resize the host yourself, frame by frame (a spring on its height), and dispatch a
// `glass-measure` event on it each time: the glass measures again on its very next frame
// instead of waiting to be told the size changed.
// Hold the glass and drag away, and it comes after the pointer a little way, stretched along the
// pull, then swings back like gel when let go (PULL in engine.js): that is for buttons.
// `pull: false` keeps one in its place. The host is stretched with CSS, label
// included; the glass undoes that on its canvas and draws the stretch itself, so it stays a pill
// and bends what really lies behind it.
// MIT — https://github.com/bilalgursen/liquid-glass

import { drawAround, drawDom } from './dom-snapshot.js'

import {
  DESIGN_HEIGHT,
  PULL,
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  mixRgb,
  rgbCss,
  smooth,
  stepSpring,
  surfaceColorOf,
        } from './engine.js'

/** Size of the hover/press response. Matches the kit's Button. */
const PRESS_SCALE = 1.08
const HOVER_SCALE = 1.04
const HOVER_GROW = 0.08
const MAX_GROW_PX = 6
/** Gap between the separated droplet and the body, as a share of the height. */
const DROPLET_GAP = 0.25
/** A nod: the glass swells as if hovered for this long (seconds), then lets go. */
const NOD = 0.16
/** A droplet melting in: the glass nods once it is this far in (0–1 of the way out). */
const NOD_AT = 0.15
/** Already hovered, its hover swell is at rest: the nod pushes its width and height instead (per second). */
const NOD_KICK = { x: 24, y: 20 }
/**
 * Glass with room in its picture of the page (`slack`) that has come to rest away from where
 * the picture was taken takes one where it now is, `after` ms after it was last drawn. A
 * picture of the page is the most a frame of glass can cost, so none is taken while any such
 * glass still moves (a tile that has come to rest waits for the others), and no two glasses
 * take theirs on the same frame: `apart` ms lie between one and the next.
 */
const SETTLE = { after: 120, apart: 50 }
/** When the next of those pictures may be taken, and when glass with room in its picture last moved. */
let settleFrom = 0
let movedAt = 0
/**
 * Asks for a picture of the page once things have come to rest (SETTLE): `take` runs when no
 * glass with room in its picture still moves and no other glass has just taken its own. `hold`
 * is given the timer each time one is set, and 0 once `take` has run: clear it to call the
 * picture off.
 */
export function whenSettled(hold                         , take            ) {
  const settle = () => {
    const wait = Math.max(settleFrom, movedAt + SETTLE.after) - performance.now()
    if (wait > 0) return hold(window.setTimeout(settle, wait))
    settleFrom = performance.now() + SETTLE.apart
    hold(0)
    take()
  }
  hold(window.setTimeout(settle, SETTLE.after))
}
/**
 * Glass that grows frame by frame (`slack`: an accordion's tile opening) would get a canvas of a
 * new size on every one of those frames: a new backing store, new textures, and a box for the
 * page to lay out again. Its canvas grows by this many px at a time instead, upwards: the rows
 * it has to spare lie above the glass, clear. (Room above the start of a page is never scrolled
 * to, and the glass keeps its place from the canvas's bottom, where its pictures are anchored:
 * it is drawn the same to the pixel.)
 */
const GROW = 24

/** The CSS the glass relies on. ui/glass.js puts it on the page once. */
export const GLASS_CSS = `
/* Layered, so a utility class on the host (absolute, fixed) still wins over relative. */
@layer components{:where([data-glass-host]){position:relative;isolation:isolate}}
/* Unlayered on purpose: once the glass draws, it must beat the host's own fill utilities. */
/* No grey flash on a tap: the glass answers the press itself. */
[data-glass-host]{-webkit-tap-highlight-color:transparent}
[data-glass-host][data-glass-ready]{background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}
`

/**
 * host（位置を持つ要素）の先頭に canvas を足して、ガラスにする。
 * 返す set(props) で tint・blur・optics・droplet を変えられる（作り直さずに描き直す）。
 * destroy() で外す。WebGL2 が無ければ何もせず、host の CSS の見た目がそのまま残る。
 */
export function glassLayer(host, props = {}) {
  const {
    material = 'clear', droplet = 'none', tint = 0.6, blur = 0, backdrop, slack = 0, except,
    swell = true, pull = true, optics, plainBackdrop = false,
    // 就活ボード：つまみの乗る溝。中身と同じ割合でだけふくらませ、つまみとの隙間をどの向きも同じに保つ
    even = false,
    // 就活ボード：付けた瞬間から、しずくが離れ終わった形で出す
    settled = false,
    // 就活ボード：止まったときの位置（transform の入らない offsetLeft/Top）で後ろを写す
    atRest = false,
    // 就活ボード：開ききったときの濃さで写す要素の並び
    full,
  } = props
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.dataset.glassClean = ''
  canvas.style.cssText = 'position:absolute;z-index:-1;max-width:none;pointer-events:none;width:0;height:0'
  // 就活ボード：広がりながら出る板（css/app.css）。上に乗るガラスには、広がりきった大きさで写させる
  const grows = !swell && !plainBackdrop
  if (grows) canvas.dataset.glassGrows = ''
  host.insertBefore(canvas, host.firstChild)
  const canvasRef = { current: canvas }
  const dropletRef = { current: droplet }
  const roomX = Math.max(0, typeof slack === 'number' ? slack : (slack.x ?? 0))
  const roomY = Math.max(0, typeof slack === 'number' ? slack : (slack.y ?? 0))
  const viewportSlack = typeof slack === 'object' && !!slack.viewport
  const tuneRef = { current: { tint, blur, optics } }
  const pokeRef = { current: null }
  const restyleRef = { current: null }
  const nodRef = { current: null }
  let lastDroplet = droplet
  const cleanup = (() => {
    const canvas = canvasRef.current
    const host = canvas?.parentElement
    const ctx = canvas?.getContext('2d')
    const engine = getGlassEngine()
    if (!canvas || !host || !ctx || !engine) return

    const clear = material === 'clear'
    let w = 0
    let h = 0
    let hasDroplet = false
    /** The host's own corner radius in px; null = a pill. */
    let corner                = null
    /** Its four corners where they differ (top left, top right, bottom right, bottom left), in px; null = all `corner`. */
    let corners                                          = null
    // 就活ボード：角が CSS の corner-shape: squircle か（ピルは必ず false）
    let squircle = false
    let surface      = [1, 1, 1]
    // Colours come from the host's own CSS (rest, hover, selected…) and cross-fade.
    let color             = [
      [1, 1, 1],
      [1, 1, 1],
    ]
    let border                    = null
    /** Clear glass: opacity of the optional rim line (GlassOptics). */
    let borderAlpha = 1
    /** Clear glass: the tint ended up dark (optics.dark applies). */
    let darkGlass = false
    let restRgb = null
    let colorT = 1
    let unpaintable = false
    let sampled = false
    let pressed = false
    let hovered = false
    let ready = false
    const page = {
      // 就活ボード：背景撮影しない tinted や plainBackdrop では不要な Canvas2D バッファを作らない
      canvas: clear && !plainBackdrop ? document.createElement('canvas') : null,
      ctx: null                                   ,
      key: '',
      at: 0,
      stale: true,
      /** The surface colour the picture was last filled with. */
      fill: '',
      // Where the glass and the page were when the picture was taken, and what the walk found:
      // elements pinned to the viewport, and whether everything else scrolls as one piece.
      size: '',
      lx: 0,
      ly: 0,
      sx: 0,
      sy: 0,
      pinned: []             ,
      /** Those of them the glass touched when the picture was taken, the only ones painted into it, and where, measured from the glass's place then. */
      painted: []             ,
      pins: []                                                                  ,
      rigid: false,
      // A picture with room to spare (`slack`): how much each way (device px), the scale and offset
      // it was drawn at, and the part of the page it holds, measured from where the glass was.
      ex: 0,
      ey: 0,
      capTop: 0,
      capBot: 0,
      a: 1,
      d: 1,
      e: 0,
      f: 0,
      box: { left: 0, top: 0, right: 0, bottom: 0 },
      /** The size of the glass's canvas and the place the picture was read from, the last time it was. */
      read: '',
      /** A scroll asked for the frame being drawn: the page went by as one piece, nothing behind the glass changed. */
      scrolled: false,
      /** 就活ボード：ガラスの下を、ほかの箱の中身がスクロールで通った */
      passed: false,
      timer: 0,
      staleTimer: 0,
    }
    const press         = { x: 0, v: 0 }
    const growX         = { x: 0, v: 0 }
    const growY         = { x: 0, v: 0 }
    const scale         = { x: 1, v: 0 }
    // 就活ボード：settled なら、しずくを最初から離しておく（描き直しのたびに離れる動きを見せない）
    const drop         = { x: settled && droplet === 'apart' ? 1 : 0, v: 0 }
    /** How much the droplet is on its way in (0–1), eased: the bridge is held flat then (see the lens). */
    let closing = 0
    /** A nod: seconds left of a hover's swell alone (the droplet splitting off or melting in). */
    let nod = 0
    /** A nod asked for while the droplet is still on its way in: it plays once the two are one body. */
    let nodDue = false
    const playNod = () => {
      nodDue = false
      // Hovered, the hover swell is at rest already: its springs are pushed instead.
      if (hovered) {
        growX.v += NOD_KICK.x
        growY.v += NOD_KICK.y
      } else nod = NOD
    }
    // 就活ボード：広がりながら出る板の canvas に最後に書いた、広がる中心
    let pivotAt = ''
    // 就活ボード：host の広がる中心（host の左上から）と、それを読んだときの大きさ
    let pivot = null
    const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(w, 1)
    /** 就活ボード：つまみの乗る溝が、いまどれだけふくらんでいるか（横・縦）。すべるつまみ（glass-lens.js）も、これを読んで一緒にふくらむ */
    const zoomNow = () => [Math.max(0.5, scale.x) * (view.pulled?.sx ?? 1), Math.max(0.5, scale.x) * (view.pulled?.sy ?? 1)]
    let zoomed = '1 1'
    if (even) host.glassZoom = zoomNow
    /** 就活ボード：溝を押して離したあと、後ろの絵をこまめに写し直す終わりの時刻（ms） */
    let freshUntil = 0
    const view            = {
      canvas,
      ctx,
      dirty: true,
      visible: false,
      // What this glass is, for the light of a press (see GLOW in engine.ts): one that swells is a
      // button and takes the flash of a press; one that holds still (a card) is a surface.
      button: swell,
      // A button is pulled after the pointer that holds it (PULL); glass that holds still (a card) is not.
      pull: pull && swell,
      grow: 1,
      // 就活ボード：ふくらむのはガラスだけ。host を拡大すると、上の文字まで大きくなってずれる
      steady: true,
      step: (dt, still) => {
        if (still) {
          press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0
          drop.x = hasDroplet && dropletRef.current === 'apart' ? 1 : 0
          drop.v = 0
          closing = drop.x ? 0 : 1
          nod = 0
          nodDue = false
          scale.x = 1
          if (colorT !== 1) view.dirty = true
          colorT = 1
          return false
        }
        const nodding = nod > 0
        nod = Math.max(0, nod - dt)
        const hov = hovered || nodding ? 1 : 0
        // (A pointer that holds the glass to pull it keeps it pressed outside it too.)
        const down = pressed || (swell && view.held === true)
        const target = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1
        const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt)
        const b = stepSpring(growX, hov, SPRINGS.hoverX, dt)
        const c = stepSpring(growY, hov, SPRINGS.hoverY, dt)
        const d = stepSpring(scale, target, SPRINGS.press, dt)
        const apart = dropletRef.current === 'apart' && view.visible && !pressed
        const e = hasDroplet ? stepSpring(drop, apart ? 1 : 0, apart ? SPRINGS.dropletOut : SPRINGS.dropletIn, dt) : false
        closing = clamp(closing + (apart ? -1 : 1) * dt * 12)
        if (nodDue && (apart || drop.x < NOD_AT)) playNod()
        const fading = 1 - colorT > 0.004
        colorT = fading ? colorT + (1 - colorT) * Math.min(1, dt * 14) : 1
        return a || b || c || d || e || nodding || nodDue || fading
      },
      lens: (refresh) => {
        // 就活ボード：.view-stash（content-visibility: hidden）直下の要素は IO 更新前の1コマ目でも描画・計測しない
        if (host.closest('.view-stash')) return null
        if (refresh) {
          w = host.offsetWidth
          h = host.offsetHeight
          // The glass takes the host's corners (`rounded-lg`); round enough is a pill.
          const style = getComputedStyle(host)
          const pxOf = (rounding        ) => (rounding.endsWith('%') ? (Math.min(w, h) * parseFloat(rounding)) / 100 : parseFloat(rounding) || 0)
          const px = pxOf(style.borderTopLeftRadius)
          // 就活ボード：squircle の低いカードは、角が高さの半分に届いてもピルにしない（CSS は半分までの squircle で描くので、形がずれる）
          const sq = px < 400 && /superellipse\(2\)|squircle/.test(style.getPropertyValue('corner-top-left-shape'))
          corner = sq ? Math.min(px, w / 2, h / 2) : px >= Math.min(w, h) / 2 - 0.5 ? null : px
          // 就活ボード：CSS の角の形を読む（どちらのエンジンでも computed は superellipse(2)）。ピルは指数4にすると端が平たくなるので円のまま
          squircle = sq
          // A host whose corners differ (`rounded-t-2xl`) keeps each its own.
          const four                                   = [px, pxOf(style.borderTopRightRadius), pxOf(style.borderBottomRightRadius), pxOf(style.borderBottomLeftRadius)]
          corners = corner !== null && four.some((r) => Math.abs(r - px) > 0.01) ? four : null
          // The droplet: a direct child marked `data-glass-drop`, laid out by its owner at the end.
          const had = hasDroplet
          hasDroplet = dropletRef.current !== 'none' && [...host.children].some((c) => c.hasAttribute('data-glass-drop'))
          // Springs step before shapes are read: one more frame lets the droplet start moving.
          if (hasDroplet !== had) engine.wake()
          const s = engine.resolveColor(surfaceColorOf(host.parentElement))
          surface = [s[0], s[1], s[2]]
          if (clear) {
            const o = tuneRef.current.optics
            const luminance = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2]
            // Yours first; on a dark page, the dark glass's own colour before plain black.
            const custom = o?.tintColor || style.getPropertyValue('--glass-tint').trim() || (luminance > 0.5 ? '' : (o?.dark?.tintColor ?? ''))
            const t = custom ? engine.resolveColor(custom) : null
            const tc      = t ? [t[0], t[1], t[2]] : luminance > 0.5 ? [1, 1, 1] : [0, 0, 0]
            // Light or dark glass: lets the host pick a readable text colour (data-[glass-tone=…]:).
            const tone = 0.2126 * tc[0] + 0.7152 * tc[1] + 0.0722 * tc[2] > 0.5 ? 'light' : 'dark'
            if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone
            darkGlass = tone === 'dark'
            color = [tc, tc]
            const rc = o?.rest ? engine.resolveColor(o.rest.color) : null
            restRgb = rc ? [rc[0], rc[1], rc[2]] : null
            // An optional line just inside the rim.
            const line = darkGlass ? { ...o, ...o?.dark } : o
            const bc = line?.borderColor && (line.borderAlpha ?? 0) > 0 ? engine.resolveColor(line.borderColor) : null
            border = bc ? [[bc[0], bc[1], bc[2]], [bc[0], bc[1], bc[2]]] : null
            borderAlpha = bc ? clamp((line?.borderAlpha ?? 0) * bc[3]) : 1
            colorT = 1
            sampled = true
          } else {
            // Read the host's own fill and border with the glass briefly lifted.
            const had = 'glassReady' in host.dataset
            const transition = host.style.transition
            host.style.transition = 'none'
            if (had) delete host.dataset.glassReady
            const st = getComputedStyle(host)
            const fill = engine.resolveColor(st.backgroundColor)
            const bw = st.borderTopStyle === 'solid' ? parseFloat(st.borderTopWidth) || 0 : 0
            const bc = engine.resolveColor(st.borderTopColor)
            const cannot = st.backgroundImage !== 'none' || (st.borderTopStyle !== 'solid' && st.borderTopStyle !== 'none')
            if (had) {
              host.dataset.glassReady = ''
              void getComputedStyle(host).backgroundColor
            }
            host.style.transition = transition
            const next = mixRgb(surface, [fill[0], fill[1], fill[2]], fill[3])
            const nextBorder             = bw > 0 && bc[3] > 0.02 ? mixRgb(next, [bc[0], bc[1], bc[2]], bc[3]) : null
            unpaintable = cannot || (fill[3] < 0.02 && !nextBorder)
            const now = sampled ? mixRgb(color[0], color[1], colorT) : next
            const nowBorder = sampled && border ? mixRgb(border[0], border[1], colorT) : (nextBorder ?? next)
            const changed = sampled && (now.some((v, i) => Math.abs(v - next[i]) > 0.004) || !!border !== !!nextBorder)
            color = [now, next]
            border = nextBorder ? [nowBorder, nextBorder] : null
            colorT = changed ? 0 : 1
            sampled = true
            if (changed) engine.wake()
          }
        }
        if (w < 2 || h < 2) return null
        if (unpaintable) {
          if (ready) {
            ready = false
            delete host.dataset.glassReady
          }
          return null
        }
        // 就活ボード：host は拡大しないので、押した・乗せた分は、ここでガラスの大きさにする
        const p = clamp(press.x, -0.12, 1.15)
        const most1 = Math.min(PRESS_SCALE, maxScale())
        const k = even ? Math.max(0.5, scale.x) : lerp(1, most1, p)
        const grow = even ? 0 : h * HOVER_GROW
        const t = hasDroplet ? clamp(drop.x, 0, 1.06) : 0
        const pull = h * (1 + DROPLET_GAP) * t
        const hy = (h / 2) * k + grow * growY.x
        // Swollen, the droplet's end sits a little off the body's. It joins it as the two
        // become one, or the end would jump when the droplet goes (the spring's last
        // ripple brings it back for a moment).
        const dropX = (w / 2 - h / 2) * k + grow * lerp(growX.x - growY.x, growX.x * 0.5, smooth(0, 0.15, t))
        // The canvas keeps 8px beside the glass and 10px above it, and more whenever the glass
        // swells past that (a push while it is already swollen): its end is never cut off.
        // 就活ボード：いちばんふくらんだ形の分を、初めから空けておく。動くあいだに canvas の大きさが変わると、毎コマ作り直しになって重い
        const mostK = swell ? lerp(1, most1, 1.15) : k
        const mostGrow = swell ? grow * 1.15 : grow * growX.x
        const reach = Math.max((w / 2) * mostK + mostGrow, t > 0.001 ? dropX + hy : 0)
        const reachY = Math.max((h / 2) * mostK + mostGrow, hy)
        // A pull stretches the glass alone (the host is not scaled): it stays a pill with round ends,
        // as long and as thin as the pull makes it, and bends what really lies behind it.
        const px = view.pulled?.sx ?? 1
        const py = view.pulled?.sy ?? 1
        // Room for the longest a pull can make it, taken once: a canvas that changed size on
        // every frame of a pull would be painted from scratch each time.
        const most = px === 1 && py === 1 ? 0 : Math.max(w, h) <= PULL.smallUntil ? PULL.smallStretchMax : PULL.stretchMax
        // A drop shadow tuned softer or further than the kit's own (GlassOptics) needs more room
        // below and beside the glass; the kit's own keeps the room it always had.
        const tuned = tuneRef.current.optics
        const cast = (tuned?.shadow ?? 1) > 0
        const softly = (swell ? 34 : 34 * 0.6) * Math.max(0.05, tuned?.shadowSoftness ?? 1) * 1.5
        const below = ((swell ? 22 : 22 * 0.5) * Math.max(0, tuned?.shadowOffset ?? 1) * 1.6 + softly) / DESIGN_HEIGHT
        const beside = cast && (tuned?.shadowSoftness ?? 1) > 1 ? Math.ceil((h * softly) / DESIGN_HEIGHT) + 8 : 0
        const padX = Math.max(8, Math.ceil(reach * (1 + most) - w / 2 + 2), beside)
        const above = Math.max(10, Math.ceil(reachY * (1 + most) - h / 2 + 2), Math.ceil(beside / 3))
        // Below the glass the canvas keeps room for its drop shadow. Glass that casts none (a card:
        // its shadow is CSS) needs no more there than above it, and a canvas that much smaller is
        // that much less to paint, upload, shade and copy on every frame.
        const padBottom = !cast ? above : Math.round(h * Math.max(0.8, below + 0.08) + 4) + (beside ? 8 : 0)
        // Glass that grows keeps its canvas to steps of GROW: the rest of a step is spare room above it.
        const padTop = above + (roomX > 0 || roomY > 0 ? (GROW - ((Math.ceil(h) + above + padBottom) % GROW)) % GROW : 0)
        if (grows && (!pivot || pivot.w !== w || pivot.h !== h)) {
          const [x, y] = getComputedStyle(host).transformOrigin.split(' ').map(parseFloat)
          pivot = { w, h, x: x >= 0 ? x : w / 2, y: y >= 0 ? y : h / 2 }
        }
        const origin = pivot ? `${padX + pivot.x}px ${padTop + pivot.y}px` : ''
        if (origin !== pivotAt) canvas.style.transformOrigin = pivotAt = origin
        // 就活ボード：上に乗るつまみ（平らな板）も、溝と同じ割合でふくらませる（css/app.css の data-glass-highlight）
        if (even) {
          const zoom = zoomNow().map((v) => (Math.abs(v - 1) < 5e-4 ? '1' : v.toFixed(4))).join(' ')
          if (zoom !== zoomed) {
            zoomed = zoom
            if (zoom === '1 1') host.style.removeProperty('--glass-zoom')
            else host.style.setProperty('--glass-zoom', zoom)
            host.glassZoomed?.()
          }
        }
        const rect = host.getBoundingClientRect()
        const pc = clamp(press.x)
        const unit = (h / DESIGN_HEIGHT) * Math.max(0.5, scale.x)
        const bevel = lerp(DESIGN_HEIGHT * 0.42, 62, pc)
        // Square corners swell with the glass.
        const radius = corner === null ? 999 : corner * (hy / (h / 2))
        const each = corners ? (corners.map((r) => r * (hy / (h / 2)))                                    ) : undefined
        const { tint, blur, optics: o } = tuneRef.current
        // The engine scales the shadow with the light too; divide it back out, so they tune apart.
        const strength = Math.max(clamp(o?.light ?? 1, 0, 3), 1e-4)
        // The gooey bridge opens as the droplet leaves and closes once it has snapped.
        const bridge = h * 0.34 * py * smooth(0, 0.15, t) * (1 - smooth(0.8, 1, t))
        // On its way in, the droplet ends up inside the body's end, and a bridge that soft would
        // swell that end past the body (it grew, then shrank as the droplet went). There the
        // bridge only fills the dip between the two: the end stays as tall as the rest.
        const dip = Math.hypot(hy * py, (pull * k * px) / 2) - hy * py
        return {
          // The canvas is placed against the padding box; the glass is measured on the border box.
          left: -padX - host.clientLeft,
          top: -padTop - host.clientTop,
          width: w + 2 * padX,
          height: h + padTop + padBottom,
          unit,
          cx: padX + w / 2,
          cy: padTop + h / 2,
          hx: ((w / 2 - pull / 2) * k + grow * growX.x) * px,
          hy: hy * py,
          radius,
          corners: each,
          squircle,
          bodyX: (-pull / 2) * k * px,
          droplet:
            t > 0.001
              ? {
                  x: dropX * px,
                  r: hy * py,
                  k: lerp(bridge, Math.min(bridge, 4 * dip), closing),
                }
              : undefined,
          // Shading bands deeper than a square corner would meet in diagonal seams: the bevel
          // stays within the corner, and the bend keeps the depth it has on a pill.
          bevel: (corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2)) * Math.max(0.05, o?.bevel ?? 1),
          band: corner === null || hasDroplet ? undefined : bevel * 0.35 * Math.max(0.05, o?.bendDepth ?? 1),
          shadow: (0.12 * lerp(0.55, 1, pc) * Math.max(0, o?.shadow ?? 1)) / strength,
          shadowSoftness: 34 * lerp(0.6, 1, pc) * Math.max(0.05, o?.shadowSoftness ?? 1),
          shadowOffset: 22 * lerp(0.5, 1, pc) * Math.max(0, o?.shadowOffset ?? 1),
          shadowFlush: o?.shadowFlush,
          strength,
          tune: o && {
            rim: o.rim,
            rimWidth: o.rimWidth,
            fresnel: o.fresnel,
            inner: o.inner,
            reflection: o.reflection,
            caustic: o.caustic,
            mirror: o.mirror,
            hairline: o.hairline,
            bendCurve: o.bendCurve,
            bendDepth: o.bendDepth,
            saturation: o.saturation,
            frostEdge: o.frostEdge,
          },
          // 就活ボード：ふだんの色（optics.rest）から、濃くするにつれて --glass-tint の色へ移す
          color: restRgb ? mixRgb(restRgb, color[1], clamp((tint - o.rest.tint) / (o.rest.deep - o.rest.tint))) : mixRgb(color[0], color[1], colorT),
          border: border ? mixRgb(border[0], border[1], colorT) : undefined,
          borderAlpha: clear ? borderAlpha : undefined,
          borderWidth: clear ? o?.borderWidth : undefined,
          surface,
          edgeClear: 0.2,
          cursorLight: o?.cursorLight ?? true,
          pointerLight: true,
          // What the rim of clear glass mirrors: the page around it. Tinted glass mirrors nothing.
          reflection: !clear ? undefined : {
            height: h,
            paint: (around, reach) => {
              const r = host.getBoundingClientRect()
              const box = { left: r.left + (r.width - w) / 2 - padX, top: r.top + (r.height - h) / 2 - padTop, width: w + 2 * padX, height: h + padTop + padBottom }
              drawAround(around, (backdrop ? host.closest(backdrop) : null) ?? document.body, box, reach, {
                skip: (el) => el === host || el.hasAttribute('data-glass-skip') || (!!except && el.matches(except)),
                onStale: dirty,
              })
            },
          },
          refraction: clear
            ? {
                paint: (back) => {
                  back.translate(padX, padTop)
                  const fill = rgbCss(surface)
                  const recoloured = fill !== page.fill
                  page.fill = fill
                  back.fillStyle = fill
                  back.fillRect(-padX, -padTop, w + 2 * padX, h + padTop + padBottom)
                  const target = back.canvas
                  // 就活ボード：背後にページの地しか残らないカード（L3）は単色塗りだけで完結させ、drawDom と page.canvas を省く
                  if (plainBackdrop) {
                    const read = `${target.width}:${target.height}`
                    const resized = read !== page.read
                    page.read = read
                    return recoloured || resized
                  }
                  const r = host.getBoundingClientRect()
                  // 就活ボード：動きながら出てくる板は、止まったときの位置で写す。動いている間は写し直さないので、今の位置で写すと、
                  // 画面の外にあった所が真っ黒だったり、少しずれた絵だったりして、止まった瞬間に1コマで変わる。
                  // position: fixed の要素は offsetParent が無く、offsetLeft/Top が画面の左上からの位置になる
                  const base = !atRest ? null : host.offsetParent ? host.offsetParent.getBoundingClientRect() : { left: 0, top: 0 }
                  const lx = base ? base.left + host.offsetLeft : r.left + (r.width - w) / 2
                  const ly = base ? base.top + host.offsetTop : r.top + (r.height - h) / 2
                  const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(scrollX)}:${Math.round(scrollY)}`
                  const now = performance.now()
                  if (!page.ctx) page.ctx = page.canvas.getContext('2d')
                  const region = { left: lx - padX, top: ly - padTop, right: lx + w + padX, bottom: ly + h + padBottom }
                  // How far the glass has gone over the page since the picture was taken.
                  const dx = lx - page.lx + scrollX - page.sx
                  const dy = ly - page.ly + scrollY - page.sy
                  // Scrolling with the page, the glass keeps the same page behind it: the picture it has
                  // is still right. Not when something in it moves by itself, or is pinned to the
                  // viewport (a sticky header) and is in what the glass reads: in the page as it is
                  // now, or in the picture, where it was painted when that was taken.
                  // Without a scroll since, what is pinned is as still as the rest of the page: the
                  // picture is only short of a pinned element the glass has come to since (it holds
                  // those the glass touched when it was taken, and no other).
                  const touching = page.pinned.filter((el) => {
                    // 就活ボード：画面から抜けた・退避中（.view-stash）の固定要素に getBoundingClientRect を呼ぶと
                    // content-visibility: hidden の裏枠まで再レイアウトが走る（記録タブで 35.5ms）ため除外する
                    if (!el.isConnected || el.closest('.view-stash')) return false
                    const b = el.getBoundingClientRect()
                    return b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom
                  })
                  const still =
                    scrollX === page.sx && scrollY === page.sy
                      ? touching.every((el) => page.painted.includes(el))
                      : page.rigid && !touching.length && !page.pins.some((b) => b.right > dx - padX && b.left < dx + w + padX && b.bottom > dy - padTop && b.top < dy + h + padBottom)
                  const rides = still && page.size === `${target.width}:${target.height}` && Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05
                  // A picture taken with room to spare (`slack`) still holds the page behind glass that
                  // has moved or grown since, as long as all the glass reads lies inside it: the same
                  // picture is read from where the glass now is. Under the same terms as a scroll.
                  // The page is still (that is what `slack` says), so the picture's age is not held
                  // against it: glass asked to draw again where it already was reads the one it has.
                  const at = back.getTransform()
                  const moved = key !== page.key
                  const vh = window.innerHeight || 900
                  // 就活ボード：viewportSlack では画面内に見えている範囲だけ page.canvas に収まっていれば再利用できる
                  const holdsY = viewportSlack
                    ? page.capBot > page.capTop &&
                      Math.max(region.top, -padTop) >= page.capTop - (scrollY - page.sy) - 0.05 &&
                      Math.min(region.bottom, vh + padBottom) <= page.capBot - (scrollY - page.sy) + 0.05
                    : dy - padTop > page.box.top - 0.05 && dy + h + padBottom < page.box.bottom + 0.05
                  // (A twentieth of a px either way, as a scroll is given: glass with no room one way has not moved that way.)
                  const holds =
                    (viewportSlack ? page.capBot > page.capTop : page.ex + page.ey > 0) &&
                    still &&
                    at.a === page.a &&
                    at.d === page.d &&
                    dx - padX > page.box.left - 0.05 &&
                    dx + w + padX < page.box.right + 0.05 &&
                    holdsY
                  const byScroll = page.scrolled
                  page.scrolled = false
                  // The page is re-painted when the glass moves over it, and at most every 120 ms otherwise.
                  // Not while the page scrolls and the glass rides along (`carried`): nothing behind it
                  // changes then, and a picture every 120 ms of a scroll is a hitch every 120 ms on a
                  // phone. It takes one once the scroll has ended instead, for what the scroll brought in.
                  // (Glass inside its picture takes the next one where it comes to rest, or at once
                  // when the colour of the page itself has changed: a theme.)
                  const aged = now - page.at > 120
                  const carried = rides && byScroll
                  // 就活ボード：閉じる途中（.sheet.out・.gmenu.closing・.dlgwrap.out）のガラスは直前の背景絵をそのまま使って抜け、
                  // スライドアウト中に毎フレーム drawDom が走らないようにする
                  const closingOut = !!page.size && !!host.closest('.sheet.out, .gmenu.closing, .dlgwrap.out')
                  // 就活ボード：1px も動いていない（rides）ガラスが、押した膨らみ（moving）だけで
                  // 120ms ごとに drawDom を繰り返すのを防ぐ。背景変化は glass-measure / onScroll / テーマ変化で反映する
                  // タブを押すと後ろの一覧が入れ替わるので、離してしばらくは写し直す。あとでまとめて写すと、透けて見える絵が1コマで替わる
                  const swapping = even && now < freshUntil && now - page.at > 40 && !carried
                  const again = !closingOut && !!page.ctx && (page.stale || recoloured || swapping || (!holds && ((moved && !rides) || (aged && (!rides || page.passed) && !carried))))
                  clearTimeout(page.timer)
                  page.timer = 0
                  if (page.ctx && again) {
                    clearTimeout(page.staleTimer)
                    page.staleTimer = 0
                    page.stale = false
                    page.passed = false
                    page.key = key
                    page.at = now
                    page.size = `${target.width}:${target.height}`
                    page.lx = lx
                    page.ly = ly
                    page.sx = scrollX
                    page.sy = scrollY
                    const capTop = viewportSlack ? Math.max(region.top - roomY, -padTop) : region.top - roomY
                    const capBot = viewportSlack ? Math.min(region.bottom + roomY, vh + padBottom) : region.bottom + roomY
                    const ex = Math.round(roomX * at.a)
                    const ey = Math.round((region.top - capTop) * at.d)
                    page.ex = ex
                    page.ey = ey
                    page.capTop = capTop
                    page.capBot = capBot
                    page.a = at.a
                    page.d = at.d
                    page.e = at.e
                    page.f = at.f
                    page.box = { left: -padX - roomX, top: -padTop - roomY, right: w + padX + roomX, bottom: h + padBottom + roomY }
                    const reach = { left: region.left - roomX, top: capTop, right: region.right + roomX, bottom: capBot }
                    const pw = target.width + 2 * ex
                    const ph = viewportSlack ? Math.max(2, Math.round((capBot - capTop) * at.d)) : target.height + 2 * ey
                    if (page.canvas.width !== pw || page.canvas.height !== ph) {
                      page.canvas.width = pw
                      page.canvas.height = ph
                    }
                    const pc2 = page.ctx
                    pc2.setTransform(1, 0, 0, 1, 0, 0)
                    pc2.clearRect(0, 0, page.canvas.width, page.canvas.height)
                    pc2.setTransform(at.a, at.b, at.c, at.d, at.e + ex, at.f + ey)
                    const found = { pinned: []             , touched: false, loose: false }
                    drawDom(pc2, (backdrop ? host.closest(backdrop) : null) ?? document.body, {
                      origin: { left: lx, top: ly },
                      region: reach,
                      // 就活ボード：viewportSlack では画面内の固定・sticky 要素もまとめて写し込み、スライド中に still が外れないようにする
                      pinnedIn: viewportSlack ? reach : region,
                      skip: (el) => el === host || el.hasAttribute('data-glass-skip') || (!!except && el.matches(except)),
                      full,
                      onStale: () => retake(32),
                      found,
                    })
                    // 就活ボード：タブを押してすぐ一覧を開くと、押した青紫が写り、タブの色が戻ったあとも一覧の後ろに残る。
                    // 戻りきるまで少しずつ写し直す。1回で差し替えると、青紫が1コマでパッと消えて見える。
                    // 暗幕のある板（full）は、暗くて青紫が見えない。下のバーの「＋」で開くたびに写し直すと重いので外す
                    if (atRest && !full) for (const el of document.querySelectorAll('[data-glass-deep]')) {
                      if (el === host || (except && el.closest(except))) continue
                      const r = el.getBoundingClientRect()
                      if (r.right > reach.left && r.left < reach.right && r.bottom > reach.top && r.top < reach.bottom) { retake(120); break }
                    }
                    page.pinned = found.pinned
                    page.rigid = !found.loose
                    page.painted = []
                    page.pins = []
                    const pinArea = viewportSlack ? reach : region
                    for (const el of found.touched ? found.pinned : []) {
                      const b = el.getBoundingClientRect()
                      if (!(b.width > 0 && b.height > 0 && b.right > pinArea.left && b.left < pinArea.right && b.bottom > pinArea.top && b.top < pinArea.bottom)) continue
                      page.painted.push(el)
                      page.pins.push({ left: b.left - lx, top: b.top - ly, right: b.right - lx, bottom: b.bottom - ly })
                    }
                  }
                  back.save()
                  back.setTransform(1, 0, 0, 1, 0, 0)
                  // Whole device pixels: the picture is not resampled on the way.
                  const kept = holds && !again
                  const ox = kept ? -Math.round(page.ex + page.a * dx + page.e - at.e) : -page.ex
                  const oy = kept
                    ? viewportSlack
                      ? Math.round((page.capTop - region.top - (scrollY - page.sy)) * at.d)
                      : -Math.round(page.ey + page.d * dy + page.f - at.f)
                    : -page.ey
                  back.drawImage(page.canvas, ox, oy)
                  back.restore()
                  // Away from where the picture was taken, or asked to draw again with one that has
                  // aged: once the glass has been still for a moment it takes a picture of its own,
                  // where it rests. One glass at a time (SETTLE). A scroll is no reason for glass with
                  // room in its picture (the page is still by its own word); other glass that a scroll
                  // carried along takes one picture after it.
                  // 就活ボード：atRest で静止位置の絵をすでに保持し 1px も動いていない（rides）ときは、
                  // 押した光などの再描画のたびに whenSettled で背景を撮り直す必要がない
                  if (!closingOut && (kept ? !rides || (!atRest && !byScroll && now - page.at > SETTLE.after) : carried && aged && !again)) {
                    whenSettled(
                      (timer) => (page.timer = timer),
                      () => {
                        page.stale = true
                        view.repaint = true
                        engine.wake()
                      },
                    )
                  }
                  // The same picture of the page, read from the same place as last time: the engine keeps its texture.
                  const read = `${target.width}:${target.height}:${ox}:${oy}`
                  const shifted = read !== page.read
                  page.read = read
                  if (kept && shifted) movedAt = now
                  return again || recoloured || shifted
                },
                refract: lerp(44, 37, pc) * Math.max(0, o?.refraction ?? 1),
                magnify: Math.max(0, o?.magnify ?? 0),
                dispersion: Math.max(0, o?.dispersion ?? 0.12),
                blurCenter: Math.max(0, o?.clearBlur ?? 0.35),
                blurEdge: Math.max(0, o?.clearBlurEdge ?? 2.2),
                frost: clamp(darkGlass ? (o?.dark?.tint ?? tint) : tint),
                blur,
                blurMix: o?.frostMix,
                radial: o?.bendMode === 'radial' ? 0.065 * Math.max(0, o?.refraction ?? 1) : undefined,
              }
            : undefined,
          screenX: rect.left + rect.width / 2,
          screenY: rect.top + rect.height / 2,
          // The host's scale on screen (its ancestors').
          scale: rect.width / Math.max(w, 1e-3),
        }
      },
      drawn: () => {
        if (ready) return
        ready = true
        host.dataset.glassReady = ''
      },
      lost: () => {
        delete host.dataset.glassReady
        zoomed = '1 1'
        host.style.removeProperty('--glass-zoom')
      },
      // 就活ボード：このガラスが写さない上層（except）のスクロールを engine.js 側（drawAround）でも無視できるようにする
      ignoresScroll: except ? (box) => box.matches(except) || !!box.closest(except) : undefined,
    }

    const isDisabled = () => host.matches(":disabled, [aria-disabled='true']")
    // 就活ボード：opacity: 0 で静止している非表示ガラス（#toast・#stale・シート下の #tabbar など）は
    // 見えていない間に drawDom や drawAround を回さない。クラス変化やアニメーション終了で復帰・休止する
    let inView = false
    const isHidden = () => {
      if (host.closest('.view-stash')) return true
      const st = getComputedStyle(host)
      if (st.display === 'none' || st.visibility === 'hidden') return true
      if (parseFloat(st.opacity) < 0.005) {
        if (st.animationName !== 'none') return false
        const anims = typeof host.getAnimations === 'function' ? host.getAnimations() : []
        // transform や filter の遷移だけで opacity が 0 のままなら休止を維持する（起動時の #toast など）
        if (!anims.some((a) => a.playState === 'running' && (!a.transitionProperty || a.transitionProperty === 'opacity'))) return true
      }
      return false
    }
    const syncVisible = () => {
      const next = inView && !isHidden()
      if (next === view.visible) return false
      view.visible = next
      return true
    }
    /** 就活ボード：後ろの絵を ms あとに写し直す。複数の SVG・ロゴが数 ms 差で読み終わっても、全面の drawDom は1回にまとめる */
    const retake = (ms) => {
      if (page.staleTimer) return
      page.staleTimer = window.setTimeout(() => {
        page.staleTimer = 0
        page.stale = true
        view.dirty = true
        engine.wake()
      }, ms)
    }
    const dirty = () => {
      if (!view.visible) return
      view.dirty = true
      engine.wake()
    }
    // 就活ボード：tint のみ変更する更新（deepenOnPress など）は背景や周りの絵を撮り直さず、シェーダーの uniform だけ描き直す
    const restyle = () => {
      if (!view.visible) return
      if (!sampled) return dirty()
      view.restyle = true
      engine.wake()
    }
    pokeRef.current = dirty
    restyleRef.current = restyle
    // The nod: a hover's swell alone, for NOD seconds. A droplet melting in swells once it is
    // in: pushed while it is still out, its end would stick out past the body's.
    nodRef.current = () => {
      if (!swell || host.matches(':disabled')) return
      if (hasDroplet && dropletRef.current === 'merged' && drop.x >= NOD_AT) nodDue = true
      else playNod()
      dirty()
    }
    const onDown = () => {
      if (!swell || isDisabled()) return
      pressed = true
      engine.wake()
    }
    const onUp = () => {
      if (pressed && even) freshUntil = performance.now() + 500
      pressed = false
      engine.wake()
    }
    const onEnter = (e              ) => {
      if (!swell || e.pointerType !== 'mouse' || isDisabled()) return
      hovered = true
      dirty()
    }
    const onLeave = () => {
      pressed = false
      hovered = false
      dirty()
    }
    host.addEventListener('pointerdown', onDown)
    host.addEventListener('pointerup', onUp)
    host.addEventListener('pointercancel', onUp)
    host.addEventListener('pointerenter', onEnter)
    host.addEventListener('pointerleave', onLeave)
    const io = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      syncVisible()
      dirty()
    })
    io.observe(host)
    const ro = new ResizeObserver(([entry]) => {
      // 就活ボード：幅高さ 0 のときは getComputedStyle を呼ばずに休止する。
      // WebKit では position: fixed が display: none → 表示 に戻ったとき IO が再発火しない場合があるため、
      // サイズ復帰時にビューポート内なら inView も同期して復帰させる
      if (entry && entry.contentRect.width < 1 && entry.contentRect.height < 1) {
        view.visible = false
        return
      }
      if (!inView) {
        const r = host.getBoundingClientRect()
        if (r.width > 0 && r.height > 0 && r.right > 0 && r.left < (window.innerWidth || 9999) && r.bottom > 0 && r.top < (window.innerHeight || 9999)) {
          inView = true
        }
      }
      syncVisible()
      dirty()
    })
    ro.observe(host)
    // The host's owner resized it by hand and says so (see the top of this file).
    const onMeasure = () => {
      page.stale = true
      syncVisible()
      dirty()
    }
    host.addEventListener('glass-measure', onMeasure)
    // Content changes (label, selected state) re-check the droplet and colours.
    const mo = new MutationObserver((records) => {
      // 就活ボード：すでに表示中で子ノード追加・削除だけなら opacity は変わらないので getComputedStyle を省く
      if (!view.visible || records.some((r) => r.type === 'attributes')) syncVisible()
      dirty()
    })
    mo.observe(host, {
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'disabled', 'aria-pressed', 'aria-checked', 'aria-selected', 'aria-expanded', 'data-state'],
    })
    // 就活ボード：フェードアウト完了時に非表示ガラスを休止させ、transform 移動完了時は最終位置の背景に合わせる。
    // また祖先クラス（body.kb-open 等）解除による opacity 復帰は transitionstart で即座に起こす
    const onFadeStart = (e) => {
      if (e.target !== host || view.visible) return
      if (e.propertyName === 'opacity' && syncVisible() && view.visible) dirty()
    }
    const onFadeEnd = (e) => {
      if (e.target !== host) return
      if (syncVisible() && view.visible) {
        dirty()
        return
      }
      // 就活ボード：atRest の板は最初から静止位置で背景を撮っているため、スライドイン完了時の撮り直しは不要
      if (view.visible && clear && !plainBackdrop && !atRest && (e.type === 'animationend' || e.propertyName === 'transform' || e.propertyName === 'translate')) {
        view.repaint = true
        engine.wake()
      }
    }
    host.addEventListener('transitionstart', onFadeStart)
    host.addEventListener('transitionend', onFadeEnd)
    host.addEventListener('transitioncancel', onFadeEnd)
    host.addEventListener('animationend', onFadeEnd)
    host.addEventListener('animationcancel', onFadeEnd)
    // A scroll never changes the glass: sizes and colours are not read again. When it is the page
    // that scrolls, the glass and what lies behind it go by together (`scrolled`). A box that
    // scrolls with the glass inside it is another matter: the glass has moved in the window and
    // the page around that box has not, so the picture is taken again (one with room to spare,
    // read from where the glass now is, would show the page sliding the wrong way). A box that
    // scrolls under the glass is read as the page behind still glass is, and one that scrolls
    // elsewhere on the page is nothing to the glass: it draws nothing. (What the rim mirrors of a
    // box that scrolls beside it is the engine's to take again: see `around` on GlassView.)
    const onScroll = (e       ) => {
      // 就活ボード：画面外のガラスや、自分の内側のスクロール・写さない上層（except）のスクロールは背景を変えない
      if (!view.visible) return
      const box = e.target instanceof Element ? e.target : null
      if (!box) page.scrolled = true
      else if (box === host || host.contains(box)) return
      else if (except && (box.matches(except) || box.closest(except))) return
      else if (box.contains(host)) page.stale = true
      else {
        const a = box.getBoundingClientRect()
        const b = canvas.getBoundingClientRect()
        if (!(a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom)) return
        // 毎コマ撮り直すと、詳細を送るときに重くなる。120ms に1回で足りる
        page.passed = true
      }
      view.repaint = true
      engine.wake()
    }
    if (clear && !plainBackdrop) addEventListener('scroll', onScroll, { passive: true, capture: true })
    engine.add(view)

    return () => {
      engine.remove(view)
      clearTimeout(page.timer)
      clearTimeout(page.staleTimer)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      // 就活ボード：iOS Safari の Canvas2D メモリ上限（384MB）対策として破棄時にバッキングストアを即時解放する
      canvas.width = canvas.height = 0
      if (page.canvas) page.canvas.width = page.canvas.height = 0
      page.pinned.length = page.painted.length = page.pins.length = 0
      io.disconnect()
      ro.disconnect()
      host.removeEventListener('glass-measure', onMeasure)
      mo.disconnect()
      host.removeEventListener('transitionstart', onFadeStart)
      host.removeEventListener('transitionend', onFadeEnd)
      host.removeEventListener('transitioncancel', onFadeEnd)
      host.removeEventListener('animationend', onFadeEnd)
      host.removeEventListener('animationcancel', onFadeEnd)
      removeEventListener('scroll', onScroll, { capture: true })
      host.removeEventListener('pointerdown', onDown)
      host.removeEventListener('pointerup', onUp)
      host.removeEventListener('pointercancel', onUp)
      host.removeEventListener('pointerenter', onEnter)
      host.removeEventListener('pointerleave', onLeave)
      delete host.dataset.glassReady
      delete host.dataset.glassTone
      host.style.removeProperty('--glass-zoom')
      delete host.glassZoom
      pokeRef.current = null
      restyleRef.current = null
      nodRef.current = null
    }
  })()
  return {
    canvas,
    set(next) {
      const t = tuneRef.current
      const nextTint = 'tint' in next ? next.tint ?? 0.6 : t.tint
      const tintOnly =
        'tint' in next &&
        !('blur' in next) &&
        !('optics' in next) &&
        !('droplet' in next)
      if (tintOnly) {
        if (nextTint === t.tint) return
        t.tint = nextTint
        restyleRef.current?.()
        return
      }
      tuneRef.current = {
        tint: nextTint,
        blur: 'blur' in next ? next.blur ?? 0 : t.blur,
        optics: 'optics' in next ? next.optics : t.optics,
      }
      if ('droplet' in next) {
        const from = lastDroplet
        dropletRef.current = lastDroplet = next.droplet
        if (from !== next.droplet && from !== 'none' && next.droplet !== 'none') nodRef.current?.()
      }
      pokeRef.current?.()
    },
    destroy() {
      if (cleanup) cleanup()
      canvas.remove()
    },
  }
}
