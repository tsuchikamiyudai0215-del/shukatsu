//! 箱を並べる係。見た目（css.rs）と木（tree.rs）から、それぞれの箱の位置と大きさを決める。
//! 計算そのものは taffy（ブロック・flex・grid）に任せ、ここでは「文字の並び」を箱に直すところを受け持つ。
//!   layout/build.rs    木から箱を作る
//!   layout/convert.rs  見た目の値を、taffy の言葉に直す
//!   layout/words.rs    文字の大きさを測る
mod build;
mod convert;
mod words;

pub use words::font;

use crate::css::{Css, Len, Style, Styles, White};
use crate::text::{Fit, Texts};
use crate::tree::{Kind, Map, Tree};
use build::Build;
use convert::{lp, lpa, rect};
use std::rc::Rc;
use taffy::prelude as t;
use taffy::{AvailableSpace, NodeId, TaffyTree};
use words::{measure, side, squash};

#[derive(Clone, Debug, PartialEq)]
pub enum What { Box, Text(String), Svg, Img, Field }

/// 文字だけの更新結果。同じ大きさのままなら並べ直しごと省ける
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Retext { Rebuild, Solved, SameLayout }

pub struct Cell {
    /// 元の要素（まとめ役として足した箱は、元の要素の番号に pseudo = 9）と、擬似要素の番号
    pub node: u32,
    pub pseudo: u8,
    pub style: Rc<Style>,
    pub parent: usize,
    /// 位置の基準になる箱（ふつうは親。absolute は位置の決まった先祖、fixed は窓＝NONE）
    pub base: usize,
    pub kids: Vec<usize>,
    pub what: What,
    /// 基準の箱の左上からの x, y と、幅, 高さ
    pub r: [f32; 4],
    /// 送れる幅と高さ（はみ出している分）
    pub full: [f32; 2],
    pub label: usize,
    /// label を計算したときの幅（丸め後）。一致していれば再検索を省く
    label_w: f32,
    /// 元の要素から写した印とガラスの種類（毎コマのツリー検索を省く）
    pub node_flags: u32,
    pub node_kind: Option<Kind>,
    /// 文字のもとになったノード
    texts: Vec<u32>,
    t: NodeId,
}

pub struct Layout {
    pub cells: Vec<Cell>,
    /// 要素の番号 → 箱
    pub of: Map<u32, usize>,
    /// 文字のノードの番号 → 文字の箱
    text_of: Map<u32, usize>,
    /// 要素（と擬似要素）の見た目。display:contents のように箱の無い要素の分もある
    pub styles: Styles,
    taffy: TaffyTree<usize>,
    root: NodeId,
    size: (f32, f32),
    pub s: f32,
}

pub const NONE: usize = usize::MAX;

/// 開け閉めの途中の、幅の上限と余白。途中の値で並べ直すので、まわりの箱もずれる
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fold { pub most: Len, pub pad: [Len; 4], pub margin: [Len; 4] }

impl Layout {
    pub fn new() -> Self {
        let mut taffy = TaffyTree::new();
        // 端数は残し、描くときに画面の点へそろえる
        taffy.disable_rounding();
        let n = taffy.new_leaf(Default::default()).unwrap();
        Layout { cells: Vec::new(), of: Map::default(), text_of: Map::default(), styles: Styles::default(), taffy, root: n, size: (0.0, 0.0), s: 1.0 }
    }

