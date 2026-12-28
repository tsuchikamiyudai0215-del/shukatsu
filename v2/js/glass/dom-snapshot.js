// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は js/glass/LICENSE にある。
// 就活ボードへの移植：Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）の dom-snapshot.ts から型を外したもの。
// 5か所だけ足した（「就活ボード：」の印）：
// 1. isClean で自前の非汚染ガラス canvas（data-glass-clean）と同一オリジン／CORS確認済みの非SVG画像は getImageData を省き、プローブ用 1×1 canvas も使い回す。drawSvg のブラウザ対応確認も初回1回だけにする。
// 2. drawChildren・drawText・paintBox のホットパスを軽量化（skip/非表示の早期除外、!found 時の矩形先判定、単一子ノードの layerOf/sort 省略、フォントメトリクスキャッシュと1行テキスト高速経路、角丸の遅延取得）。
// 3. drawDom の options.full（要素の並び）に入っている要素は、薄く出てくる途中でも opacity 1、背景は開ききったときの色（--glass-rest）で描く。
// 4. paintMasked で親 canvas からの2回読み戻しをやめ、使い回す1枚の補助 canvas へ描いてマスクしてから重ねる。
// 5. 広がりながら出る板のガラス（data-glass-grows）は、途中の大きさではなく、広がりきった大きさで描く。

// dom-snapshot — paints a DOM subtree into a Canvas2D context at its on-screen position.
//
// A WebGL lens cannot read the page's pixels, so glass that bends the page needs the
// page as a texture. This paints a good-enough picture of it: backgrounds (colours,
// gradients and images, with their size, position and repeat), rounded borders, text,
// inline SVG icons, canvases, images and video (with object-fit), backdrop blur and a mask
// that is one gradient (a fade, a progressive blur's bands).
// Siblings are painted in CSS order: negative z-index, content, positioned, positive z-index.
// It is not a browser renderer: no shadows, conic gradients, other masks, rotation or
// ::before/::after. An image from another origin is requested again with CORS; if its
// server does not allow that it is left out, because a canvas such an image has touched
// can never become a WebGL texture. Used by `material="clear"` glass, by GlassBadge and,
// through `drawAround`, for what every rim mirrors of the page around it.
//
// COPY THIS FILE VERBATIM. MIT — https://github.com/bilalgursen/liquid-glass

/** A box's corners: one length when the four are alike, else each corner's two radii, clockwise from the top left. */

const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft']

/**
 * The corners of a box as the page rounds them. Four corners alike, in px, are one length, as
 * they always were; a box rounded on one side only (a dome, a bowl) or by a share of its size has
 * each corner's own two radii, which the canvas fits to the box as CSS does.
 */
function radiusOf(style                     , w        , h        )         {
  const first = style.borderTopLeftRadius
  if (!first.includes('%') && !first.includes(' ') && first === style.borderTopRightRadius && first === style.borderBottomRightRadius && first === style.borderBottomLeftRadius)
    return Math.min(parseFloat(first) || 0, w / 2, h / 2)
  return CORNERS.map((corner) => {
    const [rx = '0', ry = rx] = style[`border${corner}Radius`].split(' ')
    return { x: Math.max(0, lengthOf(rx, w)), y: Math.max(0, lengthOf(ry, h)) }
  })
}

const isRounded = (radius        ) => (typeof radius === 'number' ? radius > 0 : radius.some((corner) => corner.x > 0 && corner.y > 0))
/** The corners of a box `by` px inside this one. */
const insetRadius = (radius        , by        )         =>
  typeof radius === 'number' ? Math.max(0, radius - by) : radius.map((corner) => ({ x: Math.max(0, corner.x - by), y: Math.max(0, corner.y - by) }))

const isVisibleColor = (color        ) =>
  !!color && color !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(color) && !/\/\s*0\)$/.test(color)

