//! 文字を描く係。
use super::color::{ViewLook, fade};
use super::pen::Pen;
use crate::css::{Align, Rgba, Style, White};
use crate::page::{Page, mix};
use crate::text::Placed;

impl Page {
    /// 文字
    pub(super) fn words(&mut self, pen: &mut Pen, i: usize, style: &Style, look: ViewLook) {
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
        // 文字の上を流れる光の帯。文字は1つの色でしか描けないので、縦に細く切って、帯のかかる所だけ色を変える
        if let Some(stops) = &style.sheen && let Some(&host) = self.l.of.get(&c.node) {
            let b = self.geo[host].r;
            // 塗りは箱の3倍の幅（app.css の 300%）。置く位置 p は、100% で右の端どうし、0% で左の端どうしがそろう
            let (left, wide) = ((b[0] - 2.0 * b[2] * look.sheen) * s, 3.0 * b[2] * s);
            let at = |x: f32| {
                let t = (x - left) / wide;
                let i = stops.partition_point(|a| a.0 <= t);
                if i == 0 { stops[0].1 } else if i == stops.len() { stops[i - 1].1 } else { let (a, b) = (stops[i - 1], stops[i]); mix(a.1, b.1, (t - a.0) / (b.0 - a.0).max(1e-6)) }
            };
            let (mut from, end) = (x.floor(), (x + w).ceil());
            while from < end {
                // 同じ色が続く所は、まとめて1回で描く
                let color = at(from + 2.0);
                let mut to = from + 4.0;
                while to < end && at(to + 2.0) == color { to += 4.0; }
                let cut = [clip[0].max(from), clip[1], clip[2].min(to), clip[3]];
                if cut[2] > cut[0] { pen.text(Placed { id: label, clip: cut, ..put(0.0, color) }, w, h); }
                from = to;
            }
            return;
        }
        pen.text(Placed { id: label, ..put(0.0, look.color) }, w, h);
    }
}
