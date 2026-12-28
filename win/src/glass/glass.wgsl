// MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
// Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）のシェーダーを WGSL に書き写したもの。
// 就活ボードで使う部分だけを移した（板・つまみ・検索の板。しずく・溶け合い・bezel は無い）。式と数は元のまま。
// 元はページを絵に撮り直して読むが、ここでは同じ GPU の上にある絵をそのまま読む。だからスクロール中も毎コマ、いまの絵が曲がる。
struct Globals { size: vec2f, time: f32, scale: f32 };
struct Glass {
  at: vec4f,       // 中心 x, y（画面の点）, 1単位が何点か, CSS の 1px が何単位か
  size: vec4f,     // 半分の幅, 半分の高さ, 角の丸み, 角の形（1=スクワークル）
  bend: vec4f,     // 曲がり, 拡大, 色の割れ, 曲がりの急さ
  blur: vec4f,     // 真ん中のぼけ, 縁のぼけ, すりガラスのぼかし, 混ぜる割合
  tint: vec4f,     // 重ねる色, その濃さ
  surface: vec4f,  // 乗っている面の色, 後ろの絵の明るさ
  depth: vec4f,    // 面取りの幅, 縁の帯の幅, すりガラスの縁の強さ, 色の鮮やかさ
  rim: vec4f,      // 縁の光, その太さ, フレネル, 内側の陰
  top: vec4f,      // 上の映り込み, その下地, 底にたまる光, 影を縁から付けるか
  shadow: vec4f,   // 影の濃さ, ぼかし, 下へのずれ, 1 なら縁の線を上下の辺だけに細く出し、角を回りながらゆっくり消し、内側へ薄れさせる（薄れる深さは line.x）
  line: vec4f,     // 縁の線の太さ, 濃さ, 横へ引く曲がり x, y（検索の板）
  aim: vec4f,      // 光の向き x, y, 光がマウスへ寄る割合, まわりの色を拾う割合
  mirror: vec4f,   // 縁に映る量, 帯に映る量, 帯の深さ, 見る遠さ
  extra: vec4f,    // 映り込みの柔らかさ, いちばん外側の細い影の線の濃さ, 色付きのガラスの縁の薄れ, 押した光を紺の上の光として足す割合
  glow: vec4f,     // 押した光：x, y, 半径, 強さ
  press: vec4f,    // 押している間の白い光：x, y, 半径, 濃さ
  fade: vec4f,     // 全体の濃さ, しずくの位置 x, 半径, 橋の柔らかさ
  clip: vec4f,     // 描いてよい範囲（左, 上, 右, 下。画面の点）
  uv_off: vec4f,   // back テクスチャ内のずらし量（重なる複数ガラスを同じ back の空き領域へ並べる）
};
@group(0) @binding(0) var<uniform> G: Globals;
@group(1) @binding(0) var back: texture_2d<f32>;
@group(1) @binding(1) var near_by: texture_2d<f32>;
@group(1) @binding(2) var samp: sampler;
@group(2) @binding(0) var<uniform> L: Glass;

struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn full(@builtin(vertex_index) i: u32) -> V {
  let c = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return V(vec4f(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0), c);
}
// ガラスと影が届く四角だけを塗る
@vertex fn quad(@builtin(vertex_index) i: u32) -> V {
  let c = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0;
  let m = 4.0 + select(0.0, L.shadow.y * 1.5 + L.shadow.z * 1.6, L.shadow.x > 0.0);
  let half = vec2f(max(L.size.x, L.fade.y + L.fade.z), L.size.y);
  let p = L.at.xy + c * (half + m) * L.at.z;
  return V(vec4f(p.x / G.size.x * 2.0 - 1.0, 1.0 - p.y / G.size.y * 2.0, 0.0, 1.0), p / G.size);
}

// 半分の大きさへ縮める（ぼけの元）。まわりも混ぜてから縮めるので、動かしてもちらつかない
@fragment fn down(v: V) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(back));
  var c = textureSampleLevel(back, samp, v.uv, 0.0) * 4.0;
  c += textureSampleLevel(back, samp, v.uv + t * vec2f(-1.0, -1.0), 0.0);
  c += textureSampleLevel(back, samp, v.uv + t * vec2f( 1.0, -1.0), 0.0);
  c += textureSampleLevel(back, samp, v.uv + t * vec2f(-1.0,  1.0), 0.0);
  c += textureSampleLevel(back, samp, v.uv + t * vec2f( 1.0,  1.0), 0.0);
  return c / 8.0;
}
@fragment fn blit(v: V) -> @location(0) vec4f { return vec4f(textureSampleLevel(back, samp, v.uv + L.uv_off.xy, 0.0).rgb, 1.0); }

