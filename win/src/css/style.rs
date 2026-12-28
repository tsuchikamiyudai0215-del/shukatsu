//! 見た目の値の形。
use std::collections::HashMap;
use std::rc::Rc;

pub type Rgba = [f32; 4];

/// 長さ。% と px が混ざる式（calc）は、両方を足し合わせた形で持つ
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Len { pub px: f32, pub pct: f32, pub auto: bool }
impl Len {
    pub const AUTO: Len = Len { px: 0.0, pct: 0.0, auto: true };
    pub const ZERO: Len = Len { px: 0.0, pct: 0.0, auto: false };
    pub fn px(px: f32) -> Self { Len { px, ..Self::ZERO } }
    pub fn of(&self, full: f32) -> f32 { self.px + self.pct * full }
}
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Display { None, Contents, #[default] Inline, InlineBlock, InlineFlex, Block, Flex, Grid }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Pos { #[default] Static, Relative, Absolute, Fixed, Sticky }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Flow { #[default] Visible, Clip, Hide, Scroll }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Align { #[default] Normal, Start, End, Center, Stretch, Baseline, Between }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum White { #[default] Normal, Nowrap, PreLine, Pre }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Track { Px(f32), Fr(f32), Auto }
#[derive(Clone, PartialEq, Debug)]
pub enum Cols { List(Vec<Track>), Fill(f32) }

#[derive(Clone, PartialEq, Debug)]
pub enum Paint {
    Color(Rgba),
    /// 向き（度。180 が上から下）と、（位置, 色）の並び。位置は箱の長さに対する Len
    Linear(f32, Vec<(Len, Rgba)>),
}
#[derive(Clone, PartialEq, Debug)]
pub struct Shadow { pub inset: bool, pub x: f32, pub y: f32, pub blur: f32, pub spread: f32, pub color: Rgba }

/// 動かせる形にまとめた transform。並び順の違いは、読むときに「移動してから拡大」に直してある
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Xf { pub x: Len, pub y: Len, pub sx: f32, pub sy: f32, pub rot: f32 }
impl Default for Xf { fn default() -> Self { Xf { x: Len::ZERO, y: Len::ZERO, sx: 1.0, sy: 1.0, rot: 0.0 } } }

#[derive(Clone, PartialEq, Debug)]
pub enum Ease { Bezier([f32; 4]), Linear(Rc<Vec<(f32, f32)>>) }
impl Ease {
    pub fn at(&self, t: f32) -> f32 {
        if t <= 0.0 { return 0.0; }
        if t >= 1.0 { return 1.0; }
        match self {
            Ease::Bezier([x1, y1, x2, y2]) => {
                let f = |a: f32, b: f32, u: f32| { let v = 1.0 - u; 3.0 * v * v * u * a + 3.0 * v * u * u * b + u * u * u };
                let (mut lo, mut hi) = (0.0, 1.0);
                for _ in 0..18 { let m = (lo + hi) * 0.5; if f(*x1, *x2, m) < t { lo = m } else { hi = m } }
                f(*y1, *y2, (lo + hi) * 0.5)
            }
            Ease::Linear(p) => {
                let i = p.partition_point(|a| a.0 <= t).clamp(1, p.len() - 1);
                let (a, b) = (p[i - 1], p[i]);
                a.1 + (b.1 - a.1) * ((t - a.0) / (b.0 - a.0).max(1e-6)).clamp(0.0, 1.0)
            }
        }
    }
}
#[derive(Clone, PartialEq, Debug)]
pub struct Motion { pub name: String, pub dur: f32, pub delay: f32, pub ease: Ease, pub forever: bool, pub before: bool, pub after: bool }

#[derive(Clone, PartialEq, Debug)]
pub struct Style {
    pub display: Display, pub pos: Pos, pub inset: [Len; 4],
    pub w: Len, pub h: Len, pub min_w: Len, pub min_h: Len, pub max_w: Len, pub max_h: Len,
    pub margin: [Len; 4], pub pad: [Len; 4],
    pub border: [f32; 4], pub border_color: [Rgba; 4], pub border_on: [bool; 4], pub dotted: bool,
    pub radius: Len, pub squircle: bool, /* 角の曲がり方の指数（2 は丸、4 は squircle） */ pub bend: f32,
    pub over: [Flow; 2],
    pub dir_col: bool, pub wrap: bool, pub grow: f32, pub shrink: f32, pub basis: Len,
    pub items: Align, pub own: Align, pub justify: Align, pub justify_items: Align, pub gap: [f32; 2], pub order: i32, pub cols: Option<Cols>,
    /// 余白が外の余白と重ならない箱（contain: layout・paint）
    pub apart: bool,
    pub z: Option<i32>, pub isolate: bool, pub opacity: f32, pub xf: Xf, pub zoom: f32, pub origin: [Len; 2],
    /// 塗りを縁の内側で止めるか（background-clip: padding-box）
    pub bg_in: bool,
    pub color: Rgba, pub bg: Vec<Paint>, pub shadow: Vec<Shadow>, pub text_shadow: Option<(f32, Rgba)>, pub blur: f32,
    pub mono: bool, pub size: f32, pub weight: u16, pub lh: Option<f32>, pub track: f32, pub text_align: Align, pub white: White, pub dots: bool, pub any_break: bool,
    pub cursor: Cursor, pub hits: bool, pub shown: bool, pub content: Option<String>,
    /// 端の薄れ：左, 上, 右, 下 の（完全に消える位置, 濃くなる位置）
    pub fade: [(Len, Len); 4],
    /// 送れる箱の、見える範囲の四隅の丸さと、左右の内側へ寄せる幅（clip-path:inset(0 横 round 丸さ)）
    pub port: Option<[f32; 2]>,
    pub outline: (f32, f32, Rgba), pub snap: bool,
    /// 線を描き足していく絵の、破線の長さとずれ（stroke-dasharray・stroke-dashoffset）
    pub dash: [f32; 2],
    /// 文字の形に切り抜いた塗り（位置と色の並び）と、その塗りを置く位置（background-position の x。1 が 100%）
    pub sheen: Option<Rc<Vec<(f32, Rgba)>>>, pub sheen_at: f32,
    pub moves: Rc<Vec<Motion>>, pub plays: Rc<Vec<Motion>>,
    pub vars: Rc<HashMap<String, String>>,
}
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Cursor { #[default] Default, Pointer, Text, Grab, Grabbing }

impl Default for Style {
    fn default() -> Self {
        let clear = [0.0; 4];
        Style {
            display: Display::Inline, pos: Pos::Static, inset: [Len::AUTO; 4], w: Len::AUTO, h: Len::AUTO, min_w: Len::AUTO, min_h: Len::AUTO, max_w: Len::AUTO, max_h: Len::AUTO,
            margin: [Len::ZERO; 4], pad: [Len::ZERO; 4], border: [0.0; 4], border_color: [clear; 4], border_on: [false; 4], dotted: false, radius: Len::ZERO, squircle: false, bend: 2.0, over: [Flow::Visible; 2],
            dir_col: false, wrap: false, grow: 0.0, shrink: 1.0, basis: Len::AUTO, items: Align::Normal, own: Align::Normal, justify: Align::Normal, justify_items: Align::Normal, gap: [0.0; 2], order: 0, cols: None,
            apart: false, z: None, isolate: false, opacity: 1.0, xf: Xf::default(), zoom: 1.0, origin: [Len { pct: 0.5, ..Len::ZERO }; 2],
            bg_in: false, color: [1.0; 4], bg: Vec::new(), shadow: Vec::new(), text_shadow: None, blur: 0.0,
            mono: false, size: 16.0, weight: 400, lh: None, track: 0.0, text_align: Align::Start, white: White::Normal, dots: false, any_break: false,
            cursor: Cursor::Default, hits: true, shown: true, content: None, fade: [(Len::ZERO, Len::ZERO); 4], port: None, outline: (0.0, 0.0, clear), snap: false, dash: [0.0; 2], sheen: None, sheen_at: 0.0,
            moves: Default::default(), plays: Default::default(), vars: Default::default(),
        }
    }
}
impl Style {
    /// 子が受け継ぐ値だけを写す
    pub(super) fn inherit(p: &Style) -> Style {
        Style {
            color: p.color, mono: p.mono, size: p.size, weight: p.weight, lh: p.lh, track: p.track, text_align: p.text_align, white: p.white, any_break: p.any_break,
            cursor: p.cursor, hits: p.hits, shown: p.shown, text_shadow: p.text_shadow, vars: p.vars.clone(), ..Default::default()
        }
    }
}

/// 子へ受け継ぐ値（と子に影響する親の display・radius）が同じか
pub fn same_inherit(a: &Style, b: &Style) -> bool {
    a.display == b.display && a.radius == b.radius && a.color == b.color && a.mono == b.mono && a.size == b.size
        && a.weight == b.weight && a.lh == b.lh && a.track == b.track && a.text_align == b.text_align
        && a.white == b.white && a.any_break == b.any_break && a.cursor == b.cursor && a.hits == b.hits
        && a.shown == b.shown && a.text_shadow == b.text_shadow
        && (Rc::ptr_eq(&a.vars, &b.vars) || a.vars == b.vars)
}
