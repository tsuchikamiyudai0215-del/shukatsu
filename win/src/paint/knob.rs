//! つまみを描く係：切り替えのつまみと、タブ・チップのすべるつまみ。
use super::Track;
use super::color::{MUTED, PICKED, WHITE, fade, tinted};
use super::pen::{Pen, grow};
use crate::gfx::{Shape, Step};
use crate::glass;
use crate::page::{Page, clip_of};
use crate::text::Placed;
use crate::tree::Kind;

impl Page {
    /// 切り替えのつまみ。押しているあいだと動いているあいだは、ふくらんで透明なガラスになる。描いたら true
    pub(super) fn switch(&mut self, pen: &mut Pen, i: usize) -> bool {
        let g = self.geo[i];
        let c = &self.l.cells[i];
        if c.pseudo != 2 { return false; }
        let Some((p, _)) = self.knobs.get(&c.node).filter(|k| k.0.x > 0.01) else { return false };
        let k = p.x.clamp(0.0, 1.1);
        let q = grow(g.r, 1.0 + 0.42 * k);
        let mut gl = glass::knob(q, k, self.s, self.pointer());
        gl.fade[0] = g.alpha;
        gl.clip = g.clip.map(|v| v * self.s);
        let idx = pen.out.glasses.len();
        pen.glass(gl);
        self.aim_slots.push(idx);
        true
    }
    /// つまみが止まっているときの平らな板。文字より下に描く
    pub(super) fn under_lens(&mut self, pen: &mut Pen, i: usize) {
        let g = self.geo[i];
        let id = self.l.cells[i].node;
        let Some(l) = self.lenses.get(&id) else { return };
        if l.opts.is_empty() || l.row[1] <= 0.0 { return; }
        if let Some((cx, w, a)) = l.flat() {
            let z = self.plates.get(&id).map_or(1.0, |p| p.zoom());
            let (mx, my) = (g.r[2] * 0.5, g.r[3] * 0.5);
            let (h, x, y) = (l.row[1], g.r[0] + mx + (cx - mx) * z, g.r[1] + my + (l.row[0] - my) * z);
            let r = pen.snap([x - w * 0.5 * z, y - h * 0.5 * z, w * z, h * z], z == 1.0);
            if self.plates.get(&id).is_some_and(|p| p.clear()) {
                let mut gl = glass::chosen(r.map(|v| v / self.s), self.s);
                gl.fade = [a * g.alpha, 0.0, 0.0, 0.0];
                gl.clip = g.clip.map(|v| v * self.s);
                return pen.glass(gl);
            }
            let sh = pen.plain(r, g.clip, fade(PICKED, a * g.alpha), h * 0.5 * z);
            pen.shape(sh);
        }
    }
    /// すべっているつまみ。下の文字を曲げて見せ、その上に選んだ文字を薄く重ねる
    pub(super) fn lens(&mut self, pen: &mut Pen, t: Track, i: usize) {
        let g = self.geo[i];
        let Some(l) = self.lenses.get(&t.host) else { return };
        if t.items.is_empty() || !l.moving() { return; }
        let z = self.plates.get(&t.host).map_or(1.0, |p| p.zoom());
        let Some(mut gl) = l.glass((g.r[0], g.r[1]), (g.r[0] + g.r[2] * 0.5, g.r[1] + g.r[3] * 0.5), z, self.s, self.pointer()) else { return };
        gl.fade = [g.alpha * l.solid(), 0.0, 0.0, 0.0];
        gl.clip = g.clip.map(|v| v * self.s);
        let frost = l.frost();
        // 透けるバーの文字は、選んでいなくても白のまま
        let rest = if self.plates.get(&t.host).is_some_and(|p| p.clear()) { WHITE } else { MUTED };
        let mut copy: Vec<(Placed, [f32; 4], u32)> = Vec::new();
        // 横に送られて見えない項目は並びに入っていない。番号で数えるとずれるので、要素そのもので照らし合わせる
        let all = self.choices(t.host);
        let chosen = all.get(l.sel).copied().unwrap_or(0);
        // 行き先でない項目のうち、つまみの中にくっきり重ねる物とその濃さ
        let over: Vec<(u32, f32)> = all.iter().enumerate().map(|(i, id)| (*id, l.passing(i))).filter(|v| v.1 > 0.0).collect();
        let veil = l.veil;
        for it in &t.items {
            for k in it.1..it.2 {
                copy.push((pen.out.texts[k], pen.out.boxes[k], it.0));
                // 動いているあいだ、下の文字は選ばれていない色に戻す。社数の青や黄色はそのまま残す
                if it.0 == chosen { let c = &mut pen.out.texts[k].color; if !tinted(*c) { *c = [rest[0], rest[1], rest[2], c[3]]; }
                    // 薄くなっていくつまみから下の文字が透けると、上の文字と重なって太く見える
                    if l.melting() { c[3] = 0.0; } }
                // 楕円から移しているあいだは、元の項目も同じ。重ねている分だけ下を薄くする
                if veil && let Some((_, a)) = over.iter().find(|v| v.0 == it.0) { pen.out.texts[k].color[3] *= 1.0 - a; }
            }
        }
        pen.cut();
        let (a0, b0) = (pen.out.shapes.len(), pen.out.texts.len());
        if t.fills.is_empty() || matches!(self.l.cells[i].node_kind, Some(Kind::Bar)) {
            // つまみは溝の色だけを透かす。板の光まで透かすと、選んだ文字が読みにくくなる
            let c = [l.track[0], l.track[1], l.track[2], 1.0];
            let r = pen.snap([g.r[0] - 60.0, g.r[1] - 40.0, g.r[2] + 120.0, g.r[3] + 80.0], true);
            pen.out.shapes.push(Shape { clip: [-1e5, -1e5, 1e5, 1e5], ..pen.plain(r, g.clip, c, 0.0) });
        } else { pen.out.shapes.extend(&t.fills); }
        for (p, b, _) in &copy { pen.out.boxes.push(*b); pen.out.texts.push(Placed { color: if tinted(p.color) { p.color } else { [1.0, 1.0, 1.0, p.color[3].max(0.7)] }, ..*p }); }
        let (a1, b1) = (pen.out.shapes.len(), pen.out.texts.len());
        let n = pen.out.glasses.len();
        pen.out.glasses.push(gl);
        pen.out.steps.push(Step::Lens { shapes: a0 as u32..a1 as u32, texts: b0..b1, glass: n });
        pen.from = (a1, b1, pen.out.pics.len());
        let (w, h) = (gl.size[0] * gl.at[2], gl.size[1] * gl.at[2]);
        let clip = [gl.at[0] - w, gl.at[1] - h, gl.at[0] + w, gl.at[1] + h];
        for (p, b, _) in copy.iter().filter(|c| c.2 == chosen) { pen.text(Placed { color: fade(p.color, frost), clip: clip_of(p.clip, clip), ..*p }, b[2] - b[0], b[3] - b[1]); }
        for (id, a) in over {
            // 選ばれていない色へもう変わり始めているので、つまみの中と同じ白で描く
            for (p, b, _) in copy.iter().filter(|c| c.2 == id) {
                let c = if tinted(p.color) { p.color } else { [1.0, 1.0, 1.0, p.color[3]] };
                pen.text(Placed { color: fade(c, a), clip: clip_of(p.clip, clip), ..*p }, b[2] - b[0], b[3] - b[1]);
            }
        }
    }
}
