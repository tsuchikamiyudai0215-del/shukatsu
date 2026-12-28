// 角の丸い四角（行・札・ロゴの下地・入力欄）を描く。1つの四角を1個の「インスタンス」として、まとめて1回で描く。
// 色は CSS と同じく、明るさを直線に直さないまま混ぜる（今のアプリと同じ見え方にするため）。
struct Globals { size: vec2f, time: f32, scale: f32 };
@group(0) @binding(0) var<uniform> G: Globals;

struct Inst {
  @location(0) rect: vec4f,    // x, y, 幅, 高さ（画面の点の単位）
  @location(1) clip: vec4f,    // 左, 上, 右, 下
  @location(2) c0: vec4f,      // 上の色
  @location(3) c1: vec4f,      // 下の色
  @location(4) shape: vec4f,   // 角の丸み, 角の形（2=丸 / 4=スクワークル）, 上の辺の光の濃さ, 上下の辺だけの細い線の濃さ
  @location(5) edge: vec4f,    // 縁の輪の色
  @location(6) shadow: vec4f,  // ぼかし, 下へのずれ, 濃さ, 縁の太さ
  @location(7) glow: vec4f,    // 押した所 x, y, 半径, 濃さ
  @location(8) more: vec4f,    // 色のぼかしの始まりと終わり, 切り取る範囲の四隅の丸み, 横向きか
};
/// 線が内側へ薄れる深さ（px）。glass/mod.rs の HAIR_DEPTH と同じ
const HAIR_DEPTH: f32 = 0.13;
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
  @location(8) @interpolate(flat) edge: vec4f,
  @location(9) @interpolate(flat) more: vec4f,
};

@vertex fn vs(@builtin(vertex_index) i: u32, a: Inst) -> V {
  let c = vec2f(f32(i & 1u), f32(i >> 1u));
  let pad = 1.0 + a.shadow.x + abs(a.shadow.y);
  let p = a.rect.xy - pad + c * (a.rect.zw + 2.0 * pad);
  var o: V;
  o.pos = vec4f(p.x / G.size.x * 2.0 - 1.0, 1.0 - p.y / G.size.y * 2.0, 0.0, 1.0);
  o.p = p; o.rect = a.rect; o.clip = a.clip; o.c0 = a.c0; o.c1 = a.c1;
  o.shape = a.shape; o.shadow = a.shadow; o.glow = a.glow; o.edge = a.edge; o.more = a.more;
  return o;
}

// ピルの端を、直線から少しずつ曲がり始める形にする（iPhone のバーを測った形：横は高さの半分の 1.3 倍から曲がり始め、
// |x|^3 + |y|^2 = 1）。ただの半円だと、直線とのつなぎ目で曲がり方が急に変わり、がくっと折れて見える。
// 半円との差はごくわずかなので、半円の縁の上で測った差だけを距離に足す。正円に近づくほど、ただの円に戻す
fn pill_end(p: vec2f, b: vec2f) -> f32 {
  let h = b.y;
  let k = clamp(b.x / h, 1.0, 1.3);
  let n = 2.0 + (k - 1.0) / 0.3;
  let a = abs(p);
  let c = b.x - h;
  let v = vec2f(max(a.x - c, 0.0), a.y);
  let len = length(v);
  let on = vec2f(min(a.x, c), 0.0) + v / max(len, 1e-4) * h;
  let u = max(on.x - b.x + k * h, 1e-4) / (k * h);
  let w = on.y / h;
  let slope = vec2f(n * pow(u, n - 1.0) / k, 2.0 * w) / h;
  return (pow(u, n) + w * w - 1.0) / max(length(slope), 1e-4) * min(len / h, 1.0);
}
fn sd(p: vec2f, half: vec2f, r: f32, n: f32) -> f32 {
  let q = abs(p) - half + r;
  let m = max(q, vec2f(0.0));
  var c = length(m);
  if (n > 3.9) { let k = m * m; c = sqrt(length(k)); }
  else if (n > 2.5 && m.x > 0.0 && m.y > 0.0) { c = pow(pow(m.x, n) + pow(m.y, n), 1.0 / n); }
  let d = c + min(max(q.x, q.y), 0.0) - r;
  if (n < 2.5 && r > half.y * 0.9 && half.x > half.y) { return d + pill_end(p, half); }
  return d;
}
// 上下の辺の細い線が、この点の中をどれだけ占めるか。線は画面の1点より細いので、点の真ん中の位置だけで明るさを決めると、
// 角を回るところで光ったり消えたりしてギザギザに見える。点の幅ぶんを足し合わせて、どこを通っても同じ明るさにする。
// d は縁からの距離、w は内側へ薄れる深さ（どちらも、点の幅を1とする）。glass.wgsl と同じ式
fn hair(d: f32, w: f32) -> f32 { return w * (exp(min(d + 0.5, 0.0) / w) - exp(min(d - 0.5, 0.0) / w)); }
fn over(top: vec4f, under: vec4f) -> vec4f { return top + under * (1.0 - top.a); }

