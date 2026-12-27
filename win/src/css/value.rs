//! 値を読む係。長さの式・色・塗り・動きを、CSS の書き方から数に直す。
use super::select::{split, words};
use super::style::{Align, Ease, Flow, Len, Motion, Paint, Rgba, Xf};
use std::rc::Rc;

/// 値を読むときの基準（文字の大きさ・窓の大きさ・行の高さ・文字の色）
pub(super) struct Cx { pub em: f32, pub view: (f32, f32), pub lh: Option<f32>, pub color: Rgba }

/// 長さの式を読む。数だけの値は px の側に入れ、num を立てる
#[derive(Clone, Copy)]
pub(super) struct Num { pub px: f32, pub pct: f32, pub num: bool }
struct Expr<'a> { s: &'a str, i: usize, cx: &'a Cx }
impl Expr<'_> {
    fn skip(&mut self) { while self.s[self.i..].starts_with(' ') { self.i += 1; } }
    fn sum(&mut self) -> Option<Num> {
        let mut a = self.product()?;
        loop {
            self.skip();
            let c = self.s[self.i..].chars().next();
            if !matches!(c, Some('+' | '-')) { return Some(a); }
            self.i += 1;
            let b = self.product()?;
            let k = if c == Some('+') { 1.0 } else { -1.0 };
            a = Num { px: a.px + b.px * k, pct: a.pct + b.pct * k, num: a.num && b.num };
        }
    }
    fn product(&mut self) -> Option<Num> {
        let mut a = self.one()?;
        loop {
            self.skip();
            match self.s[self.i..].chars().next() {
                Some('*') => { self.i += 1; let b = self.one()?; let (n, o) = if a.num { (a.px, b) } else { (b.px, a) }; a = Num { px: o.px * n, pct: o.pct * n, num: a.num && b.num }; }
                Some('/') => { self.i += 1; let b = self.one()?; a = Num { px: a.px / b.px, pct: a.pct / b.px, num: a.num }; }
                _ => return Some(a),
            }
        }
    }
    fn one(&mut self) -> Option<Num> {
        self.skip();
        let r = &self.s[self.i..];
        if r.starts_with('(') { self.i += 1; let v = self.sum()?; self.skip(); self.i += 1; return Some(v); }
        if r.starts_with(|c: char| c.is_ascii_alphabetic()) {
            let p = r.find('(')?;
            let name = &r[..p];
            self.i += p + 1;
            if name == "env" { let e = self.s[self.i..].find(')')?; self.i += e + 1; return Some(Num { px: 0.0, pct: 0.0, num: false }); }
            let mut list = vec![self.sum()?];
            loop { self.skip(); let c = self.s[self.i..].chars().next()?; self.i += 1; if c == ',' { list.push(self.sum()?); } else { break; } }
            return Some(match name {
                "calc" => list[0],
                "max" => list.into_iter().reduce(|a, b| if b.px > a.px { b } else { a })?,
                "min" => list.into_iter().reduce(|a, b| if b.px < a.px { b } else { a })?,
                _ => return None,
            });
        }
        let n = r.char_indices().find(|&(i, c)| !(c.is_ascii_digit() || c == '.' || (i == 0 && (c == '-' || c == '+')))).map_or(r.len(), |x| x.0);
        let v: f32 = r[..n].parse().ok()?;
        let u = r[n..].find(|c: char| !(c.is_ascii_alphabetic() || c == '%')).map_or(r.len(), |x| n + x);
        self.i += u;
        let px = |k: f32| Some(Num { px: v * k, pct: 0.0, num: false });
        let (w, h) = self.cx.view;
        match &r[n..u] {
            "" => Some(Num { px: v, pct: 0.0, num: true }),
            "px" | "deg" => px(1.0),
            "%" => Some(Num { px: 0.0, pct: v / 100.0, num: false }),
            "em" => px(self.cx.em),
            "vw" => px(w / 100.0),
            "vh" | "dvh" => px(h / 100.0),
            "lh" => px(self.cx.lh.map_or(self.cx.em * 1.33, |l| l * self.cx.em)),
            "ms" => px(0.001),
            "s" => px(1.0),
            _ => None,
        }
    }
}
pub(super) fn num(v: &str, cx: &Cx) -> Option<Num> { let mut e = Expr { s: v.trim(), i: 0, cx }; let n = e.sum()?; e.skip(); (e.i == e.s.len()).then_some(n) }
pub(super) fn len(v: &str, cx: &Cx) -> Option<Len> {
    match v.trim() {
        "auto" | "none" | "max-content" | "normal" | "fit-content" => Some(Len::AUTO),
        v => num(v, cx).map(|n| Len { px: n.px, pct: n.pct, auto: false }),
    }
}
pub(super) fn px(v: &str, cx: &Cx) -> Option<f32> { num(v, cx).map(|n| n.px) }