const LUMA = vec3f(0.2126, 0.7152, 0.0722);

// ここから下の p は、ガラスの真ん中からの位置（元のシェーダーの「設計の単位」）
fn to_uv(p: vec2f) -> vec2f { return clamp((L.at.xy + p * L.at.z) / G.size, vec2f(0.0005), vec2f(0.9995)) + L.uv_off.xy; }
fn backdrop(p: vec2f, lod: f32) -> vec3f { return textureSampleLevel(back, samp, to_uv(p), max(lod, 0.0)).rgb * L.surface.w; }
// ガラスのまわりにあるもの。spread の広さでぼかして読む
fn around(p: vec2f, spread: f32) -> vec3f { return textureSampleLevel(near_by, samp, to_uv(p), log2(max(spread * L.at.z, 1.0))).rgb * L.surface.w; }
// すりガラス。黄金角のうずまきに並べた32点を集める
// 回数に G.time（常に 0）を足すのは、FXC が 32 回ぶんを丸ごと展開して起動が遅くなるのを防ぐため
fn frosted(p: vec2f, sigma: f32) -> vec3f {
  let lod = max(log2(sigma * 0.8 * L.at.z) - 0.5, 0.0);
  var sum = vec3f(0.0);
  var total = 0.0;
  let taps = 32 + i32(G.time);
  for (var i = 0; i < taps; i++) {
    let f = f32(i) + 0.5;
    let r = sqrt(f / 32.0) * 2.5 * sigma;
    let a = f * 2.39996323;
    let w = exp(-0.5 * r * r / (sigma * sigma));
    sum += backdrop(p + r * vec2f(cos(a), sin(a)), lod) * w;
    total += w;
  }
  return sum / total;
}
// ぼけながら消える物（お知らせ）。back は描く前の絵の控え、near_by は描いたあとの絵。違いだけをぼかして控えに足すので、
// 後ろの一覧はくっきりしたまま、その物だけがぼける
@fragment fn haze(v: V) -> @location(0) vec4f {
  let p = (v.pos.xy - L.at.xy) / L.at.z;
  let sigma = L.blur.z;
  let lod = max(log2(sigma * 0.8 * L.at.z) - 0.5, 0.0);
  var sum = vec3f(0.0);
  var total = 0.0;
  let taps = 32 + i32(G.time);
  for (var i = 0; i < taps; i++) {
    let f = f32(i) + 0.5;
    let r = sqrt(f / 32.0) * 2.5 * sigma;
    let a = f * 2.39996323;
    let w = exp(-0.5 * r * r / (sigma * sigma));
    let uv = to_uv(p + r * vec2f(cos(a), sin(a)));
    sum += (textureSampleLevel(near_by, samp, uv, lod).rgb - textureSampleLevel(back, samp, uv, lod).rgb) * w;
    total += w;
  }
  return vec4f(textureSampleLevel(back, samp, to_uv(p), 0.0).rgb + sum / total, 1.0);
}
// くっきりした曲がり。色を少しずつずらして読む
fn bent(p: vec2f, bend: vec2f, split: f32, lod: f32) -> vec3f {
  return vec3f(backdrop(p + bend * (1.0 + split), lod).r, backdrop(p + bend, lod).g, backdrop(p + bend * (1.0 - split), lod).b);
}
fn shape(p: vec2f) -> f32 {
  let body = box(p);
  if (L.fade.z <= 0.0) { return body; }
  // 右端のしずく。離れきるまでは、本体となめらかにつながる
  let d = length(p - vec2f(L.fade.y, 0.0)) - L.fade.z;
  let k = max(L.fade.w, 1e-3);
  let h = clamp(0.5 + 0.5 * (d - body) / k, 0.0, 1.0);
  return mix(d, body, h) - k * h * (1.0 - h);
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
fn box(p: vec2f) -> f32 {
  let r = L.size.z;
  let q = abs(p) - L.size.xy + r;
  if (L.size.w < 0.5 || r <= 0.0) {
    let d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
    if (r > L.size.y * 0.9 && L.size.x > L.size.y) { return d + pill_end(p, L.size.xy); }
    return d;
  }
  let m = max(q, vec2f(0.0)) / r;
  let m2 = m * m;
  return r * sqrt(sqrt(dot(m2, m2))) + min(max(q.x, q.y), 0.0) - r;
}
// 元は直線の色を暗くしていた。sRGB の値では同じ割合が k^(1/2.2) になる
fn dim1(k: f32) -> f32 { return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2); }
fn dim3(k: vec3f) -> vec3f { return pow(clamp(k, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)); }
fn height(p: vec2f, bevel: f32) -> f32 {
  let t = pow(clamp(-shape(p) / bevel, 0.0, 1.0), 1.0 / 1.4);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}
