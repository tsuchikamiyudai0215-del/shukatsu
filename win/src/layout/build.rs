//! 木から箱を作る係。文字と小さな箱が混ざる行を、折り返す横並びに直す。
use super::convert::{content, convert};
use super::words::{squash, squash_lines};
use super::{Cell, Layout, NONE, What};
use crate::css::{Align, Css, Display, Pos, Style, White};
use crate::tree::Tree;
use std::rc::Rc;
use taffy::NodeId;
use taffy::prelude as t;

pub(super) struct Build<'a> { pub l: &'a mut Layout, pub css: &'a mut Css, pub tree: &'a Tree }

/// 並べる途中の子ども1つ
enum Item { Text(String, Vec<u32>, Rc<Style>), Break, El(usize, Mode) }
#[derive(Clone, Copy, PartialEq)]
enum Mode { Block, Inline, Away, Fit }

impl Build<'_> {
    fn cell(&mut self, node: u32, pseudo: u8, style: Rc<Style>, parent: usize, what: What) -> usize {
        let base = match style.pos { Pos::Fixed => NONE, Pos::Absolute if pseudo != 9 => self.around(parent), _ => parent };
        let (node_flags, node_kind) = if pseudo != 9 { self.tree.get(node).map_or((0, None), |n| (n.flags, n.kind)) } else { (0, None) };
        self.l.cells.push(Cell { node, pseudo, style, parent, base, kids: Vec::new(), what, r: [0.0; 4], full: [0.0; 2], label: 0, label_w: f32::NAN, node_flags, node_kind, texts: Vec::new(), t: self.l.root });
        self.l.cells.len() - 1
    }
    fn around(&self, mut i: usize) -> usize {
        while i != NONE && self.l.cells[i].style.pos == Pos::Static { i = self.l.cells[i].parent; }
        i
    }
    pub(super) fn element(&mut self, id: u32, pseudo: u8, up: &Rc<Style>, parent: usize) -> Option<usize> {
        let st = self.css.style(self.tree, id, pseudo, up)?;
        self.l.styles.insert((id, pseudo), st.clone());
        if st.display == Display::None || (pseudo > 0 && st.content.is_none()) { return None; }
        self.place(id, pseudo, st, parent)
    }
    fn place(&mut self, id: u32, pseudo: u8, st: Rc<Style>, parent: usize) -> Option<usize> {
        let n = self.tree.get(id)?;
        let what = if pseudo > 0 { What::Box } else { match n.name.as_str() { "svg" => What::Svg, "img" => What::Img, "input" if !matches!(n.attr("type"), Some("checkbox" | "radio")) => What::Field, _ => What::Box } };
        let i = self.cell(id, pseudo, st.clone(), parent, what.clone());
        if pseudo == 0 { self.l.of.insert(id, i); }
        let mut ts = convert(&st, n.name == "button" && pseudo == 0);
        let node = match what {
            What::Svg => {
                // 大きさの指定が無ければ、属性の幅と高さで決まる
                let a = |k: &str| n.attr(k).and_then(|v| v.parse::<f32>().ok());
                if st.w.auto { ts.size.width = a("width").map_or(t::Dimension::auto(), t::Dimension::length); }
                if st.h.auto { ts.size.height = a("height").map_or(t::Dimension::auto(), t::Dimension::length); }
                // 片方だけ決まっているときは、絵の縦横の比でもう片方が決まる
                let view: Vec<f32> = n.attr("viewBox").map(|v| v.split_whitespace().filter_map(|x| x.parse().ok()).collect()).unwrap_or_default();
                if let [_, _, w, h] = view[..] && h > 0.0 && ts.size.width.is_auto() != ts.size.height.is_auto() { ts.aspect_ratio = Some(w / h); }
                ts.display = t::Display::Block;
                self.l.taffy.new_leaf(ts).unwrap()
            }
            What::Img => { ts.display = t::Display::Block; self.l.taffy.new_leaf(ts).unwrap() }
            What::Field => { ts.display = t::Display::Block; self.l.taffy.new_leaf_with_context(ts, i).unwrap() }
            _ => {
                let mut list = Vec::new();
                self.gather(id, pseudo, &st, i, &mut list);
                let kids = self.arrange(i, &st, list);
                self.l.taffy.new_with_children(ts, &kids).unwrap()
            }
        };
        self.l.cells[i].t = node;
        Some(i)
    }
    /// 子どもを集める。display:contents の要素は、中身だけを取り出す
    fn gather(&mut self, id: u32, pseudo: u8, st: &Rc<Style>, at: usize, out: &mut Vec<Item>) {
        if pseudo > 0 {
            if let Some(t) = st.content.as_ref().filter(|t| !t.is_empty()) { out.push(Item::Text(t.clone(), Vec::new(), st.clone())); }
            return;
        }
        let n = self.tree.get(id).unwrap();
        // <details> は、閉じている間は見出しだけ
        let shut = n.name == "details" && !n.has("open");
        self.push(id, 1, st, at, out);
        for &k in &n.kids {
            let Some(c) = self.tree.get(k) else { continue };
            if let Some(text) = &c.text { out.push(Item::Text(text.clone(), vec![k], st.clone())); continue; }
            if c.name == "br" { out.push(Item::Break); continue; }
            if shut && c.name != "summary" { continue; }
            self.push(k, 0, st, at, out);
        }
        self.push(id, 2, st, at, out);
    }
    fn push(&mut self, id: u32, pseudo: u8, up: &Rc<Style>, at: usize, out: &mut Vec<Item>) {
        let Some(st) = self.css.style(self.tree, id, pseudo, up) else { return };
        self.l.styles.insert((id, pseudo), st.clone());
        if st.display == Display::None || (pseudo > 0 && st.content.is_none()) { return; }
        if st.display == Display::Contents { return self.gather(id, pseudo, &st, at, out); }
        let Some(i) = self.place(id, pseudo, st.clone(), at) else { return };
        let button = pseudo == 0 && self.tree.get(id).is_some_and(|n| n.name == "button");
        out.push(Item::El(i, match (st.pos, st.display) {
            (Pos::Absolute | Pos::Fixed, _) => Mode::Away,
            (_, Display::Inline | Display::InlineBlock | Display::InlineFlex) => Mode::Inline,
            // ボタンは display:block でも、幅を決めなければ中身の幅になる
            _ if button && st.w.auto => Mode::Fit,
            _ => Mode::Block,
        }));
    }
    fn text(&mut self, parent: usize, text: String, from: Vec<u32>, st: &Rc<Style>) -> NodeId {
        // 文字の箱は、受け継ぐ値だけを使う。余白や縁は親の箱が持っている
        let i = self.cell(self.l.cells[parent].node, 9, st.clone(), parent, What::Text(text));
        for id in &from { self.l.text_of.insert(*id, i); }
        self.l.cells[i].texts = from;
        self.l.cells[parent].kids.push(i);
        let node = self.l.taffy.new_leaf_with_context(t::Style { display: t::Display::Block, ..Default::default() }, i).unwrap();
        self.l.cells[i].t = node;
        node
    }
    fn arrange(&mut self, at: usize, st: &Rc<Style>, list: Vec<Item>) -> Vec<NodeId> {
        let mut out: Vec<(i32, NodeId)> = Vec::new();
        let flex = matches!(st.display, Display::Flex | Display::InlineFlex | Display::Grid);
        let mut run: Vec<Item> = Vec::new();
        for it in list {
            match it {
                Item::El(i, m) if flex || m == Mode::Block || m == Mode::Away => {
                    if m != Mode::Away || flex { self.line(at, st, std::mem::take(&mut run), flex, &mut out); }
                    self.l.cells[at].kids.push(i);
                    out.push((self.l.cells[i].style.order, self.l.cells[i].t));
                }
                Item::El(i, Mode::Fit) => {
                    self.line(at, st, std::mem::take(&mut run), flex, &mut out);
                    let m = self.l.cells[i].style.margin;
                    let j = if m[1].auto && m[3].auto { Align::Center } else if m[3].auto { Align::End } else { Align::Start };
                    let w = self.wrap(at, st, j, vec![i]);
                    out.push((0, w));
                }
                it => run.push(it),
            }
        }
        self.line(at, st, run, flex, &mut out);
        out.sort_by_key(|x| x.0);
        out.into_iter().map(|x| x.1).collect()
    }
    /// 文字と小さな箱が混ざる行を、折り返す横並びにする
    fn wrap(&mut self, at: usize, st: &Rc<Style>, justify: Align, kids: Vec<usize>) -> NodeId {
        let blank = Rc::new(Style { display: Display::Flex, color: st.color, vars: st.vars.clone(), hits: st.hits, shown: st.shown, ..Default::default() });
        let w = self.cell(self.l.cells[at].node, 9, blank, at, What::Box);
        self.l.cells[at].kids.push(w);
        for &k in &kids { self.l.cells[k].parent = w; self.l.cells[k].base = w; }
        let nodes: Vec<NodeId> = kids.iter().map(|&k| self.l.cells[k].t).collect();
        self.l.cells[w].kids = kids;
        let ts = t::Style { display: t::Display::Flex, flex_wrap: if st.white == White::Nowrap { t::FlexWrap::NoWrap } else { t::FlexWrap::Wrap }, align_items: t::AlignItems::BASELINE,
            justify_content: content(justify).unwrap_or(t::JustifyContent::FLEX_START), ..Default::default() };
        let n = self.l.taffy.new_with_children(ts, &nodes).unwrap();
        self.l.cells[w].t = n;
        n
    }
    fn line(&mut self, at: usize, st: &Rc<Style>, run: Vec<Item>, flex: bool, out: &mut Vec<(i32, NodeId)>) {
        if run.is_empty() { return; }
        let plain = run.iter().all(|i| !matches!(i, Item::El(..)));
        if plain {
            let (mut text, mut from, mut style) = (String::new(), Vec::new(), st.clone());
            for i in run { match i { Item::Text(t, f, s) => { text.push_str(&t); from.extend(f); style = s; } Item::Break => text.push('\n'), _ => {} } }
            let text = squash_lines(&text, st.white);
            if text.is_empty() { return; }
            let n = self.text(at, text, from, &style);
            out.push((0, n));
            return;
        }
        debug_assert!(!flex);
        let mut kids = Vec::new();
        let last = run.len() - 1;
        for (k, i) in run.into_iter().enumerate() {
            match i {
                Item::El(i, _) => kids.push(i),
                Item::Text(t, f, s) => {
                    let mut t = squash(&t, s.white);
                    if k == 0 { t = t.trim_start().to_owned(); }
                    if k == last { t = t.trim_end().to_owned(); }
                    if t.is_empty() { continue; }
                    self.text(at, t, f, &s);
                    kids.push(self.l.cells[at].kids.pop().unwrap());
                }
                Item::Break => {}
            }
        }
        if kids.is_empty() { return; }
        let w = self.wrap(at, st, st.text_align, kids);
        out.push((0, w));
    }
}
