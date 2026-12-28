/* eslint-disable */
// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen — https://github.com/bilalgursen/liquid-glass 全文は同じフォルダの LICENSE にある。
// 就活ボードへの移植：Liquid Glass UI の glass-lens.tsx を React 抜きで動くようにしたもの。
// 13か所だけ変えた（2つ目からは「就活ボード：」の印）：
// root の data-glass-touch があれば、それを touch-action にする（横に送るチップの列で、指の横の動きをスクロールに渡すため）。
// root の CSS の --glass-track があれば、それを溝の色にする（溝がガラスで背景が透明だと、動くつまみが黒い塊になるため）。
// 測った位置と大きさを、root に付いた拡大（外枠のガラスが押される・乗るとふくらむ）で割り戻す。そのままだと行き先がずれて、つまみが外枠から飛び出す。
// canvas の位置から root の枠の太さを引く。canvas は padding-box に置かれ、つまみは border-box から測るので、そのままだと 1px 右下にずれる。
// root の CSS の --glass-lens-inset があれば、ふくらんでも外枠の内側にその分残す（溝がガラスの枠のとき、押したつまみが枠からはみ出さないため）。
// 移動中に選択肢の見た目が変わっていないコマは paintOptions とテクスチャ転送を省き（false を返す）、options() の座標計測と Range/フォント計測も使い回す。
// 初回計測は ResizeObserver に任せ、選択切替の sync() も同一フレームの engine.frame（step 先頭）で測ることで、DOM 変更直後の強制レイアウト（117〜150ms）を防ぐ。
// 着いた瞬間の光（light の brief）を出さず、着く少し手前から元の板の色へ戻し始める。止まったあとに色が変わって見えるのを防ぐため。
// 止まっている板が半透明のとき（--glass-lens-color）は、1コマで入れ替えず、つまみを薄くしながら下の板へ移す（MELT）。
// 選んだ文字の色を、押すたびに読み直す。付けた直後の色（ガラスになる前の黒）を覚えたままだと、着いた文字がしばらく黒く、急に白へ変わる。
// 半透明の板からは、動き始めも1コマで入れ替えない。板の写し（ghost）を下に敷いたまま、つまみを RISE でだんだん濃くする。
// root を拡大しなくなったので（glass-layer.js の steady）、溝のふくらみは host.glassZoom で受け取って、つまみの絵に掛ける。
// つまみの上に描く文字は、薄さと、自分だけの色（件数の青など）を持っていれば、そのまま使う。
// useEffect の本体はそのまま使い、React の殻だけを glassLens() に置き換えた。型を外しただけで、数字は「就活ボード：」の印がある所しか変えていない。
//
// 元の説明：

// GlassLens — the sliding glass lens of a segmented control / tab bar. Bring your own
// options (Radix Tabs, a radiogroup, anything) and put the lens first in the container:
//
//   <div role="radiogroup" data-glass-host className="relative isolate …">
//     <GlassLens value={value} />
//     {options.map(o => (
//       <button role="radio" aria-checked={o === value} …>
//         {o === value && <span data-glass-highlight className="absolute inset-0 rounded-full bg-white" />}
//         <span className="relative z-20">{o}</span>
//       </button>
//     ))}
//   </div>
//
// Contract: options carry role="radio" or role="tab"; the selected option contains the
// flat highlight element marked `data-glass-highlight`. Its background colour is the
// lens colour and its corners are the lens's corners: `rounded-full` travels as a pill,
// `rounded-lg` as a rounded rectangle, and the corners grow with the lens as it swells.
// When the selection changes the lens leaves the old highlight, swells into clear glass
// that bends and magnifies the options it passes, then settles into the flat highlight
// again. A label reads in the selected colour wherever the lens covers it and in its own
// colour everywhere else: the colour is cut to the lens's shape, it does not fade. (Under
// clear glass that holds only where the selected colour reads on the track at least as well
// as the label's own; a dark label on a white pill over a dark track keeps its own.) Press and hold opens the glass where the press lands: on the selected option the
// lens opens in place; on another, glass grows out of the press while the highlight fades,
// and settles there when the press is let go (a quick click still travels). Drag it and
// release to select. While the lens is visible the container carries:
//   data-glass-moving     — hide the flat highlight:  [[data-glass-moving]_&]:opacity-0
//   data-glass-traveling  — paint the selected label as unselected, so it reads under clear glass
// Without WebGL2 or with reduced motion the highlight simply jumps. COPY VERBATIM. MIT.

import { drawAround } from './dom-snapshot.js'
import { SPRINGS, clamp, getGlassEngine, lerp, stepSpring, surfaceColorOf } from './engine.js'

/** One option is designed 80 units tall; the optics are scaled to the slider's 120-unit lens. */
const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.35) / 120
/** The lens swells while it travels: width +12 %, height +35 %. */
const TRAVEL_W = 0.12
const TRAVEL_H = 0.35
/**
 * A press on another option is held this long (ms) before glass appears under it; a quicker click sends the lens travelling.
 * 就活ボード：ふつうに押しても 0.1〜0.25 秒は指が乗っている。100 だと押し方しだいで、滑ったり押した所に急に出たりして動きがそろわない
 */
