//! 文字。測るのも描くのもブラウザに頼む。こうすると、iPhone では Apple のフォントのまま出る（書体のファイルは配らない）。
//! 頼むのは行ごとに1回だけにして、できた絵は GPU に置いて使い回す。
use glyphon::{Color, FontSystem};
use std::cell::Cell;
use std::collections::HashMap;
use unicode_segmentation::UnicodeSegmentation;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// 大きさは CSS の px。Apple のフォントは大きさで形と字の間が変わるので、画面の点の数で頼むと見た目が変わってしまう
    #[wasm_bindgen(js_name = __measure)]
    fn measure(text: &str, size: f32, weight: u16, track: f32) -> f32;
    #[wasm_bindgen(js_name = __tall)]
    fn tall() -> Vec<f32>;
    #[wasm_bindgen(js_name = __raster)]
    fn raster(lines: &str, xs: &[f32], size: f32, weight: u16, track: f32, line: f32, pad: &[f32], k: f32, w: u32, h: u32) -> Vec<u8>;
}
thread_local! { static S: Cell<f32> = const { Cell::new(1.0) }; }
pub fn scale(s: f32) { S.with(|c| c.set(s)); }

/// これより上の番号は文字、下は印（SVG）。いちばん上（u16::MAX）は words.rs が場所取りに使う
pub const TEXT: u16 = 8192;

#[derive(Clone, Copy)]
pub struct Font { pub size: f32, pub weight: u16, pub track: f32, pub line: f32 }

#[derive(Clone, Copy, PartialEq)]
pub enum Fit { Free, Wrap(f32, u8), Dots(f32) }

/// lines は、行の文字と、左からの位置（画面の点）
pub struct Label { lines: Vec<(String, f32)>, font: Font, pub glyph: u16, pub w: f32, pub h: f32 }

#[derive(Clone, Copy)]
pub struct Placed { pub id: usize, pub icon: Option<(u16, f32, f32)>, pub x: f32, pub y: f32, pub scale: f32, pub color: [f32; 4], pub clip: [f32; 4] }
impl Placed {
    pub fn same(&self, o: &Self) -> bool {
        self.id == o.id && self.x == o.x && self.y == o.y && self.scale == o.scale && self.color == o.color && self.clip == o.clip && self.icon == o.icon
    }
}

type FontFit = ([u32; 5], u16);
pub struct Texts {
    pub fonts: FontSystem,
    ids: HashMap<String, Vec<(FontFit, usize)>>,
    pub labels: Vec<Label>,
    pub rev: u64,
    tall: (f32, f32),
    /// 絵の番号から文字を引く
    by_glyph: HashMap<u16, usize>,
    next: u16,
}

fn wide(t: &str, f: Font) -> f32 { let s = S.with(Cell::get); measure(t, f.size / s, f.weight, f.track) * s }
/// 行の頭に来てはいけない字
fn tail(g: &str) -> bool { g.chars().next().is_some_and(|c| "、。，．・：；？！ー）」』】〉》〕］｝ぁぃぅぇぉっゃゅょァィゥェォッャュョ,.:;?!)]}%".contains(c)) }
/// 行の終わりに残してはいけない字
fn head(g: &str) -> bool { g.chars().next().is_some_and(|c| "（「『【〈《〔［｛([{".contains(c)) }
fn latin(g: &str) -> bool { g.chars().next().is_some_and(|c| c.is_ascii_graphic() || ('\u{a1}'..'\u{2000}').contains(&c)) }

impl Texts {
    pub fn new() -> Self {
        let t = tall();
        // 文字の部品（glyphon）には、空の書体帳だけを渡す。描くのは自前の絵だけなので、書体は1つも要らない
        let fonts = FontSystem::new_with_locale_and_db("ja-JP".into(), glyphon::cosmic_text::fontdb::Database::new());
        Self { fonts, ids: HashMap::new(), labels: Vec::new(), rev: 1, tall: (t[0], t[1]), by_glyph: HashMap::new(), next: TEXT }
    }
    pub fn line(&self, size: f32) -> f32 { (self.tall.0 * size).round() + (self.tall.1 * size).round() }
    pub fn foot(&self) -> f32 { (self.tall.0 - self.tall.1) * 0.5 }

