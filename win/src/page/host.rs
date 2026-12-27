//! 画面のコード（JavaScript）との窓口。document や window に聞かれたことに、ここで答える。
use super::Page;
use super::input::bytes;
use crate::css::Pos;
use crate::js::Host;
use crate::layout::NONE;

impl Host for Page {
    fn picture(&mut self, url: String, i: image::RgbaImage) { Page::picture(self, url, i) }
    fn commit(&mut self, json: &str) {
        let c = self.tree.apply(json);
        self.dirty |= c.shape || c.focus;
        self.changed.extend(c.texts);
        if c.focus || (self.field_of != 0 && self.tree.focus != self.field_of) { self.focus(); }
        // 画面のコードが欄の値を書き換えた（消すボタン・候補を選ぶなど）
        if self.field_of != 0 && let Some(v) = self.tree.get(self.field_of).and_then(|n| n.value.clone()) && v != self.field.text { self.field.text = v; self.field.set(usize::MAX, false); }
    }
    fn rect(&mut self, id: u32) -> [f64; 14] {
        self.ready();
        let Some(i) = self.cell(id) else { return [0.0; 14] };
        let (g, c) = (&self.geo[i], &self.l.cells[i]);
        let b = c.style.border;
        // offsetLeft は、位置の決まった先祖から数える
        let (mut x, mut y, mut j) = (c.r[0], c.r[1], c.base);
        while j != NONE && self.l.cells[j].style.pos == Pos::Static { x += self.l.cells[j].r[0]; y += self.l.cells[j].r[1]; j = self.l.cells[j].base; }
        let (cw, ch) = if i == 0 { self.size } else { (c.r[2] - b[1] - b[3], c.r[3] - b[0] - b[2]) };
        let most = self.most(i);
        let roll = self.roll(id);
        [g.r[0], g.r[1], g.r[2], g.r[3], x, y, c.r[2], c.r[3], cw, ch, cw + most[0].max(c.full[0] * (i > 0) as u8 as f32), ch + most[1].max(c.full[1] * (i > 0) as u8 as f32), roll[0], roll[1]].map(|v| v as f64)
    }
    fn scroll(&mut self, id: u32, x: f64, y: f64, smooth: bool) {
        self.ready();
        let Some(i) = (if id == 0 { (!self.l.cells.is_empty()).then_some(0) } else { self.cell(id) }) else { return };
        self.roll_to(i, [(x >= 0.0).then_some(x as f32), (y >= 0.0).then_some(y as f32)], smooth);
        self.resolve();
    }
    fn reveal(&mut self, id: u32, smooth: bool) {
        self.ready();
        let Some(mut r) = self.rect_of(id) else { return };
        for n in self.tree.chain(id).into_iter().skip(1) {
            let Some(i) = self.cell(n) else { continue };
            if self.most(i) == [0.0; 2] { continue; }
            let port = if i == 0 { [0.0, 0.0, self.size.0, self.size.1] } else { self.geo[i].r };
            let now = self.roll(n);
            let mut to = [None; 2];
            for a in 0..2 {
                let d = if r[a] < port[a] { r[a] - port[a] - 12.0 } else if r[a] + r[a + 2] > port[a] + port[a + 2] { r[a] + r[a + 2] - port[a] - port[a + 2] + 12.0 } else { continue };
                to[a] = Some(now[a] + d);
                r[a] -= d;
            }
            self.roll_to(i, to, smooth);
        }
        self.resolve();
    }
    fn hit(&mut self, x: f64, y: f64) -> u32 { self.ready(); self.at((x as f32, y as f32)) }
    fn size(&self) -> [f64; 3] { [self.size.0 as f64, self.size.1 as f64, self.s as f64] }
    fn select(&mut self, id: u32, from: usize, to: usize) {
        if id != self.field_of { return; }
        self.scene_dirty = true;
        let (a, b) = (bytes(&self.field.text, from), bytes(&self.field.text, to));
        self.field.anchor = a;
        self.field.caret = b;
        self.blink = 0.0;
    }
}