/** Splits on a separator that is not inside parentheses: "a(1, 2), b" → ["a(1, 2)", "b"]. */
function splitTop(text        , separator        ) {
  const parts           = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

/** "40%" or "12px" of a span. */
const lengthOf = (token        , span        ) => (token.endsWith('%') ? (span * parseFloat(token)) / 100 : parseFloat(token) || 0)

/** One axis of a CSS position ("25%", "12px", "right", "calc(100% - 8px)") inside `free` px of room. */
function along(token                    , free        ) {
  if (!token) return free / 2
  const calc = /^calc\(([-\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(token)
  if (calc) return (free * Number(calc[1])) / 100 + (calc[2] === '-' ? -1 : 1) * Number(calc[3])
  if (/^-?[\d.]/.test(token)) return lengthOf(token, free)
  return token === 'left' || token === 'top' ? 0 : token === 'right' || token === 'bottom' ? free : free / 2
}

/** `background-position`, `object-position` and a gradient's `at …` as an offset into the free room. */
function placeOf(position        , freeX        , freeY        )                   {
  let [a, b, c, d] = splitTop(position, ' ')
  // "right 10px bottom 20px": offsets measured from the named edges.
  if (d) return [a === 'right' ? freeX - along(b, freeX) : along(b, freeX), c === 'bottom' ? freeY - along(d, freeY) : along(d, freeY)]
  if (a === 'top' || a === 'bottom' || b === 'left' || b === 'right') [a, b] = [b, a]
  return [along(a, freeX), along(b, freeY)]
}

// ── Sources: loading, and keeping the canvas readable ────────────────────────

const verdicts = new WeakMap                                        ()
// 就活ボード：1×1 プローブ用 canvas を使い回し、汚染時のみ作り直す
let cleanCtx = null
const isSvgSrc = (src) => /\.svg(?:$|[?#])|^data:image\/svg/i.test(src)

/**
 * Is this source safe to draw? One image without CORS (or an SVG, in some browsers)
 * taints the whole canvas and WebGL can then no longer read it, so each source is
 * tried once on a 1×1 canvas first. `key` is whatever makes it a different picture.
 */
function isClean(source          , key = '') {
  // 就活ボード：自前のガラス canvas（WebGL2 由来で汚染されない）は GPU 読み戻しを起こさず即 true にする
  if (source instanceof HTMLCanvasElement && source.dataset && 'glassClean' in source.dataset) return true
  const known = verdicts.get(source)
  if (known && known.key === key) return known.ok
  // 就活ボード：同一オリジンまたは CORS 検証済みの非 SVG 画像は仕様上キャンバスを汚染しないため getImageData を省く
  if (source instanceof HTMLImageElement && source.complete && source.naturalWidth > 0) {
    const src = key || source.currentSrc || source.src
    if (src && !isSvgSrc(src) && (isSameOrigin(src) || !!source.crossOrigin)) {
      verdicts.set(source, { key, ok: true })
      return true
    }
  }
  let ok = false
  try {
    if (!cleanCtx) {
      const probe = document.createElement('canvas')
      probe.width = probe.height = 1
      cleanCtx = probe.getContext('2d', { willReadFrequently: true })
    }
    if (cleanCtx) {
      cleanCtx.clearRect(0, 0, 1, 1)
      cleanCtx.drawImage(source, 0, 0, 1, 1)
      cleanCtx.getImageData(0, 0, 1, 1)
      ok = true
    }
  } catch {
    // 汚染したプローブ canvas は再利用できないので破棄して次回作り直す
    cleanCtx = null
    // SecurityError: another origin without CORS. InvalidStateError: a broken image.
  }
  verdicts.set(source, { key, ok })
  return ok
}

const waiting = new WeakMap                                   ()

/** True once the image can be drawn. Until then `onStale` is called when it arrives. */
function isLoaded(image                  , onStale             ) {
  if (image.complete) return image.naturalWidth > 0
  if (!onStale) return false
  let callbacks = waiting.get(image)
  if (!callbacks) {
    const pending = (callbacks = new Set())
    waiting.set(image, pending)
    image.addEventListener(
      'load',
      () => {
        waiting.delete(image)
        pending.forEach((notify) => notify())
      },
      { once: true },
    )
  }
  callbacks.add(onStale)
  return false
}

const isSameOrigin = (src        ) => {
  try {
    const url = new URL(src, location.href)
    return url.protocol === 'data:' || url.protocol === 'blob:' || url.origin === location.origin
  } catch {
    return false
  }
}

const copies = new Map                          ()

/** Our own copy of an image by URL: a CSS background, or an <img> the page loaded without CORS. */
function imageCopy(src        ) {
  let image = copies.get(src)
  if (!image) {
    if (copies.size > 200) copies.clear()
    image = new Image()
    if (!isSameOrigin(src)) image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.src = src
    copies.set(src, image)
  }
  return image
}

/** Draws an image or a video frame into its box the way `object-fit` and `object-position` place it. */
function drawFitted(ctx                          , source          , sw        , sh        , box     , radius        , style                     ) {
  const fit = style.objectFit
  let w = box.w
  let h = box.h
  if (fit !== 'fill') {
    const contain = Math.min(box.w / sw, box.h / sh)
    const k = fit === 'cover' ? Math.max(box.w / sw, box.h / sh) : fit === 'none' ? 1 : fit === 'scale-down' ? Math.min(1, contain) : contain
    w = sw * k
    h = sh * k
  }
  const [ox, oy] = placeOf(style.objectPosition, box.w - w, box.h - h)
  const clips = isRounded(radius) || w > box.w + 0.5 || h > box.h + 0.5
  if (clips) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(box.x, box.y, box.w, box.h, radius)
    ctx.clip()
  }
  ctx.drawImage(source, box.x + ox, box.y + oy, w, h)
  if (clips) ctx.restore()
}

const svgCache = new WeakMap                                                   ()
/** Set when this browser treats an SVG image as unreadable: icons are then left out. */
let svgTaints = false
// 就活ボード：SVG がキャンバスを汚染するかはブラウザ固有の挙動なので、初回1回だけ確認して以降は getImageData を省く
let svgClean = false

/**
 * Draws an inline SVG as an image. Colours that come from classes are inlined first.
 * Built once per element and rebuilt when the colour, the cache key or the size
 * changes, so an animated SVG keeps its first frame instead of rebuilding every call.
 */
function drawSvg(ctx                          , svg               , color        , box     , onStale                          , cacheKey        ) {
  if (svgTaints) return
  const key = `${color}|${cacheKey}|${Math.round(box.w)}x${Math.round(box.h)}`
  let entry = svgCache.get(svg)
  if (!entry || entry.key !== key) {
    const clone = svg.cloneNode(true)
    const originals = [svg, ...svg.querySelectorAll('*')]
    const clones = [clone, ...clone.querySelectorAll('*')]
    originals.forEach((original, i) => {
      const style = getComputedStyle(original)
      const target = clones[i]
      target.removeAttribute('class')
      target.style.fill = style.fill
      target.style.stroke = style.stroke
      target.style.animation = 'none'
    })
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(box.w))
    clone.setAttribute('height', String(box.h))
    clone.style.color = color
    const image = new Image()
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    entry = { key, image }
    svgCache.set(svg, entry)
  }
  if (!isLoaded(entry.image, onStale)) return
  if (!svgClean) {
    if (isClean(entry.image)) svgClean = true
    else { svgTaints = true; return }
  }
  ctx.drawImage(entry.image, box.x, box.y, box.w, box.h)
}

// ── Backgrounds: gradients and images ────────────────────────────────────────

function parseStops(args          , currentColor        )                {
  const stops         = []
  for (const arg of args) {
    const tokens = splitTop(arg, ' ')
    const positions           = []
    while (tokens.length && /^-?[\d.]+(%|px)$/.test(tokens[tokens.length - 1])) positions.unshift(tokens.pop()          )
    if (!tokens.length) continue // a colour hint (a position alone) is skipped
    const color = tokens.join(' ').replace(/currentcolor/gi, currentColor)
    if (!positions.length) stops.push({ color, at: null, px: false })
    for (const position of positions) stops.push({ color, at: parseFloat(position), px: position.endsWith('px') })
  }
  return stops.length > 1 ? stops : null
}

/** One layer of a computed `background-image`; null for what is not supported (conic gradients, image-set…). */
function parseImage(text        , currentColor        )                         {
  const url = /^url\((['"]?)(.*)\1\)$/.exec(text)
  if (url) return { kind: 'url', src: url[2] }
  const gradient = /^(repeating-)?(linear|radial)-gradient\(([\s\S]*)\)$/.exec(text)
  if (!gradient) return null
  const repeating = !!gradient[1]
  const args = splitTop(gradient[3], ',')
  // The first argument is the direction or the shape, unless it is already a colour.
  // "in oklab" (the interpolation space) is dropped: canvas always blends in sRGB.
  const first = args[0] ?? ''
  const head = first.replace(/\bin\s+[\w-]+(\s+\w+\s+hue)?/i, '').trim()
  const spaceOnly = head === '' && first !== ''
  if (gradient[2] === 'linear') {
    let angle = Math.PI
    let corner = ''
    let isDirection = spaceOnly
    if (/^to\s/.test(head)) {
      const v = /top/.test(head) ? 't' : /bottom/.test(head) ? 'b' : ''
      const hz = /left/.test(head) ? 'l' : /right/.test(head) ? 'r' : ''
      if (v && hz) corner = v + hz
      else angle = ({ t: 0, r: Math.PI / 2, b: Math.PI, l: Math.PI * 1.5 }                          )[v || hz] ?? Math.PI
      isDirection = true
    } else if (/^-?[\d.]+(deg|grad|rad|turn)$/.test(head)) {
      const n = parseFloat(head)
      angle = head.endsWith('turn') ? n * Math.PI * 2 : head.endsWith('grad') ? (n * Math.PI) / 200 : head.endsWith('rad') ? n : (n * Math.PI) / 180
      isDirection = true
    }
    const stops = parseStops(isDirection ? args.slice(1) : args, currentColor)
    return stops && { kind: 'linear', repeating, stops, angle, corner }
  }
  const isShape = spaceOnly || /^(circle|ellipse|closest-|farthest-|at\s|-?[\d.]+(px|%))/.test(head)
  const [shape = '', at = 'center'] = isShape ? head.split(/\s*\bat\s+/) : []
  const size = shape.match(/-?[\d.]+(px|%)/g) ?? []
  const stops = parseStops(isShape ? args.slice(1) : args, currentColor)
  return (
    stops && {
      kind: 'radial',
      repeating,
      stops,
      circle: /circle/.test(shape) || size.length === 1,
      extent: /(closest|farthest)-(side|corner)/.exec(shape)?.[0] ?? 'farthest-corner',
      size,
      at,
    }
  )
}

const parsed = new Map                                    ()

function imagesOf(style                     ) {
  const value = style.backgroundImage
  const key = /currentcolor/i.test(value) ? `${value}|${style.color}` : value
  let images = parsed.get(key)
  if (!images) {
    if (parsed.size > 300) parsed.clear()
    images = splitTop(value, ',').map((image) => parseImage(image, style.color))
    parsed.set(key, images)
  }
  return images
}

/** A stop's colour at zero alpha. CSS fades in premultiplied colour, canvas does not, so "transparent" has to keep the hue next to it. */
function clearOf(color        ) {
  const legacy = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(color)
  if (legacy) return `rgba(${legacy[1]}, ${legacy[2]}, ${legacy[3]}, 0)`
  const modern = /^([a-z-]+\([^/)]+?)\s*(\/[^)]*)?\)$/.exec(color)
  return modern ? `${modern[1]} / 0)` : color
}

/**
 * Resolves stop positions along a gradient line `length` px long. Returns the part of
 * the line the stops span (`from`..`to`, as fractions of it) and each stop inside that
 * part (0..1). `reach`: how far along the line the box extends (repeats cover it).
 */
function rampOf(stops        , length        , repeating         , reach = 1) {
  const at = stops.map((stop) => (stop.at === null ? null : stop.px ? stop.at / Math.max(length, 1e-6) : stop.at / 100))
  if (at[0] === null) at[0] = 0
  if (at[at.length - 1] === null) at[at.length - 1] = 1
  for (let i = 1; i < at.length; i++) {
    if (at[i] === null) {
      // Stops without a position are spread evenly between their neighbours.
      let j = i
      while (at[j] === null) j++
      const a = at[i - 1]
      const b = Math.max(at[j]          , a)
      for (let k = i; k < j; k++) at[k] = a + ((b - a) * (k - i + 1)) / (j - i + 1)
    }
    at[i] = Math.max(at[i]          , at[i - 1]          )
  }
  let list                     = []
  stops.forEach((stop, i) => {
    const p = at[i]
    const before = stops[i - 1]
    const after = stops[i + 1]
    // A transparent stop becomes its neighbours' colours at zero alpha (see clearOf).
    const fades = !isVisibleColor(stop.color)
    const fromBefore = fades && !!before && isVisibleColor(before.color)
    const toAfter = fades && !!after && isVisibleColor(after.color)
    if (fromBefore) list.push([p, clearOf(before.color)])
    if (toAfter) list.push([p, clearOf(after.color)])
    if (!fromBefore && !toAfter) list.push([p, stop.color])
  })
  let from = list[0][0]
  let to = list[list.length - 1][0]
  const period = to - from
  if (repeating && period > 1e-4) {
    const first = Math.floor(-from / period)
    const count = Math.ceil((reach - from) / period) - first
    if (count > 200) return null
    const one = list
    list = []
    for (let k = first; k < first + count; k++) for (const [p, color] of one) list.push([p + k * period, color])
    from += first * period
    to = from + count * period
  }
  // Stops that all share one position are a hard edge: keep the line a hair long, or canvas paints nothing.
  const span = Math.max(to - from, 0.02 / Math.max(length, 1e-6))
  return { from, to: from + span, stops: list.map(([p, color])                   => [Math.min(1, Math.max(0, (p - from) / span)), color]) }
}

/** Fills (0, 0, w, h) with a CSS gradient. */
function fillGradient(ctx                          , gradient          , w        , h        ) {
  if (gradient.kind === 'linear') {
    let angle = gradient.angle
    if (gradient.corner) {
      // "to top right": the line that puts the two neighbouring corners on the 50 % mark.
      const base = Math.atan2(h, w)
      angle = ({ tr: base, br: Math.PI - base, bl: Math.PI + base, tl: -base }                          )[gradient.corner] ?? base
    }
    const sin = Math.sin(angle)
    const cos = Math.cos(angle)
    const length = Math.abs(w * sin) + Math.abs(h * cos)
    const ramp = rampOf(gradient.stops, length, gradient.repeating)
    if (!ramp) return
    // The gradient line runs through the centre of the box.
    const x = (t        ) => w / 2 + sin * length * (t - 0.5)
    const y = (t        ) => h / 2 - cos * length * (t - 0.5)
    const fill = ctx.createLinearGradient(x(ramp.from), y(ramp.from), x(ramp.to), y(ramp.to))
    for (const [p, color] of ramp.stops) fill.addColorStop(p, color)
    ctx.fillStyle = fill
    ctx.fillRect(0, 0, w, h)
    return
  }
  const [cx, cy] = placeOf(gradient.at, w, h)
  const dx = [Math.abs(cx), Math.abs(w - cx)]
  const dy = [Math.abs(cy), Math.abs(h - cy)]
  const pick = gradient.extent.startsWith('closest') ? Math.min : Math.max
  let rx = pick(...dx)
  let ry = pick(...dy)
  if (gradient.size.length) {
    rx = lengthOf(gradient.size[0], w)
    ry = gradient.size[1] ? lengthOf(gradient.size[1], h) : rx
  } else if (gradient.circle) rx = ry = gradient.extent.endsWith('corner') ? Math.hypot(rx, ry) : pick(rx, ry)
  else if (gradient.extent.endsWith('corner')) {
    rx *= Math.SQRT2
    ry *= Math.SQRT2
  }
  if (rx < 0.01 || ry < 0.01) return
  const ramp = rampOf(gradient.stops, rx, gradient.repeating, Math.hypot(Math.max(...dx) / rx, Math.max(...dy) / ry))
  if (!ramp) return
  const inner = Math.max(0, rx * ramp.from)
  const fill = ctx.createRadialGradient(0, 0, inner, 0, 0, Math.max(rx * ramp.to, inner + 1e-3))
  for (const [p, color] of ramp.stops) fill.addColorStop(p, color)
  // An ellipse is a circle squeezed along y.
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(1, ry / rx)
  ctx.fillStyle = fill
  ctx.fillRect(-cx, (-cy * rx) / ry, w, (h * rx) / ry)
  ctx.restore()
}

/**
 * Paints an element's `background-image` layers. `area` is the box they are sized and
 * positioned in, `bounds` the part of it worth painting. The caller has clipped to the box.
 */
function paintBackgrounds(ctx                          , style                     , area     , bounds     , onStale             ) {
  const images = imagesOf(style)
  const sizes = splitTop(style.backgroundSize, ',')
  const positions = splitTop(style.backgroundPosition, ',')
  const repeats = splitTop(style.backgroundRepeat, ',')
  // The first layer is the top one: paint from the last.
  for (let n = images.length - 1; n >= 0; n--) {
    const image = images[n]
    if (!image) continue
    let source                          = null
    let tw = area.w
    let th = area.h
    if (image.kind === 'url') {
      source = imageCopy(image.src)
      if (!isLoaded(source, onStale) || !isClean(source)) continue
      tw = source.naturalWidth
      th = source.naturalHeight
    }
    // Tile size: gradients have no size of their own and fill the area.
    const size = sizes[n % sizes.length] ?? 'auto'
    if (size === 'cover' || size === 'contain') {
      const k = (size === 'cover' ? Math.max : Math.min)(area.w / tw, area.h / th)
      tw *= k
      th *= k
    } else {
      const [sw = 'auto', sh = 'auto'] = splitTop(size, ' ')
      const ratio = tw / th
      if (sw !== 'auto') tw = lengthOf(sw, area.w)
      if (sh !== 'auto') th = lengthOf(sh, area.h)
      if (source && sw !== 'auto' && sh === 'auto') th = tw / ratio
      if (source && sw === 'auto' && sh !== 'auto') tw = th * ratio
    }
    if (!(tw >= 0.5 && th >= 0.5)) continue
    const [ox, oy] = placeOf(positions[n % positions.length] ?? '0% 0%', area.w - tw, area.h - th)
    const repeat = repeats[n % repeats.length] ?? 'repeat'
    const [repeatX, repeatY = repeatX] = repeat.split(' ')
    const tilesX = repeat !== 'repeat-y' && repeatX !== 'no-repeat'
    const tilesY = repeat !== 'repeat-x' && repeatY !== 'no-repeat'
    // Only the tiles that reach the visible part.
    const x0 = area.x + ox
    const y0 = area.y + oy
    const i0 = tilesX ? Math.floor((bounds.x - x0) / tw) : 0
    const i1 = tilesX ? Math.floor((bounds.x + bounds.w - x0 - 0.01) / tw) : 0
    const j0 = tilesY ? Math.floor((bounds.y - y0) / th) : 0
    const j1 = tilesY ? Math.floor((bounds.y + bounds.h - y0 - 0.01) / th) : 0
    // A very fine pattern blurs to nothing under glass: not worth hundreds of tiles.
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 400) continue
    try {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          ctx.save()
          ctx.translate(x0 + i * tw, y0 + j * th)
          if (source) ctx.drawImage(source, 0, 0, tw, th)
          else fillGradient(ctx, image            , tw, th)
          ctx.restore()
        }
      }
    } catch {
      // A colour this browser's canvas cannot parse: the layer is left out
      // (the gradient is built before anything else is saved, so one restore is owed).
      ctx.restore()
    }
  }
}

// ── Text and backdrop blur ───────────────────────────────────────────────────

// 就活ボード：フォントごとの ascent / descent / 空白幅をキャッシュして毎テキストノードの measureText を省く
const fontMetricsCache = new Map()

/** Draws one text node line by line, where the page laid it out and in its own font. */
function drawText(
  ctx                          ,
  node      ,
  style                     ,
  originX        ,
  originY        ,
  lang                    ,
  isVisible                            ,
  range       ,
  textState   ,
) {
  const raw = node.textContent ?? ''
  let text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return
  range.selectNodeContents(node)
  const rects = range.getClientRects()
  const nRects = rects.length
  if (!nRects) return
  // 就活ボード：大半のラベル・数字は1行なので配列確保や単語分割を省く
  let single = null
  let lines = null
  if (nRects === 1) {
    const r0 = rects[0]
    if (r0.width <= 0.5 || !isVisible(r0)) return
    single = r0
  } else {
    let anyVisible = false
    lines = []
    for (let i = 0; i < nRects; i++) {
      const r = rects[i]
      if (r.width <= 0.5) continue
      lines.push(r)
      if (!anyVisible && isVisible(r)) anyVisible = true
    }
    if (!anyVisible) return
    if (lines.length === 1) single = lines[0]
  }
  // The page shows the transformed text. Upper and lower case follow the page's
  // language (Turkish i → İ); browsers capitalise without it.
  const transform = style.textTransform
  if (transform === 'uppercase') text = text.toLocaleUpperCase(lang)
  else if (transform === 'lowercase') text = text.toLocaleLowerCase(lang)
  else if (transform === 'capitalize') text = text.replace(/(^|\s)(\S)/g, (_, gap        , letter        ) => gap + letter.toUpperCase())
  const rtl = style.direction === 'rtl'
  const dir = rtl ? 'rtl' : 'ltr'
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  const spacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
  // 就活ボード：同じ canvas・フォント・字間・書字方向が続くときは重い ctx.font 等の再設定を省く
  if (textState.ctx !== ctx) {
    textState.ctx = ctx
    textState.font = font
    textState.spacing = spacing
    textState.dir = dir
    ctx.font = font
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing
    ctx.direction = dir
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
  } else {
    if (textState.font !== font) { textState.font = font; ctx.font = font }
    if (textState.spacing !== spacing) { textState.spacing = spacing; if ('letterSpacing' in ctx) ctx.letterSpacing = spacing }
    if (textState.dir !== dir) { textState.dir = dir; ctx.direction = dir }
  }
  ctx.fillStyle = style.color
  const mKey = `${font}|${spacing}`
  let fm = fontMetricsCache.get(mKey)
  if (!fm) {
    if (fontMetricsCache.size > 200) fontMetricsCache.clear()
    // 就活ボード：fontBoundingBoxAscent/Descent はフォント全体の値で文字によらないため ASCII だけで測り、不要な代替フォント探索と空白幅計測を省く
    const metrics = ctx.measureText('Hg')
    fm = { ascent: metrics.fontBoundingBoxAscent, descent: metrics.fontBoundingBoxDescent, space: -1 }
    fontMetricsCache.set(mKey, fm)
  }
  const { ascent, descent } = fm
  const spaceOf = () => (fm.space < 0 ? (fm.space = ctx.measureText(' ').width) : fm.space)
  if (single) {
    const lead = !rtl && /^\s/.test(raw) && single.width - ctx.measureText(text).width > spaceOf() * 0.5 ? spaceOf() : 0
    const baseline = single.top - originY + (single.height - (ascent + descent)) / 2 + ascent
    ctx.fillText(text, single.left - originX + lead, baseline)
    return
  }
  // Fill each line with as many words as fit (a single line takes them all).
  const words = text.split(' ')
  let next = 0
  for (let i = 0; i < lines.length; i++) {
    const rect = lines[i]
    let line = ''
    if (i === lines.length - 1) line = words.slice(next).join(' ')
    else {
      while (next < words.length) {
        const candidate = line ? `${line} ${words[next]}` : words[next]
        if (line && ctx.measureText(candidate).width > rect.width + 1) break
        line = candidate
        next++
      }
    }
    if (!line || !isVisible(rect)) continue
    // A leading space takes room only after an inline neighbour (not at the start of a
    // block): then the line box is wider than its words, and the text starts further in.
    const lead = i === 0 && !rtl && /^\s/.test(raw) && rect.width - ctx.measureText(line).width > spaceOf() * 0.5 ? spaceOf() : 0
    const baseline = rect.top - originY + (rect.height - (ascent + descent)) / 2 + ascent
    ctx.fillText(line, rect.left - originX + lead, baseline)
  }
}

let scratch

/**
 * Blurs a box of the canvas in place (the counterpart of `backdrop-filter: blur()`).
 * Like CSS, only what is inside the box is blurred and its edge pixels repeat outwards,
 * so content next to a frosted bar does not bleed into it.
 */
function blurBackdrop(ctx                          , box     , radius        , blurPx        ) {
  const matrix = ctx.getTransform()
  const scale = matrix.a
  // (A context may be scaled a hair differently each way: the engine fits a small picture to its canvas.)
  const scaleY = matrix.d
  const left = Math.max(0, Math.floor(box.x * scale + matrix.e))
  const top = Math.max(0, Math.floor(box.y * scaleY + matrix.f))
  const w = Math.min(ctx.canvas.width, Math.ceil((box.x + box.w) * scale + matrix.e)) - left
  const h = Math.min(ctx.canvas.height, Math.ceil((box.y + box.h) * scaleY + matrix.f)) - top
  if (w < 1 || h < 1) return
  const pad = Math.ceil(blurPx * scale * 3)
  scratch ??= document.createElement('canvas')
  scratch.width = w + 2 * pad
  scratch.height = h + 2 * pad
  const copy = scratch.getContext('2d')
  if (!copy) return
  copy.imageSmoothingEnabled = false
  copy.drawImage(ctx.canvas, left, top, w, h, pad, pad, w, h)
  copy.drawImage(scratch, pad, pad, 1, h, 0, pad, pad, h)
  copy.drawImage(scratch, pad + w - 1, pad, 1, h, pad + w, pad, pad, h)
  copy.drawImage(scratch, 0, pad, w + 2 * pad, 1, 0, 0, w + 2 * pad, pad)
  copy.drawImage(scratch, 0, pad + h - 1, w + 2 * pad, 1, 0, pad + h, w + 2 * pad, pad)
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(box.x, box.y, box.w, box.h, radius)
  ctx.clip()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.clearRect(left, top, w, h)
  ctx.filter = `blur(${blurPx * scale}px)`
  ctx.drawImage(scratch, left - pad, top - pad)
  ctx.restore()
}

// ── Masks ────────────────────────────────────────────────────────────────────

/**
 * An element's mask when it is one gradient laid over its whole box (`mask-image` with the size,
 * place and repeat it has unless told otherwise): a fade at an edge, a band of a progressive
 * blur. Null for no mask and for every other kind, which is left unseen as before.
 */
function maskOf(style                     , box     )                  {
  const value = style.maskImage || style.webkitMaskImage
  if (!value || value === 'none' || !value.includes('gradient(')) return null
  if (splitTop(value, ',').length !== 1) return null
  const size = style.maskSize || 'auto'
  const place = style.maskPosition || '0% 0%'
  if ((size !== 'auto' && size !== 'auto auto') || !/^(0%|0px) (0%|0px)$/.test(place)) return null
  // A stop written from the far end stays `calc(100% - 12px)` in the computed value: it is
  // worked out here, along the width for a gradient that runs sideways and the height otherwise.
  const sideways = /gradient\(\s*(to\s+(left|right)\s*,|(90|270|-90)deg)/.test(value)
  const span = sideways ? box.w : box.h
  const text = value.replace(/calc\(\s*(-?[\d.]+)%\s*([+-])\s*([\d.]+)px\s*\)/g, (_, share, sign, px) => `${(span * Number(share)) / 100 + (sign === '-' ? -1 : 1) * Number(px)}px`)
  if (text.includes('calc(')) return null
  const image = parseImage(text, style.color)
  return image && image.kind !== 'url' ? image : null
}

/** One reusable canvas per nested mask level. */
const maskScratch                                           = []
let maskDepth = 0

/**
 * Paints an element through its mask: what `paint` draws shows as much as the mask says, and what
 * was there before it shows through the rest. As on the page, nothing of the element shows
 * outside its box.
 * 就活ボード：親の大きな canvas から before/after へ2回 drawImage すると GPU フラッシュで大きく止まるため、
 * 使い回す1枚の補助 canvas へ直接描いて destination-in でマスクしてから親へ1回重ねる。
 */
function paintMasked(ctx                          , box     , mask          , paint            ) {
  const matrix = ctx.getTransform()
  const left = Math.max(0, Math.floor(box.x * matrix.a + matrix.e))
  const top = Math.max(0, Math.floor(box.y * matrix.d + matrix.f))
  const w = Math.min(ctx.canvas.width, Math.ceil((box.x + box.w) * matrix.a + matrix.e)) - left
  const h = Math.min(ctx.canvas.height, Math.ceil((box.y + box.h) * matrix.d + matrix.f)) - top
  if (w < 1 || h < 1) return
  let entry = maskScratch[maskDepth]
  if (!entry) {
    const canvas = document.createElement('canvas')
    entry = { canvas, ctx: canvas.getContext('2d') }
    maskScratch[maskDepth] = entry
  }
  const { canvas, ctx: layer } = entry
  if (!layer) return void paint(ctx)
  if (canvas.width < w || canvas.height < h) {
    canvas.width = Math.max(canvas.width, w)
    canvas.height = Math.max(canvas.height, h)
  }
  layer.setTransform(1, 0, 0, 1, 0, 0)
  layer.globalAlpha = 1
  layer.filter = 'none'
  layer.globalCompositeOperation = 'source-over'
  layer.clearRect(0, 0, w, h)
  layer.save()
  layer.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e - left, matrix.f - top)
  layer.beginPath()
  layer.rect(box.x, box.y, box.w, box.h)
  layer.clip()
  maskDepth++
  try {
    paint(layer)
  } finally {
    maskDepth--
    layer.restore()
  }
  try {
    // The mask's own alpha is what counts (`mask-mode: alpha`, as a gradient's is read).
    layer.globalAlpha = 1
    layer.filter = 'none'
    layer.globalCompositeOperation = 'destination-in'
    layer.setTransform(matrix.a, 0, 0, matrix.d, matrix.e - left + box.x * matrix.a, matrix.f - top + box.y * matrix.d)
    fillGradient(layer, mask, box.w, box.h)
    layer.setTransform(1, 0, 0, 1, 0, 0)
    layer.globalCompositeOperation = 'source-over'
  } catch {
    layer.setTransform(1, 0, 0, 1, 0, 0)
    layer.globalCompositeOperation = 'source-over'
  }
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.filter = 'none'
  ctx.drawImage(canvas, 0, 0, w, h, left, top, w, h)
  ctx.restore()
}

// ── The walk ─────────────────────────────────────────────────────────────────

/**
 * Where a child paints among its siblings (CSS 2.1 appendix E, per parent):
 * 0 negative z-index, 1 content in the flow, 2 positioned and stacking boxes, 3 positive z-index.
 */
function layerOf(style                     , inFlexOrGrid         )                             {
  const positioned = style.position !== 'static'
  const z = (positioned || inFlexOrGrid) && style.zIndex !== 'auto' ? parseInt(style.zIndex, 10) || 0 : 0
  if (z) return [z < 0 ? 0 : 3, z]
  const stacks =
    positioned ||
    style.opacity !== '1' ||
    style.transform !== 'none' ||
    style.filter !== 'none' ||
    style.isolation === 'isolate' ||
    (style.backdropFilter || 'none') !== 'none'
  return [stacks ? 2 : 1, 0]
}

/**
 * Paints `root` and everything inside it into `ctx`. The context must already be
 * scaled so that one unit is one CSS px. Boxes that clip their overflow clip their
 * children; fixed and sticky elements are painted last, on top.
 */
/** A computed `clip-path` of the `inset()` or `path()` kind as a canvas path; anything else is not clipped. */
function clipShape(value        , box     )                {
  if (!value || value === 'none') return null
  const path = /^path\((?:[a-z-]+\s*,\s*)?["'](.*)["']\)$/s.exec(value)
  if (path) {
    const shape = new Path2D()
    shape.addPath(new Path2D(path[1]), new DOMMatrix().translate(box.x, box.y))
    return shape
  }
  const inset = /^inset\((.*)\)$/s.exec(value)
  if (!inset) return null
  const [sides, round = ''] = inset[1].split(/\s+round\s+/)
  const length = (token        , of        ) => (token.endsWith('%') ? (parseFloat(token) / 100) * of : parseFloat(token) || 0)
  const t = sides.trim().split(/\s+/)
  const top = length(t[0], box.h)
  const right = length(t[1] ?? t[0], box.w)
  const bottom = length(t[2] ?? t[0], box.h)
  const left = length(t[3] ?? t[1] ?? t[0], box.w)
  const w = Math.max(0, box.w - left - right)
  const h = Math.max(0, box.h - top - bottom)
  const shape = new Path2D()
  shape.roundRect(box.x + left, box.y + top, w, h, Math.min(round ? length(round.trim().split(/\s+/)[0], Math.min(w, h)) : 0, w / 2, h / 2))
  return shape
}

const SIDES = ['Top', 'Right', 'Bottom', 'Left']
/** The point as far past `p` as `q` is before it. */
const past = (p       , q       )        => [2 * p[0] - q[0], 2 * p[1] - q[1]]

/** Screen-reader-only text (a 1 px square) and empty boxes: never painted. */
const isEmpty = (rect         ) => rect.width <= 0 || rect.height <= 0 || (rect.width <= 1 && rect.height <= 1)

let locale
/** The page's language as a locale, worked out once for each value of `lang`. */
function localeOf(lang        ) {
  if (locale?.of === lang) return locale.is
  let is
  try {
    is = Intl.getCanonicalLocales(lang)[0]
  } catch {
    // Not a language tag: the default locale's rules apply.
  }
  locale = { of: lang, is }
  return is
}

export function drawDom(ctx                          , root         , options                    ) {
  const { origin, region, pinnedIn, skip, onStale, cacheKey = document.documentElement.className, found, full } = options
  const originX = origin.left
  const originY = origin.top
  const deferred                                          = []
  const intersects = (rect         ) =>
    !region || (rect.right > region.left && rect.left < region.right && rect.bottom > region.top && rect.top < region.bottom)
  const lang = localeOf(document.documentElement.lang)
  const range = document.createRange()
  const textState = { ctx: null, font: '', spacing: '', dir: '' }

  const walk = (element         , parentOpacity        , isDeferred = false, style = getComputedStyle(element), measured          ) => {
    if (skip?.(element)) return
    if (style.display === 'none' || style.visibility === 'hidden') return
    // 就活ボード：開ききったときの濃さで描く要素（暗幕など）
    const opacity = parentOpacity * (full?.includes(element) ? 1 : Number(style.opacity))
    if (opacity < 0.01) return
    if (!isDeferred && element !== root && (style.position === 'fixed' || style.position === 'sticky')) {
      deferred.push({ element, opacity: parentOpacity })
      found?.pinned.push(element)
      return
    }
    const drawChildren = () => {
      // What `content-visibility: hidden` or a closed <details> keeps out of sight still has its boxes:
      // none of it is painted (of a closed <details>, only its summary shows).
      if (style.contentVisibility === 'hidden') return
      const childNodes = element.childNodes
      const count = childNodes.length
      if (!count) return
      const summary = element instanceof HTMLDetailsElement && !element.open ? element.querySelector(':scope > summary') : undefined
      // 就活ボード：子ノードが1つだけの要素は layerOf（7プロパティ読取）と sort・配列確保を省く
      if (count === 1 && summary === undefined) {
        const only = childNodes[0]
        if (only instanceof Element) {
          if (skip?.(only)) return
          if (!found && region) {
            const rect = only.getBoundingClientRect()
            if (!isEmpty(rect)) {
              if (!intersects(rect)) return
              walk(only, opacity, false, getComputedStyle(only), rect)
              return
            }
            const cs = getComputedStyle(only)
            if (cs.display === 'contents') walk(only, opacity, false, cs)
            return
          }
          walk(only, opacity, false)
        } else if (only.nodeType === Node.TEXT_NODE && only.nodeValue && only.nodeValue.trim()) {
          ctx.globalAlpha = opacity
          drawText(ctx, only, style, originX, originY, lang, intersects, range, textState)
        }
        return
      }
      const inFlexOrGrid = /flex|grid/.test(style.display)
      const children                                                                                                          = []
      for (let i = 0; i < count; i++) {
        const node = childNodes[i]
        if (summary !== undefined && node !== summary) continue
        if (!(node instanceof Element)) {
          // 就活ボード：コメントや空白だけのテキストノードは children に入れない
          if (node.nodeType === Node.TEXT_NODE && node.nodeValue && node.nodeValue.trim()) {
            children.push({ node, childStyle: null, layer: 1, z: 0 })
          }
          continue
        }
        // 就活ボード：skip 対象は getComputedStyle / getBoundingClientRect より先に弾く
        if (skip?.(node)) continue
        let childStyle
        let rect
        if (!found && region) {
          // 就活ボード：drawAround（!found）では領域外要素を getComputedStyle より先に矩形で除外する
          rect = node.getBoundingClientRect()
          if (!isEmpty(rect)) {
            if (!intersects(rect)) continue
            childStyle = getComputedStyle(node)
            if (childStyle.display === 'none' || childStyle.visibility === 'hidden' || childStyle.contentVisibility === 'hidden') continue
          } else {
            childStyle = getComputedStyle(node)
            if (childStyle.display !== 'contents') continue
            rect = undefined
          }
        } else {
          childStyle = getComputedStyle(node)
          if (childStyle.display === 'none' || childStyle.visibility === 'hidden' || childStyle.contentVisibility === 'hidden') continue
          // Most siblings on the way down to the region lie outside it, and nothing of such a box is
          // painted (see `walk`): it is left out here, before its place among its siblings is worked
          // out, which takes most of what is read of an element. Kept whatever its box: an element
          // pinned to the viewport (it is met again at the end, and reported in `found`) and one
          // without a box of its own (`display: contents`).
          if (childStyle.position !== 'fixed' && childStyle.position !== 'sticky' && childStyle.display !== 'contents') {
            rect = node.getBoundingClientRect()
            if (isEmpty(rect) || !intersects(rect)) continue
          }
        }
        children.push({ node, childStyle, layer: 0, z: 0, rect })
      }
      if (!children.length) return
      if (children.length > 1) {
        for (let i = 0; i < children.length; i++) {
          const item = children[i]
          if (item.childStyle) {
            const [layer, z] = layerOf(item.childStyle, inFlexOrGrid)
            item.layer = layer
            item.z = z
          } else {
            item.layer = 1
          }
        }
        // The sort is stable: within a layer, document order.
        children.sort((a, b) => a.layer - b.layer || a.z - b.z)
      }
      for (let i = 0; i < children.length; i++) {
        const { node, childStyle, rect } = children[i]
        if (childStyle) walk(node           , opacity, false, childStyle, rect)
        else {
          ctx.globalAlpha = opacity
          drawText(ctx, node        , style, originX, originY, lang, intersects, range, textState)
        }
      }
    }
    if (style.display === 'contents') {
      drawChildren()
      return
    }
    // (Nothing on the page moves during a walk: a box measured among its siblings is still right.)
    const rect = measured ?? element.getBoundingClientRect()
    // Screen-reader-only text (a 1 px square) and empty boxes are not painted, a hairline is;
    // nothing outside the region is visited.
    if (isEmpty(rect) || !intersects(rect)) return
    if (found) {
      if (isDeferred) found.touched = true
      else if (!found.loose) {
        // A transform from a stylesheet stays put (a centred box); one written inline is a script's, and may follow the scroll.
        const inline = (element               ).style
        found.loose =
          style.animationName !== 'none' ||
          (style.backgroundImage !== 'none' && style.backgroundAttachment.includes('fixed')) ||
          (!!inline && !!(inline.transform || inline.translate || inline.rotate || inline.scale))
      }
    }
    const box      = { x: rect.left - originX, y: rect.top - originY, w: rect.width, h: rect.height }
    // A `clip-path` (inset or path) cuts the box and everything inside it, as on screen.
    const shape = clipShape(style.clipPath, box)
    if (shape) {
      ctx.save()
      ctx.clip(shape)
    }
    try {
      // A mask that is one gradient weighs the element against what is under it.
      const mask = maskOf(style, box)
      if (mask) paintMasked(ctx, box, mask, (layer) => {
        const prev = ctx
        ctx = layer
        // 補助 canvas は使い回し、終わると文字の設定が元に戻る。控えを消さないと、次のマスクの文字が既定の書体で描かれる
        try { paintBox(element, style, rect, box, opacity, drawChildren) } finally { ctx = prev; textState.ctx = null }
      })
      else paintBox(element, style, rect, box, opacity, drawChildren)
    } finally {
      if (shape) { ctx.restore(); textState.ctx = null }
    }
  }
  const paintBox = (element         , style                     , rect         , box     , opacity        , drawChildren            ) => {
    // 就活ボード：背景・枠線・クリップのいずれも無い要素では border-radius 4隅の読取を省く
    let radiusCache
    const radiusOfBox = () => (radiusCache ??= radiusOf(style, rect.width, rect.height))
    // Frosted veil (backdrop-filter: blur): blur what is already painted beneath it first,
    // otherwise text behind a translucent veil shows up sharp in the glass.
    const bf = style.backdropFilter
    const backdropBlur = bf && bf !== 'none' ? /blur\(([\d.]+)px\)/.exec(bf) : null
    if (backdropBlur) blurBackdrop(ctx, box, radiusOfBox(), Number(backdropBlur[1]))
    ctx.globalAlpha = opacity
    // `background-clip: text` paints the background inside the letters only: no box.
    const hasBox = style.backgroundClip !== 'text'
    // 就活ボード：背景の色だけを濃くしながら開く暗幕（スマホのシート）は、開ききったときの色で描く
    const fill = (full?.includes(element) && style.getPropertyValue('--glass-rest').trim()) || style.backgroundColor
    if (hasBox && isVisibleColor(fill)) {
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radiusOfBox())
      ctx.fillStyle = fill
      ctx.fill()
    }
    if (hasBox && style.backgroundImage !== 'none') {
      // The part of the box inside the region: only the tiles that reach it are painted.
      const bounds = { ...box }
      if (region) {
        bounds.x = Math.max(box.x, region.left - originX)
        bounds.y = Math.max(box.y, region.top - originY)
        bounds.w = Math.min(box.x + box.w, region.right - originX) - bounds.x
        bounds.h = Math.min(box.y + box.h, region.bottom - originY) - bounds.y
      }
      // A fixed background is laid out in the viewport, whatever the element's box.
      const area      = style.backgroundAttachment.includes('fixed') ? { x: -originX, y: -originY, w: innerWidth, h: innerHeight } : box
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radiusOfBox())
      ctx.clip()
      paintBackgrounds(ctx, style, area, bounds, onStale)
      ctx.restore()
    }
    // Each side has its own width, style and colour: a divider is a box with one side.
    // (Most boxes have no border: one read of the four widths together says so.)
    if (style.borderWidth !== '0px') {
      const radius = radiusOfBox()
      const sides = SIDES.map((side) => ({ width: parseFloat(style[`border${side}Width`]) || 0, line: style[`border${side}Style`], color: style[`border${side}Color`] }))
      const [top, right, bottom, left] = sides.map((side) => side.width)
      const even = sides.every((side) => side.width === top && side.line === sides[0].line && side.color === sides[0].color)
      // The corners of the box and of what its border surrounds, clockwise from the top left.
      const outer          = [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]]
      const inner          = [[box.x + left, box.y + top], [box.x + box.w - right, box.y + top], [box.x + box.w - right, box.y + box.h - bottom], [box.x + left, box.y + box.h - bottom]]
      sides.forEach(({ width, line, color }, i) => {
        // Sides that are all alike are one outline, drawn once.
        if (!(width > 0) || line === 'none' || !isVisibleColor(color) || (even && i > 0)) return
        ctx.save()
        ctx.beginPath()
        if (even) ctx.roundRect(box.x + width / 2, box.y + width / 2, box.w - width, box.h - width, insetRadius(radius, width / 2))
        else {
          // A side of its own is a line down the middle of its band, longer than the band, cut where
          // the band ends: on a mitre where it meets a neighbour, square where it has none. The cut is
          // the band stretched to three times its depth, so that it takes nothing off the line's long edges.
          const [a, b, c, d] = [outer[i], outer[(i + 1) % 4], inner[(i + 1) % 4], inner[i]]
          if (isRounded(radius)) {
            ctx.roundRect(box.x, box.y, box.w, box.h, radius)
            ctx.clip()
            ctx.beginPath()
          }
          for (const [x, y] of [past(a, d), past(b, c), past(c, b), past(d, a)]) ctx.lineTo(x, y)
          ctx.clip()
          ctx.beginPath()
          const from        = [(a[0] + d[0]) / 2, (a[1] + d[1]) / 2]
          const to        = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2]
          ctx.moveTo(...past(from, to))
          ctx.lineTo(...past(to, from))
        }
        ctx.lineWidth = width
        ctx.strokeStyle = color
        ctx.setLineDash(line === 'dashed' ? [4, 3] : [])
        ctx.stroke()
        ctx.restore()
      })
    }
    if (element instanceof SVGSVGElement) {
      drawSvg(ctx, element, style.color, box, onStale, cacheKey)
      return
    }
    if (element instanceof HTMLCanvasElement) {
      if (!element.width || !element.height || !isClean(element)) return
      // 就活ボード：広がりながら出る板のガラスは、広がりきった大きさで写す。途中の大きさで写すと、上のボタンに板の外が残る
      const still = 'glassGrows' in element.dataset && element.parentElement
      if (still) {
        const host = still.getBoundingClientRect()
        const k = host.width / (still.offsetWidth || host.width)
        const x = box.x + host.left - rect.left + (still.clientLeft + element.offsetLeft) * k
        const y = box.y + host.top - rect.top + (still.clientTop + element.offsetTop) * k
        ctx.drawImage(element, x, y, element.offsetWidth * k, element.offsetHeight * k)
      } else ctx.drawImage(element, box.x, box.y, box.w, box.h)
      return
    }
    if (element instanceof HTMLImageElement) {
      const src = element.currentSrc || element.src
      if (!src) return
      // The element itself when the canvas stays readable, otherwise our own CORS copy.
      const image = element.complete && element.naturalWidth && isClean(element, src) ? element : imageCopy(src)
      if (isLoaded(image, onStale) && isClean(image, src)) drawFitted(ctx, image, image.naturalWidth, image.naturalHeight, box, radiusOfBox(), style)
      return
    }
    if (element instanceof HTMLVideoElement) {
      // The current frame; `live` glass follows the playback.
      if (element.readyState >= 2 && element.videoWidth && isClean(element, element.currentSrc)) drawFitted(ctx, element, element.videoWidth, element.videoHeight, box, radiusOfBox(), style)
      return
    }
    const clips = element !== root && style.overflow !== 'visible' && element !== document.body && element !== document.documentElement
    if (clips) {
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, box.w, box.h, radiusOfBox())
      ctx.clip()
    }
    drawChildren()
    if (clips) { ctx.restore(); textState.ctx = null }
  }
  walk(root, 1)
  for (let i = 0; i < deferred.length; i++) {
    if (pinnedIn) {
      const rect = deferred[i].element.getBoundingClientRect()
      if (!(rect.right > pinnedIn.left && rect.left < pinnedIn.right && rect.bottom > pinnedIn.top && rect.top < pinnedIn.bottom)) continue
    }
    walk(deferred[i].element, deferred[i].opacity, true)
  }
  ctx.globalAlpha = 1
}

/**
 * Paints what surrounds a box of the viewport, `reach` px past it on every side, with the box's
 * top-left on the context's origin: what a glass rim mirrors (`GlassLens.reflection`).
 */
export function drawAround(
  ctx                          ,
  root         ,
  box                                                              ,
  reach        ,
  options                                              ,
) {
  drawDom(ctx, root, {
    ...options,
    origin: box,
    region: { left: box.left - reach, top: box.top - reach, right: box.left + box.width + reach, bottom: box.top + box.height + reach },
  })
}
