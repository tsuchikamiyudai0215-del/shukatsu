//! ガラスの部品を描く係。
use super::color::{CARD, CARD_TINT, PAGE, SIDE, ViewLook, accent, fade};
use super::pen::{Pen, blank, grow};
use crate::css::{Paint, Style, over};
use crate::gfx::Shape;
use crate::glass;
use crate::page::Page;
use crate::tree::{F_SIDE, Kind};

impl Page {
    /// ガラスの部品。描いたら true
    pub(super) fn pane(&mut self, pen: &mut Pen, i: usize, k: Kind, st: &Style, look: ViewLook) -> bool {
        let g = self.geo[i];
        let c = &self.l.cells[i];
        let id = c.node;
        if g.r[2] < 2.0 || g.r[3] < 2.0 { return true; }
        let (s, ptr) = (self.s, self.pointer());
        let radius = (st.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5);
        let n = st.bend;
        // 右の板は、画面の地の上に置いてあるだけの板。後ろに何も来ない
        let side = k == Kind::Pane && self.tree.up(id, |n| n.has_flag(F_SIDE)).is_some();
        let whole = pen.snap(g.r, g.k == [1.0; 2]);
        // 右の板には影を付けない。後ろは画面の地だけなので、黒に近い地の上で影の濃さが段になり、うっすら枠に見える
        if matches!(k, Kind::Pane | Kind::Menu | Kind::Toast) && !side {
            // 影は、板より少し小さい四角を下へずらしてぼかす
            let r = [whole[0] + 10.0 * s, whole[1] + 10.0 * s, whole[2] - 20.0 * s, whole[3] - 20.0 * s];
            pen.shape(Shape { rect: r, clip: [-1e5, -1e5, 1e5, 1e5], shape: [radius * s, n, 0.0, 0.0], shadow: [if k == Kind::Toast { 28.0 } else { 56.0 } * s, 20.0 * s, 0.8 * g.alpha, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() });
        }
        // 後ろに何も無いカードは、動いているあいだだけガラスの式で描き、止まっているときは同じ見た目の四角で済ませる
        let plate = self.plates.get(&id).filter(|_| k == Kind::Card);
        let swell = plate.map_or(1.0, |p| p.zoom());
        // 色の付いたカード（記録の選考中・合格など）は、その色のガラスにする
        let stat = st.vars.contains_key("--glass-tint") && st.vars.contains_key("--stat") && look.color[3] > 0.0;
        let fill = match look.bg.first() { Some(Paint::Linear(_, p)) if stat => over(fade(p[p.len() - 1].1, CARD_TINT), PAGE), _ => CARD };
        if side || (k == Kind::Card && !plate.is_some_and(|p| p.stirred())) {
            let base = Shape { rect: whole, clip: g.clip.map(|v| v * s), shape: [radius * s, n, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() };
            pen.card(base, fade(if side { SIDE } else { fill }, g.alpha), [0.0; 4]);
            self.outline(pen, st, whole, radius * s, n, base.clip, g.alpha);
            return true;
        }
        let mut gl = match k {
            Kind::Chips => return true,
            Kind::Pane => glass::pane(g.r, self.size, radius, st.squircle, s, glass::PANE),
            Kind::Menu => glass::pane(g.r, self.size, radius, st.squircle, s, glass::MENU),
            // 今のアプリのガラスと同じく、端は半円にする
            Kind::Toast => glass::pane(g.r, self.size, radius, false, s, glass::TOAST),
            Kind::Badge => glass::pane(g.r, self.size, radius, st.squircle, s, glass::BADGE),
            Kind::Card => glass::card(grow(g.r, swell), radius * swell, st.squircle, [fill[0], fill[1], fill[2]], s),
            _ => {
                let Some(p) = self.plates.get(&id) else { return false };
                let mut o = p.glass(s, ptr);
                let bg = look.bg.iter().find_map(|b| if let Paint::Color(c) = b { Some(*c) } else { None });
                if matches!(k, Kind::Button) && let Some(c) = bg && accent(c) { glass::tinted(&mut o, [c[0], c[1], c[2]]); }
                o
            }
        };
        if let Some(p) = plate { p.light(&mut gl); }
        gl.fade[0] = g.alpha;
        gl.clip = g.clip.map(|v| v * s);
        let uses_aim = !matches!(k, Kind::Chips | Kind::Pane | Kind::Menu | Kind::Toast | Kind::Badge | Kind::Card);
        let gl_idx = pen.out.glasses.len();
        pen.glass(gl);
        if uses_aim { self.aim_slots.push(gl_idx); }
        self.outline(pen, st, whole, radius * s, n, g.clip.map(|v| v * s), g.alpha);
        true
    }
}