@fragment fn fs(v: V) -> @location(0) vec4f {
  if (v.p.x < v.clip.x || v.p.y < v.clip.y || v.p.x > v.clip.z || v.p.y > v.clip.w) { discard; }
  if (v.more.z <= 0.0) { return look(v); }
  let port = (v.clip.zw - v.clip.xy) * 0.5;
  return look(v) * clamp(0.5 - sd(v.p - v.clip.xy - port, port, min(v.more.z, min(port.x, port.y)), 2.0), 0.0, 1.0);
}
fn look(v: V) -> vec4f {
  let half = v.rect.zw * 0.5;
  let p = v.p - v.rect.xy - half;
  let r = min(v.shape.x, min(half.x, half.y));
  let d = sd(p, half, r, v.shape.y);
  let cover = clamp(0.5 - d, 0.0, 1.0);

  let f = select((v.p.y - v.rect.y) / v.rect.w, (v.p.x - v.rect.x) / v.rect.z, v.more.w > 0.5);
  let c = mix(v.c0, v.c1, clamp((f - v.more.x) / max(v.more.y - v.more.x, 1e-4), 0.0, 1.0));
  var col = vec4f(c.rgb * c.a, c.a);

  if (v.glow.w > 0.0) {
    let g = clamp(1.0 - distance(v.p, v.glow.xy) / v.glow.z, 0.0, 1.0);
    // 真ん中が濃く、半分から外は薄く消える（今のアプリの押した光の丸と同じ濃さ）
    let a = select(mix(0.0, 0.36, g / 0.52), mix(0.36, 1.0, (g - 0.52) / 0.48), g > 0.52) * v.glow.w;
    col = over(vec4f(a), col);
  }
  let w = v.shadow.w;
  // 縁から離れた内側には、輪も上の線も影も届かない。面積の大半なので、ここで済ませて軽くする
  if (d < -(w + G.scale + 1.0)) { return col; }
  // 全周の細い輪と、上の辺だけ明るい線
  let ring = clamp(d + w + 0.5, 0.0, 1.0) * step(1e-3, w);
  let lit = clamp(sd(p - vec2f(0.0, G.scale), half, r, v.shape.y) + 0.5, 0.0, 1.0);
  let rim = ring * v.edge.a;
  col = over(vec4f(vec3f(lit * v.shape.z), lit * v.shape.z), col);
  col = over(vec4f(v.edge.rgb * rim, rim), col) * cover;
  // 上下の辺だけの細い線。角を回りながらゆっくり消える。もう点の中の割合になっているので、端の割合（cover）はかけない
  if (v.shape.w > 0.0) {
    let q = abs(p) - half + r;
    let m = max(q, vec2f(0.0));
    var g = select(m, m * m * m, v.shape.y > 2.5);
    if (g.x + g.y <= 0.0) { g = select(vec2f(1.0, 0.0), vec2f(0.0, 1.0), q.y > q.x); }
    let up = g.y / length(g);
    col = over(vec4f(up * up * hair(d, HAIR_DEPTH * G.scale) * v.shape.w), col);
  }

  if (v.shadow.z > 0.0) {
    let ds = sd(p - vec2f(0.0, v.shadow.y), half, r, v.shape.y);
    let s = 1.0 - smoothstep(-v.shadow.x, v.shadow.x, ds);
    col = over(col, vec4f(0.0, 0.0, 0.0, s * v.shadow.z * (1.0 - cover)));
  }
  return col;
}
