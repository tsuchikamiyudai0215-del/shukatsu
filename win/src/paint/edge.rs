//! 端の薄れと、下に貼り付くボタンの後ろの幕を描く係。
use super::color::{PAGE, PANE, SIDE, fade};
use super::pen::Pen;
use crate::css::Rgba;
use crate::gfx::Shape;
use crate::page::{Page, clip_of};
use crate::tree::{F_CHIPROW, F_GMENU, F_SHEET, F_SIDE, F_WHEEL};

impl Page {
    /// 部品が乗っている板の色
    fn back(&self, id: u32) -> Rgba {
        if self.tree.up(id, |n| n.has_flag(F_GMENU)).is_some() { [20.0 / 255.0, 20.0 / 255.0, 20.0 / 255.0, 1.0] } else if self.tree.up(id, |n| n.has_flag(F_SIDE)).is_some() { SIDE } else if self.tree.up(id, |n| n.has_flag(F_SHEET)).is_some() { PANE } else { PAGE }
    }

    /// 下に貼り付くボタンの後ろの幕。中身をボタンの手前で消す。
    /// 途中で終わったり板と色が違ったりすると四角の縁が見えるので、板と同じ色で、板の丸い角に沿って下の端まで塗る
    pub(super) fn veil(&self, pen: &mut Pen, i: usize) {
        let (c, g) = (&self.l.cells[i], &self.geo[i]);
        let (s, col) = (self.s, fade(self.back(c.node), g.alpha));
        let y = (g.r[1] * s).round();
        let mid = y + (18.0 * g.k[1] * s).round();
        let mut up = c.parent;
        while let Some(p) = self.l.cells.get(up) {
            if p.pseudo == 0 && self.tree.get(p.node).is_some_and(|n| n.is("card")) {
                let h = &self.geo[up];
                let round = (p.style.radius.of(p.r[2].min(p.r[3])) * h.k[0]).min(h.r[2].min(h.r[3]) * 0.5);
                // 板の縁の細い線は隠さない
                let e = 1.0;
                let r = [h.r[0] + e, h.r[1] + e, h.r[2] - 2.0 * e, h.r[3] - 2.0 * e].map(|v| v * s);
                let base = pen.plain([0.0; 4], [r[0] / s, g.clip[1], (r[0] + r[2]) / s, g.clip[3]], col, 0.0);
                pen.shape(Shape { rect: [r[0], y, r[2], mid - y], c0: fade(col, 0.0), ..base });
                return pen.shape(Shape { rect: r, shape: [(round - e).max(0.0) * s, p.style.bend, 0.0, 0.0], clip: clip_of(base.clip, [r[0], mid, r[0] + r[2], r[1] + r[3]]), ..base });
            }
            up = p.parent;
        }
    }

    /// 端の薄れ。後ろの色を上に重ねて、中身がにじんで消えるように見せる
    pub(super) fn edges(&mut self, pen: &mut Pen, i: usize) {
        let fade_spec = self.l.cells[i].style.fade;
        if fade_spec.iter().all(|f| f.0 == f.1) { return; }
        let g = self.geo[i];
        if !g.seen() || g.r[2] <= 0.0 { return; }
        let c = &self.l.cells[i];
        // リールとチップは、項目そのものを薄くしてある
        if c.node_flags & (F_WHEEL | F_CHIPROW) != 0 { return; }
        let id = c.node;
        let back = self.back(id);
        let c = fade(back, g.alpha);
        let clear = fade(back, 0.0);
        let r = g.r;
        // 端まで送ってあって、向こうに何も隠れていないなら、重ねる必要も無い
        let hidden = self.hidden(i);
        for (e, (none, full)) in fade_spec.into_iter().enumerate() {
            let much = (hidden[e] / 16.0).clamp(0.0, 1.0);
            // 上の端は、中の物を1つずつ薄くしてある（Pen の tops）
            if much <= 0.0 || e == 1 { continue; }
            let c = fade(c, much);
            let len = if e % 2 == 0 { r[2] } else { r[3] };
            let (a, b) = (none.of(len), full.of(len));
            if b <= a { continue; }
            let (q, dir) = match e {
                0 => ([r[0], r[1], b, r[3]], true),
                2 => ([r[0] + r[2] - b, r[1], b, r[3]], true),
                _ => ([r[0], r[1] + r[3] - b, r[2], b], false),
            };
            let near = e == 0;
            // 完全に消える所と、薄れていく所の境目
            let k = a / b;
            let more = if near { [k, 1.0, 0.0, dir as u8 as f32] } else { [0.0, 1.0 - k, 0.0, dir as u8 as f32] };
            let (c0, c1) = if near { (c, clear) } else { (clear, c) };
            pen.shape(Shape { c0, c1, more, ..pen.plain(pen.snap(q, true), g.clip, c, 0.0) });
        }
    }
}
