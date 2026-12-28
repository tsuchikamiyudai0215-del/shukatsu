// 就活ボードへの移植：Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）の controls/glass/draw.ts から型を外しただけのもの。
// このアプリで使わない物は入れていない。残した所の中身は1文字も変えていない（import の行き先に .js を付けたのと、行末の空白を落としたのを除く）。
// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は js/glass/LICENSE にある。

// Canvas2D helpers for the layers beneath the glass. Coordinates are CSS px.

export function roundRect(ctx                          , x        , y        , w        , h        , r        ) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.roundRect(x, y, Math.max(w, 0), Math.max(h, 0), rr)
}

let cachedFont = ''
/** The page's font stack, so canvas labels match the DOM. */
export function fontFamily() {
  if (!cachedFont && typeof document !== 'undefined') cachedFont = getComputedStyle(document.body).fontFamily
  return cachedFont || 'system-ui, sans-serif'
}

/** Slider-style track: flat inactive pill plus a flat accent fill ending at `fillEnd`. */
export function drawTrack(
  ctx                          ,
  o

   ,
) {
  const { x, y, length, height, fillEnd } = o
  roundRect(ctx, x, y - height / 2, length, height, height / 2)
  ctx.fillStyle = o.track
  ctx.fill()

  const end = Math.max(x + height, fillEnd)
  if (fillEnd <= x || (o.fillOpacity ?? 1) <= 0) return
  ctx.save()
  ctx.globalAlpha = o.fillOpacity ?? 1
  roundRect(ctx, x, y - height / 2, end - x, height, height / 2)
  ctx.fillStyle = o.accent
  ctx.fill()
  ctx.restore()
}

/** Scales the slider's spatial optics (designed for a 120-unit lens) to another lens height. */
export function scaleOptics                                                                                                                            (
  o   ,
  k        ,
)    {
  return {
    ...o,
    refraction: o.refraction * k,
    restRefraction: o.restRefraction * k,
    bevelWidth: o.bevelWidth * k,
    shadowSoftness: o.shadowSoftness * k,
    shadowOffset: o.shadowOffset * k,
  }
}
