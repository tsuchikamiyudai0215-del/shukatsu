//! 画面（page.rs）を、GPU が描ける四角・文字・ガラスの列に直す係。
use crate::css::{Align, Paint, Rgba, Style, White, over};
use crate::gfx::{Glass, Scene, Shape, Step};
use crate::glass;
use crate::layout::What;
use crate::page::{Look, Op, Page, clip_of};
use crate::text::Placed;
use crate::tree::{Kind, kind};

const PAGE: Rgba = [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0];
/// 選んだ項目の下の平らな板
const PICKED: Rgba = [64.0 / 255.0, 64.0 / 255.0, 64.0 / 255.0, 1.0];
const MUTED: Rgba = [163.0 / 255.0, 163.0 / 255.0, 163.0 / 255.0, 1.0];
const BLUE: Rgba = [10.0 / 255.0, 132.0 / 255.0, 1.0, 1.0];
const WHITE: Rgba = [1.0; 4];
/// 板（検索・確認・シート）の、曇ったガラス越しの色。端の薄れはこの色へなじませる
const PANE: Rgba = [2.0 / 255.0, 2.0 / 255.0, 2.0 / 255.0, 1.0];
const SIDE: Rgba = [8.0 / 255.0, 8.0 / 255.0, 8.0 / 255.0, 1.0];

fn fade(c: Rgba, a: f32) -> Rgba { [c[0], c[1], c[2], c[3] * a] }
fn blank() -> Shape { bytemuck::Zeroable::zeroed() }

struct Pen<'a> {
    out: &'a mut Scene,
    s: f32,
    /// いま積んでいる段の始まり（四角・文字）
    from: (usize, usize),
}
impl Pen<'_> {
    fn cut(&mut self) {
        let (a, b) = (self.out.shapes.len(), self.out.texts.len());
        if (a, b) != self.from { self.out.steps.push(Step::Draw { shapes: self.from.0 as u32..a as u32, texts: self.from.1..b }); }
        self.from = (a, b);
    }
    fn shape(&mut self, s: Shape) {
        // 1つの段は四角が先、文字があと。先に置いた文字の上に重なる四角は、次の段に回す
        let r = &s.rect;
        let (x0, y0, x1, y1) = (r[0].max(s.clip[0]), r[1].max(s.clip[1]), (r[0] + r[2]).min(s.clip[2]), (r[1] + r[3]).min(s.clip[3]));
        if x1 <= x0 || y1 <= y0 { return; }
        let labels = &self.out.boxes;
        if self.out.texts[self.from.1..].iter().zip(&labels[self.from.1..]).any(|(t, b)| b[0].max(t.clip[0]) < x1 && b[2].min(t.clip[2]) > x0 && b[1].max(t.clip[1]) < y1 && b[3].min(t.clip[3]) > y0) { self.cut(); }
        self.out.shapes.push(s);
    }
    fn text(&mut self, t: Placed, w: f32, h: f32) {
        self.out.boxes.push([t.x, t.y, t.x + w, t.y + h]);
        self.out.texts.push(t);
    }
    fn glass(&mut self, g: Glass) {
        self.cut();
        // 続けて並ぶガラスは、後ろの絵を1回だけ写して一緒に描く
        let n = self.out.glasses.len();
        self.out.glasses.push(g);
        if let Some(Step::Glass(r)) = self.out.steps.last_mut() && r.end == n && !self.out.glasses[r.clone()].iter().any(|o| touch(o, &g)) { r.end = n + 1; return; }
        self.out.steps.push(Step::Glass(n..n + 1));
    }
    /// 一覧の行のガラス。前の行までに描いたものと重ならないので、同じ段にまとめて、後ろの絵を1回だけ写す
    fn under(&mut self, g: Glass) {
        let n = self.out.glasses.len();
        let (w, h) = (g.size[0] * g.at[2], g.size[1] * g.at[2]);
        let r = [g.at[0] - w, g.at[1] - h, g.at[0] + w, g.at[1] + h];
        let off = |b: &[f32; 4]| b[0] >= r[2] || b[2] <= r[0] || b[1] >= r[3] || b[3] <= r[1];
        let at = self.out.steps.iter().rposition(|s| matches!(s, Step::Glass(_) | Step::Lens { .. }));
        if let Some(k) = at && let Step::Glass(q) = &self.out.steps[k] && q.end == n && !self.out.glasses[q.clone()].iter().any(|o| touch(o, &g)) {
            let (mut a, mut b) = (self.from.0, self.from.1);
            for s in &self.out.steps[k..] { if let Step::Draw { shapes, texts } = s { a = a.min(shapes.start as usize); b = b.min(texts.start); } }
            if self.out.shapes[a..].iter().all(|s| off(&[s.rect[0].max(s.clip[0]), s.rect[1].max(s.clip[1]), (s.rect[0] + s.rect[2]).min(s.clip[2]), (s.rect[1] + s.rect[3]).min(s.clip[3])])) && self.out.boxes[b..].iter().all(off) {
                self.out.glasses.push(g);
                if let Step::Glass(q) = &mut self.out.steps[k] { q.end = n + 1; }
                return;
            }
        }
        self.glass(g);
    }
    /// 画面の点にそろえた四角。文字の横の細い線がにじまないようにする
    fn snap(&self, r: [f32; 4], whole: bool) -> [f32; 4] {
        let s = self.s;
        if !whole { return r.map(|v| v * s); }
        let (x, y) = ((r[0] * s).round(), (r[1] * s).round());
        [x, y, ((r[0] + r[2]) * s).round() - x, ((r[1] + r[3]) * s).round() - y]
    }
    fn plain(&self, r: [f32; 4], clip: [f32; 4], c: Rgba, radius: f32) -> Shape {
        Shape { rect: r, clip: clip.map(|v| v * self.s), c0: c, c1: c, shape: [radius * self.s, 2.0, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() }
    }
}
fn touch(a: &Glass, b: &Glass) -> bool {
    let f = |g: &Glass| (g.at[0] - g.size[0] * g.at[2], g.at[1] - g.size[1] * g.at[2], g.at[0] + g.size[0] * g.at[2], g.at[1] + g.size[1] * g.at[2]);
    let (a, b) = (f(a), f(b));
    a.0 < b.2 && b.0 < a.2 && a.1 < b.3 && b.1 < a.3
}

