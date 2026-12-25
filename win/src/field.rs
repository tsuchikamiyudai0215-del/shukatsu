//! 1行の入力欄の中身。描き方や窓のことは知らず、文字・カーソル・選択・変換中の文字だけを持つ。
//! 位置はすべて UTF-8 のバイトで数え、必ず「見た目の1文字」の切れ目に置く（絵文字や濁点の途中で切らないため）。
use unicode_segmentation::UnicodeSegmentation;

#[derive(Default)]
pub struct Field {
    pub text: String,
    pub caret: usize,
    pub anchor: usize,
    /// 変換中の文字と、その中のカーソルの範囲。まだ text には入れない
    pub preedit: Option<(String, Option<(usize, usize)>)>,
}

impl Field {
    pub fn selection(&self) -> (usize, usize) {
        (self.caret.min(self.anchor), self.caret.max(self.anchor))
    }
    pub fn selected(&self) -> &str {
        let (a, b) = self.selection();
        &self.text[a..b]
    }
    pub fn insert(&mut self, s: &str) {
        // 1行の欄なので、貼り付けた文字の改行は空白にする
        let clean: String = s.chars().map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c }).filter(|c| !c.is_control()).collect();
        let (a, b) = self.selection();
        self.text.replace_range(a..b, &clean);
        self.set(a + clean.len(), false);
    }
    pub fn set(&mut self, at: usize, keep: bool) {
        self.caret = at.min(self.text.len());
        if !keep { self.anchor = self.caret; }
    }
    pub fn all(&mut self) { self.anchor = 0; self.caret = self.text.len(); }

    fn prev(&self, word: bool) -> usize {
        let head = &self.text[..self.caret];
        if word {
            head.split_word_bound_indices().rev().find(|(_, w)| !w.trim().is_empty()).map_or(0, |(i, _)| i)
        } else {
            head.grapheme_indices(true).next_back().map_or(0, |(i, _)| i)
        }
    }
    fn next(&self, word: bool) -> usize {
        let tail = &self.text[self.caret..];
        let n = if word {
            tail.split_word_bound_indices().find(|(_, w)| !w.trim().is_empty()).map(|(i, w)| i + w.len())
        } else {
            tail.graphemes(true).next().map(str::len)
        };
        self.caret + n.unwrap_or(tail.len())
    }
    pub fn left(&mut self, keep: bool, word: bool) {
        let (a, b) = self.selection();
        let to = if !keep && a != b { a } else { self.prev(word) };
        self.set(to, keep);
    }
    pub fn right(&mut self, keep: bool, word: bool) {
        let (a, b) = self.selection();
        let to = if !keep && a != b { b } else { self.next(word) };
        self.set(to, keep);
    }
    pub fn backspace(&mut self, word: bool) {
        if self.caret == self.anchor { self.anchor = self.prev(word); }
        self.insert("");
    }
    pub fn delete(&mut self, word: bool) {
        if self.caret == self.anchor { self.anchor = self.next(word); }
        self.insert("");
    }
    /// 画面に出す文字。変換中の文字は、選んでいた所に置き換えて見せる
    pub fn shown(&self) -> String {
        match &self.preedit {
            Some((p, _)) => {
                let (a, b) = self.selection();
                format!("{}{}{}", &self.text[..a], p, &self.text[b..])
            }
            None => self.text.clone(),
        }
    }
    /// 画面に出す文字の中での、カーソルの位置
    pub fn shown_caret(&self) -> usize {
        match &self.preedit {
            Some((p, at)) => self.selection().0 + at.map_or(p.len(), |(_, e)| e),
            None => self.caret,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn typed(s: &str) -> Field { let mut f = Field::default(); f.insert(s); f }

    #[test]
    fn 絵文字や濁点の途中で切らない() {
        let mut f = typed("か\u{3099}👨‍👩‍👧");
        f.backspace(false);
        assert_eq!(f.text, "か\u{3099}");
        f.backspace(false);
        assert_eq!(f.text, "");
        f.backspace(false);
        assert_eq!(f.text, "");
    }
    #[test]
    fn 選んだ所に打つと置き換わる() {
        let mut f = typed("三菱商事");
        f.left(true, false);
        f.left(true, false);
        assert_eq!(f.selected(), "商事");
        f.insert("電機");
        assert_eq!((f.text.as_str(), f.caret), ("三菱電機", 12));
        f.all();
        f.delete(false);
        assert_eq!(f.text, "");
    }
    #[test]
    fn 変換中の文字は決まるまで中身に入れない() {
        let mut f = typed("株式会社");
        f.set(0, false);
        f.preedit = Some(("さんぷる".into(), Some((6, 6))));
        assert_eq!(f.shown(), "さんぷる株式会社");
        assert_eq!(f.shown_caret(), 6);
        assert_eq!(f.text, "株式会社");
        f.preedit = None;
        f.insert("サンプル");
        assert_eq!((f.text.as_str(), f.shown_caret()), ("サンプル株式会社", 12));
    }
    #[test]
    fn 選択があるときの左右は端へ寄せるだけ() {
        let mut f = typed("abc");
        f.all();
        f.left(false, false);
        assert_eq!((f.caret, f.anchor), (0, 0));
        f.all();
        f.right(false, false);
        assert_eq!((f.caret, f.anchor), (3, 3));
    }
    #[test]
    fn 貼り付けの改行は空白にする() {
        assert_eq!(typed("一行目\r\n二行目").text, "一行目  二行目");
    }
}
