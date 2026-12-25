// 角の丸い四角（行・札・ロゴの下地・入力欄）を描く。1つの四角を1個の「インスタンス」として、まとめて1回で描く。
// 色は CSS と同じく、明るさを直線に直さないまま混ぜる（今のアプリと同じ見え方にするため）。
struct Globals { size: vec2f, time: f32, scale: f32 };
@group(0) @binding(0) var<uniform> G: Globals;

struct Inst {
  @location(0) rect: vec4f,    // x, y, 幅, 高さ（画面の点の単位）
  @location(1) clip: vec4f,    // 左, 上, 右, 下
  @location(2) c0: vec4f,      // 上の色
  @location(3) c1: vec4f,      // 下の色
  @location(4) shape: vec4f,   // 角の丸み, 角の形（2=丸 / 4=スクワークル / 10〜=線のアイコン）, 縁の輪の濃さ, 上の辺の光の濃さ（マイナスなら板の縁のグラデーション）
  @location(5) shadow: vec4f,  // ぼかし, 下へのずれ, 濃さ, 縁の太さ
  @location(6) glow: vec4f,    // 押した所 x, y, 半径, 濃さ
};
struct V {
  @builtin(position) pos: vec4f,
  @location(0) p: vec2f,
  @location(1) @interpolate(flat) rect: vec4f,
  @location(2) @interpolate(flat) clip: vec4f,
  @location(3) @interpolate(flat) c0: vec4f,
  @location(4) @interpolate(flat) c1: vec4f,
  @location(5) @interpolate(flat) shape: vec4f,
  @location(6) @interpolate(flat) shadow: vec4f,
  @location(7) @interpolate(flat) glow: vec4f,
};

@vertex fn vs(@builtin(vertex_index) i: u32, a: Inst) -> V {
  let c = vec2f(f32(i & 1u), f32(i >> 1u));
  let pad = 1.0 + a.shadow.x + abs(a.shadow.y);
  let p = a.rect.xy - pad + c * (a.rect.zw + 2.0 * pad);
  var o: V;
  o.pos = vec4f(p.x / G.size.x * 2.0 - 1.0, 1.0 - p.y / G.size.y * 2.0, 0.0, 1.0);
  o.p = p; o.rect = a.rect; o.clip = a.clip; o.c0 = a.c0; o.c1 = a.c1;
  o.shape = a.shape; o.shadow = a.shadow; o.glow = a.glow;
  return o;
}

fn sd(p: vec2f, half: vec2f, r: f32, n: f32) -> f32 {
  let q = abs(p) - half + r;
  let m = max(q, vec2f(0.0));
  var c = length(m);
  if (n > 2.5) { c = pow(m.x * m.x * m.x * m.x + m.y * m.y * m.y * m.y, 0.25); }
  return c + min(max(q.x, q.y), 0.0) - r;
}
// 線のアイコン。今のアプリの SVG と同じ 24×24 の座標で、線までの距離を出す
fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let d = b - a;
  return distance(p, a + d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0));
}
fn icon(p: vec2f, kind: f32) -> f32 {
  if (kind < 10.5) { return min(abs(distance(p, vec2f(10.5)) - 6.0), seg(p, vec2f(15.0), vec2f(19.5))); }
  if (kind < 11.5) { return min(seg(p, vec2f(12.0, 5.0), vec2f(12.0, 19.0)), seg(p, vec2f(5.0, 12.0), vec2f(19.0, 12.0))); }
  if (kind < 12.5) {
    var d = abs(distance(p, vec2f(12.0, 8.5)) - 3.6);
    let q = vec2f(12.0 - abs(p.x - 12.0), p.y);
    var a = vec2f(5.0, 19.5);
    for (var i = 1; i <= 8; i++) {
      let t = f32(i) / 8.0;
      let u = 1.0 - t;
      let b = u * u * u * vec2f(5.0, 19.5) + 3.0 * u * u * t * vec2f(5.8, 15.9) + 3.0 * u * t * t * vec2f(8.5, 14.2) + t * t * t * vec2f(12.0, 14.2);
      d = min(d, seg(q, a, b));
      a = b;
    }
    return d;
  }
  if (kind < 13.5) { return min(seg(p, vec2f(6.0), vec2f(18.0)), seg(p, vec2f(18.0, 6.0), vec2f(6.0, 18.0))); }
  return min(seg(p, vec2f(9.0, 5.5), vec2f(15.5, 12.0)), seg(p, vec2f(15.5, 12.0), vec2f(9.0, 18.5)));
}
fn over(top: vec4f, under: vec4f) -> vec4f { return top + under * (1.0 - top.a); }

@fragment fn fs(v: V) -> @location(0) vec4f {
  if (v.p.x < v.clip.x || v.p.y < v.clip.y || v.p.x > v.clip.z || v.p.y > v.clip.w) { discard; }
  if (v.shape.y > 9.0) {
    let k = v.rect.z / 24.0;
    let d = (icon((v.p - v.rect.xy) / k, v.shape.y) - v.shape.x * 0.5) * k;
    return vec4f(v.c0.rgb, 1.0) * (v.c0.a * clamp(0.5 - d, 0.0, 1.0));
  }
  let half = v.rect.zw * 0.5;
  let p = v.p - v.rect.xy - half;
  let r = min(v.shape.x, min(half.x, half.y));
  let d = sd(p, half, r, v.shape.y);
  let cover = clamp(0.5 - d, 0.0, 1.0);

  let c = mix(v.c0, v.c1, clamp((v.p.y - v.rect.y) / v.rect.w, 0.0, 1.0));
  var col = vec4f(c.rgb * c.a, c.a);

  if (v.glow.w > 0.0) {
    let g = clamp(1.0 - distance(v.p, v.glow.xy) / v.glow.z, 0.0, 1.0);
    // 真ん中が濃く、半分から外は薄く消える（今のアプリの押した光の丸と同じ濃さ）
    let a = select(mix(0.0, 0.36, g / 0.52), mix(0.36, 1.0, (g - 0.52) / 0.48), g > 0.52) * v.glow.w;
    col = over(vec4f(a), col);
  }
  // 全周の細い輪と、上の辺だけ明るい線
  let w = v.shadow.w;
  let ring = clamp(d + w + 0.5, 0.0, 1.0);
  let lit = clamp(sd(p - vec2f(0.0, G.scale), half, r, v.shape.y) + 0.5, 0.0, 1.0);
  var rim = ring * v.shape.z + lit * v.shape.w;
  if (v.shape.w < 0.0) {
    let y = (v.p.y - v.rect.y) / v.rect.w;
    rim = ring * select(select(mix(0.05, 0.07, (y - 0.45) / 0.55), mix(0.10, 0.05, (y - 0.10) / 0.35), y < 0.45), mix(0.30, 0.10, y / 0.10), y < 0.10);
  }
  col = over(vec4f(rim), col) * cover;

  if (v.shadow.z > 0.0) {
    let ds = sd(p - vec2f(0.0, v.shadow.y), half, r, v.shape.y);
    let s = 1.0 - smoothstep(-v.shadow.x, v.shadow.x, ds);
    col = over(col, vec4f(0.0, 0.0, 0.0, s * v.shadow.z * (1.0 - cover)));
  }
  return col;
}