// 検索の板の曲がり：真ん中へ向けて、縁だけ強く
fn radial_ratio(d: f32) -> f32 { return clamp(1.0 - abs(d) / (min(L.size.x, L.size.y) * L.depth.y / 0.35), 0.0, 1.0); }
fn radial_bend(q: vec2f, d: f32) -> vec2f {
  let k = pow(radial_ratio(d), L.bend.w) * smoothstep(1.5 * L.at.w, -0.5 * L.at.w, d);
  return -q / max(length(q), 1e-4) * k * L.line.zw;
}
fn frosted_radial(q: vec2f, dq: f32, sigma: f32) -> vec3f {
  let lod = max(log2(sigma * 0.8 * L.at.z) - 0.5, 0.0);
  var sum = vec3f(0.0);
  var total = 0.0;
  let taps = 32 + i32(G.time);
  for (var i = 0; i < taps; i++) {
    let f = f32(i) + 0.5;
    let r = sqrt(f / 32.0) * 2.5 * sigma;
    let a = f * 2.39996323;
    let t = q + r * vec2f(cos(a), sin(a));
    let dt = shape(t);
    let w = exp(-0.5 * r * r / (sigma * sigma)) * step(dt, 0.0);
    sum += backdrop(t + radial_bend(t, dt), lod) * w;
    total += w;
  }
  if (total > 1e-4) { return sum / total; }
  return backdrop(q + radial_bend(q, dq), lod);
}

// 上下の辺の細い線が、この点の中をどれだけ占めるか。線は画面の1点より細いので、点の真ん中の位置だけで明るさを決めると、
// 角を回るところで光ったり消えたりしてギザギザに見える。点の幅ぶんを足し合わせて、どこを通っても同じ明るさにする。
// d は縁からの距離、w は内側へ薄れる深さ（どちらも、点の幅を1とする）
fn hair(d: f32, w: f32) -> f32 { return w * (exp(min(d + 0.5, 0.0) / w) - exp(min(d - 0.5, 0.0) / w)); }

