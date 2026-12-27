//! キーと変換中の文字を、画面と画面のコードの両方へ渡す係。
use super::Core;
use crate::page::utf16;

impl Core {
    /// 欄の文字が変わったことを画面のコードへ知らせる
    fn typed(&mut self) {
        let (id, v, a, b) = {
            let mut p = self.page.borrow_mut();
            p.blink = 0.0;
            p.follow_caret();
            let f = &p.field;
            (p.field_of, f.text.clone(), utf16(&f.text, f.selection().0), utf16(&f.text, f.selection().1))
        };
        if id != 0 { self.js.input(id, &v, a, b); self.js.flush(); }
    }
    pub fn insert(&mut self, t: &str) {
        if !self.page.borrow().editing() { return; }
        self.page.borrow_mut().field.insert(t);
        self.typed();
    }
    pub fn compose(&mut self, t: String, at: Option<(usize, usize)>) {
        let mut p = self.page.borrow_mut();
        if !p.editing() { return; }
        p.field.preedit = (!t.is_empty()).then_some((t, at));
        p.blink = 0.0;
        p.follow_caret();
    }
    /// key は画面のコードと同じ名前（"Enter"・"ArrowDown"・"a" など）
    pub fn key(&mut self, down: bool, key: &str, text: Option<&str>, repeat: bool) {
        if self.page.borrow().field.preedit.is_some() { return; }
        if down { self.page.borrow_mut().tree.keyboard = true; }
        let stopped = self.js.key(down, key, self.mouse, repeat, false);
        self.js.flush();
        if stopped || !down { return; }
        let (ctrl, shift) = (self.mouse.ctrl, self.mouse.shift);
        let mut p = self.page.borrow_mut();
        if p.editing() {
            let f = &mut p.field;
            match key {
                "ArrowLeft" => f.left(shift, ctrl),
                "ArrowRight" => f.right(shift, ctrl),
                "Home" => f.set(0, shift),
                "End" => f.set(usize::MAX, shift),
                "Backspace" => f.backspace(ctrl),
                "Delete" => f.delete(ctrl),
                "a" | "A" if ctrl => f.all(),
                "c" | "C" | "x" | "X" if ctrl => {
                    // パスワードの欄からは写せない（ブラウザと同じ）
                    let secret = p.tree.get(p.field_of).is_some_and(|n| n.attr("type") == Some("password"));
                    if secret || p.field.selected().is_empty() { return; }
                    let done = arboard::Clipboard::new().and_then(|mut b| b.set_text(p.field.selected())).is_ok();
                    if !done || key.eq_ignore_ascii_case("c") { return; }
                    p.field.insert("");
                }
                "v" | "V" if ctrl => if let Ok(t) = arboard::Clipboard::new().and_then(|mut b| b.get_text()) { p.field.insert(&t); },
                _ => match text { Some(t) if !ctrl && t.chars().all(|c| !c.is_control()) => f.insert(t), _ => return },
            }
            drop(p);
            return self.typed();
        }
        let h = p.size.1;
        let to = match key { "ArrowDown" => 95.0, "ArrowUp" => -95.0, "PageDown" => h * 0.8, "PageUp" => -h * 0.8, "Home" => -1e6, "End" => 1e6, " " if p.tree.focus == 0 => h * 0.8, _ => return };
        let at = if p.tree.focus != 0 { p.tree.focus } else { p.at((p.size.0 * 0.3, h * 0.5)) };
        p.wheel(at, [0.0, to], false);
    }
    /// 変換の候補の窓を出す場所（左上と大きさ。画面の点）
    pub fn ime_area(&self) -> Option<([f32; 2], [f32; 2])> {
        if !self.page.borrow().editing() { return None; }
        let mut p = self.page.borrow_mut();
        p.ready();
        if !p.editing() { return None; }
        let id = p.field_of;
        let r = p.rect_of(id)?;
        let (x, label) = p.field_line(id)?;
        let at = p.shown_at(p.field.selection().0);
        let s = p.s;
        Some(([x * s + p.texts.labels[label].x_at(at), (r[1] + 6.0) * s], [2.0, (r[3] - 12.0).max(16.0) * s]))
    }
}
