//! 文字の大きさを測り、空白をまとめる係。
use super::{Cell, What};
use crate::css::{Align, Style, White};
use crate::text::{Face, Fit, Font, Texts};
use taffy::AvailableSpace;

pub fn font(st: &Style, texts: &Texts, text: &str, s: f32) -> Font {
    let face = if st.mono { Face::Mono } else { Face::Ui };
    let line = st.lh.map_or_else(|| texts.line(st.size, face, text), |l| l * st.size);
    Font { size: st.size * s, weight: st.weight, face, track: st.track / st.size, line: line * s }
}
/// HTML の空白のまとめ方。続いた空白と改行を1つにする
pub(super) fn squash(s: &str, white: White) -> String {
    if matches!(white, White::Pre | White::PreLine) { return s.to_owned(); }
    let mut out = String::with_capacity(s.len());
    let mut gap = false;
    for c in s.chars() { if matches!(c, ' ' | '\n' | '\t' | '\r') { if !gap { out.push(' '); } gap = true; } else { out.push(c); gap = false; } }
    out
}
/// <br> の改行は残し、もとの HTML の改行と空白はまとめる
pub(super) fn squash_lines(s: &str, white: White) -> String {
    if white == White::Pre || white == White::PreLine { return s.to_owned(); }
    s.split('\n').map(|l| squash(l, white).trim().to_owned()).collect::<Vec<_>>().join("\n").trim_matches('\n').to_owned()
}

pub(super) fn side(s: &Style) -> u8 { match s.text_align { Align::Center => 1, Align::End => 2, _ => 0 } }

/// 文字の箱の大きさ（CSS の px）と、上から1行目の足もとまでの長さ
pub(super) fn measure(c: &Cell, texts: &mut Texts, s: f32, known: Option<f32>, avail: AvailableSpace) -> (f32, f32, f32) {
    let text = match &c.what { What::Text(t) => t.as_str(), What::Field => "", _ => return (0.0, 0.0, 0.0) };
    let f = font(&c.style, texts, text, s);
    let base = |f: Font| f.line / s * 0.5 + c.style.size * 0.41;
    if c.what == What::Field { return (150.0, f.line / s, base(f)); }
    let free = texts.get(text, f, Fit::Free);
    let (w, h) = (texts.labels[free].w / s, texts.labels[free].h / s);
    if c.style.white == White::Nowrap { return (w, h, base(f)); }
    let most = match (known, avail) {
        (Some(k), _) => k,
        (_, AvailableSpace::Definite(a)) => a,
        (_, AvailableSpace::MaxContent) => return (w, h, base(f)),
        // これより狭くはできない幅。日本語は1字ずつ、英数字は語のまとまりで折り返す
        (_, AvailableSpace::MinContent) => {
            let word = text.split(|c: char| c.is_whitespace() || !c.is_ascii()).max_by_key(|w| w.len()).unwrap_or("");
            let least = if c.style.any_break || word.is_empty() { c.style.size } else { let i = texts.get(word, f, Fit::Free); (texts.labels[i].w / s).max(c.style.size) };
            least.min(w)
        }
    };
    if w <= most + 0.3 { return (w, h, base(f)); }
    let i = texts.get(text, f, Fit::Wrap((most.max(1.0) * s * 64.0).round() / 64.0, side(&c.style)));
    (texts.labels[i].w / s, texts.labels[i].h / s, base(f))
}