    /// 木から箱を作り直して、並べる
    pub fn build(&mut self, tree: &Tree, css: &mut Css, texts: &mut Texts, size: (f32, f32), s: f32) {
        self.cells.clear();
        self.of.clear();
        self.text_of.clear();
        self.styles.clear();
        self.taffy.clear();
        (self.size, self.s) = (size, s);
        let base = css.top.clone();
        let mut b = Build { l: self, css, tree };
        // 窓そのものを根にする。fixed の箱は、ページを送っても窓に付いたままになる
        let kid = b.element(tree.root, 0, &base, NONE).map(|i| b.l.cells[i].t);
        self.root = self.taffy.new_with_children(t::Style { display: t::Display::Block, size: t::Size { width: t::length(size.0), height: t::length(size.1) }, ..Default::default() }, kid.as_slice()).unwrap();
        self.solve(texts);
    }
    /// 文字だけが変わったとき。同じ大きさのままなら並べ直しごと省き、幅が変わったときだけ taffy で計算し直す
    pub fn retext(&mut self, tree: &Tree, texts: &mut Texts, changed: &[u32]) -> Retext {
        let mut need_taffy = false;
        let s = self.s;
        for id in changed {
            // 前から空だった文字や、見えない所の文字は箱が無い。中身が入ったのなら箱から作り直す
            let Some(&i) = self.text_of.get(id) else { if tree.get(*id).and_then(|n| n.text.as_ref()).is_some_and(|t| !t.trim().is_empty()) { return Retext::Rebuild; } continue };
            let c = &self.cells[i];
            if c.texts.len() != 1 { return Retext::Rebuild; }
            let text = squash(tree.get(*id).and_then(|n| n.text.as_deref()).unwrap_or_default(), c.style.white).trim().to_owned();
            if text.is_empty() { return Retext::Rebuild; }
            let old_text = match &c.what { What::Text(t) => t.as_str(), _ => "" };
            let old_f = font(&c.style, texts, old_text, s);
            let old_free = texts.get(old_text, old_f, Fit::Free);
            let old_wh = (texts.labels[old_free].w, texts.labels[old_free].h);
            let new_f = font(&c.style, texts, &text, s);
            let new_free = texts.get(&text, new_f, Fit::Free);
            let new_wh = (texts.labels[new_free].w, texts.labels[new_free].h);
            let w = (c.r[2] * s * 64.0).round() / 64.0;
            let fits = new_wh.0 <= w + 0.6 && !(side(&c.style) > 0 && text.contains('\n'));
            // 変更前も折り返されておらず、大きさも単語分割も変わらないなら、taffy の計算結果も変わらない
            let same_size = c.label == old_free
                && fits
                && (old_wh.0 - new_wh.0).abs() < 0.01
                && (old_wh.1 - new_wh.1).abs() < 0.01
                && (c.style.white == White::Nowrap || (old_wh.0 <= w + 0.3 && !text.contains(char::is_whitespace) && !old_text.contains(char::is_whitespace)));
            let node = c.t;
            self.cells[i].what = What::Text(text);
            if same_size {
                self.cells[i].label = new_free;
                self.cells[i].label_w = w;
            } else {
                self.cells[i].label_w = f32::NAN;
                self.taffy.mark_dirty(node).unwrap();
                need_taffy = true;
            }
        }
        if need_taffy {
            self.solve(texts);
            Retext::Solved
        } else {
            Retext::SameLayout
        }
    }

    /// 幅の上限と余白だけを入れ替える（まだ並べ直さない）。変わったら true
    pub fn squeeze(&mut self, i: usize, f: &Fold) -> bool {
        let node = self.cells[i].t;
        let old = self.taffy.style(node).unwrap();
        // ばねで行き過ぎても、余白はマイナスにならない
        let new = t::Style { max_size: t::Size { width: lpa(f.most), ..old.max_size }, padding: rect(f.pad.map(|p| Len { px: p.px.max(0.0), ..p }), lp), margin: rect(f.margin, lpa), ..old.clone() };
        if *old == new { return false; }
        self.taffy.set_style(node, new).unwrap();
        true
    }
    pub fn solve(&mut self, texts: &mut Texts) {
        let (s, cells) = (self.s, &self.cells);
        {
            let all = t::Size { width: AvailableSpace::Definite(self.size.0), height: AvailableSpace::Definite(self.size.1) };
            self.taffy.compute_layout_with_measure(self.root, all, |input, _, cx, style| {
                let cell = cx.map(|i| &cells[*i]);
                let mut base = None;
                let mut out = taffy::compute_leaf_layout(input, style, |_, _| 0.0, |known, avail| {
                    let Some(c) = cell else { return t::Size::ZERO };
                    let (w, h, b) = measure(c, texts, s, known.width, avail.width);
                    base = Some(b);
                    t::Size { width: known.width.unwrap_or(w), height: known.height.unwrap_or(h) }
                });
                if out.baselines.first.is_none() { out.baselines.first = base; }
                out
            }).unwrap();
        }
        for i in 0..self.cells.len() {
            let l = self.taffy.layout(self.cells[i].t).unwrap();
            let r = [l.location.x, l.location.y, l.size.width, l.size.height];
            let full = [l.scroll_width(), l.scroll_height()];
            let c = &mut self.cells[i];
            (c.r, c.full) = (r, full);
            if let What::Text(text) = &c.what {
                let w = (r[2] * s * 64.0).round() / 64.0;
                if c.label_w == w { continue; }
                let f = font(&c.style, texts, text, s);
                let free = texts.get(text, f, Fit::Free);
                // 改行のある真ん中ぞろえは、行ごとにそろえる必要がある
                let fits = texts.labels[free].w <= w + 0.6 && !(side(&c.style) > 0 && text.contains('\n'));
                c.label = if fits { free } else if c.style.white == White::Nowrap { if c.style.dots { texts.get(text, f, Fit::Dots(w)) } else { free } } else { texts.get(text, f, Fit::Wrap(w, side(&c.style))) };
                c.label_w = w;
            }
        }
    }
}
