//! ロゴ・印・QR を置く係。
use super::color::{ViewLook, WHITE, fade};
use super::pen::Pen;
use crate::css::Style;
use crate::gfx::Pic;
use crate::page::Page;
use crate::text::Placed;
use crate::tree::{F_MUTED, F_ROW};

impl Page {
    /// 会社のロゴ
    pub(super) fn logo(&mut self, pen: &mut Pen, i: usize) {
        let (g, node) = (self.geo[i], self.l.cells[i].node);
        let r = g.r;
        let Some(id) = self.tree.get(node).and_then(|n| n.attr("src")).and_then(|u| self.pic_ids.get(u)).copied() else { return };
        let (hole, round) = self.hole(i);
        let gray = self.tree.up(node, |n| n.flags & (F_ROW | F_MUTED) == F_ROW | F_MUTED).is_some();
        let (w, h) = self.art.pics[id as usize].dimensions();
        let k = (r[2] / w as f32).min(r[3] / h as f32);
        let (w, h) = (w as f32 * k, h as f32 * k);
        let s = self.s;
        // 出す点の数ちょうどに縮めた写しを、画面の点にそろえて置く。ふくらんでいるあいだも、元の大きさの写しを使う
        let fine = (w / g.k[0].max(0.01) * s).round().max(1.0);
        let mut q = [r[0] + (r[2] - w) * 0.5, r[1] + (r[3] - h) * 0.5, w, h].map(|v| v * s);
        if (g.k[0] - 1.0).abs() < 1e-3 { q = [q[0].round(), q[1].round(), fine, (h * s).round().max(1.0)]; }
        pen.pic(id, Pic { rect: q, clip: g.clip.map(|v| v * s), hole: hole.map(|v| v * s), more: [g.alpha, if gray { 1.0 } else { 0.0 }, round * s, fine] });
    }
    /// QR。1色の印ではなく白と黒の絵なので、画面の点にそろえた画像にして置く
    pub(super) fn qr(&mut self, pen: &mut Pen, i: usize) {
        let g = self.geo[i];
        let q = pen.snap(g.r, true);
        let Some(id) = self.code(self.l.cells[i].node, q[2] as u32, q[3] as u32) else { return };
        let round = self.hole(i).1;
        pen.pic(id, Pic { rect: q, clip: g.clip.map(|v| v * self.s), hole: q, more: [g.alpha, 0.0, round * self.s, 0.0] });
    }
    /// 1色の印
    pub(super) fn mark(&mut self, pen: &mut Pen, i: usize, look: ViewLook) {
        let (g, node) = (self.geo[i], self.l.cells[i].node);
        let r = g.r;
        let (id, tinted) = self.icon(node, g.rot);
        let q = [r[0] * self.s, r[1] * self.s, r[2] * self.s, r[3] * self.s];
        let c = fade(if tinted { look.color } else { WHITE }, g.alpha);
        pen.text(Placed { id: 0, icon: Some((id, q[2], q[3])), x: q[0], y: q[1], scale: 1.0, color: c, clip: g.clip.map(|v| v * self.s) }, q[2], q[3]);
    }
    /// 四角の2辺を回して作った「開く印」。四角は回して描けないので、線の絵にする
    pub(super) fn arrow(&mut self, pen: &mut Pen, i: usize, st: &Style) {
        let g = self.geo[i];
        let id = self.chevron(g.rot);
        let s = self.s;
        let (x, y, q) = ((g.r[0] + g.r[2] * 0.5 - 9.0) * s, (g.r[1] + g.r[3] * 0.5 - 9.0) * s, 18.0 * s);
        pen.text(Placed { id: 0, icon: Some((id, q, q)), x: x.round(), y: y.round(), scale: 1.0, color: fade(st.border_color[1], g.alpha), clip: g.clip.map(|v| v * s) }, q, q);
    }
    /// 画像を切り抜く形。外の箱（ロゴの丸い下地・QR の白い板）と、その角の丸み
    fn hole(&self, i: usize) -> ([f32; 4], f32) {
        let up = self.l.cells[i].parent;
        let (c, g) = (&self.l.cells[up], &self.geo[up]);
        (g.r, (c.style.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5))
    }
}