@fragment fn glass(v: V) -> @location(0) vec4f {
  if (v.pos.x < L.clip.x || v.pos.y < L.clip.y || v.pos.x > L.clip.z || v.pos.y > L.clip.w) { discard; }
  let local = (v.pos.xy - L.at.xy) / L.at.z;
  let dist = shape(local);
  let aa = max(fwidth(dist), 1e-4);
  let half = L.size.xy;
  let bevel = L.depth.x;
  let device_px = 1.0 / L.at.z;
  let ny = local.y / half.y;
  let nx = local.x / half.x;

  // 影：近くの濃いものと、広がる薄いもの
  var sh = 0.0;
  if (L.shadow.x > 0.0) {
    let fade = smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08;
    let outside = mix(smoothstep(-4.0, 14.0, dist), 1.0, L.top.w);
    let near = 1.0 - smoothstep(-6.0, L.shadow.y, shape(local - vec2f(0.0, L.shadow.z)));
    let far = 1.0 - smoothstep(-10.0, L.shadow.y * 1.5, shape(local - vec2f(0.0, L.shadow.z * 1.6)));
    sh = clamp((near + far) * L.shadow.x * fade * outside, 0.0, 0.85);
  }
  let outside_col = vec4f(0.0, 0.0, 0.0, 1.0 - dim1(1.0 - sh));
  // 細い線を引く板は、外側のにじみも半分にする。にじむ分だけ線が太く見えるため
  let thin = L.shadow.w > 0.0;
  let mask = select(1.0 - smoothstep(-aa, aa, dist), clamp(0.5 - dist / aa, 0.0, 1.0), thin);
  if (mask <= 0.0) { return outside_col * L.fade.x; }

  // 1枚板の真ん中は、曲がりも縁の光も届かない。面積の大半なので、ここで済ませて軽くする
  if (L.line.z == 0.0 && L.blur.z == 0.0 && L.top.x == 0.0 && L.mirror.x + L.mirror.y + L.glow.w + L.press.w == 0.0 && dist < -bevel * max(L.depth.y, 1.0)) {
    var c = backdrop(local, 0.0);
    c = max(mix(vec3f(dot(c, LUMA)), c, L.depth.w), vec3f(0.0));
    return vec4f(mix(c, L.tint.rgb, L.tint.w), 1.0) * L.fade.x;
  }

  // 面取りの高さから、面の向きを出す
  let e = 1.25;
  let h = height(local, bevel);
  let grad = vec2f(height(local + vec2f(e, 0.0), bevel) - h, height(local + vec2f(0.0, e), bevel) - h) / e;
  let normal = normalize(vec3f(-grad * 42.0, 1.0));
  let deep = clamp(1.0 - h, 0.0, 1.0);
  let edge = 1.0 - smoothstep(0.0, bevel * L.depth.y, -dist);
  let dir = normalize(vec2f(shape(local + vec2f(e, 0.0)) - dist, shape(local + vec2f(0.0, e)) - dist) + 1e-6);

  // 後ろの絵を曲げて読む
  var glass: vec3f;
  let sigma = L.blur.z;
  if (L.line.z > 0.0) {
    if (L.blur.w < 1.0) { glass = bent(local, radial_bend(local, dist), 0.0, 0.0); }
    if (L.blur.w > 0.0) { glass = mix(glass, frosted_radial(local, dist, sigma * mix(1.0, L.depth.z, pow(radial_ratio(dist), 1.3))), L.blur.w); }
    // 縁の細い帯だけ、ぼかさずに曲げて見せる。奥まで入れると、中の文字の邪魔になる
    let near = radial_ratio(dist);
    let band = 1.0 - smoothstep(3.0 * L.at.w, 16.0 * L.at.w, -dist);
    if (L.blur.x > 0.0 && band > 0.0) {
      let push = radial_bend(local, dist);
      let squeeze = 1.0 + length(push) * L.bend.w / max(near * min(half.x, half.y) * L.depth.y / 0.35, 1e-3);
      let lod = max(log2(squeeze / 6.0), 0.0) + 0.5;
      // 回数に G.time（常に 0）を足すのは、10回ぶんを丸ごと展開して起動が遅くなるのを防ぐため
      let taps = 10 + i32(G.time);
      var clear = vec3f(0.0);
      for (var i = 0; i < taps; i++) { clear += bent(local + dir * ((f32(i) - 4.5) * 0.12 * squeeze * device_px), push, 0.03, lod); }
      glass = mix(glass, clear * 0.1, L.blur.x * band);
    }
  } else {
    let magnified = local / (L.bend.y * h + 1.0);
    let bend = -dir * L.bend.x * pow(edge, L.bend.w);
    if (sigma > 0.0 || L.blur.w < 1.0) {
      if (sigma > 0.0) { glass = frosted(magnified + bend, sigma * mix(1.0, L.depth.z, pow(edge, 1.3))); } else { glass = backdrop(magnified, 0.0); }
      // 縁はぼかさずに曲げる。強く縮む所は、縮む向きに細かく読んで、文字が粗い点にならないようにする
      if (L.blur.w < 1.0 && edge > 0.0) {
        let squeeze = 1.0 + L.bend.x * L.bend.w * pow(edge, L.bend.w - 1.0) * 1.5 / max(bevel * L.depth.y, 1e-3);
        let lod = max(log2(squeeze / 5.0), 0.0) + log2(max(L.at.z / 2.27, 1.0)) * 0.5;
        // 回数に G.time（常に 0）を足すのは、10回ぶんを丸ごと展開して起動が遅くなるのを防ぐため
        let taps = 10 + i32(G.time);
        var clear = vec3f(0.0);
        for (var i = 0; i < taps; i++) { clear += bent(magnified + dir * ((f32(i) - 4.5) * 0.14 * squeeze * device_px), bend, L.bend.z * 0.35, lod); }
        glass = mix(glass, clear * 0.1, (1.0 - L.blur.w) * smoothstep(0.0, 0.35, edge));
      }
    } else {
      // ぼかさないガラスは、縮めた絵を用意していない（scene.rs の steps）。表示倍率が大きいときに読むと、前のコマの残りが四角く出る
      let lod = select(mix(L.blur.x, L.blur.y, pow(edge, 1.3)) + log2(max(L.at.z / 2.27, 1e-3)), 0.0, L.blur.x + L.blur.y == 0.0);
      glass = bent(magnified, bend, L.bend.z * 0.35, lod);
    }
  }
  if (L.depth.w != 1.0) { glass = max(mix(vec3f(dot(glass, LUMA)), glass, L.depth.w), vec3f(0.0)); }

  // 上の映り込み
  let top = (1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * L.top.x * 0.6 + L.top.y;
  // 色付きのガラスは、後ろの絵の代わりに自分の色を使う
  if (L.extra.z > 0.0) { glass = mix(L.surface.rgb, L.tint.rgb, 1.0 - edge * L.extra.z); }
  glass *= dim3(1.0 - vec3f(1.0, 1.0, 0.72) * top);
  // 止まっているつまみは、平らな色そのもの
  glass = mix(glass, L.tint.rgb, L.tint.w);

  // 内側の陰：縁のすぐ内、左の広い帯、深い輪
  let up = clamp(-dir.y, 0.0, 1.0);
  let right = clamp(dir.x, 0.0, 1.0);
  let left = clamp(-dir.x, 0.0, 1.0);
  let low = clamp(dir.y, 0.0, 1.0);
  let inner = L.rim.w;
  glass *= dim1(1.0 - smoothstep(bevel * -0.19, bevel * -0.024, dist) * (up + left * 0.6 + right * 0.3 + low * 0.15) * inner * 2.2);
  glass *= dim1(1.0 - smoothstep(bevel * -0.73, bevel * -0.13, dist) * left * inner * 2.0);
  let hx = (dist + bevel * 0.45) / (bevel * 0.26);
  glass *= dim1(1.0 - exp(-hx * hx) * (right * 0.9 + up * 0.5 + left * 0.4 + low * 0.3) * inner * 1.5);

  // 縁の光。マウスがあると、少しだけそちらへ寄る
  let fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
  let rim_w = max(device_px * 1.1, 1.0) * L.rim.y;
  let rim_line = 1.0 - smoothstep(0.0, rim_w * 1.6, abs(dist + rim_w * 1.8));
  let fall = exp(-(local.y / 30.0) * (local.y / 30.0));
  let studio = right * right * fall * 0.9 + low * low * 0.2 + left * left * 0.55;
  let toward = dot(dir, L.aim.xy);
  let facing = clamp(toward, 0.0, 1.0);
  let away = clamp(-toward, 0.0, 1.0);
  let lean = L.aim.z * 0.4;
  let rim_dir = mix(studio, facing * facing * 0.9 + away * away * 0.55, lean);
  let front = mix(right, facing, lean);
  let behind = mix(left, away, lean);

  // 映り込み：縁の近くだけが、外の絵を拾う
  let into = clamp(-dist / L.mirror.z, 0.0, 1.0);
  var seen = L.surface.rgb;
  var under = L.surface.rgb;
  let mirrors = L.mirror.x + L.mirror.y > 0.0 && into < 1.0;
  if (mirrors) {
    let look = L.mirror.w * (1.0 - into);
    let rim_at = local - dir * dist;
    let soft = L.extra.x;
    let across = vec2f(-dir.y, dir.x) * soft * 0.7;
    let inside = min(half.x, half.y);
    var share = array<f32, 3>(0.25, 0.35, 0.4);
    seen = vec3f(0.0);
    under = vec3f(0.0);
    for (var i = 0; i < 3; i++) {
      let ahead = look * (0.4 + 0.3 * f32(i));
      let a = rim_at + dir * ahead;
      seen += (around(a, soft) * 0.4 + around(a + across, soft) * 0.3 + around(a - across, soft) * 0.3) * share[i];
      let b = rim_at - dir * min(ahead, inside);
      under += (around(b, soft) * 0.4 + around(b + across, soft) * 0.3 + around(b - across, soft) * 0.3) * share[i];
    }
    let lies = abs(under - L.surface.rgb);
    under = mix(L.surface.rgb, under, smoothstep(0.08, 0.24, max(max(lies.r, lies.g), lies.b)));
  }
  let seen_max = max(max(seen.r, seen.g), seen.b);
  let bounce = mix(vec3f(1.0), seen / max(seen_max, 1e-3), smoothstep(0.08, 0.5, seen_max) * L.aim.w);
  var rim_col = mix(vec3f(1.0), bounce, low * 0.6);
  rim_col = mix(rim_col, bounce * 0.6, behind * 0.85);
  glass += rim_col * (rim_line * rim_dir * L.rim.x + fresnel * front * L.rim.z * step(0.001, L.rim.x));
  if (mirrors) {
    let differs = (seen - under) * 1.8;
    var much = max(max(abs(differs.r), abs(differs.g)), abs(differs.b));
    let hue = differs / max(much, 1e-4);
    much = min(much, 1.0);
    let band = (1.0 - into) * L.mirror.y * smoothstep(0.0, rim_w * 1.8, -dist);
    let m = min(max(rim_line * L.mirror.x, band), 1.0) * much;
    glass *= 1.0 - max(-hue, vec3f(0.0)) * m * 0.65;
    glass += max(clamp(under + hue, vec3f(0.0), vec3f(1.0)) - glass, vec3f(0.0)) * m;
  }

  // 押した光：色は足さず、そこにある色を明るくする。
  // 透けた板では、後ろの灰色がそのまま白く光ってしまう。紺を重ねた色を明るくして増えた分だけを足すと、透けたまま青紫に光る
  if (L.glow.w > 0.0) {
    let gd = (local - L.glow.xy) / max(L.glow.z, 1.0);
    // 紺は板の色と別に持つ。下のバーは板の色が灰色なので、それを明るくすると白く光る
    let base = mix(glass, vec3f(1.0, 1.0, 4.0) / 255.0, L.extra.w);
    let lum = max(dot(base, LUMA), 1e-4);
    glass += base * (pow(lum, 1.0 / (1.0 + L.glow.w * exp(-dot(gd, gd)))) / lum - 1.0);
  }
  if (L.press.w > 0.0) {
    glass = mix(glass, vec3f(1.0), min(L.press.w * max(1.0 - length(local - L.press.xy) / max(L.press.z, 1e-3), 0.0), 1.0));
  }
  // 底の縁の内側にたまる、あたたかい光
  glass += vec3f(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, deep) * low * L.top.z;
  // 縁の線
  let line = select(smoothstep(-L.line.x - aa, -L.line.x + aa, dist), dir.y * dir.y * hair(dist / aa, max(L.line.x / aa, 1e-3)), thin);
  var line_col = vec4f(1.0, 1.0, 1.0, L.line.y);
  if (thin && L.tint.w < 1.0 && line > 0.01) {
    // すぐ外とすぐ内に明るい物があると、線がその色を拾って少し明るくなる。太さは変えない。
    // 色を塗り切ったカードは、止まると平らな四角で描くので、拾うと止まった瞬間に線の色が変わって見える
    let edge_at = local - dir * dist;
    let near = max(around(edge_at + dir * 9.0 * L.at.w, 14.0 * L.at.w), around(edge_at - dir * 9.0 * L.at.w, 14.0 * L.at.w));
    let bright = max(max(near.r, near.g), near.b);
    let lift = smoothstep(0.08, 0.45, bright);
    line_col = vec4f(mix(vec3f(1.0), near / max(bright, 1e-3), lift * 0.5), min(L.line.y * (1.0 + 0.5 * lift), 1.0));
  }
  if (!thin) { glass = mix(glass, line_col.rgb, line * line_col.a); }
  if (L.extra.y > 0.0) { glass *= 1.0 - smoothstep(-L.at.w - aa, -L.at.w + aa, dist) * L.extra.y; }
  let body = mix(outside_col, vec4f(clamp(glass, vec3f(0.0), vec3f(1.0)), 1.0), mask);
  // 細い線は、もう点の中の割合になっているので、板の端の割合を重ねてかけない
  return mix(body, vec4f(line_col.rgb, 1.0), select(0.0, line * line_col.a, thin)) * L.fade.x;
}
