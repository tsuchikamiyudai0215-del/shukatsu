// 画像（会社のロゴ・QR）を1枚描く。ロゴは丸い下地からはみ出さないように、下地の形で切り抜く。
struct Globals { size: vec2f, time: f32, scale: f32 };
@group(0) @binding(0) var<uniform> G: Globals;
@group(1) @binding(0) var tex: texture_2d<f32>;
@group(1) @binding(2) var samp: sampler;

struct V {
  @builtin(position) pos: vec4f,
  @location(0) p: vec2f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) clip: vec4f,
  @location(3) @interpolate(flat) hole: vec4f,
  @location(4) @interpolate(flat) more: vec4f,
};
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) rect: vec4f, @location(1) clip: vec4f, @location(2) hole: vec4f, @location(3) more: vec4f) -> V {
  let c = vec2f(f32(i & 1u), f32(i >> 1u));
  let p = rect.xy + c * rect.zw;
  var o: V;
  o.pos = vec4f(p.x / G.size.x * 2.0 - 1.0, 1.0 - p.y / G.size.y * 2.0, 0.0, 1.0);
  o.p = p; o.uv = c; o.clip = clip; o.hole = hole; o.more = more;
  return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  var c = textureSample(tex, samp, v.uv);
  if (v.p.x < v.clip.x || v.p.y < v.clip.y || v.p.x > v.clip.z || v.p.y > v.clip.w) { discard; }
  // 終わった会社：色を抜いて少し弱める（今のアプリの grayscale(1) contrast(.9) と同じ）
  let gray = dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722)) * 0.9 + 0.05 * c.a;
  c = vec4f(mix(c.rgb, vec3f(gray), v.more.y), c.a);
  let half = v.hole.zw * 0.5;
  let q = abs(v.p - v.hole.xy - half) - half + v.more.z;
  let d = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - v.more.z;
  return c * v.more.x * clamp(0.5 - d, 0.0, 1.0);
}
