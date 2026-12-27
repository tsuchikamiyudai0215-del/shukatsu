//! 決まった色と、色の計算。
use crate::css::{Paint, Rgba, Shadow, Style, over};
use crate::page::Look;

pub(super) const PAGE: Rgba = [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0];
/// 選んだ項目の下の平らな板
pub(super) const PICKED: Rgba = [64.0 / 255.0, 64.0 / 255.0, 64.0 / 255.0, 1.0];
pub(super) const MUTED: Rgba = [163.0 / 255.0, 163.0 / 255.0, 163.0 / 255.0, 1.0];
pub(super) const BLUE: Rgba = [10.0 / 255.0, 132.0 / 255.0, 1.0, 1.0];
pub(super) const WHITE: Rgba = [1.0; 4];
/// 板（検索・確認・シート）の、曇ったガラス越しの色。端の薄れはこの色へなじませる
pub(super) const PANE: Rgba = [2.0 / 255.0, 2.0 / 255.0, 2.0 / 255.0, 1.0];
pub(super) const SIDE: Rgba = [8.0 / 255.0, 8.0 / 255.0, 8.0 / 255.0, 1.0];

/// 主役のカードの色。元の GlassCard の #262626・濃さ 0.62 を、画面の地に重ねたもの
pub(super) const CARD: Rgba = [25.5 / 255.0, 25.5 / 255.0, 25.5 / 255.0, 1.0];

/// ガラスの色の濃さ（元の GlassCard）。残りは後ろの地が透ける
pub(super) const CARD_TINT: f32 = 0.62;

/// 重ねた塗りを、地の上で平らな1色にまとめる。元のカードと同じく、面の中に濃淡を付けない
pub(super) fn flat(bg: &[Paint]) -> Rgba {
    bg.iter().rev().fold(PAGE, |under, p| match p {
        Paint::Color(c) => over(*c, under),
        Paint::Linear(_, s) if !s.is_empty() => { let (a, b) = (s[0].1, s[s.len() - 1].1); over([0, 1, 2, 3].map(|i| (a[i] + b[i]) * 0.5), under) }
        _ => under,
    })
}
pub(super) fn fade(c: Rgba, a: f32) -> Rgba { [c[0], c[1], c[2], c[3] * a] }
/// 白や灰色ではない、意味のある色が付いているか
pub(super) fn tinted(c: Rgba) -> bool { c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]) > 0.1 }
/// 青などの、色の付いた塗りか。白や灰色の塗りは、ふつうのガラスにそろえる
pub(super) fn accent(c: Rgba) -> bool { c[3] > 0.5 && c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]) > 60.0 / 255.0 }

/// 動いていない箱で Look::of(&style)（背景 Vec の複製）を省くための参照ビュー
#[derive(Clone, Copy)]
pub(super) struct ViewLook<'a> { pub color: Rgba, pub bg: &'a [Paint], pub edge: Rgba, pub shadow: &'a [Shadow], pub sheen: f32 }
impl<'a> ViewLook<'a> {
    pub fn new(style: &'a Style, anim: Option<&'a Look>) -> Self {
        match anim {
            Some(l) => Self { color: l.color, bg: &l.bg, edge: l.edge, shadow: &l.shadow, sheen: l.sheen },
            None => Self { color: style.color, bg: &style.bg, edge: style.border_color[0], shadow: &style.shadow, sheen: style.sheen_at },
        }
    }
}
