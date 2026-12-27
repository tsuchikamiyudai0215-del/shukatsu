//! 入力欄の中を描く係。
use super::color::{BLUE, ViewLook, WHITE, fade};
use super::pen::Pen;
use crate::css::{Rgba, Style};
use crate::gfx::Shape;
use crate::page::{Page, clip_of};
use crate::text::Placed;

impl Page {
    /// 入力欄の中：文字・選択・変換中の下線・カーソル
    pub(super) fn field(&mut self, pen: &mut Pen, i: usize, st: &Style, look: ViewLook) {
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
