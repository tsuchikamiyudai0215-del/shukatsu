// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は js/glass/LICENSE にある。
// 就活ボードへの移植：Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）の engine.ts から型を外しただけのもの。
// このアプリで使わない機能（近くのガラスとの溶け合い・複数のしずく・開く板の blob・bezel の曲げ・速さの切り替え）は入れていない。残した所の数字は元のまま。
// 足した所（「就活ボード：」の印）：
// レンズが squircle を渡したら、本体の角を CSS の corner-shape: squircle と同じ形で描く（uSquircle・sqRect）。円弧のままだと、角だけ CSS の輪郭とずれて途切れた光の弧が出たため。
// 自分の内側のスクロールや ignoresScroll で対象外にした上層のスクロールでは、周りの絵（drawAround）を撮り直さない。
// <html> の style 変更（シート開閉の overflow やキーボードの --kb）など、テーマに関係ない変化では全ガラスの invalidateAll を起こさない。
// restyle フラグ（tint だけの更新）や glowing のみのコマでは、背景・周りの再撮影を省いてシェーダーの uniform だけを更新する。
// glanceOf の getImageData 読み戻し（直前の WebGL/2D 描画を同期フラッシュして 65〜175ms 止める）を省き、同一枠の再撮影はそのまま MIRROR.fade へ流す。
// resolveColor で #hex・rgb()/rgba()・基本色名を直接パースし、DOM 挿入と getImageData を避ける。
// KHR_parallel_shader_compile が使える環境では、本体・mixer シェーダーのリンクを非同期で待ち、完了までは html.glass-on を付けずに CSS の見た目を保つ（ready()）。
// 手が空いたときに共有 canvas と大きいすりガラスの下書き（frostRoom）を画面の大きさぶん先に作り、初めて詳細を開くコマの GPU 待ち（約 100ms）をなくす（warmUp）。
// WebGL を失ったら、ページ全体に付けた見張り（scroll・pointer・key・テーマの MutationObserver など）を外す。作り直した engine と二重にならないようにする（off・watchers）。
// sqRect の4乗根を pow の重ねから sqrt に替え、影の無い画素では形の計算を省く（シェーダーの手間を減らす。見た目は同じ）。
// tune.hairline で、縁の線を上下の辺だけの細い光にできるようにする（uHairline）。左右には出さず、板の色の差で形を見せる。
// 細い線（hairline）の明るさは、画面の点の中を線が占める割合で決める（hair）。角で段が出ず、どの倍率でも同じ濃さになる。
// 起動で、一覧を並べ終えた同じコマにガラスまで描けるように、次のコマを待たずに描く口を足す（drawNow）。

// Liquid Glass engine — one shared WebGL2 context that draws every glass surface on the
// page and copies each result into the surface's own 2D <canvas>, so a page full of
// glass never hits the browser's WebGL context limit.
//
// Zero dependencies. A GLSL lens with tinted glass, a 1 px border, a frosted resting
// state, an opt-in gooey droplet and an opt-in frosted blur (cards). The rim mirrors what
// surrounds the glass: a colourful neighbour shows on the side that faces it.
//
// Cost model: the loop runs only while a spring moves, a surface is dirty or the
// cursor light changes; at rest it stops completely. Off-screen surfaces are not
// drawn, and neither is a frame that would come out exactly as the one on the canvas:
// nothing is asked of the GPU for it, and a frame that is drawn sends only what changed.
// `prefers-reduced-motion` freezes every spring at its target.
// If WebGL2 is missing or the context is lost, every surface falls back to plain CSS.
//
// The look comes from the exact constants below: do not tune them casually.
// MIT — https://github.com/bilalgursen/liquid-glass

/** Damped spring. `omega` = speed (rad/s), `zeta` = damping ratio (< 1 bounces). Returns true while moving. */

export function stepSpring(s        , target        , { omega, zeta }                                 , dt        ) {
  const d = s.x - target
  if (zeta > 0.9995) {
    const b = s.v + omega * d
    const e = Math.exp(-omega * dt)
    s.x = target + (d + b * dt) * e
    s.v = (s.v - omega * b * dt) * e
  } else {
    const wd = omega * Math.sqrt(1 - zeta * zeta)
    const b = (s.v + zeta * omega * d) / wd
    const e = Math.exp(-zeta * omega * dt)
    const cos = Math.cos(wd * dt)
    const sin = Math.sin(wd * dt)
    const x = (d * cos + b * sin) * e
    s.x = target + x
    s.v = e * wd * (b * cos - d * sin) - zeta * omega * x
  }
  // Thresholds scale with the target so pixel springs do not idle on an invisible tail.
  const scale = Math.max(1, Math.abs(target))
  const settled = Math.abs(s.x - target) < 5e-4 * scale && Math.abs(s.v) < 0.005 * scale
  if (settled) {
    s.x = target
    s.v = 0
  }
  return !settled
}

/**
 * The light of a press. The rule, kept here and applied by the engine:
 *
 * - A button is lit by GLOW: a press lets light in where it lands, the light holds a moment and
 *   fades as it spreads. A view says `button: true` and the engine does the rest.
 * - A surface is lit by LIGHT alone: a soft white light where the press lands, for as long as it
 *   is held. Every glass that is not a button is a surface: a card, a menu or a list that has
 *   opened, a lens, a thumb, a badge. Nothing asks for it; `pointerLight: false` on a lens opts out.
 * - A surface that holds choices also lights up around a choice pressed in it, with GLOW's
 *   `select` values: a wide, soft light that stays inside the glass. A choice is an option, a
 *   menu item, or anything marked `data-glass-item` or `data-glass-pick`.
 * - A button takes LIGHT too, beneath its GLOW. No light follows the pointer, and a pointer that
 *   only rests on the glass lights nothing.
 *
 * A new component follows the rule by saying what it is: it never draws a light of its own.
 *
 * GLOW: a press lets light into the glass where it lands. The light paints nothing: it brightens what
 * is already there, keeping its colour (luminance L becomes L^(1 / (1 + amount)) at the centre,
 * so black stays black and white stays white). These are
 * the values for wider controls; GLOW_SMALL, below, holds the same set for small ones.
 */
export const GLOW = {
  /** One press, at the centre of the light. Presses that land before the last has faded add up, to `stack` presses at most. */
  amount: 3.55,
  stack: 3,
  /**
   * A choice made inside an open surface: this much of a press, and a light of its own size. It
   * is a wide, soft light around the choice (`selectReach` at first, `selectSpread` more as it
   * fades, both × the control's height) and it leaves as the surface starts back in.
   */
  select: 0.45,
  selectReach: 1.6,
  selectSpread: 1.2,
  /** The light's reach at first, and how much further it spreads as it fades (both × the control's height). */
  reach: 1.65,
  spread: 3,
  /** It stays for at least this long (seconds), comes up at `riseSpeed`, fades at `fadeSpeed` and spreads at `spreadSpeed` (springs: higher = faster). */
  hold: 0.2,
  riseSpeed: 60,
  fadeSpeed: 5.5,
  spreadSpeed: 5,
}
/**
 * What the rim mirrors of the page around the glass. Each point of the rim looks outwards and
 * takes the colour of what it faces, where that differs from the surface the glass sits on: an
 * orange button above a control shows as an orange edge along its top. Only clear glass
 * mirrors: glass in its own colour (tinted, or a lens frosted over at rest) shows nothing.
 * These values are the look.
 */
export const MIRROR = {
  /**
   * How much of a neighbour shows on the rim's line (1 at most: the line is the rim light's own,
   * as thin as the one that leans towards the cursor), and in the band that begins inside it.
   */
  line: 1,
  band: 0.7,
  /**
   * How deep that band goes: this × the glass's shorter half (or its reach, on taller glass).
   * The rim's edge looks `reach` far; the look shortens with depth and ends here, so a
   * neighbour's picture fills the band where it is near and thins out where the rim turns
   * away from it: a crescent on a round glass.
   */
  depth: 0.58,
  /** How fast the picture fades from the rim inwards, an exponent (1 = evenly, higher = it keeps closer to the rim). */
  fall: 1,
  /** How soft the picture is: the patch each point gathers, × the reach (0 = a sharp mirror). */
  soft: 1,
  /** How much more than its plain difference from the surface a neighbour counts. */
  gain: 1.8,
  /** How much a darker neighbour dims the rim (× the above; 0 = not at all). */
  dim: 0.65,
  /**
   * Glass that lies on a picture (a photo, a coloured block) mirrors what differs from that
   * picture, not from the page: what is under it shows through and is no neighbour, so the tint
   * covers the glass to its edge. The picture counts from this much difference from the page's
   * surface (0–1; below it, it is a neighbour's colour reaching in), and in full from `underFull`.
   */
  under: 0.08,
  underFull: 0.24,
  /** How far the rim's edge looks: this × the glass's height, between `reachMin` and `reachMax` px. */
  reach: 0.55,
  reachMin: 24,
  reachMax: 96,
  /** What a point gathers along its look: shares from its near part, from further out and from its far end. */
  near: 0.25,
  mid: 0.35,
  far: 0.4,
  /** The rim light's far side: its brightness (× the lit side's), and how much of the surroundings' colour it takes (0 = always white). */
  bounce: 0.6,
  tint: 1,
  /**
   * A new picture of the surroundings does not take the old one's place at once: the rim goes
   * over to it in this long (ms), slowly out of the old colours and slowly into the new ones, as
   * a breath (0 = at once). The two pictures are mixed into the one the glass reads, a few
   * thousand texels: the glass itself reads no more than before. A picture that shows what the
   * last one showed starts nothing.
   */
  fade: 600,
}

/**
 * The same light on a small control: a single icon, or a label of about five letters (up to
 * roughly twice as wide as it is tall). In between the two sets are blended. The
 * light stays close to the press there and comes up slower.
 */
export const GLOW_SMALL              = { ...GLOW, reach: 0.7, spread: 0.7, riseSpeed: 24 }

/**
 * LIGHT, the light every glass takes under a press and the only one a surface takes (the rule is
 * above GLOW): glass lit from within, beginning where the press landed. A press (any
 * pointer, or Space / Enter on the focused control) brings it up, and it stays at that point of
 * the glass for as long as the press is held, wherever the pointer goes; let go, it sinks back.
 * It follows nothing, and a pointer that only rests on the glass lights nothing. It is white laid over the
 * glass: strongest at that point, falling off evenly to nothing at its radius, and it never
 * leaves the glass. Every glass takes it. A lens that says `pointerLight: false` does not,
 * and `on: false` turns it off everywhere. The light and its numbers are those of Glass HQ's liquid-glass 0.0.2 (MIT,
 * https://github.com/Glass-HQ/liquid-glass). Read on every frame: do not tune them casually.
 */
export const LIGHT = {
  on: true,
  /** How white the glass is under the pointer at full light (0–1): on a light page, and on a dark one. */
  strength: 0.3,
  strengthDark: 0.16,
  /** How much of the full light a press brings. */
  press: 1,
  /** The light's radius: `size ×` the glass's longer side, between `sizeMin` and `sizeMax` px. */
  size: 0.9,
  sizeMin: 36,
  sizeMax: 180,
  /** A press comes up in about `rise` seconds, overshooting a little (`riseBounce`: 0 = none), and sinks back in `fade` seconds, without bounce. */
  rise: 0.24,
  riseBounce: 0.2,
  fade: 0.42,
}

/** Every spring the kit uses. Hover width/height bounce out of phase: the glass wobbles like a drop. */
export const SPRINGS = {
  press: { omega: 16, zeta: 0.6 },
  hoverX: { omega: 17, zeta: 0.42 },
  hoverY: { omega: 12, zeta: 0.34 },
  /** A droplet separating from the body: slow, one small overshoot. */
  dropletOut: { omega: 5, zeta: 0.72 },
  /** The droplet melting back in (pointer leaves or presses). */
  dropletIn: { omega: 13, zeta: 0.7 },
  /** A lens sliding to the newly selected option. */
  slide: { omega: 14, zeta: 0.75 },
  /** A dragged lens following the finger. */
  drag: { omega: 40, zeta: 0.999 },
}

/**
 * Glass that a held pointer pulls after itself: press it, drag away, and it follows a little way
 * through a rubber band, stretches along the pull and thins across it, then swings back like gel
 * when let go. It is for buttons: the engine does it for glass whose view says `pull: true`
 * (GlassLayer does, unless it is given `pull: false`), the innermost one under the press, by moving
 * and stretching its host (CSS `translate` and `scale`, content included). No other glass is pulled,
 * and `on: false` here turns it off everywhere. The motion and its numbers are those of Glass HQ's
 * liquid-glass 0.0.2 (MIT, https://github.com/Glass-HQ/liquid-glass). Read on every frame: do not tune them casually.
 */
export const PULL = {
  on: true,
  /**
   * Glass whose longer side is at most this (px) is small: it follows the pointer from the point
   * it was pressed at. Larger glass moves only once the pointer is past its edge, by how far past.
   */
  smallUntil: 72,
  /** The furthest the pull moves small glass, px: `smallReach + smallReachPerPx × its longer side`. */
  smallReach: 4,
  smallReachPerPx: 0.15,
  /** The same for larger glass, `reachMax` at most. */
  reach: 3,
  reachPerPx: 0.04,
  reachMax: 10,
  /** How fast the band stiffens: 0.55 is a scroll view's. */
  resistance: 0.55,
  /** Following the pointer takes `follow + followPerPx × the longer side` seconds, without bounce (larger glass is heavier). */
  follow: 0.18,
  followPerPx: 5e-4,
  /** Let go: back to rest in about `release` seconds, overshooting like gel (`releaseBounce`: 0 = none, towards 1 = more). */
  release: 0.5,
  releaseBounce: 0.42,
  /**
   * The stretch along one axis: `stretch × the pull ÷ the glass's size that way`, plus
   * `stretchPerSpeed ×` the pull's own speed and `stretchPerDrift ×` the speed the glass's place
   * on the page moves at (px/s). Small glass stretches by `smallStretchMax` at most, larger by
   * `stretchMax`. Across, the glass thins by the square root of the stretch.
   */
  stretch: 0.5,
  stretchPerSpeed: 7e-5,
  stretchPerDrift: 5e-5,
  smallStretchMax: 0.2,
  stretchMax: 0.12,
  /** The drift speed is smoothed in at this rate while held, and dies out at `driftOut` (per second). */
  driftIn: 12,
  driftOut: 10,
}

/** A rubber band: a short pull follows almost one to one, a long one nears `limit` and never reaches it. */
export function rubberBand(offset        , limit        , resistance = 0.55) {
  if (!(limit > 0)) return 0
  return Math.sign(offset) * limit * (1 - 1 / ((Math.abs(offset) * resistance) / limit + 1))
}

