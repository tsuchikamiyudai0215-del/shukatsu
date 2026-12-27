//! 見た目の値を、taffy の言葉に直す係。
use crate::css::{Align, Cols, Display, Flow, Len, Pos, Style, Track};
use taffy::prelude as t;

fn dim(l: Len) -> t::Dimension {
    // % と px が混ざる幅は、伸ばせば同じになるもの（100% - 余白）だけを使っている
    if l.auto || (l.pct == 1.0 && l.px != 0.0) { t::Dimension::auto() } else if l.pct != 0.0 { t::Dimension::percent(l.pct) } else { t::Dimension::length(l.px) }
}
pub(super) fn lpa(l: Len) -> t::LengthPercentageAuto { if l.auto { t::LengthPercentageAuto::auto() } else if l.pct != 0.0 { t::LengthPercentageAuto::percent(l.pct) } else { t::LengthPercentageAuto::length(l.px) } }
pub(super) fn lp(l: Len) -> t::LengthPercentage { if l.pct != 0.0 { t::LengthPercentage::percent(l.pct) } else { t::LengthPercentage::length(l.px) } }
pub(super) fn rect<T>(l: [Len; 4], f: impl Fn(Len) -> T) -> t::Rect<T> { t::Rect { top: f(l[0]), right: f(l[1]), bottom: f(l[2]), left: f(l[3]) } }
fn items(a: Align) -> Option<t::AlignItems> { Some(match a { Align::Start => t::AlignItems::FLEX_START, Align::End => t::AlignItems::FLEX_END, Align::Center => t::AlignItems::CENTER, Align::Stretch => t::AlignItems::STRETCH, Align::Baseline => t::AlignItems::BASELINE, _ => return None }) }
pub(super) fn content(a: Align) -> Option<t::JustifyContent> { Some(match a { Align::Start => t::JustifyContent::FLEX_START, Align::End => t::JustifyContent::FLEX_END, Align::Center => t::JustifyContent::CENTER, Align::Between => t::JustifyContent::SPACE_BETWEEN, _ => return None }) }
fn over(f: Flow) -> taffy::Overflow { match f { Flow::Visible => taffy::Overflow::Visible, Flow::Clip => taffy::Overflow::Clip, Flow::Hide => taffy::Overflow::Hidden, Flow::Scroll => taffy::Overflow::Scroll } }

pub(super) fn convert(s: &Style, button: bool) -> t::Style {
    let mut o = t::Style {
        display: match s.display { Display::Flex | Display::InlineFlex => t::Display::Flex, Display::Grid => t::Display::Grid, Display::None => t::Display::None, _ if s.apart => t::Display::FlowRoot, _ => t::Display::Block },
        position: match s.pos { Pos::Static => taffy::Position::Static, Pos::Relative => taffy::Position::Relative, Pos::Absolute => taffy::Position::Absolute, Pos::Fixed => taffy::Position::Fixed, Pos::Sticky => taffy::Position::Sticky },
        overflow: taffy::Point { x: over(s.over[0]), y: over(s.over[1]) },
        size: t::Size { width: dim(s.w), height: dim(s.h) },
        min_size: t::Size { width: lpa(s.min_w), height: lpa(s.min_h) },
        max_size: t::Size { width: lpa(s.max_w), height: lpa(s.max_h) },
        margin: rect(s.margin, lpa), padding: rect(s.pad, lp), border: rect(s.border.map(Len::px), lp),
        flex_direction: if s.dir_col { t::FlexDirection::Column } else { t::FlexDirection::Row },
        flex_wrap: if s.wrap { t::FlexWrap::Wrap } else { t::FlexWrap::NoWrap },
        flex_grow: s.grow, flex_shrink: s.shrink, flex_basis: dim(s.basis),
        align_self: items(s.own),
        gap: t::Size { width: lp(Len::px(s.gap[1])), height: lp(Len::px(s.gap[0])) },
        ..Default::default()
    };
    o.inset = rect(s.inset, lpa);
    if let Some(a) = items(s.items) { o.align_items = a; }
    if let Some(a) = items(s.justify_items) { o.justify_items = a; }
    if let Some(a) = content(s.justify) { o.justify_content = a; }
    // ボタンは、中の文字がひとりでに上下の真ん中へ来る
    if button && matches!(o.display, t::Display::Block | t::Display::FlowRoot) { o.display = t::Display::Flex; o.flex_direction = t::FlexDirection::Column; o.justify_content = t::JustifyContent::CENTER; }
    match &s.cols {
        Some(Cols::Fill(min)) => o.grid_template_columns = vec![t::repeat("auto-fill", vec![t::minmax(t::length(*min), t::fr(1.0))])],
        Some(Cols::List(l)) => o.grid_template_columns = l.iter().map(|c| match c { Track::Px(p) => t::length(*p), Track::Fr(f) => t::fr(*f), Track::Auto => t::auto() }).collect(),
        None => {}
    }
    o
}
