//! 画面（page.rs）を、GPU が描ける四角・文字・ガラスの列に直す係。
//!   paint/pen.rs    筆。重なりの段に分けながら積む
//!   paint/color.rs  決まった色と、色の計算
//!   paint/body.rs   ふつうの箱（地の色・影・縁）
//!   paint/pane.rs   ガラスの部品
//!   paint/knob.rs   つまみ（切り替え・すべるつまみ）
//!   paint/edge.rs   端の薄れと、貼り付くボタンの幕
//!   paint/words.rs  文字
//!   paint/field.rs  入力欄の中
//!   paint/art.rs    ロゴ・印・QR
mod art;
mod body;
mod color;
mod edge;
mod field;
mod knob;
mod pane;
mod pen;
mod words;

use crate::gfx::{Scene, Shape};
use crate::layout::What;
use crate::page::{Op, Page};
use crate::tree::{F_CRISP_SVG, F_TAB_OR_RADIO};
pub use color::PAGE;
use color::ViewLook;
use pen::Pen;

/// すべるつまみ1つ分の、項目の文字がどこに積まれたか
struct Track { host: u32, items: Vec<(u32, usize, usize)>, fills: Vec<Shape> }

impl Page {
    /// いまの画面を組み立てる
    pub fn paint(&mut self, scene: &mut Scene) {
        self.ready();
        // 位置・見た目・動きが変わらずポインタ座標だけが変わったコマは、ガラスの光の向き（aim）だけを差し替えて Scene 全体を再利用する
        if !self.scene_dirty && self.scene_ver != 0 && scene.ver == self.scene_ver { return self.turn(scene); }
        scene.clear();
        self.aim_slots.clear();
        let mut pen = Pen::new(scene, self.s);
        let mut tracks: Vec<Track> = Vec::new();
        // ぼけながら消えている途中の要素と、その控えの番号
        let mut hazy: Option<(u32, usize)> = None;
        let order = std::mem::take(&mut self.order);
        let edge = self.size;
        for op in &order {
            let i = match *op { Op::Draw(i) | Op::After(i) => i };
            let g = self.geo[i];
            let (node, pseudo, flags, node_kind) = {
                let c = &self.l.cells[i];
                (c.node, c.pseudo, c.node_flags, c.node_kind)
            };
            if let Op::After(_) = op {
                if pseudo != 0 { continue; }
                if let Some(t) = tracks.last_mut() && let Some(it) = t.items.last_mut() && it.0 == node { it.2 = pen.out.texts.len(); }
                if tracks.last().is_some_and(|t| t.host == node) { let t = tracks.pop().unwrap(); self.lens(&mut pen, t, i); }
                self.edges(&mut pen, i);
                if let Some((_, n)) = hazy.take_if(|h| h.0 == node) { pen.hazed(n); }
                continue;
            }
            let r = g.r;
            pen.end = g.chips.then_some(g.clip[2] * self.s);
            pen.top = g.top.map(|[a, b, m]| [a * self.s, b * self.s, m]);
            // 見えていない箱は組み立てない。何社あっても重さが変わらないようにする
            let far = r[0] > edge.0 + 60.0 || r[1] > edge.1 + 60.0 || r[0] + r[2] < -60.0 || r[1] + r[3] < -60.0;
            if !g.seen() || far || !(self.l.cells[i].style.shown || g.keep) {
                // 見えない板でも、つまみの記録は始めと終わりをそろえておく
                if pseudo == 0 && self.lenses.contains_key(&node) { tracks.push(Track { host: node, items: Vec::new(), fills: Vec::new() }); }
                continue;
            }
            let style = self.l.cells[i].style.clone();
            let anim = if pseudo == 9 { self.look(node, 0).cloned() } else { self.look(node, pseudo).cloned() };
            if pseudo == 0 && hazy.is_none() && let Some(l) = &anim && l.blur > 0.05 { hazy = Some((node, pen.hold(r, l.blur))); }
            let look = ViewLook::new(&style, anim.as_ref());
            enum Tag { Text, Img, Svg, Box, Field }
            let tag = match &self.l.cells[i].what { What::Text(_) => Tag::Text, What::Img => Tag::Img, What::Svg => Tag::Svg, What::Box => Tag::Box, What::Field => Tag::Field };
            match tag {
                Tag::Text => self.words(&mut pen, i, &style, look),
                Tag::Img => self.logo(&mut pen, i),
                Tag::Svg if flags & F_CRISP_SVG != 0 => self.qr(&mut pen, i),
                Tag::Svg => self.mark(&mut pen, i, look),
                // 文字と小さな箱をまとめるために足した箱。地の色や縁は、元の要素が描いている
                Tag::Box if pseudo == 9 => {}
                what => {
                    let glassy = if pseudo == 0 { node_kind } else { None };
                    if let Some(t) = tracks.last_mut() && pseudo == 0 && flags & F_TAB_OR_RADIO != 0 {
                        let n = pen.out.texts.len();
                        t.items.push((node, n, n));
                    }
                    match glassy {
                        Some(k) if self.pane(&mut pen, i, k, &style, look) => {}
                        _ => self.body(&mut pen, i, &style, look, tracks.last_mut()),
                    }
                    if pseudo == 0 && self.lenses.contains_key(&node) { tracks.push(Track { host: node, items: Vec::new(), fills: Vec::new() }); self.under_lens(&mut pen, i); }
                    if matches!(what, Tag::Field) { self.field(&mut pen, i, &style, look); }
                }
            }
        }
        self.order = order;
        pen.cut();
        self.scene_ver += 1;
        scene.ver = self.scene_ver;
        self.scene_dirty = false;
    }

    /// ガラスの光の向きだけを、いまのマウスの位置に合わせる
    fn turn(&self, scene: &mut Scene) {
        let ptr = self.pointer();
        for &gi in &self.aim_slots {
            let g = &mut scene.glasses[gi];
            let (dx, dy) = (ptr.x - g.at[0], ptr.y - g.at[1]);
            let d = dx.hypot(dy);
            if ptr.mix > 0.0 && d > 0.5 {
                g.aim[0] = dx / d;
                g.aim[1] = dy / d;
                g.aim[2] = ptr.mix;
            } else {
                g.aim[0] = 0.0;
                g.aim[1] = -1.0;
                g.aim[2] = ptr.mix;
            }
        }
        scene.aim_only = true;
    }
}
