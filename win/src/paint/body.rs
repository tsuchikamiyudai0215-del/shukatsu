//! ふつうの箱を描く係：影・地の色・縁・押した光。
use super::color::{SIDE, ViewLook, fade, flat};
use super::pen::{Pen, blank};
use super::Track;
use crate::css::{Flow, Paint, Style};
use crate::gfx::Shape;
use crate::glass;
use crate::page::{Page, clip_of};
use crate::tree::{F_CARD, F_ON, F_ROW, F_SIDE};

/// 画面の点に直した置き場所と、角の丸みと曲がり方、濃さ。base は、これから塗り分ける元の四角
#[derive(Clone, Copy)]
struct Spot { rect: [f32; 4], radius: f32, n: f32, a: f32, base: Shape, /* 縁の内側の四角。塗りと内側の線はここに描く */ core: Shape }

impl Page {
    /// ふつうの箱：地の色・縁・影・押した光
    pub(super) fn body(&mut self, pen: &mut Pen, i: usize, st: &Style, look: ViewLook, track: Option<&mut Track>) {
        let g = self.geo[i];
        if g.rot != 0.0 && self.l.cells[i].pseudo != 0 && st.border[1] > 0.0 && st.border[2] > 0.0 && st.border[0] == 0.0 { return self.arrow(pen, i, st); }
        if self.switch(pen, i) { return; }
        let c = &self.l.cells[i];
        if g.r[2] <= 0.0 || g.r[3] <= 0.0 { return; }
        if c.pseudo == 1 && self.tree.get(c.node).is_some_and(|n| n.is("primary")) { return self.veil(pen, i); }
        let s = self.s;
        let whole = g.k == [1.0; 2] && g.rot == 0.0;
        let rect = pen.snap(g.r, whole);
        let clip = g.clip.map(|v| v * s);
        let radius = (st.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5) * s;
        let n = st.bend;
        let row = c.pseudo == 0 && c.node_flags & F_ROW != 0;
        let mut base = Shape { rect, clip, shape: [radius, n, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() };
        // 棒グラフのように、角の丸い箱の中を塗り分けるとき
        if radius == 0.0 && let Some(up) = self.l.cells.get(c.parent) && up.style.over == [Flow::Clip; 2] && look.bg.iter().all(|p| matches!(p, Paint::Color(_))) {
            let h = &self.geo[c.parent];
            let round = up.style.radius.of(up.r[2].min(up.r[3])) * h.k[0];
            if round > 0.0 && h.rot == 0.0 { base = Pen::inside(base, Shape { rect: pen.snap(h.r, h.k == [1.0; 2]), shape: [round.min(h.r[2].min(h.r[3]) * 0.5) * s, up.style.bend, 0.0, 0.0], ..base }); }
        }
        let a = g.alpha;
        // 会社を選ぶ前の右の板も、選んだあとと同じカードにする
        let empty = c.pseudo == 0 && c.node_flags & F_SIDE != 0 && self.tree.get(c.node).is_some_and(|n| !n.kids.iter().any(|k| self.tree.get(*k).is_some_and(|k| k.has_flag(F_CARD))));
        if row || empty {
            let glow = self.glow(c.node, rect);
            let f = if empty { SIDE } else { flat(look.bg) };
            pen.card(base, fade(f, a), glow);
            return self.outline(pen, st, rect, radius, n, clip, a);
        }
        let on = c.node_flags & F_ON != 0;

        let b = st.border;
        let even = b[0] > 0.0 && b.iter().all(|v| *v == b[0]);
        // ブラウザは、縁の太さを画面の点の数に切り捨ててから、その内側に塗りと線を置く。同じにしないと、縁の分だけ部品が大きく見える
        let e = if even { (b[0] * s).floor().max(1.0) * g.k[0] } else { 0.0 };
        let core = Shape { rect: [rect[0] + e, rect[1] + e, (rect[2] - 2.0 * e).max(0.0), (rect[3] - 2.0 * e).max(0.0)], shape: [(radius - e).max(0.0), n, 0.0, 0.0], ..base };
        let at = Spot { rect, radius, n, a, base, core };
        shadows(pen, look, at);
        let mut layers = std::mem::take(&mut pen.layers);
        layers.clear();
        fills(&mut layers, look, Spot { base: if st.bg_in { core } else { base }, ..at }, c.r[3]);
        rims(pen, &mut layers, st, look, at, g.k[0], even);
        if c.pseudo == 0 && !self.press.is_empty() && self.press.iter().any(|p| p.0 == c.node) {
            if layers.is_empty() { layers.push(base); }
            layers.last_mut().unwrap().glow = self.glow(c.node, rect);
        }
        // つまみの下になる項目は、地の色をつまみの側で描く
        if let Some(t) = track && t.items.last().is_some_and(|x| x.0 == c.node) && c.pseudo == 0 {
            t.fills.extend(layers.iter().copied());
            if on && !self.lenses.get(&t.host).is_some_and(|l| l.moving()) { layers.clear(); }
        }
        // 途中まで送ったカードは、見える範囲の端で一直線に切れる。そのままだと角が四角く見えるので、範囲の四隅を丸く切る
        if let Some((q, r)) = g.round { for l in layers.iter_mut().filter(|l| l.clip == clip) { (l.clip, l.more[2]) = (q.map(|v| v * s), r * s); } }
        for &l in &layers { pen.shape(l); }
        pen.layers = layers;
        if !even || st.dotted { lines(pen, st, look, at, even); }
        self.outline(pen, st, rect, radius, n, clip, a);
    }
    /// 押した所から広がる光（x, y, 半径, 強さ）
    pub(super) fn glow(&self, id: u32, rect: [f32; 4]) -> [f32; 4] {
        let Some(p) = self.press.iter().rev().find(|p| p.0 == id) else { return [0.0; 4] };
        let k = p.3 / 0.72;
        let grow = 0.15 + 0.85 * (1.0 - (1.0 - k).powi(3));
        let e = if k < 0.18 { k / 0.18 } else if k < 0.55 { glass::lerp(1.0, 0.75, (k - 0.18) / 0.37) } else { 0.75 * (1.0 - (k - 0.55) / 0.45) };
        [rect[0] + p.1 * self.s, rect[1] + p.2 * self.s, 210.0 * grow * self.s, 0.30 * e]
    }
    pub(super) fn outline(&self, pen: &mut Pen, st: &Style, r: [f32; 4], radius: f32, n: f32, clip: [f32; 4], a: f32) {
        let (w, off, c) = st.outline;
        if w <= 0.0 || c[3] <= 0.0 { return; }
        let e = (w + off) * self.s;
        let big = [clip[0] - e, clip[1] - e, clip[2] + e, clip[3] + e];
        pen.shape(Shape { rect: [r[0] - e, r[1] - e, r[2] + 2.0 * e, r[3] + 2.0 * e], clip: big, shape: [radius + e, n, 0.0, 0.0], shadow: [0.0, 0.0, 0.0, w * self.s], edge: fade(c, a), more: [0.0, 1.0, 0.0, 0.0], ..blank() });
    }
}
/// 影は、板そのものの外側だけに出る
fn shadows(pen: &mut Pen, look: ViewLook, at: Spot) {
    let Spot { rect, radius, n, a, base, .. } = at;
    let s = pen.s;
    for sh in look.shadow.iter().filter(|x| !x.inset && x.color[3] > 0.0) {
        let e = sh.spread * s;
        let r = [rect[0] - e, rect[1] - e, rect[2] + 2.0 * e, rect[3] + 2.0 * e];
        if r[2] <= 0.0 || r[3] <= 0.0 { continue; }
        // ぼかさずに広げただけの影は、周りを囲む色の輪（進み具合の今の点・入力中の欄）
        if sh.blur == 0.0 && sh.x == 0.0 && sh.y == 0.0 && e > 0.0 {
            pen.shape(Shape { rect: r, shape: [radius + e, n, 0.0, 0.0], shadow: [0.0, 0.0, 0.0, e], edge: fade(sh.color, a), ..base });
            continue;
        }
        pen.shape(Shape { rect: r, shape: [(radius + e).max(0.0), n, 0.0, 0.0], shadow: [(sh.blur * s).max(0.5), sh.y * s, sh.color[3] * a, 0.0], ..base });
    }
}
/// 塗り。下の層から順に積む。tall は、箱の高さ（CSS の px）
fn fills(layers: &mut Vec<Shape>, look: ViewLook, at: Spot, tall: f32) {
    let Spot { a, base, .. } = at;
    let (rect, clip) = (base.rect, base.clip);
    for p in look.bg.iter().rev() {
        match p {
            Paint::Color(c) => layers.push(Shape { c0: fade(*c, a), c1: fade(*c, a), ..base }),
            Paint::Linear(_, stops) => {
                let at = |l: crate::css::Len| l.of(tall) / tall.max(0.01);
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
}
/// 縁の輪・上の辺の光・上下の細い線。同じ四角に重ねて描けるものは1つにまとめる。even は、4辺の縁が同じ太さか
fn rims(pen: &mut Pen, layers: &mut Vec<Shape>, st: &Style, look: ViewLook, at: Spot, zoom: f32, even: bool) {
    let Spot { rect, a, base, core, .. } = at;
    let s = pen.s;
    let mut rings = std::mem::take(&mut pen.rings);
    rings.clear();
    let (mut top, mut hair) = (0.0, 0.0);
    for sh in look.shadow.iter().filter(|x| x.inset && x.color[3] > 0.0) {
        // 広がりがマイナスの内側の影は、app.css の --hair（上下の辺だけの細い線）
        if sh.spread < 0.0 { hair = glass::HAIR; } else if sh.spread > 0.0 { rings.push(((sh.spread * s).max(0.5), sh.color)); } else if sh.x != 0.0 { pen.shape(Shape { rect: [rect[0], rect[1], sh.x.abs() * s, rect[3]], c0: fade(sh.color, a), c1: fade(sh.color, a), ..base }); } else if sh.color[0] > 0.5 { top = sh.color[3]; } else {
            // 暗い影は、溝のへこみ（「引いて削除」）。上の辺の光は白でしか描けないので、一緒にすると白く太い線になる。上から薄れる影を重ねる
            layers.push(Shape { c0: fade(sh.color, a), c1: fade(sh.color, 0.0), more: [0.0, (sh.y + sh.blur) * s / core.rect[3].max(0.01), 0.0, 0.0], ..core });
        }
    }
    let b = st.border;
    if even && look.edge[3] > 0.0 && !st.dotted {
        rings.push(((b[0] * s * zoom).max(1.0), look.edge));
        // 開いている欄の青など、色の付いた縁の上には白い線を重ねない。色が付くにつれて消す
        hair *= 1.0 - look.edge[3];
    }
    // 内側の影（上の辺の光・上下の細い線）は縁の内側、色の付いた縁は外側の四角に描く
    if top > 0.0 || hair > 0.0 {
        if layers.last().is_none_or(|l| l.rect != core.rect) { layers.push(core); }
        let l = layers.last_mut().unwrap();
        (l.shape[2], l.shape[3]) = (top * a, hair * a);
    }
    for (w, c) in &rings {
        match layers.last_mut() {
            Some(l) if l.rect == base.rect && l.shadow[3] == 0.0 => { l.shadow[3] = *w; l.edge = fade(*c, a); }
            _ => layers.push(Shape { shadow: [0.0, 0.0, 0.0, *w], edge: fade(*c, a), ..base }),
        }
    }
    pen.rings = rings;
}
/// 辺ごとに太さの違う縁や、点線の縁
fn lines(pen: &mut Pen, st: &Style, look: ViewLook, at: Spot, even: bool) {
    let Spot { rect, a, base, .. } = at;
    let s = pen.s;
    let b = st.border;
        for (e, w) in b.into_iter().enumerate() {
            let col = fade(if even { look.edge } else { st.border_color[e] }, a);
            if w <= 0.0 || !st.border_on[e] || col[3] <= 0.0 { continue; }
            let t = (w * s).max(1.0).round();
            let r = match e { 0 => [rect[0], rect[1], rect[2], t], 1 => [rect[0] + rect[2] - t, rect[1], t, rect[3]], 2 => [rect[0], rect[1] + rect[3] - t, rect[2], t], _ => [rect[0], rect[1], t, rect[3]] };
            let col = if st.dotted { fade(col, 0.55) } else { col };
            pen.shape(Shape { rect: r, shape: [0.0, 2.0, 0.0, 0.0], c0: col, c1: col, ..base });
        }
}
