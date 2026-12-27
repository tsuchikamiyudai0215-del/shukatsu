//! 入力欄の係。文字を打っている欄の、見せる文字とカーソルの位置を持つ。
use super::Page;
use crate::field::Field;
use crate::text::Fit;
use crate::tree::Node;

pub(super) fn text_input(n: &Node) -> bool { n.name == "input" && !matches!(n.attr("type"), Some("checkbox" | "file" | "hidden")) }
pub fn utf16(s: &str, at: usize) -> usize { s[..at].encode_utf16().count() }
pub(super) fn bytes(s: &str, at: usize) -> usize {
    let mut n = 0;
    for (i, c) in s.char_indices() { if n >= at { return i; } n += c.len_utf16(); }
    s.len()
}

impl Page {
    pub fn editing(&self) -> bool { self.field_of != 0 }
    pub(super) fn focus(&mut self) {
        self.scene_dirty = true;
        let id = self.tree.focus;
        let now = self.tree.get(id).filter(|n| text_input(n)).map(|n| n.value.clone().unwrap_or_default());
        self.blink = 0.0;
        match now {
            Some(v) => { self.field = Field::default(); self.field.text = v; self.field.set(usize::MAX, false); self.field_of = id; self.shift = 0.0; }
            None => { self.field = Field::default(); self.field_of = 0; }
        }
    }
    /// 欄の見せる文字（パスワードは丸に置き換える）
    pub fn shown_text(&self, id: u32, text: &str) -> String {
        if self.tree.get(id).is_some_and(|n| n.attr("type") == Some("password")) { "•".repeat(text.chars().count()) } else { text.to_owned() }
    }
    /// 欄の文字の左端（窓の中の x）と、組んだ文字の番号
    pub fn field_line(&mut self, id: u32) -> Option<(f32, usize)> {
        let i = self.cell(id)?;
        let g = self.geo[i];
        let c = &self.l.cells[i];
        let text = if id == self.field_of { self.field.shown() } else { self.tree.get(id)?.value.clone().unwrap_or_default() };
        let text = self.shown_text(id, &text);
        let f = crate::layout::font(&c.style, &self.texts, &text, self.s * g.k[0]);
        let pad = (c.style.pad[3].px + c.style.border[3], c.style.pad[1].px + c.style.border[1]);
        let label = self.texts.get(&text, f, Fit::Free);
        let (left, room, w) = (g.r[0] + pad.0 * g.k[0], g.r[2] - (pad.0 + pad.1) * g.k[0], self.texts.labels[label].w / self.s);
        let x = match c.style.text_align { crate::css::Align::Center if w < room => left + (room - w) * 0.5, crate::css::Align::End if w < room => left + room - w, _ => left };
        Some((if id == self.field_of { x - self.shift } else { x }, label))
    }
    /// 見せている文字（変換中の文字も含む）の中の位置に直す
    pub fn shown_at(&self, at: usize) -> usize {
        let text = self.field.shown();
        let at = at.min(text.len());
        if self.tree.get(self.field_of).is_some_and(|n| n.attr("type") == Some("password")) { text[..at].chars().count() * '•'.len_utf8() } else { at }
    }
    /// 欄の中を、カーソルが見える所まで横に送る
    pub fn follow_caret(&mut self) {
        let id = self.field_of;
        let Some(i) = self.cell(id) else { return };
        self.resolve();
        let Some((x, label)) = self.field_line(id) else { return };
        let g = self.geo[i];
        let st = &self.l.cells[i].style;
        let (left, right) = (g.r[0] + st.pad[3].px, g.r[0] + g.r[2] - st.pad[1].px);
        let at = x + self.texts.labels[label].x_at(self.shown_at(self.field.shown_caret())) / self.s;
        if at > right - 2.0 { self.shift += at - right + 2.0; } else if at < left { self.shift = (self.shift - (left - at)).max(0.0); }
    }
    /// 欄の中の x から、文字の切れ目を探す
    pub fn field_at(&mut self, x: f32) -> usize {
        let Some((left, label)) = self.field_line(self.field_of) else { return 0 };
        let at = self.texts.labels[label].at_x((x - left) * self.s);
        if self.tree.get(self.field_of).is_some_and(|n| n.attr("type") == Some("password")) { self.field.text.char_indices().nth(at / '•'.len_utf8()).map_or(self.field.text.len(), |x| x.0) } else { at }
    }
}