pub(super) fn inner<'a>(v: &'a str, name: &str) -> Option<&'a str> { v.trim().strip_prefix(name)?.strip_prefix('(')?.strip_suffix(')') }
pub fn over(top: Rgba, under: Rgba) -> Rgba {
    let a = top[3] + under[3] * (1.0 - top[3]);
    if a <= 0.0 { return [0.0; 4]; }
    let f = |i: usize| (top[i] * top[3] + under[i] * under[3] * (1.0 - top[3])) / a;
    [f(0), f(1), f(2), a]
}
pub(super) fn color(v: &str, cx: &Cx) -> Option<Rgba> {
    let v = v.trim();
    if let Some(h) = v.strip_prefix('#') {
        let d = |i: usize, n: usize| u8::from_str_radix(h.get(i..i + n)?, 16).ok().map(|x| if n == 1 { x as f32 / 15.0 } else { x as f32 / 255.0 });
        return match h.len() { 3 => Some([d(0, 1)?, d(1, 1)?, d(2, 1)?, 1.0]), 6 => Some([d(0, 2)?, d(2, 2)?, d(4, 2)?, 1.0]), _ => None };
    }
    if let Some(x) = inner(v, "rgba").or_else(|| inner(v, "rgb")) {
        let p: Vec<f32> = x.split(',').map(|n| n.trim().parse().ok()).collect::<Option<_>>()?;
        return Some([p.first()? / 255.0, p.get(1)? / 255.0, p.get(2)? / 255.0, p.get(3).copied().unwrap_or(1.0)]);
    }
    if let Some(x) = inner(v, "color-mix") {
        let p = split(x, ',');
        let one = |s: &str| { let s = s.trim(); match s.rsplit_once(' ') { Some((c, k)) if k.ends_with('%') => (color(c, cx), k.trim_end_matches('%').parse::<f32>().ok().map(|k| k / 100.0)), _ => (color(s, cx), None) } };
        let ((a, ka), (b, kb)) = (one(p.get(1)?), one(p.get(2)?));
        let (a, b) = (a?, b?);
        let k = ka.unwrap_or_else(|| 1.0 - kb.unwrap_or(0.5));
        let al = a[3] * k + b[3] * (1.0 - k);
        if al <= 0.0 { return Some([0.0; 4]); }
        let f = |i: usize| (a[i] * a[3] * k + b[i] * b[3] * (1.0 - k)) / al;
        return Some([f(0), f(1), f(2), al]);
    }
    Some(match v { "transparent" => [0.0; 4], "currentColor" | "currentcolor" => cx.color, "white" => [1.0; 4], "black" => [0.0, 0.0, 0.0, 1.0], "red" => [1.0, 0.0, 0.0, 1.0], "blue" => [0.0, 0.0, 1.0, 1.0], _ => return None })
}
pub(super) fn gradient(v: &str, cx: &Cx) -> Option<Paint> {
    let mut p = split(inner(v, "linear-gradient")?, ',');
    let first = p[0].trim();
    let mut angle = 180.0;
    let turn = match first { "to bottom" => Some(180.0), "to right" => Some(90.0), "to top" => Some(0.0), "to left" => Some(270.0), f if f.ends_with("deg") => f.trim_end_matches("deg").parse().ok(), _ => None };
    if let Some(a) = turn { angle = a; p.remove(0); }
    let mut stops: Vec<(Option<Len>, Rgba)> = Vec::new();
    for s in p {
        let w = words(s);
        let k = (1..=w.len()).rev().find(|&k| color(&w[..k].join(" "), cx).is_some())?;
        let c = color(&w[..k].join(" "), cx)?;
        stops.push((w.get(k).and_then(|x| len(x, cx)), c));
    }
    let n = stops.len();
    let mut out: Vec<(Len, Rgba)> = Vec::new();
    for (i, (at, c)) in stops.into_iter().enumerate() {
        out.push((at.unwrap_or(Len { pct: if n > 1 { i as f32 / (n - 1) as f32 } else { 0.0 }, ..Len::ZERO }), c));
    }
    Some(Paint::Linear(angle, out))
}
/// 後ろの塗り
pub(super) fn background(v: &str, cx: &Cx) -> Vec<Paint> {
    split(v, ',').into_iter().filter_map(|l| {
        let w: Vec<&str> = words(l);
        w.iter().find_map(|x| gradient(x, cx).or_else(|| color(x, cx).map(Paint::Color)))
    }).filter(|p| !matches!(p, Paint::Color(c) if c[3] == 0.0)).collect()
}
pub(super) fn ease(v: &str) -> Option<Ease> {
    let b = |a, b, c, d| Some(Ease::Bezier([a, b, c, d]));
    match v { "linear" => return b(0.0, 0.0, 1.0, 1.0), "ease" => return b(0.25, 0.1, 0.25, 1.0), "ease-out" => return b(0.0, 0.0, 0.58, 1.0), "ease-in" => return b(0.42, 0.0, 1.0, 1.0), "ease-in-out" => return b(0.42, 0.0, 0.58, 1.0), _ => {} }
    if let Some(x) = inner(v, "cubic-bezier") { let p: Vec<f32> = x.split(',').filter_map(|n| n.trim().parse().ok()).collect(); return b(*p.first()?, *p.get(1)?, *p.get(2)?, *p.get(3)?); }
    let x = inner(v, "linear")?;
    let raw: Vec<(f32, Option<f32>)> = x.split(',').filter_map(|p| { let w: Vec<&str> = p.split_whitespace().collect(); Some((w.first()?.parse().ok()?, w.get(1).and_then(|k| k.trim_end_matches('%').parse::<f32>().ok()).map(|k| k / 100.0))) }).collect();
    let n = raw.len();
    let mut out: Vec<(f32, f32)> = Vec::new();
    for (i, (y, at)) in raw.iter().enumerate() {
        let at = at.unwrap_or_else(|| if raw.iter().all(|r| r.1.is_none()) { i as f32 / (n - 1) as f32 } else if i + 1 == n { 1.0 } else { 0.0 });
        out.push((at, *y));
    }
    Some(Ease::Linear(Rc::new(out)))
}
pub(super) fn motions(v: &str, cx: &Cx) -> Rc<Vec<Motion>> {
    Rc::new(split(v, ',').into_iter().filter_map(|l| {
        let mut m = Motion { name: String::new(), dur: 0.0, delay: 0.0, ease: ease("ease")?, forever: false, before: false, after: false };
        let mut times = 0;
        for w in words(l) {
            if let Some(e) = ease(w) { m.ease = e; } else if w == "infinite" { m.forever = true; } else if w == "both" { (m.before, m.after) = (true, true); } else if w == "backwards" { m.before = true; } else if w == "forwards" { m.after = true; }
            else if w.starts_with(|c: char| c.is_ascii_digit() || c == '.' || c == '-') || w.starts_with("calc") { if let Some(t) = px(w, cx) { if times == 0 { m.dur = t } else { m.delay = t } times += 1; } }
            else { m.name = w.to_owned(); }
        }
        (m.name != "none" && !m.name.is_empty()).then_some(m)
    }).collect())
}
pub(super) fn transform(v: &str, cx: &Cx) -> Option<Xf> {
    let mut m = Xf::default();
    if v == "none" { return Some(m); }
    for f in words(v) {
        let (name, a) = f.split_once('(')?;
        let p = split(a.strip_suffix(')')?, ',');
        let n = |i: usize| p.get(i).and_then(|x| px(x, cx));
        match name {
            "translate" | "translate3d" | "translateX" | "translateY" => {
                let l = |i: usize| p.get(i).and_then(|x| len(x, cx)).unwrap_or(Len::ZERO);
                let (x, y) = match name { "translateX" => (l(0), Len::ZERO), "translateY" => (Len::ZERO, l(0)), _ => (l(0), l(1)) };
                let add = |a: Len, b: Len, k: f32| Len { px: a.px + b.px * k, pct: a.pct + b.pct * k, auto: false };
                (m.x, m.y) = (add(m.x, x, m.sx), add(m.y, y, m.sy));
            }
            "scale" => { let x = n(0)?; m.sx *= x; m.sy *= n(1).unwrap_or(x); }
            "scaleX" => m.sx *= n(0)?,
            "scaleY" => m.sy *= n(0)?,
            "rotate" => m.rot += n(0)?,
            // 太鼓のように傾ける動き。奥行きは持たないので、縦に縮めて見せる
            "rotateX" => m.sy *= n(0)?.to_radians().cos().abs(),
            _ => {}
        }
    }
    Some(m)
}
pub(super) fn four<T: Copy>(v: &str, f: impl Fn(&str) -> Option<T>) -> Option<[T; 4]> {
    let l: Vec<T> = words(v).into_iter().map(f).collect::<Option<_>>()?;
    let g = |i: usize| l.get(i).copied();
    let t = g(0)?;
    let r = g(1).unwrap_or(t);
    let b = g(2).unwrap_or(t);
    Some([t, r, b, g(3).unwrap_or(r)])
}
pub(super) fn align(v: &str) -> Align {
    match v { "flex-start" | "start" | "left" => Align::Start, "flex-end" | "end" | "right" => Align::End, "center" => Align::Center, "stretch" => Align::Stretch, "baseline" => Align::Baseline, "space-between" => Align::Between, _ => Align::Normal }
}
pub(super) fn flow(v: &str) -> Flow { match v { "auto" | "scroll" => Flow::Scroll, "hidden" => Flow::Hide, "clip" => Flow::Clip, _ => Flow::Visible } }
pub(super) fn border(v: &str, cx: &Cx) -> (Option<f32>, Option<Rgba>, bool, bool) {
    let (mut w, mut c, mut on, mut dot) = (None, None, false, false);
    for x in words(v) {
        match x { "none" => { w = Some(0.0); } "solid" => on = true, "dotted" => { on = true; dot = true; } _ => if let Some(k) = color(x, cx) { c = Some(k); } else if let Some(n) = px(x, cx) { w = Some(n); } }
    }
    (w, c, on, dot)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 式と色と動きを読める() {
        let cx = Cx { em: 10.0, view: (1000.0, 500.0), lh: None, color: [1.0, 0.0, 0.0, 1.0] };
        assert_eq!(len("calc(100% - 2 * (3px + 1em))", &cx), Some(Len { px: -26.0, pct: 1.0, auto: false }));
        assert_eq!(len("max(10px, calc(40px - 20px))", &cx), Some(Len::px(20.0)));
        assert_eq!(len("calc(-1 * 41px)", &cx), Some(Len::px(-41.0)));
        assert_eq!(color("color-mix(in srgb,currentColor 14%,transparent)", &cx), Some([1.0, 0.0, 0.0, 0.14]));
        let m = transform("scale(.5) translate3d(0,20px,0)", &cx).unwrap();
        assert_eq!((m.y.px, m.sx), (10.0, 0.5));
        let e = ease("linear(0, 0.5 25%, 1)").unwrap();
        assert!((e.at(0.125) - 0.25).abs() < 1e-4 && (e.at(0.625) - 0.75).abs() < 1e-4);
        let m = &motions("enterUp .28s cubic-bezier(.2,.8,.2,1) backwards", &cx)[0];
        assert_eq!((m.name.as_str(), m.dur, m.before, m.after), ("enterUp", 0.28, true, false));
    }
}