export const lerp =(a        , b        , t        ) => a + (b - a) * t
export const clamp = (v        , a = 0, b = 1) => Math.max(a, Math.min(b, v))
export const smooth = (a        , b        , v        ) => {
  const t = clamp((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const mixRgb = (a     , b     , t        )      => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
export const rgbCss = (c     ) => `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})`

const isVisibleColor = (c        ) => !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)

/** The colour an element sits on: the first ancestor with a painted background. */
export function surfaceColorOf(el                )         {
  for (let a = el; a; a = a.parentElement) {
    const c = getComputedStyle(a).backgroundColor
    if (isVisibleColor(c)) return c
  }
  return getComputedStyle(document.documentElement).colorScheme.includes('dark') ? 'black' : 'white'
}

/** The lens is designed 120 units tall; every optic below is in those units. */
export const DESIGN_HEIGHT = 120

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`

// Two pictures of the surroundings mixed into the one the glass reads (MIRROR.fade). uMix: where
// the old picture lies from the new one, in its own widths and heights, and how much of the new one.
const MIX = `#version 300 es
precision highp float;
uniform sampler2D uWas, uNext;
uniform vec4 uMix;
out vec4 o;
void main() {
  vec2 st = gl_FragCoord.xy / vec2(textureSize(uNext, 0)) + uMix.xy;
  o = mix(textureLod(uWas, st, 0.0), texelFetch(uNext, ivec2(gl_FragCoord.xy), 0), uMix.z);
}
`

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize, uCenter, uHalf, uLightDir;
uniform float uUnit, uDevicePx, uRadius, uBevel, uBodyX, uBand, uFieldRadius;
// The body's four corners, where they differ (GlassLens.corners): top left, top right, bottom
// right, bottom left. uCorners is their radius, uFieldCorners the radius the bend follows at each
// (as uRadius and uFieldRadius, which all four equal on every other glass).
uniform vec4 uCorners, uFieldCorners;
// 就活ボード：1 なら本体の角を CSS の corner-shape: squircle（|x|^4+|y|^4）にそろえる
uniform float uSquircle;
uniform vec3 uDrop;
uniform float uRim, uCaustic, uInner, uTopRefl, uTopBase, uRimWidth, uFresnel;
uniform float uShadow, uShadowSoft, uShadowOffset, uShadowFlush;
uniform float uLightMix, uEdgeClear;
uniform vec3 uSurface, uColor, uBorder;
uniform float uBorderWidth, uBorderAlpha;
uniform sampler2D uBack, uFront;
uniform float uTextured, uRefract, uMag, uDisp, uBlurCenter, uBlurEdge, uBlurShift, uFrost, uFrostBlur, uFrostMix;
uniform float uFrostEdge, uSaturation, uBendCurve, uEdgeBand;
uniform vec2 uRadial;
uniform vec4 uGlow;
uniform vec4 uLight;
// The frost of large glass, worked out beforehand at a fraction of the size (FROST_PASS in the
// engine). uFrostPass.x: 0 = no such picture, the frost is worked out here as ever; 1 = this draw
// is that picture; 2 = this draw reads it. Then how many pixels one of its texels covers each
// way, and 1 / (that x the picture's size), to find a pixel in it.
uniform sampler2D uFrostPic;
uniform vec4 uFrostPass;
// How many halvings smaller the picture of the page was painted (BACK_SKIP in the engine): its
// mip levels are read that many lower.
uniform float uBackSkip;
uniform float uCssPx;
uniform sampler2D uAround;
uniform vec4 uAroundBox;
uniform float uAroundScale, uReach;
uniform vec4 uMirror, uSeen;
uniform vec2 uBounce;
uniform float uFall, uSoft;
uniform vec2 uUnder;
// 就活ボード：1 なら、縁の線を上下の辺だけに細く出し、角を回りながらゆっくり消し、内側へ薄れさせる（薄れる深さは uBorderWidth）
uniform float uHairline;
out vec4 outColor;

// design units -> texture uv (textures are uploaded flipped: top row at v = 1)
vec2 toUv(vec2 d) {
  vec2 q = d * uUnit;
  return clamp(vec2(q.x / uSize.x, 1.0 - q.y / uSize.y), vec2(0.0005), vec2(0.9995));
}
vec3 backdrop(vec2 st, float lod) {
  vec4 c = textureLod(uBack, st, max(lod - uBackSkip, 0.0));
  return c.rgb + (1.0 - c.a) * uSurface;
}
// What surrounds the glass (GlassLens.reflection), at a point of the canvas in design units and
// blurred over spread. Where the picture is empty, or there is none, it is the surface colour.
vec3 around(vec2 d, float spread) {
  vec2 st = clamp((d - uAroundBox.xy) / uAroundBox.zw, vec2(0.002), vec2(0.998));
  vec4 c = textureLod(uAround, vec2(st.x, 1.0 - st.y), log2(max(spread * uAroundScale, 1.0)));
  return c.rgb + (1.0 - c.a) * uSurface;
}
// Frosted glass: the backdrop under a gaussian blur of deviation sigma (design units),
// gathered from 32 taps on a golden-angle spiral out to 2.5 deviations. Each tap reads a
// mip about as wide as the gap between taps, so the frost stays smooth while the backdrop moves.
vec3 frosted(vec2 p, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    float w = exp(-0.5 * r * r / (sigma * sigma));
    sum += backdrop(toUv(p + r * vec2(cos(a), sin(a))), lod) * w;
    total += w;
  }
  return sum / total;
}
// The sharp bend: the backdrop at p pushed by bend, its colours split slightly.
vec3 bent(vec2 p, vec2 bend, float split, float lod) {
  return vec3(
    backdrop(toUv(p + bend * (1.0 + split)), lod).r,
    backdrop(toUv(p + bend), lod).g,
    backdrop(toUv(p + bend * (1.0 - split)), lod).b);
}
float roundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
// 就活ボード：ピルの端を、直線から少しずつ曲がり始める形にする（iPhone のバーを測った形：横は高さの半分の 1.3 倍から曲がり始め、
// |x|^3 + |y|^2 = 1）。ただの半円だと、直線とのつなぎ目で曲がり方が急に変わり、がくっと折れて見える。
// 半円との差はごくわずかなので、半円の縁の上で測った差だけを距離に足す。正円に近づくほど、ただの円に戻す
float pillEnd(vec2 p, vec2 b) {
  float h = b.y;
  float k = clamp(b.x / h, 1.0, 1.3);
  float n = 2.0 + (k - 1.0) / 0.3;
  vec2 a = abs(p);
  float c = b.x - h;
  vec2 v = vec2(max(a.x - c, 0.0), a.y);
  float len = length(v);
  vec2 on = vec2(min(a.x, c), 0.0) + v / max(len, 1e-4) * h;
  float u = max(on.x - b.x + k * h, 1e-4) / (k * h);
  float w = on.y / h;
  vec2 slope = vec2(n * pow(u, n - 1.0) / k, 2.0 * w) / h;
  return (pow(u, n) + w * w - 1.0) / max(length(slope), 1e-4) * min(len / h, 1.0);
}
// 就活ボード：角が CSS の squircle のガラスは、本体の角も同じ形（指数4の超楕円）で測る。円弧のままだと、描けたあとの角が
// CSS の輪郭より内側に入り、切り取りと重なって角だけ途切れた光の弧が出た
float sqRect(vec2 p, vec2 b, float r) {
  if (uSquircle < 0.5 || r <= 0.0) return roundRect(p, b, r) + (r > b.y * 0.9 && b.x > b.y ? pillEnd(p, b) : 0.0);
  vec2 q = abs(p) - b + r;
  vec2 m = max(q, 0.0) / r;
  // 就活ボード：4乗の和の4乗根は、pow を重ねずに 2 乗と平方根で出す（速く、一部の GPU の pow(0, …) の乱れも避ける）
  vec2 m2 = m * m;
  return r * sqrt(sqrt(dot(m2, m2))) + min(max(q.x, q.y), 0.0) - r;
}
// The body: a rounded box with a radius of its own in each corner. (The four distances agree
// where the quadrants meet: away from a corner, a rounded box does not depend on its radius.)
float bodyRect(vec2 p, vec4 r) {
  return sqRect(p, uHalf, p.x < 0.0 ? (p.y < 0.0 ? r.x : r.w) : (p.y < 0.0 ? r.y : r.z));
}
// The glass shape: a pill body, smoothly unioned with a separating droplet.
float shape(vec2 p) {
  float body = bodyRect(p - vec2(uBodyX, 0.0), uCorners);
  if (uDrop.y > 0.0) {
    float d = length(p - vec2(uDrop.x, 0.0)) - uDrop.y;
    float k = max(uDrop.z, 1e-3);
    float h = clamp(0.5 + 0.5 * (d - body) / k, 0.0, 1.0);
    body = mix(d, body, h) - k * h * (1.0 - h);
  }
  return body;
}
// The body with corners at least as round as the bend is deep (see uBand in main).
float field(vec2 p) {
  return bodyRect(p - vec2(uBodyX, 0.0), uFieldCorners);
}
// The reference darkens linear colour; on sRGB values the same factor is k^(1/2.2).
float dim(float k) { return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2); }
vec3 dim(vec3 k) { return pow(clamp(k, 0.0, 1.0), vec3(1.0 / 2.2)); }
float height(vec2 p, float bevel) {
  float t = pow(clamp(-shape(p) / bevel, 0.0, 1.0), 1.0 / 1.4);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}
// Radial bend (the SVG card's): towards the centre, strongest at the rim, fading over the
// half size. uRadial is the full bend per axis (design units); uEdgeBand / 0.35 = bendDepth.
float radialRatio(float d) {
  return clamp(1.0 - abs(d) / (min(uHalf.x, uHalf.y) * uEdgeBand / 0.35), 0.0, 1.0);
}
// d = shape(q): the caller has it already.
vec2 radialBend(vec2 q, float d) {
  vec2 c = q - vec2(uBodyX, 0.0);
  float k = pow(radialRatio(d), uBendCurve) * smoothstep(1.5 * uCssPx, -0.5 * uCssPx, d);
  return -c / max(length(c), 1e-4) * k * uRadial;
}
// Frost after the bend: every tap is bent on its own, and taps outside the glass are left
// out (the SVG filter saw nothing beyond the card), so the rim keeps its colour.
vec3 frostedRadial(vec2 q, float dq, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    vec2 t = q + r * vec2(cos(a), sin(a));
    // One shape per tap: it masks the tap and bends it.
    float dt = shape(t);
    float w = exp(-0.5 * r * r / (sigma * sigma)) * step(dt, 0.0);
    sum += backdrop(toUv(uCenter + t + radialBend(t, dt)), lod) * w;
    total += w;
  }
  return total > 1e-4 ? sum / total : backdrop(toUv(uCenter + q + radialBend(q, dq)), lod);
}
// How much of the frost this deep in the glass is read from the picture (0 = worked out here).
// Within four of the picture's texels of the rim it is worked out in full: it changes too fast
// there for a smaller picture. The picture fades in over the inner half of that band.
float frostDeep(float d) {
  if (uFrostPass.x < 1.5) return 0.0;
  float band = 4.0 * uFrostPass.y * uDevicePx;
  return 1.0 - smoothstep(-band, -0.5 * band, d);
}
vec3 frostPicture() {
  return texture(uFrostPic, gl_FragCoord.xy * uFrostPass.zw).rgb;
}

// 就活ボード：上下の辺の細い線が、この点の中をどれだけ占めるか。線は画面の1点より細いので、点の真ん中の位置だけで明るさを決めると、
// 角を回るところで光ったり消えたりしてギザギザに見える。点の幅ぶんを足し合わせて、どこを通っても同じ明るさにする。
// d は縁からの距離、w は内側へ薄れる深さ（どちらも、点の幅を1とする）
float hair(float d, float w) { return w * (exp(min(d + 0.5, 0.0) / w) - exp(min(d - 0.5, 0.0) / w)); }

void main() {
  // The frost's own pass draws one texel for every uFrostPass.y pixels each way, and a little
  // past the rim, so that a pixel on the rim finds its neighbours in the picture.
  bool pre = uFrostPass.x > 0.5 && uFrostPass.x < 1.5;
  vec2 fc = pre ? gl_FragCoord.xy * uFrostPass.y : gl_FragCoord.xy;
  float frostReach = pre ? 1.0 + 2.0 * uFrostPass.y * uDevicePx : 1.0;
  vec2 px = vec2(fc.x, uSize.y - fc.y);
  vec2 local = px / uUnit - uCenter;
  float dist = shape(local);

  float ny = local.y / uHalf.y;
  float nx = (local.x - uBodyX) / uHalf.x;
  vec3 lineColor = uBorder;
  float lineAlpha = step(1e-4, uBorderWidth) * uBorderAlpha;

  // Drop shadow: tight + ambient, kept near the glass, faded before the canvas edge.
  float vFade = smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08;
  // (uShadowFlush: the shadow is whole from the edge on, with no lighter band between it and the glass.)
  float outside = mix(smoothstep(-4.0, 14.0, dist), 1.0, uShadowFlush);
  // 就活ボード：影の無い画素（uShadow が 0）では、下の sh が 0 になるので、重い shape を2回呼ばない
  float near = 0.0, far = 0.0;
  if (uShadow > 0.0) {
    near = 1.0 - smoothstep(-6.0, uShadowSoft, shape(local - vec2(0.0, uShadowOffset)));
    far = 1.0 - smoothstep(-10.0, uShadowSoft * 1.5, shape(local - vec2(0.0, uShadowOffset * 1.6)));
  }
  float border = min(min(px.x, px.y), min(uSize.x - px.x, uSize.y - px.y));
  float sh = clamp((near + far) * uShadow * vFade * outside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
  vec4 outsideCol = vec4(0.0, 0.0, 0.0, 1.0 - dim(1.0 - sh));

  // Glow (see below): its strength here. It stays inside the glass.
  float glowAt = 0.0;
  if (uGlow.w > 0.0) {
    vec2 gd = (local - uGlow.xy) / max(uGlow.z, 1.0);
    glowAt = uGlow.w * exp(-dot(gd, gd));
  }

  // Outside the glass the shadow is the whole pixel: about half of every canvas
  // stops here, before the bevel, the bend and the light are worked out.
  float aa = max(fwidth(dist), 1e-4);
  // 就活ボード：細い線を引く板は、外側のにじみも半分にする。にじむ分だけ線が太く見えるため
  float mask = uHairline > 0.0 ? clamp(0.5 - dist / aa, 0.0, 1.0) : 1.0 - smoothstep(-aa, aa, dist);
  if (mask <= 0.0 && !pre) {
    outColor = outsideCol;
    return;
  }

  // Surface normal from the bevel height field.
  float e = 1.25;
  float h = height(local, uBevel);
  vec2 grad = vec2(height(local + vec2(e, 0.0), uBevel) - h, height(local + vec2(0.0, e), uBevel) - h) / e;
  vec3 normal = normalize(vec3(-grad * 42.0, 1.0));
  float depth = clamp(1.0 - h, 0.0, 1.0);
  float edge = 1.0 - smoothstep(0.0, uBevel * uEdgeBand, -dist);
  vec2 dir = normalize(vec2(shape(local + vec2(e, 0.0)) - dist, shape(local + vec2(0.0, e)) - dist) + 1e-6);

  vec3 glass;
  if (uTextured > 0.5 && (uRadial.x > 0.0 || uRadial.y > 0.0)) {
    // Radial bend, then frost: the old SVG card's rim.
    float ratio = radialRatio(dist);
    float sharpLod = max(uBlurShift, 0.0);
    if (uFrostBlur > 0.0 && dist < frostReach) {
      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) frost = mix(frostedRadial(local, dist, uFrostBlur * mix(1.0, uFrostEdge, pow(ratio, 1.3))), frost, deep);
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = uFrostMix < 1.0 ? mix(bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod), frost, uFrostMix) : frost;
    } else {
      glass = bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod);
    }
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5) {
    // Refraction: magnify the middle, bend inwards at the rim, split colours slightly.
    // A lens with square corners (uBand > 0) bends deeper than its corner radius. The
    // bend then follows a shape whose corners are at least that round: on the real
    // shape its direction would break along the diagonals. Mask and light keep the real shape.
    float bendEdge = edge;
    vec2 bendDir = dir;
    if (uBand > 0.0) {
      float fd = field(local);
      bendDir = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
      bendEdge = 1.0 - smoothstep(0.0, uBand, -fd);
    }
    vec2 magnified = local / (uMag * h + 1.0);
    vec2 bend = -bendDir * uRefract * pow(bendEdge, uBendCurve);
    float split = uDisp * 0.35;
    float lod = max(mix(uBlurCenter, uBlurEdge, pow(bendEdge, 1.3)) + uBlurShift, 0.0);
    vec2 at = uCenter + magnified;
    if (uFrostBlur > 0.0 && dist < frostReach) {
      // Frosted (inside the glass only: outside, nothing of it shows). The frost hides the
      // colour split, so one bent point is enough; uFrostMix lets the sharp bend show through.
      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) frost = mix(frosted(at + bend, uFrostBlur * mix(1.0, uFrostEdge, pow(bendEdge, 1.3))), frost, deep);
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = uFrostMix < 1.0 ? mix(bent(at, bend, split, lod), frost, uFrostMix) : frost;
    } else {
      glass = bent(at, bend, split, lod);
    }
    // Vibrancy: what shows through, more (or less) saturated.
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else {
    // Tinted glass: its own colour in the middle, thinning towards the rim.
    glass = mix(uSurface, uColor, 1.0 - edge * uEdgeClear);
  }

  // (The frost's own pass ends here: where there is no frost, its picture is empty.)
  if (pre) {
    outColor = vec4(0.0);
    return;
  }

  // Top reflection.
  float top = ((1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * uTopRefl * 0.6 + uTopBase);
  vec3 topDim = dim(1.0 - vec3(1.0, 1.0, 0.72) * top);
  glass *= topDim;

  // Frosted resting state: a still lens is the flat highlight colour.
  glass = mix(glass, uColor, uFrost * step(0.5, uTextured));
  // Inner shading: just inside the rim, a wide band on the left, a deep ring.
  float up = clamp(-dir.y, 0.0, 1.0);
  float right = clamp(dir.x, 0.0, 1.0);
  float left = clamp(-dir.x, 0.0, 1.0);
  float down = clamp(dir.y, 0.0, 1.0);
  float inner = uInner;
  float innerBand = smoothstep(uBevel * -0.19, uBevel * -0.024, dist);
  glass *= dim(1.0 - innerBand * (up + left * 0.6 + right * 0.3 + down * 0.15) * inner * 2.2);
  float deepBand = smoothstep(uBevel * -0.73, uBevel * -0.13, dist);
  glass *= dim(1.0 - deepBand * left * inner * 2.0);
  float hx = (dist + uBevel * 0.45) / (uBevel * 0.26);
  float ring = exp(-hx * hx);
  glass *= dim(1.0 - ring * (right * 0.9 + up * 0.5 + left * 0.4 + down * 0.3) * inner * 1.5);

  // Rim light + fresnel; leans a little towards the cursor when there is one.
  float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
  float rimW = max(uDevicePx * 1.1, 1.0) * uRimWidth;
  float rimLine = 1.0 - smoothstep(0.0, rimW * 1.6, abs(dist + rimW * 1.8));
  float fall = exp(-(local.y / 30.0) * (local.y / 30.0));
  float studio = right * right * fall * 0.9 + down * down * 0.2 + left * left * 0.55;
  float lightCos = dot(dir, uLightDir);
  float facing = clamp(lightCos, 0.0, 1.0);
  float away = clamp(-lightCos, 0.0, 1.0);
  float aimed = facing * facing * 0.9 + away * away * 0.55;
  float lean = uLightMix * 0.4;
  float rimDir = mix(studio, aimed, lean);
  float front = mix(right, facing, lean);
  float back = mix(left, away, lean);
  // What this point of the glass mirrors. The bevel is a curved mirror: its very edge looks far
  // out, the way the rim faces there, and the look shortens with depth, down to nothing at the
  // band's inner end (uMirror.z). So a neighbour's picture is squeezed into the rim, deepest
  // where it is nearest and thinner as the rim turns away from it: a crescent on a round glass,
  // on a pill a band that tapers round the ends. Each point gathers a soft patch of the
  // surroundings (uSoft wide) at three places along its look, so the picture has no hard edge.
  // What the glass lies on is gathered the same way on the rim's inner side, as far in as the
  // look goes out (no further than the glass's shorter half): the mirror shows what differs from
  // that, so a picture the glass lies on is not taken for a neighbour. It counts once it differs
  // from the page's surface by more than a neighbour's colour can reach in through those soft
  // patches (uUnder: from where, and where in full): on a plain page it is the surface itself.
  float into = clamp(-dist / uMirror.z, 0.0, 1.0);
  float look = uReach * (1.0 - into);
  vec2 rimAt = uCenter + local - dir * dist;
  vec2 across = vec2(-dir.y, dir.x) * uSoft * 0.7;
  bool mirrors = uMirror.x + uMirror.y > 0.0 && into < 1.0;
  float inside = min(uHalf.x, uHalf.y);
  vec3 seen = vec3(0.0);
  vec3 under = mirrors ? vec3(0.0) : uSurface;
  for (int i = 0; i < 3; i++) {
    float ahead = look * (0.4 + 0.3 * float(i));
    vec2 at = rimAt + dir * ahead;
    seen += (around(at, uSoft) * 0.4 + around(at + across, uSoft) * 0.3 + around(at - across, uSoft) * 0.3) * uSeen[i];
    if (mirrors) {
      vec2 below = rimAt - dir * min(ahead, inside);
      under += (around(below, uSoft) * 0.4 + around(below + across, uSoft) * 0.3 + around(below - across, uSoft) * 0.3) * uSeen[i];
    }
  }
  vec3 lies = abs(under - uSurface);
  under = mix(uSurface, under, smoothstep(uUnder.x, uUnder.y, max(max(lies.r, lies.g), lies.b)));
  // The light is white where it lands; the far side and the bottom are lit by what bounces back
  // from the surroundings, and take their colour (white from anything dark or grey).
  float seenMax = max(max(seen.r, seen.g), seen.b);
  vec3 bounce = mix(vec3(1.0), seen / max(seenMax, 1e-3), smoothstep(0.08, 0.5, seenMax) * uBounce.y);
  vec3 rimCol = mix(vec3(1.0), bounce, down * 0.6);
  rimCol = mix(rimCol, bounce * uBounce.x, back * 0.85);
  glass += rimCol * (rimLine * rimDir * uRim + fresnel * front * uFresnel * step(0.001, uRim));

  // Reflection: the rim mirrors what differs from what the glass lies on (the page's surface, or
  // the picture under it). A neighbour of another colour shows on the rim that faces it; a darker
  // one dims it a little. What lies under the glass itself shows through it and is mirrored
  // nowhere: the tint covers the glass to its edge.
  // (uMirror: on the line, in the band inside it, that band's depth, the dimming. uSeen.w: the gain.)
  // much: how far what is seen differs from what is under; hue: that difference at full strength.
  vec3 differs = (seen - under) * uSeen.w;
  float much = max(max(abs(differs.r), abs(differs.g)), abs(differs.b));
  vec3 hue = differs / max(much, 1e-4);
  much = min(much, 1.0);
  // On the rim it is the rim light's own line, no thicker; the band begins inside that line.
  float band = pow(1.0 - into, uFall) * uMirror.y * smoothstep(0.0, rimW * 1.8, -dist);
  float mirror = min(max(rimLine * uMirror.x, band), 1.0) * much;
  // What it lacks of the colour under the glass is taken out of the glass; then the glass is
  // lifted towards the neighbour's colour: dark glass mirrors it on any page.
  glass *= 1.0 - max(-hue, 0.0) * mirror * uMirror.w;
  glass += max(clamp(under + hue, 0.0, 1.0) - glass, 0.0) * mirror;

  // Glow: light let in at one point, fading smoothly with distance. It brightens whatever glass
  // is near, evenly from the middle to the rim.
  float glassL = max(dot(glass, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
  glass *= pow(glassL, 1.0 / (1.0 + glowAt)) / glassL;

  // Pointer light (LIGHT): white laid over the glass, strongest where the press landed and falling
  // off evenly to nothing at its radius. (uLight: its centre, its radius, how white.)
  float white = uLight.w > 0.0 ? uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0) : 0.0;
  if (white > 0.0) glass = mix(glass, vec3(1.0), min(white, 1.0));

  // Caustic: warm light gathering inside the bottom edge.
  glass += vec3(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, depth) * down * uCaustic;

  // Bordered body (outline buttons): a flat line just inside the edge.
  float lineHere = uHairline > 0.0 ? dir.y * dir.y * hair(dist / aa, max(uBorderWidth / aa, 1e-3)) : smoothstep(-uBorderWidth - aa, -uBorderWidth + aa, dist);
  if (uHairline > 0.0 && lineHere > 0.01) {
    // すぐ外とすぐ内に明るい物があると、線がその色を拾って少し明るくなる。太さは変えない
    float wide = log2(max(14.0 * uCssPx * uUnit, 1.0));
    vec2 edgeAt = uCenter + local - dir * dist;
    vec3 near = max(backdrop(toUv(edgeAt + dir * 9.0 * uCssPx), wide), backdrop(toUv(edgeAt - dir * 9.0 * uCssPx), wide));
    float bright = max(max(near.r, near.g), near.b);
    float lift = smoothstep(0.08, 0.45, bright);
    lineColor = mix(lineColor, near / max(bright, 1e-3), lift * 0.5);
    lineAlpha = min(lineAlpha * (1.0 + 0.5 * lift), 1.0);
  }
  if (uHairline <= 0.0) glass = mix(glass, lineColor, lineHere * lineAlpha);
  vec4 col = mix(outsideCol, vec4(clamp(glass, 0.0, 1.0), 1.0), mask);
  // 就活ボード：細い線は、もう点の中の割合になっているので、板の端の割合（mask）を重ねてかけない
  if (uHairline > 0.0) col = mix(col, vec4(lineColor, 1.0), lineHere * lineAlpha);
  // Front layer (selected labels) sits on the frosted pill and fades as the lens clears.
  vec4 fg = texture(uFront, gl_FragCoord.xy / uSize) * mask * uFrost * step(0.5, uTextured);
  outColor = fg + col * (1.0 - fg.a);
}
`

function createEngine()                     {
  const glCanvas = document.createElement('canvas')
  const gl = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false })
  if (!gl) return null
  // 就活ボード：並列シェーダーコンパイルが使える環境（Chrome/Edge/Safari 17+）ではリンク完了を非同期で待ち、起動ブロックを防ぐ
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const compile = (type        , src        ) => {
    const s = gl.createShader(type)
    if (!s) return null
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }
  const vs = compile(gl.VERTEX_SHADER, VERTEX)
  const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT)
  const program = gl.createProgram()
  if (!vs || !fs || !program) return null
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (parallel) gl.flush()
  let attr = 0
  let frostPassAt = null
  let programReady = false
  let readyPromise = null
  const finishProgram = () => {
    if (programReady) return true
    // A shader's own status is asked for only when linking fails: every such question waits for
    // the GPU, and a program that linked has answered it.
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      for (const s of [vs, fs]) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn('[liquid-glass] shader failed to compile', gl.getShaderInfoLog(s))
      return false
    }
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    attr = gl.getAttribLocation(program, 'a')
    gl.enableVertexAttribArray(attr)
    gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.uniform1i(gl.getUniformLocation(program, 'uBack'), 0)
    gl.uniform1i(gl.getUniformLocation(program, 'uFront'), 1)
    gl.uniform1i(gl.getUniformLocation(program, 'uAround'), 2)
    gl.uniform1i(gl.getUniformLocation(program, 'uFrostPic'), 3)
    frostPassAt = gl.getUniformLocation(program, 'uFrostPass')
    programReady = true
    return true
  }
  if (!parallel && !finishProgram()) return null
  // 就活ボード：シェーダーリンクが終わるまで非同期で待つ（終わるまでは CSS の見た目を保ち、透明抜けを防ぐ）
  const ready = () => {
    if (programReady) return Promise.resolve(true)
    if (dead) return Promise.resolve(false)
    if (gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      if (!finishProgram()) {
        dead = true
        for (const v of views) v.lost()
        engine = null
        return Promise.resolve(false)
      }
      return Promise.resolve(true)
    }
    if (!readyPromise) {
      readyPromise = new Promise((resolve) => {
        const poll = () => {
          if (dead) return resolve(false)
          if (programReady) return resolve(true)
          if (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
            window.setTimeout(poll, 4)
            return
          }
          if (!finishProgram()) {
            dead = true
            for (const v of views) v.lost()
            engine = null
            return resolve(false)
          }
          resolve(true)
        }
        window.setTimeout(poll, 4)
      })
    }
    return readyPromise
  }

  // Shared canvases for textured lenses: what lies beneath, and what rides on top.
  // Each view keeps its own pair of textures, so a frame that only moves the light re-uses them.
  const layer = () => {
    const canvas = document.createElement('canvas')
    return { canvas, ctx: canvas.getContext('2d') }
  }
  const filters = (mipmapped         ) => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  }
  const texture = (mipmapped         ) => {
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    filters(mipmapped)
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D)
    return tex
  }
  /** A picture on the GPU, and the size its storage was made for (0 = none yet). */

    /** The part to upload, copied out of its canvas pixel for pixel (see `upload`). */
  const strip = layer()
  /** Binds a picture on the texture unit that is active, with storage for this size: true when that storage is new (and empty). */
  const room = (to         , w        , h        , mipmapped         ) => {
    if (to.tex && to.w === w && to.h === h) {
      gl.bindTexture(gl.TEXTURE_2D, to.tex)
      return false
    }
    if (to.tex) gl.deleteTexture(to.tex)
    to.tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, to.tex)
    filters(mipmapped)
    gl.texStorage2D(gl.TEXTURE_2D, mipmapped ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, gl.RGBA8, w, h)
    to.w = w
    to.h = h
    return true
  }
  /**
   * Puts a canvas into a picture, on the texture unit that is active. Its storage is made once
   * for a size (with every mip level, where the picture is seen blurred) and a canvas of that size
   * is then written into it in place: asking for a new image on every upload makes the GPU give
   * the texture new storage each time.
   * With `part`, only that part of the canvas is written, once the storage is there: the part it
   * wrote is returned, null for all of it. (The part is copied into a canvas of its own size and
   * that one is uploaded: browsers do not agree on which part of a canvas a sub-rectangle upload
   * takes once it is flipped, as these are.)
   */
  const upload = (to         , from                   , mipmapped         , part              )              => {
    const w = from.width
    const h = from.height
    if (room(to, w, h, mipmapped)) part = null
    if (part && strip.ctx) {
      // The canvas it is copied into only grows (a canvas given a new size is made anew): a part
      // smaller than it is widened to its size, more of the picture and never less.
      const sw = Math.min(w, Math.max(strip.canvas.width, part.w))
      const sh = Math.min(h, Math.max(strip.canvas.height, part.h))
      if (strip.canvas.width !== sw || strip.canvas.height !== sh) {
        strip.canvas.width = sw
        strip.canvas.height = sh
      }
      part = { x: Math.min(part.x, w - sw), y: Math.min(part.y, h - sh), w: sw, h: sh }
      const c = strip.ctx
      c.globalCompositeOperation = 'copy'
      c.imageSmoothingEnabled = false
      c.drawImage(from, part.x, part.y, part.w, part.h, 0, 0, part.w, part.h)
      // Flipped, the part's bottom row lands as many rows up as there are beneath it.
      gl.texSubImage2D(gl.TEXTURE_2D, 0, part.x, h - part.y - part.h, gl.RGBA, gl.UNSIGNED_BYTE, strip.canvas)
    } else {
      part = null
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, from)
    }
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D)
    return part ?? null
  }
  const back = layer()
  const front = layer()
  if (!back.ctx || !front.ctx) return null
  // The pair is kept per size, for the sizes last drawn: one pair sized to every view in turn was
  // given a new backing store for each of them, on every frame. The front canvas is made when a
  // painter first asks for one.

  const LAYER_SIZES = 12
  const layersOf = new Map                ()
  let layerUse = 0
  const sized = (w        , h        ) => {
    const l = layer()
    l.canvas.width = w
    l.canvas.height = h
    return l
  }
  const layersFor = (w        , h        , fw        , fh        ) => {
    const key = `${w}x${h}|${fw}x${fh}`
    let l = layersOf.get(key)
    if (!l) {
      if (layersOf.size >= LAYER_SIZES) {
        // The size drawn longest ago gives its canvases back.
        let oldest = ''
        let least = Infinity
        for (const [k, o] of layersOf) if (o.used < least) [oldest, least] = [k, o.used]
        const gone = layersOf.get(oldest)
        for (const o of gone ? [gone.back, gone.front] : []) if (o) o.canvas.width = o.canvas.height = 0
        layersOf.delete(oldest)
      }
      layersOf.set(key, (l = { back: sized(w, h), front: null, used: 0 }))
    }
    if (fw && !l.front) l.front = sized(fw, fh)
    l.used = ++layerUse
    return l
  }
  /**
   * Glass frosted all over shows nothing of the page sharper than its frost: every reading of the
   * page is at mip level log2(0.8 × the frost's softness in device px) − 0.5 or above (frosted in
   * FRAGMENT). The levels beneath that are never read. So the page is painted that many halvings
   * smaller to begin with, `most` at most, and the shader reads it that many levels lower
   * (uBackSkip): a quarter or a sixteenth of the pixels to paint, upload and build mipmaps from.
   * Glass that shows the page sharp anywhere (no frost, a frost
   * mixed with the sharp bend) keeps the full picture.
   */
  const BACK_SKIP = { most: 2 }
  const backSkipOf = (m           , dpr        ) => {
    const r = m.refraction
    if (!r) return 0
    const soft = Math.max(0, r.blur ?? 0) * Math.min(1, Math.max(0.05, m.tune?.frostEdge ?? 1)) * dpr
    if (!(soft > 0)) return 0
    let minLod = Math.log2(soft * 0.8) - 0.5
    // 就活ボード：blurMix < 1（シート・メニューの L2/MENU）でも、大きい板では sharp 側も uBlurShift 以上の mip しか読まない。
    // 両方の下限のうち小さい方まで縮小すれば、シェーダーが参照する絵を変えずに背景撮影と転送を 1/4〜1/16 にできる
    if (clamp(r.blurMix ?? 1) < 1) {
      const blurShift = Math.log2(Math.max((m.unit * dpr) / 2.27, 1e-3))
      const sharpLod = (r.radial ?? 0) > 0 ? Math.max(blurShift, 0) : Math.max(Math.min(r.blurCenter, r.blurEdge) + blurShift, 0)
      minLod = Math.min(minLod, sharpLod)
    }
    return clamp(Math.floor(minLod), 0, BACK_SKIP.most)
  }

  const painted = new Map                    ()
  // A third, small one for what surrounds a lens (its reflection), and each view's own texture of it:
  // where the picture was taken (the canvas's box then, CSS px) and how far past it it reaches.
  const around = layer()
  if (!around.ctx) return null
  /**
   * `busy`: a picture is due (or was taken) while something on the page moved or was lit: it is taken once all is still.
   * `pic` is the picture the glass reads. While the rim goes over to a new one (MIRROR.fade) it is
   * two pictures mixed: `was`, what it held when that began, and `next`, the new one. `since`:
   * when it began (0 = it is not under way), `over`: how long it takes (ms), `dx`, `dy`:
   * where `was` lies from the new picture, in its widths and heights.
   */

  /** The pictures of the surroundings taken on this frame. */
  const pictured             = []
  const mirrored = new Map                     ()
  /** Texels per CSS px of that picture: it is only ever seen blurred. */
  const AROUND_SCALE = 0.5
  /** The views whose picture of the surroundings is going over to a new one: each is drawn on every frame until it has. */
  const turning = new Set           ()
  // 就活ボード：ひと目の絵（glance・glanceOf・unlike）は読み戻しを省いてから使っていないので、canvas ごと外した
  /**
   * What mixes two pictures of the surroundings into a third (MIX), made when glass first takes
   * such a picture: a program of a few lines and the framebuffer it draws through. null = it could not be
   * made, and a new picture takes the old one's place at once, as it did.
   */
  let mixer
  let mixerPending = null
  const finishMixer = (p) => {
    if (!gl.getProgramParameter(p.program, gl.LINK_STATUS)) return (mixer = null)
    gl.useProgram(p.program)
    gl.uniform1i(gl.getUniformLocation(p.program, 'uWas'), 4)
    gl.uniform1i(gl.getUniformLocation(p.program, 'uNext'), 5)
    const at = gl.getUniformLocation(p.program, 'uMix')
    gl.useProgram(program)
    return (mixer = { program: p.program, at, fbo: p.fbo, sure: false })
  }
  const mixerOf = () => {
    if (mixer !== undefined) return mixer
    if (mixerPending) {
      if (parallel && !gl.getProgramParameter(mixerPending.program, parallel.COMPLETION_STATUS_KHR)) return null
      const p = mixerPending
      mixerPending = null
      return finishMixer(p)
    }
    const shader = compile(gl.FRAGMENT_SHADER, MIX)
    const mixing = gl.createProgram()
    const fbo = gl.createFramebuffer()
    if (!shader || !mixing || !fbo) return (mixer = null)
    gl.attachShader(mixing, vs)
    gl.attachShader(mixing, shader)
    // The one triangle both programs draw is read from the same place.
    gl.bindAttribLocation(mixing, attr, 'a')
    gl.linkProgram(mixing)
    if (parallel) {
      mixerPending = { program: mixing, fbo }
      if (!gl.getProgramParameter(mixing, parallel.COMPLETION_STATUS_KHR)) return null
      mixerPending = null
    }
    return finishMixer({ program: mixing, fbo })
  }
  /** A fade that has run its time: the new picture is the one the glass reads. */
  const settle = (a          ) => {
    ;[a.pic, a.next] = [a.next, a.pic]
    a.since = 0
  }
  /**
   * Draws the picture the glass reads as its two mixed, `share` of the new one in it, and leaves
   * it bound on the texture unit of the surroundings. The pictures are a few thousand texels:
   * this is the whole cost of a frame of the fade, whatever the size of the glass.
   */
  const mix = (a          , share        , devW        , devH        ) => {
    const m = mixerOf()
    if (!m) return settle(a)
    gl.activeTexture(gl.TEXTURE4)
    gl.bindTexture(gl.TEXTURE_2D, a.was.tex)
    gl.activeTexture(gl.TEXTURE5)
    gl.bindTexture(gl.TEXTURE_2D, a.next.tex)
    gl.activeTexture(gl.TEXTURE2)
    room(a.pic, a.w, a.h, true)
    gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a.pic.tex, 0)
    // Asked once: the answer waits for the GPU, and a picture of this kind can always be drawn into.
    if (!m.sure) {
      m.sure = true
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        mixer = null
        return settle(a)
      }
    }
    gl.viewport(0, 0, a.w, a.h)
    gl.useProgram(m.program)
    gl.uniform4f(m.at, a.dx, a.dy, share, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.useProgram(program)
    gl.viewport(0, 0, devW, devH)
    gl.generateMipmap(gl.TEXTURE_2D)
  }
  /** It is taken again this often, at most (ms). */
  const AROUND_EVERY = 400
  /**
   * While something on the page moves or is lit, a picture already taken is kept, at most this long
   * (ms), and taken again once all is still: taken half way, it would keep a neighbour lit by a
   * press after its light has gone (until something took it again).
   */
  const AROUND_WAIT = 2000
  /** Something on the page moved or was lit on the last frame, or so far on this one. */
  let busy = false
  let ranLast = false
  // What a lens without layers samples (and ignores): a texture unit is never left empty.
  const blank = { back: texture(true), front: texture(false) }
  // (The frost's picture has a texture unit of its own, never left empty either.)
  gl.activeTexture(gl.TEXTURE3)
  gl.bindTexture(gl.TEXTURE_2D, blank.front)
  gl.activeTexture(gl.TEXTURE0)
  /** The page behind a still lens is read again this often while only the light moves (ms). */
  const REPAINT_EVERY = 120
  /**
   * While only the light moves, that is for what the pointer changes on the page (a hover under it,
   * and the hover it leaves behind): glass the pointer is not near reads nothing new, so it keeps the
   * picture it has. Near is within this much of the glass's canvas (CSS px), or there this recently
   * (ms: a hover's way out, once the pointer has gone).
   */
  const POINTER_NEAR = { reach: 48, after: 600 }
  /**
   * The frost's own pass. Frost is 32 readings of the page for every pixel of the glass, most of
   * what the GPU does for a frosted card. From `area` device px of glass up, and where the frost
   * is at least `sigma` device px soft, it is first worked out into a picture a fraction of the
   * size: one texel for every (its softness ÷ `texel`) px each way, `most` at most, since a frost
   * that soft has nothing finer to show. The glass then reads that picture, except along its rim
   * (frostDeep in FRAGMENT). Smaller glass gains nothing from a second pass and keeps the one.
   * Measured on the same cards drawn both ways, the two pictures differ by 5 levels in 255 at
   * most, and by more than 1 on fewer than one pixel in a thousand.
   */
  const FROST_PASS = { area: 150_000, sigma: 5, texel: 2.5, most: 3 }
  /** What uFrostPass.x holds now. */
  let frostPassHeld = 0
  const frostPic = { tex: null                       , fbo: null                           , w: 0, h: 0, broken: false }
  /** Makes room in the frost's picture for w × h texels (it only grows). False where this GPU cannot draw into it. */
  const frostRoom = (w        , h        ) => {
    if (frostPic.broken) return false
    if (frostPic.tex && frostPic.w >= w && frostPic.h >= h) return true
    const tw = Math.max(frostPic.w, w)
    const th = Math.max(frostPic.h, h)
    if (frostPic.tex) gl.deleteTexture(frostPic.tex)
    frostPic.tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, frostPic.tex)
    filters(false)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th)
    frostPic.fbo ??= gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, frostPic.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, frostPic.tex, 0)
    // Asked once for each size the picture grows to: the answer waits for the GPU.
    frostPic.broken = gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    frostPic.w = tw
    frostPic.h = th
    return !frostPic.broken
  }
  const locations = new Map                                     ()
  const u = (name        ) => {
    if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name))
    return locations.get(name) ?? null
  }
  // Every uniform of a frame goes through `set`, which keeps the values: a view whose frame
  // would come out exactly as the one already on its canvas is not drawn again, and nothing is
  // asked of the GPU for it. A frame that is drawn sends them with `send`: only those that differ
  // from what the program (one for every view) already holds.
  const sent           = []
  const names           = []
  const sizes           = []
  const set = (name        , a        , b         , c         , d         ) => {
    names.push(name)
    sizes.push(b === undefined ? 1 : c === undefined ? 2 : d === undefined ? 3 : 4)
    sent.push(a, b ?? 0, c ?? 0, d ?? 0)
  }
  const held = new Map                                          ()
  const send = () => {
    for (let i = 0; i < names.length; i++) {
      const at = i * 4
      const a = sent[at]
      const b = sent[at + 1]
      const c = sent[at + 2]
      const d = sent[at + 3]
      let h = held.get(names[i])
      if (h && h[0] === a && h[1] === b && h[2] === c && h[3] === d) continue
      if (!h) held.set(names[i], (h = [a, b, c, d]))
      else [h[0], h[1], h[2], h[3]] = [a, b, c, d]
      const to = u(names[i])
      if (!to) continue
      if (sizes[i] === 1) gl.uniform1f(to, a)
      else if (sizes[i] === 2) gl.uniform2f(to, a, b)
      else if (sizes[i] === 3) gl.uniform3f(to, a, b, c)
      else gl.uniform4f(to, a, b, c, d)
    }
  }
  /** What a view's canvas shows now: its uniforms (empty = nothing usable) and its CSS box. */
  const shown = new WeakMap                                            ()

  const views = new Set           ()
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let dead = false

  // 就活ボード：大きいすりガラス（詳細シート・右パネル）を初めて描くとき、共有 canvas を伸ばし、すりガラスの下書き
  // （frostRoom）を作る。そこで GPU の作業が終わるのを1回待つので、初回の準備がまとめて 100ms ほど出て、初めて詳細を
  // 開くコマが引っかかる。手が空いたときに画面の大きさぶんを先に作っておき、開くときには待たないようにする
  const warmUp = () => {
    if (dead) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.ceil(window.innerWidth * dpr)
    const h = Math.ceil(window.innerHeight * dpr)
    if (glCanvas.width < w) glCanvas.width = w
    if (glCanvas.height < h) glCanvas.height = h
    // 下書きはいちばん粗くても 2 画素で 1 つ（FROST_PASS.texel）なので、半分の大きさがあれば足りる。
    // 描いている最中の束縛を崩さないよう、使うテクスチャの番号と束縛を元に戻す
    const unit = gl.getParameter(gl.ACTIVE_TEXTURE)
    gl.activeTexture(gl.TEXTURE3)
    const held = gl.getParameter(gl.TEXTURE_BINDING_2D)
    frostRoom(Math.ceil(w / 2) + 1, Math.ceil(h / 2) + 1)
    gl.activeTexture(gl.TEXTURE3)
    // 束縛していたのが小さい下書きだったら、いま作り替えて消えている。消えた絵は戻せない
    gl.bindTexture(gl.TEXTURE_2D, gl.isTexture(held) ? held : null)
    gl.activeTexture(unit)
    // 就活ボード：つまみが初めて滑るコマで周囲反射ミキサーのシェーダーコンパイルが走らないよう先に準備しておく
    if (MIRROR.fade > 0) mixerOf()
  }
  if (window.requestIdleCallback) window.requestIdleCallback(warmUp, { timeout: 3000 })
  else window.setTimeout(warmUp, 1000)

  // 就活ボード：#hex・rgb()/rgba()・基本色名は DOM 挿入と getImageData を通さずに直接パースする
  const fastColor = (css) => {
    const s = css.trim().toLowerCase()
    if (s === 'transparent') return [0, 0, 0, 0]
    if (s === 'black') return [0, 0, 0, 1]
    if (s === 'white') return [1, 1, 1, 1]
    if (s[0] === '#') {
      const h = s.slice(1)
      if (/^[0-9a-f]{3,4}$/.test(h)) {
        return [
          parseInt(h[0] + h[0], 16) / 255,
          parseInt(h[1] + h[1], 16) / 255,
          parseInt(h[2] + h[2], 16) / 255,
          h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1,
        ]
      }
      if (/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(h)) {
        return [
          parseInt(h.slice(0, 2), 16) / 255,
          parseInt(h.slice(2, 4), 16) / 255,
          parseInt(h.slice(4, 6), 16) / 255,
          h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
        ]
      }
      return null
    }
    const m = /^rgba?\(\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(s)
    if (!m) return null
    const ch = (v, pct) => clamp(pct ? parseFloat(v) / 100 : parseFloat(v) / 255)
    const a = m[7] === undefined ? 1 : clamp(m[8] ? parseFloat(m[7]) / 100 : parseFloat(m[7]))
    return [ch(m[1], m[2]), ch(m[3], m[4]), ch(m[5], m[6]), a]
  }
  // Colour resolving: paint any CSS colour into a 1×1 canvas and read it back (fallback for exotic CSS colours).
  let probe = null
  const probeOf = () => {
    if (probe !== null) return probe
    const probeCanvas = document.createElement('canvas')
    probeCanvas.width = probeCanvas.height = 1
    return (probe = probeCanvas.getContext('2d', { willReadFrequently: true }) || false)
  }
  // A colour that means the same on every page and in every theme is resolved once: a scroll
  // or a hover asks for the same few again and again, and asking touches the DOM.
  const ABSOLUTE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|black|white|transparent)$/i
  const resolved = new Map              ()
  const resolveColor = (css        )       => {
    const fixed = ABSOLUTE.test(css) && !/currentcolor/i.test(css)
    const known = fixed ? resolved.get(css) : undefined
    if (known) return [known[0], known[1], known[2], known[3]]
    const direct = fastColor(css)
    if (direct) {
      if (fixed) {
        if (resolved.size > 400) resolved.clear()
        resolved.set(css, direct)
      }
      return [direct[0], direct[1], direct[2], direct[3]]
    }
    const p = probeOf()
    if (!p) return [1, 1, 1, 1]
    const span = document.createElement('span')
    span.style.color = css
    // Measured on <body>, never inside a host whose children are observed.
    document.body.appendChild(span)
    const computed = getComputedStyle(span).color
    span.remove()
    const fromComputed = fastColor(computed)
    if (fromComputed) {
      if (fixed) {
        if (resolved.size > 400) resolved.clear()
        resolved.set(css, fromComputed)
      }
      return [fromComputed[0], fromComputed[1], fromComputed[2], fromComputed[3]]
    }
    p.clearRect(0, 0, 1, 1)
    p.fillStyle = computed
    p.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = p.getImageData(0, 0, 1, 1).data
    if (fixed) {
      if (resolved.size > 400) resolved.clear()
      resolved.set(css, [r / 255, g / 255, b / 255, a / 255])
    }
    return [r / 255, g / 255, b / 255, a / 255]
  }

  // Cursor light: shared, fades in on the first mouse move, out when the pointer leaves.
  const pointer = { x: 0, y: 0, active: false, moved: false, mix: 0 }

  // Pointer light (LIGHT). `beam` is the pointer that lights: where it is, what it is over
  // and which pointer is held (`id`, -1 = none).
  // Each lit view keeps its own light: how bright (a spring), where on the glass, and why.
  const beam = { x: 0, y: 0, over: null                      , id: -1 }

  const lights = new Map                ()
  let relit = false
  const hostOf = (v           ) => v.canvas.parentElement
  /** The pointer is on this glass: inside its body, and on its host (not on something lying over it). */
  const under = (v           , s     ) => {
    if (Math.abs(beam.x - s.sx) > s.hx || Math.abs(beam.y - s.sy) > s.hy) return false
    if (s.free) return true
    const host = hostOf(v)
    return !!host && beam.over instanceof Node && host.contains(beam.over) && !host.matches(':disabled, [data-disabled], [aria-disabled="true"]')
  }
  /** A press belongs to the innermost glass under it: a button on a card lights up, the card does not. */
  const innermost = (v           ) => {
    const host = hostOf(v)
    // 就活ボード：中のボタンかどうかは、押し始めた要素で見分ける。描いたときの位置で比べると、滑って出てきた板のボタンは
    // 途中の位置のままで、×を押すと板まで明るくなる。いま指のある要素で比べても、押したまま外へずらすと板が明るくなる
    const on = beam.from instanceof Node ? beam.from : null
    for (const [other, s] of lights) {
      const inner = hostOf(other)
      if (other !== v && !s.free && other.visible && host && inner && inner !== host && host.contains(inner) && inner.contains(on) && !inner.matches(':disabled, [data-disabled], [aria-disabled="true"]')) return false
    }
    return true
  }
  /** Advances a view's light; true while it still changes. */
  const stepLight = (v           , dt        , still         ) => {
    const s = lights.get(v)
    if (!s) return false
    const held = s.press || s.key
    const target = LIGHT.on && held ? LIGHT.press : 0
    if (still) {
      const changed = s.glow.x !== target
      s.glow.x = target
      s.glow.v = 0
      return changed
    }
    return stepSpring(s.glow, target, held ? { omega: (2 * Math.PI) / Math.max(LIGHT.rise, 0.01), zeta: clamp(1 - LIGHT.riseBounce, 0.05, 1) } : { omega: (2 * Math.PI) / Math.max(LIGHT.fade, 0.01), zeta: 1 }, dt)
  }

  // The flash of a press on a button (GLOW): the rule above GLOW, applied. A view that says
  // `button: true` is lit where a press lands on it (or at its centre, by Space / Enter): the
  // light comes up, holds for as long as the press does (`hold` at least) and fades as it
  // spreads. Each button keeps its own: how bright, how far it has spread, where it landed (from
  // the host's centre, px), how long it still holds, how many presses' worth is asked for, how
  // small the glass is (which set of values it takes), its height, and what holds it.
  // A surface keeps one too, for a choice pressed in it (`choice`): the same light with GLOW's
  // `select` values, measured in the choice's own height.

  /** What counts as a choice inside a surface. */
  const CHOICES = ':is([role=option],[role=menuitem],[data-glass-item],[data-glass-pick])'
  const flashes = new Map                  ()
  const flashTune = (small        )              => {
    if (small <= 0) return GLOW
    if (small >= 1) return GLOW_SMALL
    const mixed = { ...GLOW }
    for (const name of Object.keys(mixed)                         ) mixed[name] = lerp(GLOW[name], GLOW_SMALL[name], small)
    return mixed
  }
  /**
   * Light on this glass at this point (viewport px), or at its centre. Presses that land before
   * the last has faded add up. `choice`: the element chosen inside a surface, whose light it is.
   */
  const flash = (v           , x         , y         , choice              ) => {
    const host = hostOf(v)
    if (!host) return null
    let f = flashes.get(v)
    if (!f) flashes.set(v, (f = { glow: { x: 0, v: 0 }, spread: { x: 0, v: 0 }, x: 0, y: 0, hold: 0, level: 0, small: 0, height: 0, by: -1, key: false, choice: false }))
    const r = host.getBoundingClientRect()
    // A light that is still bright keeps spreading from where it is: only a fresh one starts small.
    if (f.glow.x < 0.08) f.spread.x = f.spread.v = 0
    f.x = x === undefined ? 0 : clamp(x - (r.left + r.width / 2), -r.width / 2, r.width / 2)
    f.y = y === undefined ? 0 : clamp(y - (r.top + r.height / 2), -r.height / 2, r.height / 2)
    f.choice = !!choice
    f.height = (choice ?? host).offsetHeight
    // (A surface takes the wide set of values, whatever its own shape.)
    f.small = choice ? 0 : 1 - smooth(2, 2.4, host.offsetWidth / Math.max(f.height, 1))
    const tune = flashTune(f.small)
    f.level = Math.min(Math.max(f.glow.x, 0) + (choice ? tune.select : 1), tune.stack)
    f.hold = tune.hold
    wake()
    return f
  }
  /** Advances a button's flash; true while it still changes. */
  const stepFlash = (v           , dt        , still         ) => {
    const f = flashes.get(v)
    if (!f) return false
    if (still) {
      const changed = f.glow.x !== 0
      f.glow.x = f.glow.v = f.spread.x = f.spread.v = f.hold = 0
      return changed
    }
    const lit = f.by !== -1 || f.key || f.hold > 0
    const holding = f.hold > 0
    f.hold = Math.max(0, f.hold - dt)
    const tune = flashTune(f.small)
    const a = stepSpring(f.glow, lit ? f.level : 0, { omega: lit ? tune.riseSpeed : tune.fadeSpeed, zeta: 1 }, dt)
    const b = stepSpring(f.spread, lit || f.glow.x > 0.004 ? 1 : 0, { omega: tune.spreadSpeed, zeta: 1 }, dt)
    // A press held still changes nothing: the loop rests until the hold runs out or the press ends.
    return holding || a || (b && f.glow.x > 0.004)
  }
  /** The flash as a lens's `glow`, for a lens that brings none of its own. (The canvas is scaled with the host: the light is measured on the page, so it is divided by that scale.) */
  const flashOf = (v           )                    => {
    const f = flashes.get(v)
    if (!f || f.glow.x <= 0.004) return undefined
    const tune = flashTune(f.small)
    const k = Math.max(0.5, v.grow ?? 1)
    const far = clamp(f.spread.x)
    const reach = f.choice ? tune.selectReach + tune.selectSpread * far : tune.reach + tune.spread * far
    return { x: f.x / k, y: f.y / k, r: f.height * reach, amount: Math.max(0, f.glow.x) * tune.amount }
  }

  // Pull (PULL): glass a held pointer drags after itself, where the view asks for it (buttons).
  // One pointer holds one glass, the innermost under the press. The engine moves its host (CSS `translate`) and stretches it (CSS
  // `scale`, times the view's own `grow`), and lets go when the pointer does.

  const pulls = new Map                   ()
  const pulledOf = (v           ) => {
    let p = pulls.get(v)
    if (!p) pulls.set(v, (p = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, by: null, driftX: 0, driftY: 0, own: null, moved: '', scaled: '' }))
    return p
  }
  /** The centre of the glass on screen where it rests, without the pull. */
  const restOf = (host             , p        ) => {
    const r = host.getBoundingClientRect()
    return { x: r.left + r.width / 2 - p.x.x, y: r.top + r.height / 2 - p.y.x }
  }
  const letGo = (v           , p        ) => {
    p.by = null
    v.held = false
  }
  /** Advances a view's pull and writes its host's `translate` and `scale`; true while it still moves. */
  const stepPull = (v           , dt        , still         ) => {
    const p = pulls.get(v)
    if (!p && v.grow === undefined) return false
    const host = hostOf(v)
    if (!host) return false
    const s = p ?? pulledOf(v)
    if (s.by && (v.pull !== true || !PULL.on)) letGo(v, s)
    let sx = 1
    let sy = 1
    let moving = false
    if (still) {
      s.x.x = s.x.v = s.y.x = s.y.v = s.driftX = s.driftY = 0
    } else if (s.by || s.x.x !== 0 || s.y.x !== 0 || s.x.v !== 0 || s.y.v !== 0 || s.driftX !== 0 || s.driftY !== 0) {
      const w = Math.max(host.offsetWidth, 1)
      const h = Math.max(host.offsetHeight, 1)
      const size = Math.max(w, h)
      const small = size <= PULL.smallUntil
      let tx = 0
      let ty = 0
      const by = s.by
      if (by) {
        const at = restOf(host, s)
        // Small glass: how far the pointer has gone since the press. Larger: how far past the edge it is.
        const dx = small ? by.nowX - by.x - (at.x - by.cx) : by.nowX - clamp(by.nowX, at.x - w / 2, at.x + w / 2)
        const dy = small ? by.nowY - by.y - (at.y - by.cy) : by.nowY - clamp(by.nowY, at.y - h / 2, at.y + h / 2)
        const limit = small ? PULL.smallReach + PULL.smallReachPerPx * size : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * size)
        tx = rubberBand(dx, limit, PULL.resistance)
        ty = rubberBand(dy, limit, PULL.resistance)
        if (dt > 0) {
          s.driftX += ((at.x - by.lastX) / dt - s.driftX) * Math.min(1, dt * PULL.driftIn)
          s.driftY += ((at.y - by.lastY) / dt - s.driftY) * Math.min(1, dt * PULL.driftIn)
        }
        by.lastX = at.x
        by.lastY = at.y
      } else {
        s.driftX = Math.abs(s.driftX) < 1 ? 0 : s.driftX * Math.exp(-dt * PULL.driftOut)
        s.driftY = Math.abs(s.driftY) < 1 ? 0 : s.driftY * Math.exp(-dt * PULL.driftOut)
      }
      const spring = by ? { omega: (2 * Math.PI) / (PULL.follow + PULL.followPerPx * by.size), zeta: 1 } : { omega: (2 * Math.PI) / PULL.release, zeta: 1 - PULL.releaseBounce }
      const mx = stepSpring(s.x, tx, spring, dt)
      const my = stepSpring(s.y, ty, spring, dt)
      const most = small ? PULL.smallStretchMax : PULL.stretchMax
      const along = (pull        , length        , drift        ) =>
        Math.min(most, (PULL.stretch * Math.abs(pull.x)) / length + PULL.stretchPerSpeed * Math.abs(pull.v) + PULL.stretchPerDrift * Math.abs(drift))
      const kx = along(s.x, w, s.driftX)
      const ky = along(s.y, h, s.driftY)
      sx = (1 + kx) / Math.sqrt(1 + ky)
      sy = (1 + ky) / Math.sqrt(1 + kx)
      moving = !!by || mx || my || s.driftX !== 0 || s.driftY !== 0
    }
    const on = Math.abs(s.x.x) > 0.01 || Math.abs(s.y.x) > 0.01
    const px = `${s.x.x.toFixed(3)}px`
    const py = `${s.y.x.toFixed(3)}px`
    const moved = !on ? '' : s.own ? `calc(${s.own[0]} + ${px}) calc(${s.own[1] ?? '0px'} + ${py})` : `${px} ${py}`
    const grow = v.grow ?? 1
    const even = Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4
    const scaled = even ? (grow === 1 ? '' : grow.toFixed(4)) : `${(grow * sx).toFixed(5)} ${(grow * sy).toFixed(5)}`
    // The frame that brings the host to rest is still drawn: a view that draws the pull itself (see `pulled`) must see it end.
    if (moved !== s.moved || scaled !== s.scaled) moving = true
    if (moved !== s.moved) host.style.translate = s.moved = moved
    // 就活ボード：steady の板は host を拡大しない。上の文字まで大きくなるので、伸び縮みは板が自分の絵で描く
    if (scaled !== s.scaled) {
      s.scaled = scaled
      if (!v.steady) host.style.scale = scaled
    }
    const at = v.pulled ?? (v.pulled = { x: 0, y: 0, sx: 1, sy: 1 })
    at.x = on ? s.x.x : 0
    at.y = on ? s.y.x : 0
    at.sx = even ? 1 : sx
    at.sy = even ? 1 : sy
    return moving
  }

  /** The way the cursor light comes from for a lens (uLightDir, as an angle), and how much the rim leans to it (uLightMix). */
  const aimOf = (m           ) => {
    const dx = pointer.x - m.screenX
    const dy = pointer.y - m.screenY
    const d = Math.hypot(dx, dy)
    // The light turns in half-degree steps (one step is less than a level of rim light on an
    // 8-bit screen), and stays put while it is off: a cursor moving far away, or over glass
    // without cursor light, leaves the frame as it is.
    const mix = m.cursorLight ? pointer.mix : 0
    const aim = mix > 0 && d > 0.5 ? (Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) * Math.PI) / 360 : -Math.PI / 2
    return { aim, mix }
  }
  /** A glass's light of a press (LIGHT) as its shader takes it (uLight): centre and radius (canvas px, from the lens centre) and how white; null while it is out. */
  const shineOf = (lit     , m           )                                          => {
    const shine = LIGHT.on && m.pointerLight !== false ? clamp(lit.glow.x) : 0
    if (shine <= 0) return null
    const pageL = 0.2126 * m.surface[0] + 0.7152 * m.surface[1] + 0.0722 * m.surface[2]
    const span = clamp(LIGHT.size * 2 * Math.max(m.hx, m.hy), LIGHT.sizeMin, Math.max(LIGHT.sizeMin, LIGHT.sizeMax))
    return [lit.x, lit.y, span, shine * clamp(lerp(LIGHT.strengthDark, LIGHT.strength, smooth(0.25, 0.6, pageL)))]
  }

  /**
   * Where a frame of the glass is anything but empty, in device px of its canvas (the top row
   * first): the body and the shadow it casts. Null: all of the canvas, or most of it anyway.
   * Past the body's edge (under two device px of it, where the edge is smoothed) the shader writes
   * the shadow alone, and the shadow is nothing where the body is further off than it reaches: its
   * near part ends `shadowSoftness` design units from the body moved down by `shadowOffset`, its
   * far part 1.5 × that from the body moved down by 1.6 × that (`near` and `far` in FRAGMENT; a
   * rounded box is never nearer than the box around it). So only that much of the canvas is asked
   * of the GPU and copied out: on a canvas much larger than its glass (a thumb that travels along
   * a track) the rest was worked out pixel by pixel to come out empty.
   * Not bounded this way: a droplet (more than the body).
   */
  const SHOWN = { pad: 3, most: 0.85 }

  const shownOf = (m           , dpr        , devW        , devH        )               => {
    if (m.droplet && m.droplet.r > 0) return null
    const unit = m.unit
    // (Design units, as the shader has them: uHalf, uShadowSoft, uShadowOffset.)
    const hx = Math.max(m.hx / unit, 0.5)
    const hy = Math.max(m.hy / unit, 0.5)
    let side = hx
    let up = hy
    let down = hy
    if (m.shadow * m.strength > 0) {
      const soft = m.shadowSoftness
      const off = m.shadowOffset
      if (!(soft > 0) || !Number.isFinite(off)) return null
      side = hx + 1.5 * soft
      up = hy + Math.max(0, soft - off, 1.5 * soft - 1.6 * off)
      down = hy + Math.max(0, soft + off, 1.5 * soft + 1.6 * off)
    }
    const k = unit * dpr
    const cx = (m.cx + m.bodyX) / unit
    const cy = m.cy / unit
    const x0 = Math.max(0, Math.floor((cx - side) * k) - SHOWN.pad)
    const x1 = Math.min(devW, Math.ceil((cx + side) * k) + SHOWN.pad)
    const y0 = Math.max(0, Math.floor((cy - up) * k) - SHOWN.pad)
    const y1 = Math.min(devH, Math.ceil((cy + down) * k) + SHOWN.pad)
    if (!(x1 > x0 && y1 > y0)) return null
    return (x1 - x0) * (y1 - y0) < SHOWN.most * devW * devH ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
  }

  /**
   * `kept`: nothing asked for this frame but a picture of the surroundings on its way to the next: the page's picture is kept, whatever its age.
   * `lightOnly`: only the light moved; the page's picture is kept too while the pointer is not near (POINTER_NEAR).
   */
  const draw = (v           , refresh         , repaint         , kept = false, lightOnly = false) => {
    const m = v.lens(refresh)
    let on = shown.get(v)
    if (!on) shown.set(v, (on = { sent: [], box: '' }))
    if (!m || m.width < 2 || m.height < 2) {
      v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height)
      on.sent.length = 0
      return
    }
    // The canvas's box is written only when it changes.
    const box = `${m.left}|${m.top}|${m.width}|${m.height}`
    if (box !== on.box) {
      on.box = box
      const st = v.canvas.style
      st.left = `${m.left}px`
      st.top = `${m.top}px`
      st.width = `${m.width}px`
      st.height = `${m.height}px`
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const devW = Math.max(2, Math.round(m.width * dpr))
    const devH = Math.max(2, Math.round(m.height * dpr))
    if (v.canvas.width !== devW || v.canvas.height !== devH) {
      v.canvas.width = devW
      v.canvas.height = devH
      on.sent.length = 0
    }

    // Nothing is asked of the GPU until this frame is known to differ from the one on the canvas:
    // the layers are painted here, on plain 2D canvases, and put into their textures at the end.
    const unit = m.unit
    const r = m.refraction
    /** The layers are the ones this view was last drawn with. */
    let fresh = true
    let p
    /** The layers painted on this frame, to upload. */
    let layers
    // A painter that takes only `back` has no front layer: none is cleared or uploaded.
    const fronted = !!r && r.paint.length > 1
    const skip = backSkipOf(m, dpr)
    if (r) {
      p = painted.get(v)
      if (!p) painted.set(v, (p = { back: { tex: null, w: 0, h: 0 }, front: { tex: null, w: 0, h: 0 }, w: 0, h: 0, skip: 0, at: 0, near: -Infinity }))
      const now = performance.now()
      const sized = p.w === devW && p.h === devH && p.skip === skip
      if (pointer.active && Math.abs(pointer.x - m.screenX) <= m.width / 2 + POINTER_NEAR.reach && Math.abs(pointer.y - m.screenY) <= m.height / 2 + POINTER_NEAR.reach) p.near = now
      const away = lightOnly && now - p.near > POINTER_NEAR.after
      fresh = !repaint && sized && (kept || away || now - p.at < REPAINT_EVERY)
      if (!fresh) {
        // The page's picture, smaller where the frost never reads it at full size (BACK_SKIP),
        // and fitted to its canvas, so that it covers the glass's canvas exactly as before.
        const bw = skip ? Math.max(2, Math.ceil(devW / 2 ** skip)) : devW
        const bh = skip ? Math.max(2, Math.ceil(devH / 2 ** skip)) : devH
        const l = layersFor(bw, bh, fronted ? devW : 0, fronted ? devH : 0)
        l.back.ctx .setTransform(1, 0, 0, 1, 0, 0)
        l.back.ctx .clearRect(0, 0, bw, bh)
        if (skip) l.back.ctx .setTransform(bw / m.width, 0, 0, bh / m.height, 0, 0)
        else l.back.ctx .setTransform(dpr, 0, 0, dpr, 0, 0)
        if (fronted && l.front) {
          l.front.ctx .setTransform(1, 0, 0, 1, 0, 0)
          l.front.ctx .clearRect(0, 0, devW, devH)
          l.front.ctx .setTransform(dpr, 0, 0, dpr, 0, 0)
        }
        // A painter that says nothing changed keeps the textures it already has.
        fresh = r.paint(l.back.ctx , (l.front ?? front).ctx ) === false && sized
        if (!fresh) {
          layers = l
          p.w = devW
          p.h = devH
          p.skip = skip
          p.at = now
        }
      }
    }
    sent.length = names.length = sizes.length = 0
    // The surroundings, for the reflection. The picture is taken when it is first needed, and
    // again when sizes and colours are re-read or the canvas changes size, AROUND_EVERY apart at
    // most (a change that comes sooner waits its turn). A scroll takes none: what surrounds the
    // glass rides along. Until then the picture stays where it was taken, even if the canvas has
    // moved since.
    // Only clear glass mirrors: in full while its own colour covers it no more than a clear
    // button's tint does (0.6), less as the cover grows, and not at all once the glass is its
    // own colour (tinted glass, a lens frosted over at rest, a control painted in its fill).
    // Unlit glass mirrors nothing either. Glass that mirrors nothing takes no picture.
    // (Unlit is a strength of 1e-4, never 0: the shadow is divided by it. A mirror that faint is
    // under a thousandth of a level on screen, and its picture was a walk of the page for nothing.)
    const clear = r ? clamp((1 - r.frost) / 0.4) : 0
    const mirror = m.strength * Math.max(0, m.tune?.mirror ?? 1) * clear
    const f = mirror > 1e-3 ? m.reflection : undefined
    if (refresh && m.reflection && !f) {
      const idle = mirrored.get(v)
      if (idle) idle.due = true
    }
    /** A picture of the surroundings taken on this frame, to upload. */
    let picture
    /** That picture shows something new: the rim goes over to it from this frame on (MIRROR.fade). */
    let begun = false
    /** The surroundings this view has, and how much of the new picture is in them on this frame (-1 = all of it, as ever). */
    let seen
    let share = -1
    if (f) {
      let a = mirrored.get(v)
      if (!a) {
        // What mixes two pictures is made with the first picture, as the glass comes in, and
        // not on the frame a neighbour first changes colour.
        if (MIRROR.fade > 0) mixerOf()
        mirrored.set(
          v,
          (a = {
            pic: { tex: null, w: 0, h: 0 },
            was: { tex: null, w: 0, h: 0 },
            next: { tex: null, w: 0, h: 0 },
            since: 0,
            over: 0,
            dx: 0,
            dy: 0,
            w: 0,
            h: 0,
            at: 0,
            left: 0,
            top: 0,
            reach: 0,
            due: true,
            timer: 0,
            busy: false,
          }),
        )
      }
      seen = a
      const taken = a
      const reach = clamp(f.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax))
      const aw = Math.max(2, Math.ceil((m.width + 2 * reach) * AROUND_SCALE))
      const ah = Math.max(2, Math.ceil((m.height + 2 * reach) * AROUND_SCALE))
      const now = performance.now()
      if (refresh || a.w !== aw || a.h !== ah || a.reach !== reach) a.due = true
      if (a.due && a.w && v.around === 'moving') {
        // What surrounds it is still changing (see `around` on GlassView): the picture it has is
        // kept until that rests, and the one who said so says when.
      } else if (a.due && a.w && busy && now - a.at < AROUND_WAIT) {
        // It waits for all to be still (see AROUND_WAIT): the picture it has is kept meanwhile.
        a.busy = true
      } else if (a.due && a.w && now - a.at < AROUND_EVERY) {
        if (!a.timer)
          a.timer = window.setTimeout(
            () => {
              taken.timer = 0
              if (mirrored.get(v) !== taken) return
              v.repaint = true
              wake()
            },
            AROUND_EVERY - (now - a.at),
          )
      } else if (a.due) {
        a.due = false
        if (around.canvas.width !== aw || around.canvas.height !== ah) {
          around.canvas.width = aw
          around.canvas.height = ah
        }
        const c = around.ctx
        c.setTransform(1, 0, 0, 1, 0, 0)
        c.clearRect(0, 0, aw, ah)
        c.setTransform(AROUND_SCALE, 0, 0, AROUND_SCALE, reach * AROUND_SCALE, reach * AROUND_SCALE)
        f.paint(c, reach)
        picture = a
        // A picture of the same place that shows something new does not take the old one's place
        // at once (MIRROR.fade). One taken during a fade is where that fade now ends: the rim
        // goes on from what it shows on this frame.
        if (a.since && now - a.since >= a.over) settle(a)
        const over = Math.max(0, MIRROR.fade)
        const same = a.pic.tex !== null && a.w === aw && a.h === ah && a.reach === reach
        // 就活ボード：glanceOf（getImageData）は GPU 描画を同期フラッシュして 65〜175ms 止めるため呼ばない。
        // 同一枠・同一 reach の再撮影はそのまま MIRROR.fade で滑らかに切り替える（同じ絵どうしの mix は見た目が変わらない）
        if (same && over > 0 && mixerOf()) {
          begun = true
          a.since = now
          a.over = over
          a.dx = ((m.left - a.left) * AROUND_SCALE) / aw
          a.dy = (-(m.top - a.top) * AROUND_SCALE) / ah
        } else if (!same) a.since = 0
        a.w = aw
        a.h = ah
        a.at = now
        a.left = m.left
        a.top = m.top
        a.reach = reach
        pictured.push(a)
        fresh = false
      }
      // On its way to a new picture: this frame is drawn, and the next one too.
      if (a.since) {
        fresh = false
        const t = (now - a.since) / a.over
        share = t >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * t)
        if (t < 1) turning.add(v)
      }
      set('uAroundBox', (a.left - m.left - a.reach) / unit, (a.top - m.top - a.reach) / unit, a.w / AROUND_SCALE / unit, a.h / AROUND_SCALE / unit)
      set('uAroundScale', AROUND_SCALE * unit)
      set('uReach', reach / unit)
    } else {
      set('uAroundBox', 0, 0, 1, 1)
      set('uAroundScale', 1)
      set('uReach', 0)
    }
    set('uTextured', r ? 1 : 0)
    set('uRefract', r?.refract ?? 0)
    set('uMag', r?.magnify ?? 0)
    set('uDisp', r?.dispersion ?? 0)
    set('uBlurCenter', r?.blurCenter ?? 0)
    set('uBlurEdge', r?.blurEdge ?? 0)
    // Blur level follows screen density (reference: 2.27 device px per design unit).
    set('uBlurShift', Math.log2(Math.max((unit * dpr) / 2.27, 1e-3)))
    set('uFrost', r?.frost ?? 0)
    set('uBackSkip', skip)
    set('uFrostBlur', Math.max(0, r?.blur ?? 0) / unit)
    set('uFrostMix', clamp(r?.blurMix ?? 1))
    // Radial bend: a share of the viewport per axis, as the SVG card's map was.
    const radial = Math.max(0, r?.radial ?? 0)
    set('uRadial', (radial * window.innerWidth) / unit, (radial * window.innerHeight) / unit)
    set('uCssPx', 1 / unit)
    set('uSize', devW, devH)
    set('uUnit', unit * dpr)
    set('uDevicePx', 1 / (unit * dpr))
    set('uCenter', m.cx / unit, m.cy / unit)
    set('uHalf', Math.max(m.hx / unit, 0.5), Math.max(m.hy / unit, 0.5))
    const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5) / unit)
    set('uRadius', radius)
    const band = r ? (m.band ?? 0) : 0
    set('uBand', band)
    const field = (corner        ) => Math.min(Math.max(corner, band), Math.max(0, (Math.min(m.hx, m.hy) - 0.5) / unit))
    set('uFieldRadius', field(radius))
    // Each corner's own radius, where the lens gives one; the body's radius in all four otherwise.
    const [tl, tr, br, bl] = m.corners ? m.corners.map((corner) => Math.max(0, Math.min(corner, m.hx - 0.5, m.hy - 0.5) / unit)) : [radius, radius, radius, radius]
    set('uCorners', tl, tr, br, bl)
    // 就活ボード：角の形（glass-layer.js が CSS の corner-shape から読む。ピルとつまみは円のまま）
    set('uSquircle', m.squircle ? 1 : 0)
    set('uFieldCorners', field(tl), field(tr), field(br), field(bl))
    set('uBodyX', m.bodyX / unit)
    set('uDrop', (m.droplet?.x ?? 0) / unit, (m.droplet?.r ?? 0) / unit, (m.droplet?.k ?? 0) / unit)
    set('uBevel', Math.max(m.bevel, 2))
    const k = m.tune ?? {}
    set('uRim', 0.55 * m.strength * (k.rim ?? 1))
    set('uCaustic', 0.08 * m.strength * (k.caustic ?? 1))
    set('uInner', 0.1 * m.strength * (k.inner ?? 1))
    set('uTopRefl', 0.3 * m.strength * (k.reflection ?? 1))
    set('uTopBase', 0.02 * m.strength * (k.reflection ?? 1))
    set('uRimWidth', Math.max(0.05, k.rimWidth ?? 1))
    set('uFresnel', 0.02 * (k.fresnel ?? 1))
    // The band is as deep as a share of the glass's shorter half, and of its reach on glass taller than that.
    const reached = m.reflection ? clamp(m.reflection.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax)) : 0
    const deep = (Math.max(0.01, MIRROR.depth) * Math.max(1, Math.min(m.hx, m.hy, reached || Infinity))) / unit
    set('uMirror', clamp(MIRROR.line) * mirror, MIRROR.band * mirror, deep, clamp(MIRROR.dim))
    set('uSoft', (Math.max(0, MIRROR.soft) * reached) / unit)
    const shares = Math.max(MIRROR.near + MIRROR.mid + MIRROR.far, 1e-3)
    set('uSeen', MIRROR.near / shares, MIRROR.mid / shares, MIRROR.far / shares, Math.max(0, MIRROR.gain))
    // The far side of the rim light takes the surroundings' colour on clear glass only.
    set('uBounce', Math.max(0, MIRROR.bounce), clamp(MIRROR.tint) * clear)
    set('uFall', Math.max(0.05, MIRROR.fall))
    set('uHairline', k.hairline ? 1 : 0)
    set('uUnder', Math.max(0, MIRROR.under), Math.max(MIRROR.under + 1e-3, MIRROR.underFull))
    set('uBendCurve', Math.max(0.05, k.bendCurve ?? 1.6))
    set('uEdgeBand', 0.35 * Math.max(0.05, k.bendDepth ?? 1))
    set('uSaturation', Math.max(0, k.saturation ?? 1))
    set('uFrostEdge', Math.max(0.05, k.frostEdge ?? 1))
    set('uShadow', m.shadow * m.strength)
    set('uShadowSoft', m.shadowSoftness)
    set('uShadowOffset', m.shadowOffset)
    set('uShadowFlush', m.shadowFlush ? 1 : 0)
    set('uSurface', ...m.surface)
    set('uColor', ...m.color)
    set('uEdgeClear', m.edgeClear)
    set('uBorder', ...(m.border ?? m.color))
    set('uBorderWidth', m.border ? Math.max(0, m.borderWidth ?? 1) / unit : 0)
    set('uBorderAlpha', clamp(m.borderAlpha ?? 1))
    const { aim, mix: lightMix } = aimOf(m)
    set('uLightDir', Math.cos(aim), Math.sin(aim))
    set('uLightMix', lightMix)
    const glow = flashOf(v)
    set('uGlow', (glow?.x ?? 0) / unit, (glow?.y ?? 0) / unit, (glow?.r ?? 0) / unit, Math.max(0, glow?.amount ?? 0))
    // Pointer light: what the pointer is doing to this glass is worked out here, where the
    // glass's place on screen is fresh; the light itself is advanced once a frame (stepLight).
    let lit = lights.get(v)
    if (LIGHT.on && m.pointerLight !== false) {
      if (!lit) {
        const host = hostOf(v)
        lit = { glow: { x: 0, v: 0 }, x: 0, y: 0, press: false, key: false, free: !!host && getComputedStyle(host).pointerEvents === 'none', sx: 0, sy: 0, hx: 0, hy: 0, bodyX: 0 }
        lights.set(v, lit)
      }
      lit.sx = m.screenX + m.bodyX
      lit.sy = m.screenY
      lit.hx = m.hx
      lit.hy = m.hy
      lit.bodyX = m.bodyX
      // A held pointer lights the glass it is on, or comes onto (a lens arriving under it), until it lets go.
      // The light stays at the point of the glass it began at: it does not follow the pointer.
      const press = lit.press || (beam.id !== -1 && under(v, lit) && innermost(v))
      if (press !== lit.press) {
        relit = true
        if (press) {
          lit.x = beam.x - m.screenX
          lit.y = beam.y - m.screenY
        }
      }
      lit.press = press
    }
    const light = lit ? shineOf(lit, m) : null
    if (light) set('uLight', light[0] / unit, light[1] / unit, light[2] / unit, light[3])
    else set('uLight', 0, 0, 1, 0)
    // The same layers and the same uniforms as the frame on the canvas: nothing to draw.
    if (fresh && on.sent.length === sent.length && sent.every((value, i) => value === on.sent[i])) return
    on.sent = sent.slice()
    // The shared GL canvas only grows; each view is drawn into its bottom-left corner.
    if (glCanvas.width < devW || glCanvas.height < devH) {
      glCanvas.width = Math.max(glCanvas.width, devW)
      glCanvas.height = Math.max(glCanvas.height, devH)
    }
    gl.viewport(0, 0, devW, devH)
    // What lies beneath, what rides on top and what surrounds the glass: the pictures taken on
    // this frame are uploaded, the others are the ones this view already has.
    gl.activeTexture(gl.TEXTURE0)
    if (p && layers) upload(p.back, layers.back.canvas, true)
    else gl.bindTexture(gl.TEXTURE_2D, p?.back.tex ?? blank.back)
    gl.activeTexture(gl.TEXTURE1)
    if (p && layers?.front && fronted) upload(p.front, layers.front.canvas, false)
    else gl.bindTexture(gl.TEXTURE_2D, (fronted && p?.front.tex) || blank.front)
    // A new picture of the surroundings that shows what the last one did takes its place; one
    // that shows something new is mixed into what the glass reads, a little more on every frame.
    if (picture && begun) {
      // What the glass read until now is where the fade starts from.
      ;[picture.pic, picture.was] = [picture.was, picture.pic]
      gl.activeTexture(gl.TEXTURE5)
      upload(picture.next, around.canvas, true)
    } else if (picture) {
      gl.activeTexture(picture.since ? gl.TEXTURE5 : gl.TEXTURE2)
      upload(picture.since ? picture.next : picture.pic, around.canvas, true)
    }
    if (seen?.since) {
      if (share >= 1) settle(seen)
      else mix(seen, share, devW, devH)
    }
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, seen?.pic.tex || blank.back)
    send()
    // The frost's own pass (FROST_PASS): on large, softly frosted glass the frost is drawn first,
    // into a smaller picture that the glass then reads.
    const sigma = r ? Math.max(0, r.blur ?? 0) * Math.min(1, Math.max(0.05, k.frostEdge ?? 1)) * dpr : 0
    const texel = sigma >= FROST_PASS.sigma && 4 * m.hx * m.hy * dpr * dpr >= FROST_PASS.area ? Math.min(FROST_PASS.most, Math.floor(sigma / FROST_PASS.texel)) : 0
    const fw = texel >= 2 ? Math.ceil(devW / texel) + 1 : 0
    const fh = texel >= 2 ? Math.ceil(devH / texel) + 1 : 0
    if (texel >= 2 && frostRoom(fw, fh)) {
      const sx = 1 / (texel * frostPic.w)
      const sy = 1 / (texel * frostPic.h)
      // The picture is not bound while it is drawn into.
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, blank.front)
      gl.bindFramebuffer(gl.FRAMEBUFFER, frostPic.fbo)
      // Nothing of what it held is kept: a GPU that draws in tiles need not load it back.
      gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0])
      gl.viewport(0, 0, fw, fh)
      gl.uniform4f(frostPassAt, 1, texel, sx, sy)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, devW, devH)
      gl.bindTexture(gl.TEXTURE_2D, frostPic.tex)
      gl.uniform4f(frostPassAt, 2, texel, sx, sy)
      frostPassHeld = 2
    } else if (frostPassHeld) {
      gl.uniform4f(frostPassAt, 0, 1, 0, 0)
      frostPassHeld = 0
    }
    // Only where this frame is anything but empty (see `shownOf`): the rest of the canvas is cleared.
    const only = shownOf(m, dpr, devW, devH)
    if (only) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(only.x, devH - only.y - only.h, only.w, only.h)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    v.ctx.clearRect(0, 0, devW, devH)
    if (only) {
      gl.disable(gl.SCISSOR_TEST)
      v.ctx.drawImage(glCanvas, only.x, glCanvas.height - devH + only.y, only.w, only.h, only.x, only.y, only.w, only.h)
    } else v.ctx.drawImage(glCanvas, 0, glCanvas.height - devH, devW, devH, 0, 0, devW, devH)
    v.drawn?.()
  }

  let raf = 0
  let last = 0
  const frame = (now        ) => {
    raf = 0
    if (dead) return
    // 就活ボード：並列シェーダーリンクが終わるまでメインスレッドを止めずに次フレームで再確認する
    if (!programReady) {
      if (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
        wake()
        return
      }
      if (!finishProgram()) {
        dead = true
        for (const v of views) v.lost()
        engine = null
        return
      }
    }
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    const still = reduced.matches
    const target = pointer.active && !still ? 1 : 0
    const before = pointer.mix
    pointer.mix += (target - pointer.mix) * Math.min(1, dt * 6)
    if (Math.abs(pointer.mix - target) < 0.002) pointer.mix = target
    const relight = pointer.moved || pointer.mix !== before
    pointer.moved = false
    let running = pointer.mix !== target
    busy = ranLast || running
    /** A picture of the surroundings was asked for on this frame (`around`), and other glass waits for the next frame to ask for its own. */
    let walked = false
    let waiting = false
    // 就活ボード：起動幕が消えたあとに複数の未描画ガラス（詳細シートや選考ルートなど）が一度に現れたとき、
    // 同じ1コマへ重い初回 drawDom を詰め込まず、予算（24ms）を超えた未描画ガラスは次の rAF へ分けて描く
    const frameStart = performance.now()
    const canDeferCold = !document.getElementById('splash')
    let coldDrawn = 0
    for (const v of views) {
      const stepped = v.step(dt, still)
      // After the view's own springs: its `grow` is this frame's.
      const pulled = stepPull(v, dt, still)
      const moving = stepped || pulled
      // (Both lights of a press: what a surface takes, and a button's flash.)
      const lit = stepLight(v, dt, still)
      const flashing = stepFlash(v, dt, still)
      const glowing = lit || flashing
      if (moving || glowing) running = busy = true
      // Its picture of the surroundings is on its way to the next (MIRROR.fade): it is drawn on
      // this frame too, and puts itself back for as long as that lasts. (Glass out of sight is
      // not drawn: its fade is over by the time it is seen again.)
      let fading = turning.delete(v)
      if (!v.visible) continue
      const again = v.repaint === true
      const restyle = v.restyle === true
      // What surrounds it has changed (`around`): its picture of that is due, and the glass is
      // drawn for it as for a fade, with the layers it has. Glass that mirrors nothing has none.
      // One such picture a frame: each is a walk of the page around the glass, and the glasses
      // told on one frame (the buttons beside one list) take theirs a frame apart, which in a
      // fade of MIRROR.fade does not show; all on one frame made that frame late.
      if (v.around === 'changed') {
        const a = mirrored.get(v)
        if (a && walked) waiting = true
        else {
          v.around = undefined
          if (a) walked = fading = a.due = true
        }
      }
      if (moving || glowing || v.dirty || again || relight || fading || restyle) {
        const isCold = !shown.has(v)
        if (canDeferCold && isCold && coldDrawn > 0 && performance.now() - frameStart > 24) {
          waiting = true
          continue
        }
        // 就活ボード：押した光（glowing）・カーソル光（relight）・tint 変化（restyle）だけはシェーダーの uniform 更新だけなので、
        // 背景の DOM 再撮影（120ms ごとの drawDom・テクスチャ転送）を起こさない
        const kept = !(moving || v.dirty || again)
        const refresh = v.dirty
        v.dirty = false
        v.repaint = false
        v.restyle = false
        // Only the light moved (or tint/glow changed): the layers are as they were, so they are not painted again.
        const lightOnly = !(moving || glowing || refresh || again)
        draw(v, refresh, moving || refresh || again, kept, lightOnly)
        if (isCold) coldDrawn++
      }
    }
    // A view may have woken the engine during this frame (a popup that has just gone back in
    // does): the next frame is then already asked for, and asking again would start a second
    // loop beside this one, for as long as anything on the page moves.
    // A draw found the pointer on (or off) some glass: its light starts on the next frame.
    if (relit) running = true
    relit = false
    // Pictures of the surroundings that waited while something moved or was lit (or were taken
    // then, having waited as long as they may) are taken once all is still, at once: the glass
    // that takes one is drawn again on the next frame.
    if (running) for (const a of pictured) a.busy = true
    pictured.length = 0
    ranLast = running
    if (running) wake()
    else {
      if (!raf) last = 0
      let again = false
      for (const [v, a] of mirrored) {
        if (!a.busy) continue
        a.busy = false
        a.due = true
        a.at = 0
        v.repaint = true
        again = true
      }
      if (again) wake()
    }
    // A fade of the surroundings asks for the next frame and for nothing else: it is no motion on
    // the page, and no picture waits for it to end.
    if (turning.size || waiting) wake()
  }
  const wake = () => {
    if (!raf && !dead) raf = requestAnimationFrame(frame)
  }
  const invalidateAll = () => {
    for (const v of views) v.dirty = true
    wake()
  }

  // A box that scrolls within a rim's reach changes what that rim mirrors, under the glass or
  // beside it (a column of slides next to a button), and tells the glass nothing. So the engine
  // listens for every glass that mirrors, whatever it is made of. No picture of the surroundings
  // is taken while the box scrolls, not even one the glass asks for itself (a dot chosen in it):
  // once no scroll has been heard for AROUND_REST the box has come to rest, and every glass
  // beside it takes its picture again, one for the whole scroll (see `around` on GlassView). A
  // box is measured against the glass once, on the first scroll of a run; after that a scroll
  // costs nothing. A page that scrolls takes the glass and its surroundings along, and a box
  // with the glass inside it is its owner's to follow: neither is heard here.
  const AROUND_REST = 120
  const scrolling = { at: 0, timer: 0, boxes: new Set         (), beside: new Set           () }
  const rested = () => {
    const left = AROUND_REST - (performance.now() - scrolling.at)
    if (left > 1) {
      scrolling.timer = window.setTimeout(rested, left)
      return
    }
    scrolling.timer = 0
    scrolling.boxes.clear()
    let any = false
    for (const v of scrolling.beside) {
      if (!views.has(v)) continue
      v.around = 'changed'
      any = true
    }
    scrolling.beside.clear()
    if (any) wake()
  }
  // 就活ボード：ページ全体に付ける見張りは、ここから1つの止め札（off）で外せるようにする。
  // WebGL を失うと次のガラスで engine が作り直されるので、外さないと見張りが二重になり、古い engine も手放せない
  const off = new AbortController()
  const on = (target, type, fn, opt) => {
    const o = typeof opt === 'boolean' ? { capture: opt } : { ...(opt || {}) }
    o.signal = off.signal
    target.addEventListener(type, fn, o)
  }
  const watchers = []
  const keep = (mo) => { watchers.push(mo); return mo }
  on(window,
    'scroll',
    (e) => {
      const box = e.target instanceof Element ? e.target : null
      if (!box || !mirrored.size) return
      if (!scrolling.boxes.has(box)) {
        scrolling.boxes.add(box)
        let b
        for (const [v, a] of mirrored) {
          const host = hostOf(v)
          // 就活ボード：ガラスの内側のスクロールや、写さない上層のスクロールは周りの絵を変えない
          if (!v.visible || !a.w || scrolling.beside.has(v) || box.contains(v.canvas) || (host && host.contains(box)) || v.ignoresScroll?.(box)) continue
          b ??= box.getBoundingClientRect()
          const c = v.canvas.getBoundingClientRect()
          if (!(b.right > c.left - a.reach && b.left < c.right + a.reach && b.bottom > c.top - a.reach && b.top < c.bottom + a.reach)) continue
          scrolling.beside.add(v)
          v.around = 'moving'
        }
      }
      // (The event's own time; the wait runs for the boxes too, so that each is measured again on its next run.)
      scrolling.at = e.timeStamp
      if (!scrolling.timer) scrolling.timer = window.setTimeout(rested, AROUND_REST)
    },
    { passive: true, capture: true },
  )

  on(window,
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse') return
      pointer.x = e.clientX
      pointer.y = e.clientY
      pointer.active = true
      pointer.moved = true
      wake()
    },
    { passive: true },
  )
  on(document.documentElement, 'pointerleave', () => {
    pointer.active = false
    pointer.moved = true
    wake()
  })
  // Pull (PULL): a press holds the innermost glass under it that asks to be pulled, and it is
  // followed over the whole window until it lets go.
  on(window,
    'pointerdown',
    (e) => {
      if (!PULL.on || e.button !== 0 || reduced.matches || !(e.target instanceof Node)) return
      let held                   = null
      let heldHost                     = null
      for (const v of views) {
        const host = hostOf(v)
        if (v.pull !== true || !host || !host.contains(e.target) || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue
        if (pulls.get(v)?.by) return
        if (!heldHost || heldHost.contains(host)) {
          held = v
          heldHost = host
        }
      }
      if (!held || !heldHost) return
      const p = pulledOf(held)
      // The host's own translate is read while the pull's is off it.
      if (!p.moved) {
        const own = getComputedStyle(heldHost).translate
        p.own = !own || own === 'none' ? null : own.split(' ')
      }
      const at = restOf(heldHost, p)
      p.by = { id: e.pointerId, x: e.clientX, y: e.clientY, nowX: e.clientX, nowY: e.clientY, cx: at.x, cy: at.y, lastX: at.x, lastY: at.y, size: Math.max(heldHost.offsetWidth, heldHost.offsetHeight) }
      p.driftX = p.driftY = 0
      held.held = true
      wake()
    },
    { passive: true, capture: true },
  )
  on(window,
    'pointermove',
    (e) => {
      for (const p of pulls.values()) {
        if (p.by?.id !== e.pointerId) continue
        p.by.nowX = e.clientX
        p.by.nowY = e.clientY
        wake()
      }
    },
    { passive: true, capture: true },
  )
  const unhold = (e              ) => {
    for (const [v, p] of pulls) {
      if (p.by?.id !== e.pointerId) continue
      letGo(v, p)
      wake()
    }
  }
  on(window, 'pointerup', unhold, { passive: true, capture: true })
  on(window, 'pointercancel', unhold, { passive: true, capture: true })
  // Pointer light (LIGHT): where the lighting pointer is, what it is over and whether it is held.
  // Which glass that lights is decided when each glass is drawn, so every change asks for a frame.
  const lightMoved = () => {
    pointer.moved = true
    wake()
  }
  on(window,
    'pointermove',
    (e) => {
      // Only the held pointer counts (a lens may come under it): one that moves over the page without pressing asks for nothing.
      if (!LIGHT.on || e.pointerId !== beam.id) return
      beam.x = e.clientX
      beam.y = e.clientY
      beam.over = e.target
      lightMoved()
    },
    { passive: true, capture: true },
  )
  on(window,
    'pointerdown',
    (e) => {
      if (!LIGHT.on || e.button !== 0) return
      beam.x = e.clientX
      beam.y = e.clientY
      beam.over = beam.from = e.target
      beam.id = e.pointerId
      lightMoved()
    },
    { passive: true, capture: true },
  )
  const lift = (e              ) => {
    if (e.pointerId !== beam.id) return
    beam.id = -1
    for (const s of lights.values()) s.press = false
    lightMoved()
  }
  on(window, 'pointerup', lift, { passive: true, capture: true })
  on(window, 'pointercancel', lift, { passive: true, capture: true })
  // A button's flash (GLOW): a press lights the innermost button under it where it lands, and
  // holds it until that pointer lets go; Space or Enter lights the focused button's centre.
  on(window,
    'pointerdown',
    (e) => {
      if (e.button !== 0 || !(e.target instanceof Node)) return
      // A choice pressed inside a surface lights that surface around it.
      const choice = e.target instanceof Element ? e.target.closest             (CHOICES) : null
      const chosen = choice && !choice.matches('[data-disabled], [aria-disabled="true"]') ? choice : null
      let hit                   = null
      let hitHost                     = null
      for (const v of views) {
        const host = hostOf(v)
        if (!host || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue
        if (v.button === true ? !host.contains(e.target) : !chosen || !v.visible || !host.contains(chosen)) continue
        if (!hitHost || hitHost.contains(host)) {
          hit = v
          hitHost = host
        }
      }
      const f = hit && flash(hit, e.clientX, e.clientY, hit.button === true ? undefined : (chosen ?? undefined))
      if (f) f.by = e.pointerId
    },
    { passive: true, capture: true },
  )
  const unflash = (e              ) => {
    for (const f of flashes.values()) {
      if (f.by !== e.pointerId) continue
      f.by = -1
      wake()
    }
  }
  on(window, 'pointerup', unflash, { passive: true, capture: true })
  on(window, 'pointercancel', unflash, { passive: true, capture: true })
  const flashKey = (e               ) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    const down = e.type === 'keydown'
    if (down && e.repeat) return
    if (!down) {
      for (const f of flashes.values()) f.key = false
      return wake()
    }
    const focused = document.activeElement
    if (!focused) return
    // On a surface, the key chooses the focused choice: the light starts at its middle.
    const choice = focused.closest             (CHOICES)
    const chosen = choice && !choice.matches('[data-disabled], [aria-disabled="true"]') ? choice : null
    let surface                   = null
    let surfaceHost                     = null
    for (const v of views) {
      const host = hostOf(v)
      if (!host || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue
      if (v.button === true) {
        if (!focused.contains(v.canvas)) continue
        const f = flash(v)
        if (f) f.key = true
      } else if (chosen && v.visible && host.contains(chosen) && (!surfaceHost || surfaceHost.contains(host))) {
        surface = v
        surfaceHost = host
      }
    }
    if (surface && chosen) {
      const r = chosen.getBoundingClientRect()
      const f = flash(surface, r.left + r.width / 2, r.top + r.height / 2, chosen)
      if (f) f.key = true
    }
    wake()
  }
  on(window, 'keydown', flashKey, true)
  on(window, 'keyup', flashKey, true)
  on(window,
    'focusout',
    () => {
      for (const f of flashes.values()) f.key = false
      wake()
    },
    true,
  )
  // Space or Enter on the focused control lights the middle of its glass while the key is down.
  const key = (e               ) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    const down = e.type === 'keydown'
    if (down && (!LIGHT.on || e.repeat)) return
    const focused = document.activeElement
    for (const [v, s] of lights) {
      const held = down && !s.free && !!focused && focused.contains(v.canvas)
      if (held && !s.key && !s.press) {
        s.x = s.bodyX
        s.y = 0
      }
      s.key = held
    }
    wake()
  }
  on(window, 'keydown', key, true)
  on(window, 'keyup', key, true)
  on(window,
    'focusout',
    () => {
      for (const s of lights.values()) s.key = false
      wake()
    },
    true,
  )
  // Theme switches (class="dark", data-theme, color-scheme) re-read every colour.
  // 就活ボード：シート開閉の overflow やキーボードの --kb など、テーマに関係ない <html> の style 変更では全ガラスを撮り直さない
  const rootEl = document.documentElement
  const rootThemeBase = () => `${rootEl.classList.contains('dark') ? 1 : 0}|${rootEl.dataset.theme ?? ''}|${rootEl.style.colorScheme}`
  let lastThemeBase = rootThemeBase()
  let lastThemeFull = `${lastThemeBase}|${getComputedStyle(rootEl).colorScheme}`
  keep(new MutationObserver((records) => {
    const base = rootThemeBase()
    if (base === lastThemeBase && records.every((r) => r.attributeName === 'style' || r.attributeName === 'data-theme')) return
    const full = `${base}|${getComputedStyle(rootEl).colorScheme}`
    if (full === lastThemeFull) return
    lastThemeBase = base
    lastThemeFull = full
    invalidateAll()
  })).observe(rootEl, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'style'],
  })
  keep(new MutationObserver(invalidateAll)).observe(document.body, { attributes: true, attributeFilter: ['data-theme'], subtree: true })
  on(window.matchMedia('(prefers-color-scheme: dark)'), 'change', invalidateAll)
  // A radial bend scales with the viewport.
  on(window, 'resize', invalidateAll, { passive: true })
  glCanvas.addEventListener('webglcontextlost', () => {
    dead = true
    // 就活ボード：ページ全体の見張りを外す（上の off・watchers）
    off.abort()
    for (const mo of watchers) mo.disconnect()
    for (const v of views) {
      v.lost()
      v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height)
    }
    // No frame comes after this: the hosts get back what the engine wrote on them.
    for (const [v, p] of pulls) {
      const host = hostOf(v)
      v.held = false
      if (host && p.moved) host.style.translate = ''
      if (host && p.scaled) host.style.scale = ''
    }
    pulls.clear()
    engine = undefined
  })

  return {
    add: (v) => {
      views.add(v)
      wake()
    },
    remove: (v) => {
      views.delete(v)
      lights.delete(v)
      flashes.delete(v)
      scrolling.beside.delete(v)
      const pulled = pulls.get(v)
      if (pulled) {
        pulls.delete(v)
        v.held = false
        const host = hostOf(v)
        if (host && pulled.moved) host.style.translate = ''
        if (host && pulled.scaled) host.style.scale = ''
      }
      const a = mirrored.get(v)
      if (a) {
        mirrored.delete(v)
        turning.delete(v)
        clearTimeout(a.timer)
        gl.deleteTexture(a.pic.tex)
        gl.deleteTexture(a.was.tex)
        gl.deleteTexture(a.next.tex)
      }
      const p = painted.get(v)
      if (!p) return
      painted.delete(v)
      gl.deleteTexture(p.back.tex)
      gl.deleteTexture(p.front.tex)
    },
    wake,
    // 就活ボード：頼んであるコマを、次の描画を待たずに今描く（起動で、並べ終えた同じコマにガラスまで描くため）
    drawNow: () => {
      if (!raf) return
      cancelAnimationFrame(raf)
      frame(performance.now())
    },
    lit: (v) => (flashes.get(v)?.glow.x ?? 0) > 0.004 || (lights.get(v)?.glow.x ?? 0) > 0.004,
    resolveColor,
    ready,
  }
}

let engine

/** The shared engine (created on first use, client only). `null` = no WebGL2: use the CSS look. */
export function getGlassEngine()                     {
  if (typeof window === 'undefined') return null
  if (engine === undefined) engine = createEngine()
  return engine
}
