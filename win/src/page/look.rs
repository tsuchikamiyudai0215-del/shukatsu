//! 動かせる見た目と、その途中の値。
use crate::css::{Len, Paint, Rgba, Shadow, Style, Xf};
use crate::layout::Fold;

/// 動かせる見た目
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub opacity: f32, pub xf: Xf, pub zoom: f32, pub color: Rgba, pub bg: Vec<Paint>, pub edge: Rgba, pub shadow: Vec<Shadow>, pub dash: f32, pub sheen: f32, pub blur: f32, pub shown: bool,
    /// 幅を動かす箱だけが持つ。中に何も入っていない飾り（つまみの後ろの塗り）用で、並べ直さずに幅だけ変える
    pub width: Option<Len>,
    /// 幅の上限と余白を動かす箱だけが持つ。まわりの箱もずれるので、途中の値で並べ直す
    pub fold: Option<Fold>,
}
impl Look {
    pub fn of(s: &Style) -> Self { Look { opacity: s.opacity, xf: s.xf, zoom: s.zoom, color: s.color, bg: s.bg.clone(), edge: s.border_color[0], shadow: s.shadow.clone(), dash: s.dash[1], sheen: s.sheen_at, blur: s.blur, shown: s.shown,
        width: s.moves.iter().any(|m| m.name == "width").then_some(s.w), fold: s.moves.iter().any(|m| m.name == "max-width").then_some(Fold { most: s.max_w, pad: s.pad, margin: s.margin }) } }
}

pub(super) fn lerp(a: f32, b: f32, k: f32) -> f32 { a + (b - a) * k }
/// 幅などの途中の値。auto は数が決まらないので、すぐに切り替わる（CSS と同じ）
pub(super) fn between(a: Len, b: Len, k: f32) -> Len { if a.auto || b.auto { b } else { Len { px: lerp(a.px, b.px, k), pct: lerp(a.pct, b.pct, k), auto: false } } }
/// 影の途中の値。数や内と外が食い違うときは、すぐに切り替わる（CSS と同じ）
pub(super) fn mix_shadow(a: &[Shadow], b: &[Shadow], k: f32) -> Vec<Shadow> {
    if k >= 1.0 || a.len() != b.len() || a.iter().zip(b).any(|(a, b)| a.inset != b.inset) { return b.to_vec(); }
    a.iter().zip(b).map(|(a, b)| Shadow { inset: b.inset, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), blur: lerp(a.blur, b.blur, k).max(0.0), spread: lerp(a.spread, b.spread, k), color: mix(a.color, b.color, k) }).collect()
}
pub fn mix(a: Rgba, b: Rgba, k: f32) -> Rgba {
    // 透明な側の色は見えていないので、色は見えている側に合わせる
    let al = lerp(a[3], b[3], k);
    if al <= 0.0 { return [b[0], b[1], b[2], 0.0]; }
    let f = |i: usize| (a[i] * a[3] * (1.0 - k) + b[i] * b[3] * k) / al;
    [f(0), f(1), f(2), al]
}
fn thin(p: &Paint, k: f32) -> Paint {
    let f = |c: Rgba| [c[0], c[1], c[2], c[3] * k];
    match p { Paint::Color(c) => Paint::Color(f(*c)), Paint::Linear(a, s) => Paint::Linear(*a, s.iter().map(|x| (x.0, f(x.1))).collect()) }
}
pub(super) fn mix_bg(a: &[Paint], b: &[Paint], k: f32) -> Vec<Paint> {
    if k >= 1.0 || a == b { return b.to_vec(); }
    let same = a.len() == b.len() && a.iter().zip(b).all(|p| match p { (Paint::Color(_), Paint::Color(_)) => true, (Paint::Linear(x, s), Paint::Linear(y, t)) => x == y && s.len() == t.len(), _ => false });
    if same {
        return a.iter().zip(b).map(|p| match p {
            (Paint::Color(x), Paint::Color(y)) => Paint::Color(mix(*x, *y, k)),
            (Paint::Linear(d, x), Paint::Linear(_, y)) => Paint::Linear(*d, x.iter().zip(y).map(|(x, y)| (y.0, mix(x.1, y.1, k))).collect()),
            _ => unreachable!(),
        }).collect();
    }
    a.iter().map(|p| thin(p, 1.0 - k)).chain(b.iter().map(|p| thin(p, k))).collect()
}