const HOLD = 350
/** 押した指がこれ（px）より動いたら、引いていると見なす。選んでいない項目は、ただ押したときの手ぶれで出ないように広めに取る */
const PULL = 4
const PULL_OTHER = 10
/** The click that chooses comes right after the press is let go: this long (ms) without one, and the glass that appeared goes out. */
const GRACE = 80
/** 就活ボード：行き先までの残りがこの割合（項目の幅に対する）を切ったら、すりガラスの板に戻し始める。着いてから戻すと、止まったあとに色が変わって見える */
const ARRIVE = 0.25
/** 就活ボード：半透明の板へ移す前に待つ時間と、移すのにかける時間（ms）。押した光が引く前に透かすと、板の中が青く変わって見える */
const MELT_WAIT = 350
const MELT = 600
/** 就活ボード：動き始めに半透明の板からガラスへ移す時間と、着いたつまみを（透けていない）平らな板へ移す時間（ms） */
const RISE = 140
const LAND = 220

/** The corner radius of `el` in px (`rounded-lg`, `50%`) on a w × h box. */
function cornerOf(el         , w        , h        ) {
  const v = getComputedStyle(el).borderTopLeftRadius
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0
}

const svgCache = new WeakMap                                        ()

function drawSvg(ctx                          , el               , color        , x        , y        , w        , h        , redraw            ) {
  let byColor = svgCache.get(el)
  if (!byColor) svgCache.set(el, (byColor = new Map()))
  let img = byColor.get(color)
  if (!img) {
    const clone = el.cloneNode(true)
    clone.removeAttribute('class')
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(w))
    clone.setAttribute('height', String(h))
    clone.style.color = color
    img = new Image()
    img.onload = redraw
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    byColor.set(color, img)
  }
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x, y, w, h)
}

const visible = (c        ) => !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)

// 就活ボード：documentElement.lang からロケールを毎回計算し直さない
let cachedLangOf
let cachedLangVal
function langOf(raw) {
  if (cachedLangOf === raw) return cachedLangVal
  cachedLangOf = raw
  try {
    cachedLangVal = Intl.getCanonicalLocales(raw)[0]
  } catch {
    cachedLangVal = undefined
  }
  return cachedLangVal
}

/**
 * Paints the container into `back` (everything beneath the lens) and the labels into `front` in
 * the selected colour. `through` is the colour a label has beneath the clear lens.
 */
