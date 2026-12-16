/* eslint-disable */
// 就活ボードへの移植：Liquid Glass UI の controls/Switch.tsx を、React 抜きで今のチェックボックス（input.sw）に付けたもの。
// つまみの動き（ばね・押したときのレンズ・はじいて切り替え）と大きさ・数字は Switch.tsx のまま。
// 違うのは殻だけ：UI SDK の Switch の代わりに、本物の <input type="checkbox"> をそのまま操作に使う
// （data-change での保存・ラベルを押したとき・キーボードは今までどおり input が受ける）。
// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen — https://github.com/bilalgursen/liquid-glass
// 全文は js/glass/LICENSE にある。
// 3か所だけ足した（「就活ボード：」の印）：
// 1. canvas に data-glass-clean を付ける。ほかのガラスが後ろを撮るとき（dom-snapshot.js の isClean）、汚れないと分かっている絵で読み戻しを起こさないため。
// 2. 外すときに canvas の大きさを 0 にする。iPhone の Safari は Canvas2D のメモリの上限がきつく、開け閉めを繰り返すと溜まるため。
// 3. 引いて離したあとの切り替え（setTimeout）は、その間に外されていたらやめる。外した input に change を出して、消えた会社に保存しないため。

import { drawTrack, scaleOptics } from './controls/draw.js'
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring } from './controls/physics.js'

const TRACK = { w: 137, h: 60 }
const KNOB = { w: 81, h: 51 }
const PAD = (TRACK.h - KNOB.h) / 2
const MARGIN = { x: 60, top: 50, bottom: 130 }
/** iPhone の切り替えと同じ 31px の高さにする（ライブラリの md は 28px） */
const HEIGHT = 31
const FLICK = { speed: 0.11, window: 80 }

/**
 * input（type=checkbox）を、ガラスのつまみの切り替えにする。input は span.glass-sw で包み、
 * その中に canvas を重ねる。描くのは controls/runtime.js（WebGL2 の別の入れ物）。
 * 返す destroy() で元に戻す。描けないとき（WebGL2 が無い）は、元の CSS の見た目のまま。
 */