/// すべるつまみ1つ分の、項目の文字がどこに積まれたか
struct Track { host: u32, items: Vec<(u32, usize, usize)>, fills: Vec<Shape> }

impl Page {
    /// いまの画面を組み立てる
    pub fn paint(&mut self, scene: &mut Scene) {
        self.ready();
        scene.clear();
        let mut pen = Pen { out: scene, s: self.s, from: (0, 0) };
        let mut tracks: Vec<Track> = Vec::new();
        let order = std::mem::take(&mut self.order);
        let edge = self.size;
        for op in &order {
            let i = match *op { Op::Draw(i) | Op::After(i) => i };
            let g = self.geo[i];
            let (node, pseudo) = (self.l.cells[i].node, self.l.cells[i].pseudo);
            if let Op::After(_) = op {
                if pseudo != 0 { continue; }
                if let Some(t) = tracks.last_mut() && let Some(it) = t.items.last_mut() && it.0 == node { it.2 = pen.out.texts.len(); }
                if tracks.last().is_some_and(|t| t.host == node) { let t = tracks.pop().unwrap(); self.lens(&mut pen, t, i); }
                self.edges(&mut pen, i);
                continue;
            }
            let r = g.r;
            // 見えていない箱は組み立てない。何社あっても重さが変わらないようにする
            let far = r[0] > edge.0 + 60.0 || r[1] > edge.1 + 60.0 || r[0] + r[2] < -60.0 || r[1] + r[3] < -60.0;
            if !g.seen() || far || !self.l.cells[i].style.shown {
                // 見えない板でも、つまみの記録は始めと終わりをそろえておく
                if pseudo == 0 && self.lenses.contains_key(&node) { tracks.push(Track { host: node, items: Vec::new(), fills: Vec::new() }); }
                continue;
            }
            let style = self.l.cells[i].style.clone();
            let look = if pseudo == 9 { self.look(node, 0).cloned() } else { self.look(node, pseudo).cloned() }.unwrap_or_else(|| Look::of(&style));
            match self.l.cells[i].what.clone() {
                What::Text(_) => self.words(&mut pen, i, &style, &look),
                What::Svg => {
                    let (id, tinted) = self.icon(node, g.rot);
                    let q = [r[0] * self.s, r[1] * self.s, r[2] * self.s, r[3] * self.s];
                    let c = fade(if tinted { look.color } else { WHITE }, g.alpha);
                    pen.text(Placed { id: 0, icon: Some((id, q[2], q[3])), x: q[0], y: q[1], scale: 1.0, color: c, clip: g.clip.map(|v| v * self.s) }, q[2], q[3]);
                }
                // 文字と小さな箱をまとめるために足した箱。地の色や縁は、元の要素が描いている
                What::Box if pseudo == 9 => {}
                what => {
                    let glassy = if pseudo == 0 { self.tree.get(node).and_then(kind) } else { None };
                    if let Some(t) = tracks.last_mut() && pseudo == 0 && self.tree.get(node).is_some_and(|n| matches!(n.attr("role"), Some("tab" | "radio"))) {
                        let n = pen.out.texts.len();
                        t.items.push((node, n, n));
                    }
                    match glassy {
                        Some(k) if self.pane(&mut pen, i, k, &style, &look) => {}
                        _ => self.body(&mut pen, i, &style, &look, tracks.last_mut()),
                    }
                    if pseudo == 0 && self.lenses.contains_key(&node) { tracks.push(Track { host: node, items: Vec::new(), fills: Vec::new() }); self.under_lens(&mut pen, i); }
                    if what == What::Field { self.field(&mut pen, i, &style, &look); }
                }
            }
        }
        self.order = order;
        pen.cut();
    }