    pub fn get(&mut self, text: &str, st: Font, fit: Fit) -> usize {
        let (kind, max) = match fit { Fit::Free => (0, 0.0), Fit::Wrap(w, a) => (1 + a as u32 * 4, w), Fit::Dots(w) => (2, w) };
        let ff: FontFit = ([st.size.to_bits(), st.track.to_bits(), st.line.to_bits(), kind, max.to_bits()], st.weight);
        if let Some(l) = self.ids.get(text) && let Some(&(_, id)) = l.iter().find(|x| x.0 == ff) { return id; }
        let mut rows: Vec<(String, f32)> = Vec::new();
        for part in text.split('\n') {
            match fit {
                Fit::Free => rows.push((part.to_owned(), wide(part, st))),
                Fit::Dots(w) => rows.push(dots(part, st, w)),
                Fit::Wrap(w, _) => wrap(part, st, w, &mut rows),
            }
        }
        let w = rows.iter().fold(0.0f32, |m, r| m.max(r.1));
        let side = match fit { Fit::Wrap(_, 1) => 0.5, Fit::Wrap(_, 2..) => 1.0, _ => 0.0 };
        let lines: Vec<(String, f32)> = rows.into_iter().map(|(t, r)| (t, (max - r) * side)).collect();
        let glyph = self.next;
        self.next = if glyph >= u16::MAX - 1 { TEXT } else { glyph + 1 };
        self.labels.push(Label { h: lines.len().max(1) as f32 * st.line, lines, font: st, glyph, w });
        let id = self.labels.len() - 1;
        self.by_glyph.insert(glyph, id);
        self.ids.entry(text.to_owned()).or_default().push((ff, id));
        id
    }
    pub fn clear(&mut self) { self.ids.clear(); self.labels.clear(); self.by_glyph.clear(); self.rev += 1; }
    pub fn len(&self) -> usize { self.labels.len() }
    /// 絵にするときの元（words.rs から）
    pub fn sheet(&self) -> (&[Label], &HashMap<u16, usize>) { (&self.labels, &self.by_glyph) }
}

fn dots(t: &str, f: Font, max: f32) -> (String, f32) {
    let w = wide(t, f);
    if w <= max { return (t.to_owned(), w); }
    let ends: Vec<usize> = t.grapheme_indices(true).map(|g| g.0).collect();
    let (mut a, mut b) = (0, ends.len());
    let cut = |n: usize| format!("{}…", ends.get(n).map_or(t, |&e| &t[..e]).trim_end());
    while b - a > 1 { let m = (a + b) / 2; if wide(&cut(m), f) <= max { a = m; } else { b = m; } }
    let s = cut(a);
    let w = wide(&s, f);
    (s, w)
}
fn wrap(t: &str, f: Font, max: f32, out: &mut Vec<(String, f32)>) {
    let all = wide(t, f);
    if all <= max { return out.push((t.to_owned(), all)); }
    // 切ってよい所ごとの、かたまり
    let gs: Vec<&str> = t.graphemes(true).collect();
    let mut parts: Vec<String> = Vec::new();
    for (i, g) in gs.iter().enumerate() {
        let stick = i > 0 && { let p = gs[i - 1]; *g == " " || tail(g) || head(p) || (latin(p) && latin(g) && p != "-") };
        if stick { parts.last_mut().unwrap().push_str(g); } else { parts.push((*g).to_owned()); }
    }
    let mut line = String::new();
    for p in parts {
        let next = format!("{line}{p}");
        if line.is_empty() || wide(next.trim_end(), f) <= max { line = next; } else { let l = line.trim_end().to_owned(); let w = wide(&l, f); out.push((l, w)); line = p; }
        // 1語だけで幅を越えるときは、字の間でも切る
        while wide(line.trim_end(), f) > max && line.graphemes(true).count() > 1 {
            let mut cut = 0;
            for (i, _) in line.grapheme_indices(true).skip(1) { if wide(&line[..i], f) > max { break; } cut = i; }
            if cut == 0 { cut = line.grapheme_indices(true).nth(1).map_or(line.len(), |g| g.0); }
            let rest = line.split_off(cut);
            let w = wide(&line, f);
            out.push((line, w));
            line = rest;
        }
    }
    let l = line.trim_end().to_owned();
    let w = wide(&l, f);
    out.push((l, w));
}

impl Label {
    pub fn x_at(&self, at: usize) -> f32 {
        let Some((t, _)) = self.lines.first() else { return 0.0 };
        if at >= t.len() { return self.w; }
        let mut at = at;
        while !t.is_char_boundary(at) { at -= 1; }
        wide(&t[..at], self.font)
    }
    pub fn at_x(&self, x: f32) -> usize {
        let Some((t, _)) = self.lines.first() else { return 0 };
        let ends = t.grapheme_indices(true).map(|g| g.0).chain([t.len()]);
        ends.min_by(|&a, &b| (self.x_at(a) - x).abs().total_cmp(&(self.x_at(b) - x).abs())).unwrap_or(0)
    }
    /// 箱からはみ出す字の端（g の足など）が切れないように、まわりに足す幅
    pub fn pad(&self) -> (f32, f32) { ((self.font.size * 0.15).ceil(), (self.font.size * 0.35).ceil()) }
    /// w×h 点の、濃さだけの絵にする。k は置くときの倍率
    pub fn image(&self, k: f32, w: u16, h: u16) -> Vec<u8> {
        let s = S.with(Cell::get);
        let (px, py) = self.pad();
        let text: Vec<&str> = self.lines.iter().map(|l| l.0.as_str()).collect();
        let xs: Vec<f32> = self.lines.iter().map(|l| l.1 / s).collect();
        let f = self.font;
        raster(&text.join("\n"), &xs, f.size / s, f.weight, f.track, f.line / s, &[px / s, py / s], s * k, w as u32, h as u32)
    }
}

pub fn color(c: [f32; 4]) -> Color { let b = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8; Color::rgba(b(c[0]), b(c[1]), b(c[2]), b(c[3])) }