export function glassSwitch(input, { lensScale = 1.55, refraction = 26, knobBounce = 0.3, color } = {}) {
  const unit = HEIGHT / TRACK.h
  const w = TRACK.w * unit
  const h = TRACK.h * unit
  const travel = TRACK.w - KNOB.w - PAD * 2

  const wrap = document.createElement('span')
  wrap.className = 'glass-sw'
  wrap.dataset.theme = 'dark' // 画面は暗い色だけなので、controls の色も暗いほうを使う
  wrap.style.cssText = `position:relative;display:inline-block;flex:0 0 auto;width:${w}px;height:${h}px`
  input.parentNode.insertBefore(wrap, input)
  wrap.appendChild(input)
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  // 就活ボード：自分で描いた絵なので汚れない。後ろを撮るほかのガラスに読み戻しの確かめを省かせる
  canvas.dataset.glassClean = ''
  canvas.style.cssText = `position:absolute;pointer-events:none;left:${-MARGIN.x * unit}px;top:${-MARGIN.top * unit}px;width:${(TRACK.w + MARGIN.x * 2) * unit}px;height:${(TRACK.h + MARGIN.top + MARGIN.bottom) * unit}px`
  wrap.appendChild(canvas)

  const on = () => input.checked
  const sim = { pos: { x: on() ? 1 : 0, v: 0 }, press: { x: 0, v: 0 }, pressed: false, dragPos: null }
  let drag = null
  /** 指で決めた向き。直後の click がそれと違う向きに切り替えようとしたら止める */
  let want = null
  let handle = null
  let disposed = false

  const spec = () => ({
    width: (TRACK.w + MARGIN.x * 2) * unit,
    height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
    unit,
    cursorLight: true,
    step(dt, reduced) {
      const s = sim
      const target = s.dragPos ?? (on() ? 1 : 0)
      if (reduced) {
        s.pos = { x: target, v: 0 }
        s.press = { x: s.pressed ? 1 : 0, v: 0 }
        return false
      }
      // The knob swells into the clear lens while it crosses the track, then settles.
      const travelling = s.dragPos === null && Math.abs(s.pos.x - target) > 0.08
      const a = s.dragPos !== null ? stepSpring(s.pos, target, 40, 1, dt) : stepSpring(s.pos, target, 15, 1 - knobBounce, dt)
      const b = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt)
      return a || b
    },
    draw(bg, _fg, tokens) {
      const s = sim
      drawTrack(bg, {
        x: MARGIN.x * unit,
        y: (MARGIN.top + TRACK.h / 2) * unit,
        length: w,
        height: h,
        fillEnd: (MARGIN.x + TRACK.w) * unit,
        track: tokens.track,
        accent: color ?? tokens.accent,
        fillOpacity: saturate(s.pos.x),
      })
      const k = (KNOB.h * lensScale) / 120
      const o = { ...scaleOptics(sliderOptics, k), refraction, cornerRadius: 999 }
      const lens = pressedLens(s.press.x, KNOB, { w: KNOB.w * lensScale, h: KNOB.h * lensScale }, 1, o)
      return {
        ...lens,
        x: MARGIN.x + PAD + KNOB.w / 2 + s.pos.x * travel,
        y: MARGIN.top + TRACK.h / 2,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        // The resting knob stays a white pill in both themes.
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef',
      }
    },
  })

  const invalidate = () => handle?.invalidate()
  const localX = (e) => e.clientX - input.getBoundingClientRect().left
  const onDown = (e) => {
    if (input.disabled || e.button !== 0 || drag) return
    input.setPointerCapture(e.pointerId)
    sim.pressed = true
    drag = { id: e.pointerId, startX: localX(e), startPos: on() ? 1 : 0, moved: false, trail: [{ x: localX(e), t: e.timeStamp }] }
    invalidate()
  }
  const onMove = (e) => {
    const d = drag
    if (!d || e.pointerId !== d.id) return
    d.trail.push({ x: localX(e), t: e.timeStamp })
    while (d.trail.length > 2 && e.timeStamp - d.trail[0].t > FLICK.window) d.trail.shift()
    const dx = localX(e) - d.startX
    if (!d.moved && Math.abs(dx) < 3) return
    d.moved = true
    sim.dragPos = saturate(d.startPos + dx / (travel * unit))
    invalidate()
  }
  const onUp = (e) => {
    const d = drag
    if (d && e.pointerId !== d.id) return
    drag = null
    sim.pressed = false
    invalidate()
    if (!d) return
    // Taken by the browser (a scroll, a system gesture): nothing is toggled.
    if (e.type === 'pointercancel') {
      sim.dragPos = null
      return
    }
    const first = d.trail[0]
    const span = e.timeStamp - first.t
    const speed = span > 0 && span <= FLICK.window * 2 ? (localX(e) - first.x) / span : 0
    const next = !d.moved ? !on() : Math.abs(speed) >= FLICK.speed ? speed > 0 : (sim.dragPos ?? 0) > 0.5
    sim.dragPos = null
    if (!d.moved) return // ただ押しただけなら、ふつうの click に任せる
    // 引いて離した所が input の外だと click が来ないので、ここで切り替えて change を出す
    want = next
    setTimeout(() => {
      // 就活ボード：この間に外されていたら（描き直しで設定欄を作り直したなど）、もう切り替えない
      if (disposed) return
      if (want === null) return
      const v = want
      want = null
      if (input.checked !== v) {
        input.checked = v
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }
      invalidate()
    }, 0)
  }
  const onClick = (e) => {
    // 引いて決めた向きのときは、ブラウザの切り替えを止めて、上の setTimeout で決めた向きにする
    if (want !== null) e.preventDefault()
  }
  const onChange = () => invalidate()
  input.addEventListener('pointerdown', onDown)
  input.addEventListener('pointermove', onMove)
  input.addEventListener('pointerup', onUp)
  input.addEventListener('pointercancel', onUp)
  input.addEventListener('click', onClick)
  input.addEventListener('change', onChange)

  // The renderer loads lazily: it is the control's own chunk, fetched when one is on the page.
  import('./controls/runtime.js')
    .then(({ getGlassRuntime }) => getGlassRuntime())
    .then((runtime) => runtime.createView(canvas, spec))
    .then((view) => {
      if (disposed) view.dispose()
      else {
        handle = view
        wrap.dataset.glassReady = ''
      }
    })
    .catch((error) => console.warn('Liquid glass renderer unavailable', error))

  return {
    destroy() {
      disposed = true
      handle?.dispose()
      handle = null
      // 就活ボード：外すときに canvas のメモリをすぐ手放す（iPhone の Safari は上限がきつい）
      canvas.width = canvas.height = 0
      input.removeEventListener('pointerdown', onDown)
      input.removeEventListener('pointermove', onMove)
      input.removeEventListener('pointerup', onUp)
      input.removeEventListener('pointercancel', onUp)
      input.removeEventListener('click', onClick)
      input.removeEventListener('change', onChange)
      if (wrap.parentNode) wrap.parentNode.insertBefore(input, wrap)
      wrap.remove()
    },
  }
}