    /// 文字
    fn words(&mut self, pen: &mut Pen, i: usize, style: &Style, look: &Look) {
        let (g, c) = (self.geo[i], &self.l.cells[i]);
        let l = &self.texts.labels[c.label];
        // 書体は縦横を別々に縮められない。リールの奥の行は、間を取った大きさで描く
        let (s, k) = (self.s, if g.k[0] == g.k[1] { g.k[0] } else { (g.k[0] * g.k[1]).sqrt() });
        let (w, h) = (l.w * k, l.h * k);
        let room = g.r[2] * s;
        // 折り返した文字は、組むときに行ごとにそろえてある
        let one = l.h <= c.r[3] * s && !(matches!(style.white, White::Normal | White::PreLine) && l.h > style.size * s * 2.6);
        let ax = match style.text_align { Align::Center if one => 0.5, Align::End if one => 1.0, _ => 0.0 };
        let (mut x, mut y) = (g.r[0] * s + (room - w).max(0.0) * ax, g.r[1] * s);
        if k == 1.0 { (x, y) = (x.round(), y.round()); }
        let clip = g.clip.map(|v| v * s);
        let put = |dy: f32, c: Rgba| Placed { id: i, icon: None, x, y: y + dy, scale: k, color: fade(c, g.alpha), clip };
        let label = c.label;
        // 端の1行をぼかさず重ねるだけの影。数字を少し厚く見せる
        if let Some((dy, sc)) = style.text_shadow && sc[3] > 0.0 { pen.text(Placed { id: label, ..put(dy * s, sc) }, w, h); }
        pen.text(Placed { id: label, ..put(0.0, look.color) }, w, h);
    }

