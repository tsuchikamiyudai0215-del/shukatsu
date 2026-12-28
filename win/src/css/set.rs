//! 名前と値を1つずつ、見た目に入れる係。
use super::select::{split, words};
use super::style::{Cols, Cursor, Display, Ease, Len, Motion, Paint, Pos, Shadow, Style, Track, White};
use super::value::{Cx, align, background, border, color, ease, flow, four, gradient, inner, len, motions, num, px, transform};
use std::rc::Rc;

/// 読めたときだけ入れる
macro_rules! put { ($to:expr, $v:expr) => { if let Some(x) = $v { $to = x; } } }

/// 名前と値を1つ、見た目に入れる。知らないものは何もしない
pub(super) fn set(s: &mut Style, parent: &Style, name: &str, v: &str, cx: &Cx) {
    let v = v.trim();
    if v == "inherit" {
        match name { "color" => s.color = parent.color, "background" => s.bg = parent.bg.clone(), "border-radius" => s.radius = parent.radius, "font-family" => s.mono = parent.mono, _ => {} }
        return;
    }
    let _ = boxes(s, name, v, cx) || edges(s, name, v, cx) || rows(s, name, v, cx) || paint(s, name, v, cx) || letters(s, parent, name, v, cx) || moves(s, name, v, cx);
}