function paintOptions(
  back                          ,
  front                          ,
  root             ,
  selectedColor        ,
  through                         ,
  redraw            ,
) {
  const o = root.getBoundingClientRect()
  // 就活ボード：root のふくらみ拡大を割り戻し、拡大率の変化で描画内容がずれないようにする
  const k = o.width / Math.max(root.offsetWidth, 1) || 1
  const lang = langOf(document.documentElement.lang)
  // 就活ボード：テキスト計測の Range と色判定を使い回す
  const range = document.createRange()
  const throughCache = new Map()
  const throughOf = (c) => {
    let v = throughCache.get(c)
    if (v === undefined) {
      v = through(c)
      throughCache.set(c, v)
    }
    return v
  }
  let lastFont = ''
  let lastSpacing = ''
  // 就活ボード：own は項目の文字の色、alpha は項目の中での薄さ。件数のように薄い文字・自分の色を持つ文字は、つまみの上でも同じに描く。
  // 選んだ色でそろえると、動き出しと止まったときに1コマで色が変わって見える
  const walk = (el         , own = '', alpha = 1) => {
    if (el instanceof HTMLCanvasElement || el.hasAttribute('data-glass-highlight') || el.hasAttribute('data-glass-ghost')) return
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden') return
    if (el !== root) alpha *= parseFloat(st.opacity)
    if (el.matches('[role="radio"], [role="tab"]')) own = st.color
    const chosen = own && st.color !== own ? st.color : selectedColor
    const beneath = own && st.color !== own ? st.color : throughOf(st.color)
    const r = el.getBoundingClientRect()
    const x = (r.left - o.left) / k
    const y = (r.top - o.top) / k
    const rw = r.width / k
    const rh = r.height / k
    if (el instanceof SVGSVGElement) {
      if (rw < 1 || rh < 1) return
      drawSvg(back, el, beneath, x, y, rw, rh, redraw)
      drawSvg(front, el, chosen, x, y, rw, rh, redraw)
      return
    }
    if (st.display !== 'contents' && rw > 1 && rh > 1) {
      const radius = Math.min(parseFloat(st.borderTopLeftRadius) || 0, rw / 2, rh / 2)
      if (visible(st.backgroundColor)) {
        back.beginPath()
        back.roundRect(x, y, rw, rh, radius)
        back.fillStyle = st.backgroundColor
        back.fill()
      }
      const bw = parseFloat(st.borderTopWidth) || 0
      if (bw > 0 && st.borderTopStyle !== 'none' && visible(st.borderTopColor)) {
        back.beginPath()
        back.roundRect(x + bw / 2, y + bw / 2, rw - bw, rh - bw, Math.max(0, radius - bw / 2))
        back.lineWidth = bw
        back.strokeStyle = st.borderTopColor
        back.stroke()
      }
    }
    for (const n of el.childNodes) {
      if (n instanceof Element) walk(n, own, alpha)
      else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
        range.selectNodeContents(n)
        const m = range.getBoundingClientRect()
        if (m.width < 1) continue
        // Labels are drawn as the page shows them (`uppercase` tabs).
        const raw = n.textContent.trim()
        const text = st.textTransform === 'uppercase' ? raw.toLocaleUpperCase(lang) : st.textTransform === 'lowercase' ? raw.toLocaleLowerCase(lang) : raw
        const font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`
        const spacing = st.letterSpacing === 'normal' ? '0px' : st.letterSpacing
        if (font !== lastFont || spacing !== lastSpacing) {
          back.font = front.font = font
          back.letterSpacing = front.letterSpacing = spacing
          back.textAlign = front.textAlign = 'left'
          back.textBaseline = front.textBaseline = 'alphabetic'
          lastFont = font
          lastSpacing = spacing
        }
        // 就活ボード：back と front は同じフォント・文字なので measureText は1回で済ませる
        const mt = back.measureText(text)
        const tx = (m.left - o.left) / k
        const ty = (m.top - o.top) / k + (m.height / k - mt.fontBoundingBoxAscent - mt.fontBoundingBoxDescent) / 2 + mt.fontBoundingBoxAscent
        back.globalAlpha = front.globalAlpha = alpha
        back.fillStyle = beneath
        back.fillText(text, tx, ty)
        front.fillStyle = chosen
        front.fillText(text, tx, ty)
        back.globalAlpha = front.globalAlpha = 1
      }
    }
  }
  walk(root)
}

/**
 * root（選択肢を並べた箱。role="radio" か role="tab" の子を持つ）の先頭に canvas を足して、つまみをガラスにする。
 * 選んでいる子の中に data-glass-highlight の要素を置く。選び直したら sync() を呼ぶと、つまみが滑っていく。
 * WebGL2 が無ければ何もしない（ふつうのつまみが跳ぶだけ）。
 */
export function glassLens(root0) {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.dataset.glassClean = ''
  canvas.style.cssText = 'position:absolute;z-index:30;max-width:none;pointer-events:none;width:0;height:0'
  root0.insertBefore(canvas, root0.firstChild)
  const canvasRef = { current: canvas }
  const syncRef = { current: null }
  const cleanup = (() => {
    const canvas = canvasRef.current
    const root = canvas?.parentElement
    const ctx = canvas?.getContext('2d')
    const engine = getGlassEngine()
    if (!canvas || !root || !ctx || !engine) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

    let target             = null
    let active = false
    let vertical = false
    let pressed = false
    /** The one pointer a press follows: a second finger on the options changes nothing. */
    let finger = -1
    /** Whether the selection last changed by a key (an arrow): the lens is there at once then, as a key is pressed often. */
    let byKey = false
    /** Drag coordinates along the container; after `appear()`, the cross-axis coordinate stays where the press landed. */
    let dragX                = null
    let dragY                = null
    /** Glass that appeared under a press on another option, apart from the selection: nothing is chosen yet. */
    let apart = false
    /** That glass going out again: the press ended and chose nothing. */
    let leaving = false
    let holdTimer = 0
    let graceTimer = 0
    /** The selected highlight, faded out while the glass is apart from it. */
    let fade                   = null
    let color      = [0, 0, 0]
    let surface      = [1, 1, 1]
    let selectedColor = 'white'
    /** The track the options sit on, as the clear lens shows it. */
    let track      = [1, 1, 1]
    // 就活ボード：外枠の内側に残す余白（--glass-lens-inset）。毎フレーム getComputedStyle しないよう、measure で読んでおく
    let inset                = null
    /** 就活ボード：止まっている板が半透明か。そうなら、着いたつまみを薄くしながら板へ移す（melt がその動き） */
    let veil = false
    let melt = null
    const unmelt = () => {
      melt?.cancel()
      melt = null
    }
    /** 就活ボード：動き始めに、つまみをだんだん濃くする動き（rise）と、そのあいだ下に敷いておく平らな板の写し（ghost） */
    let rise = null
    let ghost = null
    const unlay = () => {
      rise?.cancel()
      ghost?.remove()
      rise = ghost = null
    }
    /** 写しを、いまのつまみの真下へ動かす。溝と同じ割合でふくらませる */
    const follow = () => {
      if (!ghost) return
      const [zx, zy] = zoom()
      const W = root.offsetWidth / 2
      const H = root.offsetHeight / 2
      const w = mw.x * zx
      const h = mh.x * zy
      ghost.style.width = w + 'px'
      ghost.style.height = h + 'px'
      ghost.style.transform = `translate(${W + (mx.x - W) * zx - w / 2 - root.clientLeft}px,${H + (my.x - H) * zy - h / 2 - root.clientTop}px)`
    }
    /** 平らな板を敷いて、つまみを from の濃さから出し始める */
    const lay = (from) => {
      unlay()
      const hl = root.querySelector('[data-glass-highlight]')
      // 透けていない板はつまみと同じ色なので、初めから濃く出す。だんだん濃くすると、選ばれていない色に戻った下の文字が透けて、逆に色が変わる
      if (!hl || !veil || !canvas.animate) return
      ghost = document.createElement('span')
      ghost.dataset.glassGhost = ''
      ghost.setAttribute('aria-hidden', 'true')
      const st = getComputedStyle(hl)
      ghost.style.background = st.backgroundColor
      ghost.style.borderRadius = st.borderTopLeftRadius
      canvas.after(ghost)
      follow()
      rise = canvas.animate([{ opacity: from }, { opacity: 1 }], { duration: RISE, easing: 'ease-out' })
      rise.onfinish = unlay
    }
    const settle = () => {
      if (!canvas.animate) return stop()
      unlay()
      /* つまみは板の真上に重なっているので、先に板を出しておいて、上のつまみだけを薄くする */
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
      melt = canvas.animate([{ opacity: 1 }, { opacity: 0 }], { delay: veil ? MELT_WAIT : 0, duration: veil ? MELT : LAND, easing: 'ease-in-out', fill: 'both' })
      /* 薄いままにしておき、次に動き出すとき（unmelt）に戻す。ここで戻すと、canvas を消すまでの1コマだけ濃いつまみが出る */
      melt.onfinish = () => {
        stop()
        engine.wake()
      }
    }
    // 就活ボード：root に付いた拡大（外枠のガラスが押される・乗ると host ごとふくらむ）。画面の大きさを root 自身の大きさに戻すのに使う
    const zoomOf = (a     ) => a.width / Math.max(root.offsetWidth, 1) || 1
    /** 就活ボード：溝のガラスのふくらみ（横・縦）。溝は root を拡大せずに描くので、つまみにも同じ割合を掛ける */
    const zoom = () => root.glassZoom?.() ?? [1, 1]
    root.glassZoomed = () => {
      if (!active) return
      view.dirty = true
      engine.wake()
    }
    const luminance = (c                   ) => {
      const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    /** How well a colour reads on the track: its contrast with it, 1 to 21. */
    const reads = (css        ) => {
      const c = engine.resolveColor(css)
      const a = luminance([0, 1, 2].map((i) => lerp(track[i], c[i], c[3])))
      const b = luminance(track)
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    // Beneath the clear lens a label takes the selected colour too, so the colour changes at the
    // lens's edge. Not where the label would be lost on the track: there it keeps its own.
    const through = (own        ) => (reads(selectedColor) >= reads(own) ? selectedColor : own)
    const mx         = { x: 0, v: 0 }
    const my         = { x: 0, v: 0 }
    const mw         = { x: 0, v: 0 }
    const mh         = { x: 0, v: 0 }
    /** Corner radius (px) of a rounded-rectangle lens; it travels with the size. */
    const mr         = { x: 0, v: 0 }
    const press         = { x: 0, v: 0 }
    /** The size of glass that appears apart from the selection: it grows out of the press, 0 to 1. */
    const bud         = { x: 1, v: 0 }
    const place = (b     ) => {
      mx.x = b.x
      my.x = b.y
      mw.x = b.w
      mh.x = b.h
      mr.x = b.r ?? Math.min(b.w, b.h) / 2
      mx.v = my.v = mw.v = mh.v = mr.v = 0
    }
    // 就活ボード：root の getBoundingClientRect はループの外で1回だけ測る
    const options = () => {
      const a = root.getBoundingClientRect()
      const k = zoomOf(a)
      return [...root.querySelectorAll('[role="radio"], [role="tab"]')].map((el) => {
        const b = el.getBoundingClientRect()
        // 就活ボード：拡大を割り戻して、root 自身の大きさで測る
        return { el, x: (b.left - a.left + b.width / 2) / k, y: (b.top - a.top + b.height / 2) / k, w: b.width / k, h: b.height / k }
      })
    }
    const isColumn = (list                            ) =>
      list.length >= 2 &&
      Math.min(...list.map((o) => o.x + o.w / 2)) > Math.max(...list.map((o) => o.x - o.w / 2)) &&
      Math.max(...list.map((o) => o.y)) - Math.min(...list.map((o) => o.y)) > 0.5
    const syncOrientation = () => {
      const attr = root.getAttribute('aria-orientation') ?? root.getAttribute('data-orientation')
      vertical = attr === 'vertical' || attr === 'horizontal' ? attr === 'vertical' : isColumn(options())
      root.style.touchAction = root.dataset.glassTouch || (vertical ? 'pan-x' : 'pan-y')
    }
    const clampGoal = (x        , y        , all                            , near                                    , r               )      => {
      if (vertical) {
        const ys = all.map((o) => o.y)
        return { x: near.x, y: clamp(y, Math.min(...ys), Math.max(...ys)), w: near.w, h: near.h, r }
      }
      const xs = all.map((o) => o.x)
      return { x: clamp(x, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r }
    }
    const nearest = (x        , y        , list = options()) => {
      const col = vertical && isColumn(list)
      let best                                            = null
      let d = Infinity
      for (const o of list) {
        const dd = vertical
          ? Math.abs(o.y - y) + (col ? 0 : Math.max(0, Math.abs(o.x - x) - o.w / 2) * 4)
          : Math.abs(o.x - x) + Math.abs(o.y - y) * 4
        if (dd < d) {
          d = dd
          best = o
        }
      }
      return best
    }
    // 就活ボード：移動中の選択肢テクスチャを使い回す鍵（見た目が変わったコマだけ paintOptions と転送を走らせる）
    let lastPaintKey = ''
    const readColor = () => {
      const el = root.querySelector('[data-glass-highlight]')?.parentElement
      if (!active && el) selectedColor = getComputedStyle(el).color
    }
    const stop = () => {
      unlay()
      active = false
      lastPaintKey = ''
      press.x = press.v = 0
      apart = leaving = false
      bud.x = 1
      bud.v = 0
      fade?.cancel()
      fade = null
      if (target) place(target)
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
      view.dirty = true
      setTimeout(readColor, 400)
    }
    const start = () => {
      // 板へ移している途中なら、いまの濃さから続ける
      const from = melt ? parseFloat(getComputedStyle(canvas).opacity) : 0
      const melting = active && melt
      unmelt()
      if (!target) return
      if (active) {
        if (melting) lay(from)
        return
      }
      lastPaintKey = ''
      place(target)
      active = true
      lay(0)
    }

    // 就活ボード：DOM 挿入直後のマイクロタスクで同期 getBoundingClientRect を起こさず、同一フレームの step 先頭で測る
    let pendingSync = false
    const view            = {
      canvas,
      ctx,
      dirty: false,
      visible: false,
      step: (dt, still) => {
        if (pendingSync) {
          pendingSync = false
          sync(true)
        }
        if (!active || !target || melt) return false
        if (still) {
          stop()
          return false
        }
        let goal      = target
        const dragging = dragX !== null || dragY !== null
        if (dragging) {
          const all = options()
          const px = dragX ?? mx.x
          const py = dragY ?? my.x
          const near = nearest(px, py, all)
          if (near && all.length) goal = clampGoal(px, py, all, near, target.r)
        } else if (apart) goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r } // Let go, it stays where it appeared.
        const spring = dragging ? SPRINGS.drag : SPRINGS.slide
        const a = stepSpring(mx, goal.x, spring, dt)
        const b = stepSpring(my, goal.y, spring, dt)
        const c = stepSpring(mw, goal.w, spring, dt)
        const d = stepSpring(mh, goal.h, spring, dt)
        const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt)
        // The lens stays clear until it is within ARRIVE of an option's size along its axis from its target.
        const traveling = !dragging && Math.hypot(mx.x - goal.x, my.x - goal.y) > (vertical ? target.h : target.w) * ARRIVE
        // Glass apart from the selection stays clear, on its way out too.
        const open = pressed || traveling || apart
        if (!open || leaving) delete root.dataset.glassTraveling
        else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = ''
        const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt)
        const g = stepSpring(bud, leaving ? 0 : 1, SPRINGS.press, dt)
        if (leaving && bud.x < 0.02) {
          stop()
          return false
        }
        follow()
        const moving = a || b || c || d || e || f || g
        // 就活ボード：透けていない板へは、目に見える動きが終わったところで薄くしながら渡す。光が消えるのを待ってから渡すと、
        // 止まって見えてから文字と縁が急にはっきりする（光は薄くなっていくつまみと一緒に消える）
        const near = !veil && !open && press.x < 0.02 && Math.hypot(mx.x - goal.x, my.x - goal.y) < 0.3 && Math.abs(mw.x - goal.w) < 0.3 && Math.abs(mx.v) < 6
        if (near && !dragging) {
          place(target)
          settle()
          return true
        }
        // The lens has landed, and stays for as long as its light does: handed back to the flat
        // highlight sooner, the rest of the light would go out in one frame.
        if (!moving && !pressed && !apart && !engine.lit(view)) settle()
        return moving
      },
      lens: (refresh) => {
        if (!active || !target) return null
        if (refresh) lastPaintKey = ''
        // Glass that appears apart from the selection grows out of the press, whole and already
        // clear: the open lens, scaled about its centre.
        const s = clamp(bud.x, 0, 1.15)
        if (s < 0.02) return null
        const p = clamp(press.x, -0.12, 1.15)
        const pc = clamp(press.x)
        const frost = 1 - pc
        const padX = 16
        // Room for the larger of the lens and its target: it may travel between sizes.
        const tall = Math.max(target.h, mh.x)
        const padTop = Math.round(tall * 0.3 + 6)
        const padBottom = Math.round(tall * 1.1 + 8)
        const box = root.getBoundingClientRect()
        // The optics follow the lens's own height, so they scale as it changes size.
        let unit = (mh.x / OPTION_UNITS) * s
        const swell = 1 + TRAVEL_H * p
        let hx = (mw.x / 2) * (1 + TRAVEL_W * p) * s
        let hy = (mh.x / 2) * swell * s
        const hyRaw = hy
        let cxIn = mx.x
        // 就活ボード：溝がガラスの枠のときは、ふくらんでも枠の内側に inset px 残す。行き過ぎ（p>1）も含めて上限で止め、端では中心を内へ寄せる。
        // 光の大きさも縮めた分だけ小さくする（そのままだと縁の屈折が自分の文字を拾って、虹色のかけらが出る）
        if (inset !== null) {
          const W = root.offsetWidth
          const H = root.offsetHeight
          hy = Math.max(1, Math.min(hy, H / 2 - inset - Math.abs(my.x - H / 2)))
          hx = Math.max(hy, Math.min(hx, W / 2 - inset))
          cxIn = clamp(mx.x, inset + hx, W - inset - hx)
          unit *= Math.min(1, hy / hyRaw)
        }
        const squeeze = Math.min(1, hy / hyRaw)
        const bevel = lerp(OPTION_UNITS * 0.42, 62 * OPTICS, pc)
        const pill = target.r === null
        // The highlight's corners, growing with the glass; a pill stays a pill.
        const radius = pill ? 999 : Math.min(mr.x * swell * s, hx, hy)
        // 就活ボード：canvas は padding-box に置かれ、つまみの位置は border-box から測るので、枠の太さぶん戻す
        const k = zoomOf(box)
        // 就活ボード：溝のふくらみの分。溝の真ん中を中心に、位置と大きさへ掛ける
        const [zx, zy] = zoom()
        const zcx = root.offsetWidth / 2 + (cxIn - root.offsetWidth / 2) * zx
        const zcy = root.offsetHeight / 2 + (my.x - root.offsetHeight / 2) * zy
        hx *= zx
        hy *= zy
        unit *= zy
        return {
          left: -padX - root.clientLeft,
          top: -padTop - root.clientTop,
          width: root.offsetWidth + 2 * padX,
          height: root.offsetHeight + padTop + padBottom,
          unit,
          cx: padX + zcx,
          cy: padTop + zcy,
          hx,
          hy,
          radius,
          bodyX: 0,
          // Shading deeper than a square corner would meet in diagonal seams: the bevel stays
          // within the corner, and the bend keeps the depth it has on a pill.
          bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
          band: pill ? undefined : bevel * 0.35,
          shadow: 0.12 * lerp(0.55, 1, pc),
          shadowSoftness: 34 * OPTICS * lerp(0.6, 1, pc),
          shadowOffset: 22 * OPTICS * lerp(0.5, 1, pc),
          strength: pc,
          color,
          surface,
          edgeClear: 0,
          refraction: {
            paint: (back, front) => {
              // 就活ボード：移動中（約60コマ）に選択肢の見た目が変わっていなければ、GPU 上の前回テクスチャを再利用する
              const key = `${back.canvas.width}x${back.canvas.height}|${padX}|${padTop}|${selectedColor}|${track[0]},${track[1]},${track[2]}|${'glassMoving' in root.dataset ? 1 : 0}|${'glassTraveling' in root.dataset ? 1 : 0}|${target.x.toFixed(1)},${target.y.toFixed(1)},${target.w.toFixed(1)},${target.h.toFixed(1)}`
              if (key === lastPaintKey) return false
              lastPaintKey = key
              // 就活ボード：selectedColor のコントラストは1回の描画で1度だけ求める
              const selReads = reads(selectedColor)
              const fastThrough = (own) => (selReads >= reads(own) ? selectedColor : own)
              back.translate(padX, padTop)
              front.translate(padX, padTop)
              paintOptions(back, front, root, selectedColor, fastThrough, () => {
                lastPaintKey = ''
                view.dirty = true
                engine.wake()
              })
            },
            // 就活ボード：枠に収めて縮めた分だけ、曲げも弱める（squeeze は収めないとき 1）
            refract: lerp(6, 37, pc) * OPTICS * lerp(0.06, 1, pc) * squeeze,
            magnify: 0.12 * pc,
            dispersion: 0.12 * pc,
            blurCenter: lerp(0.35, 4, frost),
            blurEdge: lerp(2.2, 4, frost),
            frost,
          },
          cursorLight: true,
          pointerLight: true,
          // What the lens's rim mirrors while it travels (clear): the page around the options.
          reflection: {
            height: tall,
            paint: (around, reach) => {
              drawAround(around, document.body, { left: box.left - padX, top: box.top - padTop, width: root.offsetWidth + 2 * padX, height: root.offsetHeight + padTop + padBottom }, reach, {
                skip: (el) => el === canvas || el.hasAttribute('data-glass-skip'),
                onStale: () => {
                  view.dirty = true
                  engine.wake()
                },
              })
            },
          },
          screenX: box.left + zcx * k,
          screenY: box.top + zcy * k,
        }
      },
      // The flat highlight hides only once the lens has drawn its first frame.
      drawn: () => {
        if (!active || melt || 'glassMoving' in root.dataset) return
        root.dataset.glassMoving = ''
        root.dataset.glassTraveling = ''
      },
      lost: () => {
        clearTimeout(holdTimer)
        clearTimeout(graceTimer)
        pressed = false
        finger = -1
        dragX = dragY = null
        stop()
      },
    }

    const measure = ()             => {
      const hl = root.querySelector             ('[data-glass-highlight]')
      const el = hl?.parentElement
      if (!hl || !el) return null
      const a = root.getBoundingClientRect()
      const b = el.getBoundingClientRect()
      if (b.width < 2 || b.height < 2) return null
      // 就活ボード：拡大を割り戻して、root 自身の大きさで測る（指を離した直後はまだ外枠がふくらんでいて、行き先がずれる）
      const k = zoomOf(a)
      const rs = getComputedStyle(root)
      // 就活ボード：止まっている板が半透明のときは、重なって見える色を CSS の --glass-lens-color で渡す（ここでは透けを読まない）
      const over = rs.getPropertyValue('--glass-lens-color').trim()
      veil = !!over
      const c = engine.resolveColor(over || getComputedStyle(hl).backgroundColor)
      color = [c[0], c[1], c[2]]
      // 就活ボード：溝がガラス（背景は透明）のときは、CSS の --glass-track で溝の色を渡せる。動くつまみはこの色を透かして描くので、
      // 渡さないとページの地（黒）が使われ、黒い塊に見える
      const given = rs.getPropertyValue('--glass-track').trim()
      const s = engine.resolveColor(given || surfaceColorOf(root.parentElement))
      surface = [s[0], s[1], s[2]]
      const t = engine.resolveColor(given || rs.backgroundColor)
      // 就活ボード：外枠の内側に残す余白
      const ins = parseFloat(rs.getPropertyValue('--glass-lens-inset'))
      inset = Number.isFinite(ins) ? ins : null
      track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])]
      const st = getComputedStyle(el)
      if (!active) selectedColor = st.color
      // The corners the highlight shows: its own, or its option's when the option clips it.
      const w = b.width / k
      const h = b.height / k
      let r = cornerOf(hl, w, h)
      if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, w, h))
      // 就活ボード：平らな板がふくらむ中心を、溝の真ん中にそろえる（css/app.css の data-glass-highlight）
      if (root.glassZoom) root.style.setProperty('--glass-lens-at', `${(root.offsetWidth / 2 - (b.left - a.left) / k).toFixed(1)}px ${(root.offsetHeight / 2 - (b.top - a.top) / k).toFixed(1)}px`)
      return { x: (b.left - a.left) / k + w / 2, y: (b.top - a.top) / k + h / 2, w, h, r: r >= Math.min(w, h) / 2 - 0.5 ? null : r }
    }
    const sync = (slide         ) => {
      const keepColor = selectedColor
      const old = target
      const next = measure()
      const same =
        !!next &&
        !!old &&
        Math.abs(next.x - old.x) < 0.5 &&
        Math.abs(next.y - old.y) < 0.5 &&
        Math.abs(next.w - old.w) < 0.5 &&
        Math.abs(next.h - old.h) < 0.5 &&
        next.r === old.r
      if (same) return
      // Glass that appeared under the press is the selection's lens from here on: it settles.
      if (apart) {
        apart = leaving = false
        clearTimeout(graceTimer)
        fade?.cancel()
        fade = null
      }
      if (!slide || byKey || !next || !old || !view.visible || reduced.matches) {
        target = next
        lastPaintKey = ''
        if (active && !pressed) stop()
        return
      }
      selectedColor = keepColor
      lastPaintKey = ''
      start()
      target = next
      engine.wake()
    }
    // 就活ボード：マイクロタスク内で強制レイアウトを起こさず、同一フレームの engine.frame（step 先頭）で計測と開始を行う
    syncRef.current = () => {
      pendingSync = true
      engine.wake()
    }

    // Press, drag, release. The pointer is not captured: a tap still clicks the option.
    let downX = 0
    let downY = 0
    let moved = false
    // 就活ボード：指の位置も拡大を割り戻す（つまみの行き先と同じ物差しにする）
    const localX = (e              ) => { const a = root.getBoundingClientRect(); return (e.clientX - a.left) / zoomOf(a) }
    const localY = (e              ) => { const a = root.getBoundingClientRect(); return (e.clientY - a.top) / zoomOf(a) }
    // Glass appears under a press held on another option: it grows out of the press, already
    // clear, while the selected highlight fades. Nothing is chosen until the press is let go.
    const appear = () => {
      holdTimer = 0
      if (!pressed || active || !target || !view.visible) return
      const all = options()
      if (!all.length) return
      const x = dragX ?? downX
      const y = dragY ?? downY
      const near = nearest(x, y, all)
      if (!near) return
      place(clampGoal(x, y, all, near, target.r))
      bud.x = bud.v = 0
      press.x = 1
      press.v = 0
      unmelt()
      apart = active = true
      dragX = x
      dragY = y
      // 140 ms: the highlight is gone, and on the way out back, before the glass has grown or gone.
      const hl = root.querySelector('[data-glass-highlight]')
      fade = hl?.animate([{ opacity: getComputedStyle(hl).opacity }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'both' }) ?? null
      engine.wake()
    }
    // The press chose nothing: the glass goes back into the point it grew from, and the highlight returns.
    const leave = () => {
      graceTimer = 0
      if (!apart || pressed) return
      leaving = true
      fade?.reverse()
      engine.wake()
    }
    const onMove = (e              ) => {
      if (e.pointerId !== finger) return
      const x = localX(e)
      const y = localY(e)
      if (!moved && Math.abs(vertical ? y - downY : x - downX) < (holdTimer ? PULL_OTHER : PULL)) return
      moved = true
      if (vertical) dragY = y
      else dragX = x
      // Dragged before it was held long enough: the glass appears now.
      if (holdTimer) {
        clearTimeout(holdTimer)
        appear()
      }
      engine.wake()
    }
    const onUp = (e              ) => {
      if (e.pointerId !== finger) return
      finger = -1
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      clearTimeout(holdTimer)
      holdTimer = 0
      pressed = false
      if (moved && (dragX !== null || dragY !== null) && e.type === 'pointerup') {
        const near = nearest(dragX ?? mx.x, dragY ?? my.x)
        if (near && !near.el.querySelector('[data-glass-highlight]')) {
          near.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
          near.el.click()
        } else apart = false // Dragged back over the selected option, the glass settles on it like any dragged lens.
      }
      // Let go where it appeared: the click that follows chooses the option. A press that is
      // cancelled, or one no click follows, chooses nothing.
      if (apart) {
        if (e.type === 'pointercancel') leave()
        else graceTimer = window.setTimeout(leave, GRACE)
      }
      dragX = dragY = null
      engine.wake()
    }
    const onDown = (e              ) => {
      byKey = false
      if (!target) {
        syncOrientation()
        sync(false)
      }
      if (e.button !== 0 || finger !== -1 || reduced.matches || !target || !view.visible) return
      const option = e.target instanceof Element ? e.target.closest('[role="radio"], [role="tab"]') : null
      if (!option) return
      clearTimeout(holdTimer)
      clearTimeout(graceTimer)
      // A new press ends glass that was on its way out.
      if (leaving) stop()
      readColor()
      syncOrientation()
      pressed = true
      finger = e.pointerId
      moved = false
      downX = localX(e)
      downY = localY(e)
      // The glass opens where the press lands. On the selected option the lens opens in place,
      // at once. On another, a quick click sends the lens travelling as ever; held (HOLD) or
      // dragged, the press has glass appear under it.
      const other = !active && !option.querySelector('[data-glass-highlight]') && !option.matches(':disabled, [aria-disabled="true"], [data-disabled]')
      if (other) holdTimer = window.setTimeout(appear, HOLD)
      else start()
      addEventListener('pointermove', onMove)
      addEventListener('pointerup', onUp)
      addEventListener('pointercancel', onUp)
      engine.wake()
    }
    const onKey = () => {
      byKey = true
    }
    const onDragStart = (e           ) => {
      if (finger !== -1) e.preventDefault()
    }
    root.addEventListener('pointerdown', onDown)
    root.addEventListener('keydown', onKey, { capture: true })
    root.addEventListener('dragstart', onDragStart)
    const touchAction = root.style.touchAction
    // 就活ボード：初回計測（syncOrientation / sync(false)）はレイアウト確定直後の ResizeObserver に任せ、
    // DOM 挿入直後の同期 getBoundingClientRect（詳細を開くで 117ms）を防ぐ。data-glass-touch があれば先に適用する
    if (root.dataset.glassTouch) root.style.touchAction = root.dataset.glassTouch
    const mo = new MutationObserver(() => syncOrientation())
    mo.observe(root, { attributes: true, attributeFilter: ['aria-orientation', 'data-orientation'] })
    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting
    })
    io.observe(root)
    const ro = new ResizeObserver(() => {
      syncOrientation()
      if (!active) sync(false)
    })
    ro.observe(root)
    engine.add(view)

    return () => {
      engine.remove(view)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      // 就活ボード：破棄時に Canvas2D バッキングストアを即時解放する
      canvas.width = canvas.height = 0
      io.disconnect()
      ro.disconnect()
      mo.disconnect()
      root.removeEventListener('pointerdown', onDown)
      root.removeEventListener('keydown', onKey, { capture: true })
      root.removeEventListener('dragstart', onDragStart)
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      clearTimeout(holdTimer)
      clearTimeout(graceTimer)
      fade?.cancel()
      unmelt()
      unlay()
      delete root.glassZoomed
      root.style.removeProperty('--glass-lens-at')
      root.style.touchAction = touchAction
      syncRef.current = null
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
    }
  })()
  return {
    canvas,
    sync() { syncRef.current?.(true) },
    destroy() { if (cleanup) cleanup(); canvas.remove() },
  }
}