    /// ふつうの箱：地の色・縁・影・押した光
    fn body(&mut self, pen: &mut Pen, i: usize, st: &Style, look: &Look, track: Option<&mut Track>) {
        let g = self.geo[i];
        if g.rot != 0.0 && self.l.cells[i].pseudo != 0 && st.border[1] > 0.0 && st.border[2] > 0.0 && st.border[0] == 0.0 {
            // 四角の2辺を回して作った「開く印」。四角は回して描けないので、線の絵にする
            let id = self.chevron(g.rot);
            let s = self.s;
            let (x, y, q) = ((g.r[0] + g.r[2] * 0.5 - 9.0) * s, (g.r[1] + g.r[3] * 0.5 - 9.0) * s, 18.0 * s);
            return pen.text(Placed { id: 0, icon: Some((id, q, q)), x: x.round(), y: y.round(), scale: 1.0, color: fade(st.border_color[1], g.alpha), clip: g.clip.map(|v| v * s) }, q, q);
        }
        let c = &self.l.cells[i];
        if c.pseudo == 2 && let Some((p, _)) = self.knobs.get(&c.node) && p.x > 0.01 {
            // 切り替えのつまみ。押しているあいだと動いているあいだは、ふくらんで透明なガラスになる
            let k = p.x.clamp(0.0, 1.1);
            let q = grow(g.r, 1.0 + 0.42 * k);
            let look = glass::Slab { color: [1.0; 3], tint: (1.0 - k).clamp(0.04, 1.0), bevel: 13.0, bend: 15.0, rim: 0.62, line: 0.30 * k, mirror: 0.0, thick: 0.0 };
            let mut gl = glass::slab(q, q[3] * 0.5, false, look, self.s, self.pointer());
            gl.fade[0] = g.alpha;
            gl.clip = g.clip.map(|v| v * self.s);
            return pen.glass(gl);
        }
        if g.r[2] <= 0.0 || g.r[3] <= 0.0 { return; }
        let s = self.s;
        let whole = g.k == [1.0; 2] && g.rot == 0.0;
        let rect = pen.snap(g.r, whole);
        let clip = g.clip.map(|v| v * s);
        let radius = (st.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5) * s;
        let n = if st.squircle { 4.0 } else { 2.0 };
        let row = c.pseudo == 0 && self.tree.get(c.node).is_some_and(|n| n.is("row"));
        if row {
            // 行も本物のガラス。面取りの縁で光を受けて厚みを見せ、色はその上に重ねる
            let mut gl = glass::slab(g.r, radius / s, st.squircle, glass::ROW, s, self.pointer());
            gl.fade[0] = g.alpha;
            gl.clip = clip;
            pen.under(gl);
        }
        if c.pseudo == 0 && self.tree.get(c.node).is_some_and(|n| n.attr("id") == Some("side") && !n.kids.iter().any(|k| self.tree.get(*k).is_some_and(|k| k.is("card")))) {
            // 会社を選ぶ前の右の板も、選んだあとと同じガラスにする
            let mut gl = glass::slab(g.r, radius / s, st.squircle, glass::EMPTY, s, self.pointer());
            gl.fade[0] = g.alpha;
            gl.clip = clip;
            return pen.glass(gl);
        }
        let base = Shape { rect, clip, shape: [radius, n, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() };
        let a = if row { g.alpha * 0.85 } else { g.alpha };
        let on = self.tree.get(c.node).is_some_and(|n| n.is("on"));

        // 影は、板そのものの外側だけに出る
        for sh in st.shadow.iter().filter(|x| !x.inset && x.color[3] > 0.0) {
            let e = sh.spread * s;
            let r = [rect[0] - e, rect[1] - e, rect[2] + 2.0 * e, rect[3] + 2.0 * e];
            if r[2] <= 0.0 || r[3] <= 0.0 { continue; }
            pen.shape(Shape { rect: r, shape: [(radius + e).max(0.0), n, 0.0, 0.0], shadow: [(sh.blur * s).max(0.5), sh.y * s, sh.color[3] * a, 0.0], ..base });
        }
        let mut layers: Vec<Shape> = Vec::new();
        for p in look.bg.iter().rev() {
            match p {
                Paint::Color(c) => layers.push(Shape { c0: fade(*c, a), c1: fade(*c, a), ..base }),
                Paint::Linear(d, stops) if *d < 0.0 && stops.is_empty() => layers.push(Shape { more: [0.0, 1.0, 1.0, 0.0], shadow: [0.0, 0.0, 0.0, s.max(1.0)], edge: [1.0, 1.0, 1.0, a], ..base }),
                Paint::Linear(_, stops) => {
                    let at = |l: crate::css::Len| l.of(c.r[3]) / c.r[3].max(0.01);
                    let (first, last) = (stops[0], stops[stops.len() - 1]);
                    if stops.len() > 2 {
                        // 3色以上のぼかしは、区切りごとに分けて塗る
                        for w in stops.windows(2) {
                            let (y0, y1) = (rect[1] + rect[3] * at(w[0].0), rect[1] + rect[3] * at(w[1].0));
                            layers.push(Shape { c0: fade(w[0].1, a), c1: fade(w[1].1, a), more: [at(w[0].0), at(w[1].0), 0.0, 0.0], clip: clip_of(clip, [clip[0], y0.round(), clip[2], y1.round()]), ..base });
                        }
                    } else { layers.push(Shape { c0: fade(first.1, a), c1: fade(last.1, a), more: [at(first.0), at(last.0), 0.0, 0.0], ..base }); }
                }
            }
        }
        // 縁の輪と、上の辺の光。同じ四角に重ねて描けるものは1つにまとめる
        let mut rings: Vec<(f32, Rgba)> = Vec::new();
        let mut top = 0.0;
        for sh in st.shadow.iter().filter(|x| x.inset && x.color[3] > 0.0) {
            if sh.spread > 0.0 { rings.push(((sh.spread * s).max(0.5), sh.color)); } else if sh.x != 0.0 { pen.shape(Shape { rect: [rect[0], rect[1], sh.x.abs() * s, rect[3]], c0: fade(sh.color, a), c1: fade(sh.color, a), ..base }); } else { top = sh.color[3]; }
        }
        let b = st.border;
        let even = b[0] > 0.0 && b.iter().all(|v| *v == b[0]);
        if even && look.edge[3] > 0.0 && !st.dotted { rings.push(((b[0] * s * g.k[0]).max(1.0), look.edge)); }
        if top > 0.0 || !rings.is_empty() {
            if layers.is_empty() { layers.push(base); }
            let l = layers.last_mut().unwrap();
            l.shape[2] = top * a;
            if let Some((w, c)) = rings.first() { l.shadow[3] = *w; l.edge = fade(*c, a); }
            for (w, c) in rings.iter().skip(1) { layers.push(Shape { shadow: [0.0, 0.0, 0.0, *w], edge: fade(*c, a), ..base }); }
        }
        if let Some(p) = self.press.iter().rev().find(|p| p.0 == c.node) && c.pseudo == 0 {
            if layers.is_empty() { layers.push(base); }
            let k = p.3 / 0.72;
            let grow = 0.15 + 0.85 * (1.0 - (1.0 - k).powi(3));
            let e = if k < 0.18 { k / 0.18 } else if k < 0.55 { glass::lerp(1.0, 0.75, (k - 0.18) / 0.37) } else { 0.75 * (1.0 - (k - 0.55) / 0.45) };
            layers.last_mut().unwrap().glow = [rect[0] + p.1 * s, rect[1] + p.2 * s, 210.0 * grow * s, 0.30 * e];
        }
        // つまみの下になる項目は、地の色をつまみの側で描く
        if let Some(t) = track && t.items.last().is_some_and(|x| x.0 == c.node) && c.pseudo == 0 {
            t.fills.extend(layers.iter().copied());
            if on && !self.lenses.get(&t.host).is_some_and(|l| l.moving()) { layers.clear(); }
        }
        for l in layers { pen.shape(l); }
        if !even || st.dotted {
            for (e, w) in b.into_iter().enumerate() {
                let col = fade(if even { look.edge } else { st.border_color[e] }, a);
                if w <= 0.0 || !st.border_on[e] || col[3] <= 0.0 { continue; }
                let t = (w * s).max(1.0).round();
                let r = match e { 0 => [rect[0], rect[1], rect[2], t], 1 => [rect[0] + rect[2] - t, rect[1], t, rect[3]], 2 => [rect[0], rect[1] + rect[3] - t, rect[2], t], _ => [rect[0], rect[1], t, rect[3]] };
                let col = if st.dotted { fade(col, 0.55) } else { col };
                pen.shape(Shape { rect: r, shape: [0.0, 2.0, 0.0, 0.0], c0: col, c1: col, ..base });
            }
        }
        self.outline(pen, st, rect, radius, n, clip, a);
    }
    fn outline(&self, pen: &mut Pen, st: &Style, r: [f32; 4], radius: f32, n: f32, clip: [f32; 4], a: f32) {
        let (w, off, c) = st.outline;
        if w <= 0.0 || c[3] <= 0.0 { return; }
        let e = (w + off) * self.s;
        let big = [clip[0] - e, clip[1] - e, clip[2] + e, clip[3] + e];
        pen.shape(Shape { rect: [r[0] - e, r[1] - e, r[2] + 2.0 * e, r[3] + 2.0 * e], clip: big, shape: [radius + e, n, 0.0, 0.0], shadow: [0.0, 0.0, 0.0, w * self.s], edge: fade(c, a), more: [0.0, 1.0, 0.0, 0.0], ..blank() });
    }

    /// ガラスの部品。描いたら true
    fn pane(&mut self, pen: &mut Pen, i: usize, k: Kind, st: &Style, look: &Look) -> bool {
        let g = self.geo[i];
        let c = &self.l.cells[i];
        let id = c.node;
        if g.r[2] < 2.0 || g.r[3] < 2.0 { return true; }
        let (s, ptr) = (self.s, self.pointer());
        let radius = (st.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5);
        let n = if st.squircle { 4.0 } else { 2.0 };
        // 右の板は、画面の地の上に置いてあるだけの板。後ろに何も来ない
        let side = k == Kind::Pane && self.tree.up(id, |n| n.attr("id") == Some("side")).is_some();
        let whole = pen.snap(g.r, g.k == [1.0; 2]);
        if matches!(k, Kind::Pane | Kind::Menu | Kind::Toast) {
            // 影は、板より少し小さい四角を下へずらしてぼかす
            let r = [whole[0] + 10.0 * s, whole[1] + 10.0 * s, whole[2] - 20.0 * s, whole[3] - 20.0 * s];
            pen.shape(Shape { rect: r, clip: [-1e5, -1e5, 1e5, 1e5], shape: [radius * s, n, 0.0, 0.0], shadow: [if k == Kind::Toast { 28.0 } else { 56.0 } * s, 20.0 * s, 0.8 * g.alpha, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() });
        }
        let mut gl = match k {
            Kind::Chips => return true,
            Kind::Pane if side => glass::slab(g.r, radius, st.squircle, glass::SIDE, s, ptr),
            Kind::Pane => glass::pane(g.r, self.size, radius, st.squircle, s, glass::PANE),
            Kind::Menu => glass::pane(g.r, self.size, radius, st.squircle, s, glass::MENU),
            // 今のアプリのガラスと同じく、端は半円にする
            Kind::Toast => glass::pane(g.r, self.size, radius, false, s, glass::TOAST),
            Kind::Badge => glass::pane(g.r, self.size, radius, st.squircle, s, glass::MENU),
            Kind::Card => {
                // 色の付いたカードは、その色のガラスにする
                let tint = st.vars.get("--glass-tint").map(|_| look.color).filter(|_| st.vars.contains_key("--stat")).unwrap_or([0.0; 4]);
                let mut l = glass::CARD;
                if tint[3] > 0.0 && let Some(Paint::Linear(_, p)) = look.bg.first() { let c = over(p[0].1, PAGE); l.color = [c[0], c[1], c[2]]; }
                let z = self.plates.get(&id).map_or(1.0, |p| p.zoom());
                let q = grow(g.r, z);
                let mut o = glass::slab(q, radius * z, st.squircle, l, s, ptr);
                if let Some(p) = self.plates.get(&id) { p.light(&mut o, s); }
                o
            }
            _ => {
                let Some(p) = self.plates.get(&id) else { return false };
                let mut o = p.glass(s, ptr);
                let bg = look.bg.iter().find_map(|b| if let Paint::Color(c) = b { Some(*c) } else { None });
                if matches!(k, Kind::Button) && let Some(c) = bg && accent(c) { (o.tint, o.aim[3]) = ([c[0], c[1], c[2], 0.92], 0.5); }
                o
            }
        };
        gl.fade[0] = g.alpha;
        gl.clip = g.clip.map(|v| v * s);
        pen.glass(gl);
        self.outline(pen, st, whole, radius * s, n, g.clip.map(|v| v * s), g.alpha);
        true
    }
    /// つまみが止まっているときの平らな板。文字より下に描く
    fn under_lens(&mut self, pen: &mut Pen, i: usize) {
        let g = self.geo[i];
        let id = self.l.cells[i].node;
        let Some(l) = self.lenses.get(&id) else { return };
        if l.opts.is_empty() || l.row[1] <= 0.0 { return; }
        if let Some((cx, w, a)) = l.flat() {
            let z = self.plates.get(&id).map_or(1.0, |p| p.zoom());
            let (mx, my) = (g.r[2] * 0.5, g.r[3] * 0.5);
            let (h, x, y) = (l.row[1], g.r[0] + mx + (cx - mx) * z, g.r[1] + my + (l.row[0] - my) * z);
            let r = pen.snap([x - w * 0.5 * z, y - h * 0.5 * z, w * z, h * z], z == 1.0);
            let sh = pen.plain(r, g.clip, fade(PICKED, a * g.alpha), h * 0.5 * z);
            // 平らな板にも、上の辺に細い光を入れて、ガラスの一枚に見せる
            pen.shape(Shape { shape: [sh.shape[0], 2.0, 0.16 * a * g.alpha, 0.0], ..sh });
        }
    }
    /// すべっているつまみ。下の文字を曲げて見せ、その上に選んだ文字を薄く重ねる
    fn lens(&mut self, pen: &mut Pen, t: Track, i: usize) {
        let g = self.geo[i];
        let Some(l) = self.lenses.get(&t.host) else { return };
        if t.items.is_empty() || !l.moving() { return; }
        let z = self.plates.get(&t.host).map_or(1.0, |p| p.zoom());
        let Some(mut gl) = l.glass((g.r[0], g.r[1]), (g.r[0] + g.r[2] * 0.5, g.r[1] + g.r[3] * 0.5), z, self.s, self.pointer()) else { return };
        gl.fade = [g.alpha, 0.0, 0.0, 0.0];
        gl.clip = g.clip.map(|v| v * self.s);
        let frost = l.frost();
        let mut copy: Vec<(Placed, [f32; 4], usize)> = Vec::new();
        for (n, it) in t.items.iter().enumerate() {
            for k in it.1..it.2 {
                copy.push((pen.out.texts[k], pen.out.boxes[k], n));
                // 動いているあいだ、下の文字は選ばれていない色に戻す
                if n == l.sel { let c = &mut pen.out.texts[k].color; *c = [MUTED[0], MUTED[1], MUTED[2], c[3]]; }
            }
        }
        pen.cut();
        let (a0, b0) = (pen.out.shapes.len(), pen.out.texts.len());
        if t.fills.is_empty() || matches!(self.tree.get(t.host).and_then(kind), Some(Kind::Bar)) {
            // つまみは溝の色だけを透かす。板の光まで透かすと、選んだ文字が読みにくくなる
            let c = [l.track[0], l.track[1], l.track[2], 1.0];
            let r = pen.snap([g.r[0] - 60.0, g.r[1] - 40.0, g.r[2] + 120.0, g.r[3] + 80.0], true);
            pen.out.shapes.push(Shape { clip: [-1e5, -1e5, 1e5, 1e5], ..pen.plain(r, g.clip, c, 0.0) });
        } else { pen.out.shapes.extend(&t.fills); }
        for (p, b, _) in &copy { pen.out.boxes.push(*b); pen.out.texts.push(Placed { color: [1.0, 1.0, 1.0, p.color[3].max(0.7)], ..*p }); }
        let (a1, b1) = (pen.out.shapes.len(), pen.out.texts.len());
        let n = pen.out.glasses.len();
        pen.out.glasses.push(gl);
        pen.out.steps.push(Step::Lens { shapes: a0 as u32..a1 as u32, texts: b0..b1, glass: n });
        pen.from = (a1, b1);
        let (w, h) = (gl.size[0] * gl.at[2], gl.size[1] * gl.at[2]);
        let clip = [gl.at[0] - w, gl.at[1] - h, gl.at[0] + w, gl.at[1] + h];
        for (p, b, _) in copy.iter().filter(|c| c.2 == l.sel) { pen.text(Placed { color: fade(p.color, frost), clip: clip_of(p.clip, clip), ..*p }, b[2] - b[0], b[3] - b[1]); }
    }

    /// 端の薄れ。後ろの色を上に重ねて、中身がにじんで消えるように見せる
    fn edges(&mut self, pen: &mut Pen, i: usize) {
        let st = self.l.cells[i].style.clone();
        if st.fade.iter().all(|f| f.0 == f.1) { return; }
        let g = self.geo[i];
        if !g.seen() || g.r[2] <= 0.0 { return; }
        let id = self.l.cells[i].node;
        // リールとチップは、項目そのものを薄くしてある
        if self.tree.get(id).is_some_and(|n| n.is("wheel") || n.is("chiprow")) { return; }
        let back = if self.tree.up(id, |n| n.is("gmenu")).is_some() { [20.0 / 255.0, 20.0 / 255.0, 20.0 / 255.0, 1.0] } else if self.tree.up(id, |n| n.attr("id") == Some("side")).is_some() { SIDE } else if self.tree.up(id, |n| n.is("sheet")).is_some() { PANE } else { PAGE };
        let c = fade(back, g.alpha);
        let clear = fade(back, 0.0);
        let r = g.r;
        // 端まで送ってあって、向こうに何も隠れていないなら、重ねる必要も無い
        let hidden = self.hidden(i);
        for (e, (none, full)) in st.fade.into_iter().enumerate() {
            let much = (hidden[e] / 16.0).clamp(0.0, 1.0);
            if much <= 0.0 { continue; }
            let c = fade(c, much);
            let len = if e % 2 == 0 { r[2] } else { r[3] };
            let (a, b) = (none.of(len), full.of(len));
            if b <= a { continue; }
            let (q, dir) = match e {
                0 => ([r[0], r[1], b, r[3]], true),
                1 => ([r[0], r[1], r[2], b], false),
                2 => ([r[0] + r[2] - b, r[1], b, r[3]], true),
                _ => ([r[0], r[1] + r[3] - b, r[2], b], false),
            };
            let near = e < 2;
            // 完全に消える所と、薄れていく所の境目
            let k = a / b;
            let more = if near { [k, 1.0, 0.0, dir as u8 as f32] } else { [0.0, 1.0 - k, 0.0, dir as u8 as f32] };
            let (c0, c1) = if near { (c, clear) } else { (clear, c) };
            pen.shape(Shape { c0, c1, more, ..pen.plain(pen.snap(q, true), g.clip, c, 0.0) });
        }
    }

    /// 入力欄の中：文字・選択・変換中の下線・カーソル
    fn field(&mut self, pen: &mut Pen, i: usize, st: &Style, look: &Look) {
        let id = self.l.cells[i].node;
        let g = self.geo[i];
        let Some((x, label)) = self.field_line(id) else { return };
        let s = self.s;
        let l = &self.texts.labels[label];
        let (w, h) = (l.w, l.h);
        let y = ((g.r[1] + g.r[3] * 0.5) * s - h * 0.5).round();
        let pad = (st.pad[3].px + st.border[3], st.pad[1].px + st.border[1]);
        let clip = clip_of(g.clip, [g.r[0] + pad.0 - 1.5, g.r[1], g.r[0] + g.r[2] - pad.1 + 1.5, g.r[1] + g.r[3]]);
        let mut put = |id: usize, w: f32, x: f32, c: Rgba| pen.text(Placed { id, icon: None, x: (x * s).round(), y, scale: 1.0, color: fade(c, g.alpha), clip: clip.map(|v| v * s) }, w, h);
        let mine = id == self.field_of;
        let empty = if mine { self.field.shown().is_empty() } else { self.tree.get(id).is_none_or(|n| n.value.as_deref().unwrap_or("").is_empty()) };
        if empty {
            let hint = self.tree.get(id).and_then(|n| n.attr("placeholder")).unwrap_or("").to_owned();
            if !hint.is_empty() {
                let f = crate::layout::font(st, &self.texts, &hint, s);
                let k = self.texts.get(&hint, f, crate::text::Fit::Free);
                let w = self.texts.labels[k].w;
                put(k, w, x, fade(look.color, 0.46));
            }
        } else { put(label, w, x, look.color); }
        if !mine { return; }
        let ox = (x * s).round();
        let l = &self.texts.labels[label];
        let line = |x0: f32, x1: f32, y: f32, h: f32, c: Rgba| Shape { rect: [ox + x0, y, (x1 - x0).max(1.0), h], ..pen.plain([0.0; 4], clip, fade(c, g.alpha), 0.0) };
        let (a, b) = self.field.selection();
        let mut list = Vec::new();
        if let Some((pre, at)) = &self.field.preedit {
            // 変換中の文字は下線を引き、いま変換している区切りだけ線を太くする
            let base = y + h - s;
            list.push(line(l.x_at(a), l.x_at(a + pre.len()), base, s.round(), fade(WHITE, 0.55)));
            if let Some((p0, p1)) = at && p1 > p0 { list.push(line(l.x_at(a + p0), l.x_at(a + p1), base - s, (2.0 * s).round(), BLUE)); }
        } else if a != b {
            list.push(line(l.x_at(self.shown_at(a)), l.x_at(self.shown_at(b)), y - s, h + 2.0 * s, fade(BLUE, 0.55)));
        }
        if a == b && self.blink % 1.06 < 0.53 { let cx = l.x_at(self.shown_at(self.field.shown_caret())); list.push(line(cx, cx + (1.5 * s).round(), y, h, WHITE)); }
        // 選んだ所の青は文字の下。同じ段の四角は文字より先に描かれるので、段を分けずに積む
        pen.out.shapes.extend(list);
    }
}
fn grow(r: [f32; 4], z: f32) -> [f32; 4] { [r[0] - r[2] * (z - 1.0) * 0.5, r[1] - r[3] * (z - 1.0) * 0.5, r[2] * z, r[3] * z] }
/// 青などの、色の付いた塗りか。白や灰色の塗りは、ふつうのガラスにそろえる
pub fn accent(c: Rgba) -> bool { c[3] > 0.5 && c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]) > 60.0 / 255.0 }