/// 箱の置き方と大きさ。知らない名前なら false
fn boxes(s: &mut Style, name: &str, v: &str, cx: &Cx) -> bool {
    let l = |v: &str| len(v, cx);
    match name {
        "display" => s.display = match v { "none" => Display::None, "contents" => Display::Contents, "inline" => Display::Inline, "inline-block" => Display::InlineBlock, "inline-flex" => Display::InlineFlex, "flex" => Display::Flex, "grid" => Display::Grid, _ => Display::Block },
        "position" => s.pos = match v { "relative" => Pos::Relative, "absolute" => Pos::Absolute, "fixed" => Pos::Fixed, "sticky" => Pos::Sticky, _ => Pos::Static },
        "inset" => put!(s.inset, four(v, l)),
        "top" => put!(s.inset[0], l(v)), "right" => put!(s.inset[1], l(v)), "bottom" => put!(s.inset[2], l(v)), "left" => put!(s.inset[3], l(v)),
        "width" => put!(s.w, l(v)), "height" => put!(s.h, l(v)),
        "min-width" => put!(s.min_w, l(v)), "min-height" => put!(s.min_h, l(v)), "max-width" => put!(s.max_w, l(v)), "max-height" => put!(s.max_h, l(v)),
        "margin" => put!(s.margin, four(v, l)),
        "margin-top" => put!(s.margin[0], l(v)), "margin-right" => put!(s.margin[1], l(v)), "margin-bottom" => put!(s.margin[2], l(v)), "margin-left" => put!(s.margin[3], l(v)),
        "padding" => put!(s.pad, four(v, l)),
        "padding-top" => put!(s.pad[0], l(v)), "padding-right" => put!(s.pad[1], l(v)), "padding-bottom" => put!(s.pad[2], l(v)), "padding-left" => put!(s.pad[3], l(v)),
        "overflow" => { let w = words(v); s.over = [flow(w[0]), flow(w.get(1).unwrap_or(&w[0]))]; }
        "overflow-x" => s.over[0] = flow(v), "overflow-y" => s.over[1] = flow(v),
        "scroll-snap-type" => s.snap = v.contains("mandatory"),
        "contain" => s.apart = v.contains("layout") || v.contains("paint"),
        "z-index" => s.z = v.parse().ok(),
        "isolation" => s.isolate = v == "isolate",
        _ => return false,
    }
    true
}
/// 縁と角。知らない名前なら false
fn edges(s: &mut Style, name: &str, v: &str, cx: &Cx) -> bool {
    let l = |v: &str| len(v, cx);
    match name {
        "border" | "border-top" | "border-right" | "border-bottom" | "border-left" => {
            let (w, c, on, dot) = border(v, cx);
            let which: &[usize] = match name { "border" => &[0, 1, 2, 3], "border-top" => &[0], "border-right" => &[1], "border-bottom" => &[2], _ => &[3] };
            for &i in which { s.border[i] = if on { w.unwrap_or(3.0) } else { 0.0 }; s.border_color[i] = c.unwrap_or(s.color); s.border_on[i] = on; }
            s.dotted |= dot;
        }
        "border-color" => if let Some(c) = color(v, cx) { s.border_color = [c; 4]; },
        "border-top-color" => put!(s.border_color[0], color(v, cx)), "border-bottom-color" => put!(s.border_color[2], color(v, cx)),
        "border-radius" => {
            // 角ごとに違う指定は、いちばん大きい丸みにそろえる（使っているのは、中身を切り抜くだけの箱）
            if let Some(r) = words(v).into_iter().filter_map(l).reduce(|a, b| if b.of(100.0) > a.of(100.0) { b } else { a }) { s.radius = r; }
        }
        "corner-shape" => {
            // superellipse(k) の指数は 2^k。ピルの 1.12 は丸として渡し、端の形はシェーダーの pill_end で描く
            let k = v.strip_prefix("superellipse(").and_then(|x| x.strip_suffix(')')).and_then(|x| x.trim().parse::<f32>().ok());
            s.bend = match k { _ if v == "squircle" => 4.0, Some(k) if k > 1.2 => k.exp2(), _ => 2.0 };
            s.squircle = s.bend == 4.0;
        }
        "outline" => { let (w, c, on, _) = border(v, cx); s.outline = if on { (w.unwrap_or(2.0), s.outline.1, c.unwrap_or(s.color)) } else { (0.0, 0.0, [0.0; 4]) }; }
        "outline-offset" => put!(s.outline.1, px(v, cx)),
        _ => return false,
    }
    true
}
/// 横並び・縦並び・格子。知らない名前なら false
fn rows(s: &mut Style, name: &str, v: &str, cx: &Cx) -> bool {
    let l = |v: &str| len(v, cx);
    match name {
        "flex-direction" => s.dir_col = v.starts_with("column"),
        "flex-wrap" => s.wrap = v == "wrap",
        "flex" => {
            if v == "none" { (s.grow, s.shrink, s.basis) = (0.0, 0.0, Len::AUTO); return true; }
            let (mut nums, mut basis) = (Vec::new(), None);
            for w in words(v) { match w.parse::<f32>() { Ok(n) if nums.len() < 2 => nums.push(n), _ => basis = l(w) } }
            if nums.len() == 2 && basis.is_none() && words(v).len() == 3 { basis = Some(Len::ZERO); }
            (s.grow, s.shrink, s.basis) = (nums.first().copied().unwrap_or(1.0), nums.get(1).copied().unwrap_or(1.0), basis.unwrap_or(Len::ZERO));
        }
        "flex-grow" => put!(s.grow, v.parse().ok()), "flex-shrink" => put!(s.shrink, v.parse().ok()), "flex-basis" => put!(s.basis, l(v)),
        "align-items" => s.items = align(v), "align-self" => s.own = align(v), "justify-content" => s.justify = align(v),
        "place-items" => { s.items = align(v); s.justify_items = align(v); }
        "gap" => { let w: Vec<f32> = words(v).into_iter().filter_map(|x| px(x, cx)).collect(); if let Some(&a) = w.first() { s.gap = [a, w.get(1).copied().unwrap_or(a)]; } }
        "order" => put!(s.order, v.parse().ok()),
        "grid-template-columns" => {
            if let Some(r) = inner(v, "repeat") {
                let mm = r.split_once("minmax(").and_then(|x| x.1.split(',').next()).and_then(|x| px(x, cx));
                s.cols = mm.map(Cols::Fill);
            } else {
                s.cols = Some(Cols::List(words(v).into_iter().map(|w| if let Some(f) = w.strip_suffix("fr").and_then(|f| f.parse().ok()) { Track::Fr(f) } else if w.starts_with("minmax") { Track::Fr(1.0) } else { px(w, cx).map_or(Track::Auto, Track::Px) }).collect()));
            }
        }
        _ => return false,
    }
    true
}
/// 色・塗り・影・透け具合。知らない名前なら false
fn paint(s: &mut Style, name: &str, v: &str, cx: &Cx) -> bool {
    match name {
        "opacity" => put!(s.opacity, px(v, cx)),
        "color" => put!(s.color, color(v, cx)),
        "background" => (s.bg, s.bg_in) = (background(v, cx), v.contains("padding-box")),
        "background-clip" if v == "text" => { s.sheen = s.bg.iter().find_map(|b| if let Paint::Linear(_, st) = b { Some(Rc::new(st.iter().map(|x| (x.0.pct, x.1)).collect())) } else { None }); s.bg.clear(); }
        "background-clip" => s.bg_in = v == "padding-box",
        "background-position" => put!(s.sheen_at, words(v).first().and_then(|w| len(w, cx)).map(|l| l.pct)),
        "stroke-dasharray" => put!(s.dash[0], px(v, cx)),
        "stroke-dashoffset" => put!(s.dash[1], px(v, cx)),
        "background-color" => put!(s.bg, color(v, cx).map(|c| vec![Paint::Color(c)])),
        "box-shadow" => s.shadow = if v == "none" { Vec::new() } else { split(v, ',').into_iter().filter_map(|x| {
            let (mut n, mut c, mut inset) = (Vec::new(), cx.color, false);
            for w in words(x) { if w == "inset" { inset = true; } else if let Some(p) = num(w, cx) { n.push(p.px); } else { c = color(w, cx)?; } }
            let g = |i: usize| n.get(i).copied().unwrap_or(0.0);
            Some(Shadow { inset, x: g(0), y: g(1), blur: g(2), spread: g(3), color: c })
        }).collect() },
        "text-shadow" => s.text_shadow = (|| { let w = words(v); Some((px(w.get(1)?, cx)?, color(w.last()?, cx)?)) })(),
        "filter" => s.blur = inner(v, "blur").and_then(|x| px(x, cx)).unwrap_or(0.0),
        "visibility" => s.shown = v != "hidden",
        "clip-path" => s.port = inner(v, "inset").and_then(|x| { let (at, r) = x.split_once(" round ")?; Some([px(r.trim(), cx)?, px(words(at).get(1)?, cx)?]) }),
        "mask-image" => if let Some(Paint::Linear(a, st)) = gradient(v, cx) {
            // 透明→濃い、の並びを「端からどこまで薄いか」に直す
            let rev = |l: Len| Len { px: -l.px, pct: 1.0 - l.pct, auto: false };
            let (near, far) = if a == 90.0 { (0, 2) } else { (1, 3) };
            if st.len() >= 2 && st[0].1[3] == 0.0 { s.fade[near] = (st[0].0, st[1].0); }
            let n = st.len();
            if n >= 2 && st[n - 1].1[3] == 0.0 { s.fade[far] = (rev(st[n - 1].0), rev(st[n - 2].0)); }
        },
        _ => return false,
    }
    true
}
/// 文字。知らない名前なら false
fn letters(s: &mut Style, parent: &Style, name: &str, v: &str, cx: &Cx) -> bool {
    match name {
        "font-family" => s.mono = v.starts_with("ui-monospace"),
        "font-size" => put!(s.size, num(v, cx).map(|n| n.px + n.pct * parent.size)),
        "font-weight" => s.weight = match v { "bold" => 700, "normal" => 400, v => v.parse().unwrap_or(s.weight) },
        "font" => { let w = words(v); if let Some(n) = w.first().and_then(|x| x.parse().ok()) { s.weight = n; } if let Some((a, b)) = w.get(1).and_then(|x| x.split_once('/')) { put!(s.size, px(a, cx)); s.lh = b.parse().ok(); } }
        "line-height" => s.lh = if v == "normal" { None } else { num(v, cx).map(|n| if n.num { n.px } else { n.px / s.size }) },
        "letter-spacing" => s.track = if v == "normal" { 0.0 } else { px(v, cx).unwrap_or(0.0) },
        "text-align" => s.text_align = align(v),
        "white-space" => s.white = match v { "nowrap" => White::Nowrap, "pre-line" => White::PreLine, "pre" => White::Pre, _ => White::Normal },
        "text-overflow" => s.dots = v == "ellipsis",
        "word-break" | "overflow-wrap" => s.any_break = v != "normal",
        "cursor" => s.cursor = match v { "pointer" => Cursor::Pointer, "text" => Cursor::Text, "grab" => Cursor::Grab, "grabbing" => Cursor::Grabbing, _ => Cursor::Default },
        "pointer-events" => s.hits = v != "none",
        "content" => s.content = (v != "none").then(|| v.trim_matches(['"', '\'']).to_owned()),
        _ => return false,
    }
    true
}
/// 位置のずらし方と、動き。知らない名前なら false
fn moves(s: &mut Style, name: &str, v: &str, cx: &Cx) -> bool {
    let l = |v: &str| len(v, cx);
    match name {
        "transform" => put!(s.xf, transform(v, cx)),
        "scale" => put!(s.zoom, px(v, cx)),
        "transform-origin" => { let w: Vec<Len> = words(v).into_iter().filter_map(|w| match w { "top" | "left" => Some(Len::ZERO), "center" => Some(Len { pct: 0.5, ..Len::ZERO }), w => l(w) }).collect(); if w.len() >= 2 { s.origin = [w[0], w[1]]; } }
        "transition" => s.moves = if v == "none" { Default::default() } else { motions(v, cx) },
        "animation" => s.plays = if v == "none" { Default::default() } else { motions(v, cx) },
        "animation-delay" => put_each(&mut s.plays, |m| if let Some(t) = px(v, cx) { m.delay = t; }),
        "animation-duration" => {
            // 切り替えのときの行は、名前と長さを別々に受け取る
            if s.plays.is_empty() { s.plays = Rc::new(vec![Motion { name: String::new(), dur: 0.0, delay: 0.0, ease: Ease::Bezier([0.25, 0.1, 0.25, 1.0]), forever: false, before: true, after: false }]); }
            put_each(&mut s.plays, |m| if let Some(t) = px(v, cx) { m.dur = t; });
        }
        "animation-timing-function" => put_each(&mut s.plays, |m| if let Some(e) = ease(v) { m.ease = e; }),
        "animation-name" => put_each(&mut s.plays, |m| m.name = v.to_owned()),
        _ => return false,
    }
    true
}
fn put_each(l: &mut Rc<Vec<Motion>>, f: impl Fn(&mut Motion)) { Rc::make_mut(l).iter_mut().for_each(f); }
