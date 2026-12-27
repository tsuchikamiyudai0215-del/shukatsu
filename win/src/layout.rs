//! 箱を並べる係。見た目（css.rs）と木（tree.rs）から、それぞれの箱の位置と大きさを決める。
//! 計算そのものは taffy（ブロック・flex・grid）に任せ、ここでは「文字の並び」を箱に直すところを受け持つ。
use crate::page::Fold;
use crate::css::{Align, Cols, Css, Display, Flow, Len, Pos, Style, Styles, Track, White};
use crate::text::{Face, Fit, Font, Texts};
use crate::tree::{Kind, Map, Tree};
use std::rc::Rc;
use taffy::prelude as t;
use taffy::{AvailableSpace, NodeId, TaffyTree};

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

pub fn font(st: &Style, texts: &Texts, text: &str, s: f32) -> Font {
    let face = if st.mono { Face::Mono } else { Face::Ui };
    let line = st.lh.map_or_else(|| texts.line(st.size, face, text), |l| l * st.size);
    Font { size: st.size * s, weight: st.weight, face, track: st.track / st.size, line: line * s }
}
/// HTML の空白のまとめ方。続いた空白と改行を1つにする
fn squash(s: &str, white: White) -> String {
    if matches!(white, White::Pre | White::PreLine) { return s.to_owned(); }
    let mut out = String::with_capacity(s.len());
    let mut gap = false;
    for c in s.chars() { if matches!(c, ' ' | '\n' | '\t' | '\r') { if !gap { out.push(' '); } gap = true; } else { out.push(c); gap = false; } }
    out
}

struct Build<'a> { l: &'a mut Layout, css: &'a mut Css, tree: &'a Tree }

fn dim(l: Len) -> t::Dimension {
    // % と px が混ざる幅は、伸ばせば同じになるもの（100% - 余白）だけを使っている
    if l.auto || (l.pct == 1.0 && l.px != 0.0) { t::Dimension::auto() } else if l.pct != 0.0 { t::Dimension::percent(l.pct) } else { t::Dimension::length(l.px) }
}
fn lpa(l: Len) -> t::LengthPercentageAuto { if l.auto { t::LengthPercentageAuto::auto() } else if l.pct != 0.0 { t::LengthPercentageAuto::percent(l.pct) } else { t::LengthPercentageAuto::length(l.px) } }
fn lp(l: Len) -> t::LengthPercentage { if l.pct != 0.0 { t::LengthPercentage::percent(l.pct) } else { t::LengthPercentage::length(l.px) } }
fn rect<T>(l: [Len; 4], f: impl Fn(Len) -> T) -> t::Rect<T> { t::Rect { top: f(l[0]), right: f(l[1]), bottom: f(l[2]), left: f(l[3]) } }
fn items(a: Align) -> Option<t::AlignItems> { Some(match a { Align::Start => t::AlignItems::FLEX_START, Align::End => t::AlignItems::FLEX_END, Align::Center => t::AlignItems::CENTER, Align::Stretch => t::AlignItems::STRETCH, Align::Baseline => t::AlignItems::BASELINE, _ => return None }) }
fn content(a: Align) -> Option<t::JustifyContent> { Some(match a { Align::Start => t::JustifyContent::FLEX_START, Align::End => t::JustifyContent::FLEX_END, Align::Center => t::JustifyContent::CENTER, Align::Between => t::JustifyContent::SPACE_BETWEEN, _ => return None }) }
fn over(f: Flow) -> taffy::Overflow { match f { Flow::Visible => taffy::Overflow::Visible, Flow::Clip => taffy::Overflow::Clip, Flow::Hide => taffy::Overflow::Hidden, Flow::Scroll => taffy::Overflow::Scroll } }

fn convert(s: &Style, button: bool) -> t::Style {
    let mut o = t::Style {
        display: match s.display { Display::Flex | Display::InlineFlex => t::Display::Flex, Display::Grid => t::Display::Grid, Display::None => t::Display::None, _ if s.apart => t::Display::FlowRoot, _ => t::Display::Block },
        position: match s.pos { Pos::Static => taffy::Position::Static, Pos::Relative => taffy::Position::Relative, Pos::Absolute => taffy::Position::Absolute, Pos::Fixed => taffy::Position::Fixed, Pos::Sticky => taffy::Position::Sticky },
        overflow: taffy::Point { x: over(s.over[0]), y: over(s.over[1]) },
        size: t::Size { width: dim(s.w), height: dim(s.h) },
        min_size: t::Size { width: lpa(s.min_w), height: lpa(s.min_h) },
        max_size: t::Size { width: lpa(s.max_w), height: lpa(s.max_h) },
        margin: rect(s.margin, lpa), padding: rect(s.pad, lp), border: rect(s.border.map(Len::px), lp),
        flex_direction: if s.dir_col { t::FlexDirection::Column } else { t::FlexDirection::Row },
        flex_wrap: if s.wrap { t::FlexWrap::Wrap } else { t::FlexWrap::NoWrap },
        flex_grow: s.grow, flex_shrink: s.shrink, flex_basis: dim(s.basis),
        align_self: items(s.own),
        gap: t::Size { width: lp(Len::px(s.gap[1])), height: lp(Len::px(s.gap[0])) },
        ..Default::default()
    };
    o.inset = rect(s.inset, lpa);
    if let Some(a) = items(s.items) { o.align_items = a; }
    if let Some(a) = items(s.justify_items) { o.justify_items = a; }
    if let Some(a) = content(s.justify) { o.justify_content = a; }
    // ボタンは、中の文字がひとりでに上下の真ん中へ来る
    if button && matches!(o.display, t::Display::Block | t::Display::FlowRoot) { o.display = t::Display::Flex; o.flex_direction = t::FlexDirection::Column; o.justify_content = t::JustifyContent::CENTER; }
    match &s.cols {
        Some(Cols::Fill(min)) => o.grid_template_columns = vec![t::repeat("auto-fill", vec![t::minmax(t::length(*min), t::fr(1.0))])],
        Some(Cols::List(l)) => o.grid_template_columns = l.iter().map(|c| match c { Track::Px(p) => t::length(*p), Track::Fr(f) => t::fr(*f), Track::Auto => t::auto() }).collect(),
        None => {}
    }
    o
}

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

fn side(s: &Style) -> u8 { match s.text_align { Align::Center => 1, Align::End => 2, _ => 0 } }

/// 文字の箱の大きさ（CSS の px）と、上から1行目の足もとまでの長さ
fn measure(c: &Cell, texts: &mut Texts, s: f32, known: Option<f32>, avail: AvailableSpace) -> (f32, f32, f32) {
    let text = match &c.what { What::Text(t) => t.as_str(), What::Field => "", _ => return (0.0, 0.0, 0.0) };
    let f = font(&c.style, texts, text, s);
    let base = |f: Font| f.line / s * 0.5 + c.style.size * 0.41;
    if c.what == What::Field { return (150.0, f.line / s, base(f)); }
    let free = texts.get(text, f, Fit::Free);
    let (w, h) = (texts.labels[free].w / s, texts.labels[free].h / s);
    if c.style.white == White::Nowrap { return (w, h, base(f)); }
    let most = match (known, avail) {
        (Some(k), _) => k,
        (_, AvailableSpace::Definite(a)) => a,
        (_, AvailableSpace::MaxContent) => return (w, h, base(f)),
        // これより狭くはできない幅。日本語は1字ずつ、英数字は語のまとまりで折り返す
        (_, AvailableSpace::MinContent) => {
            let word = text.split(|c: char| c.is_whitespace() || !c.is_ascii()).max_by_key(|w| w.len()).unwrap_or("");
            let least = if c.style.any_break || word.is_empty() { c.style.size } else { let i = texts.get(word, f, Fit::Free); (texts.labels[i].w / s).max(c.style.size) };
            least.min(w)
        }
    };
    if w <= most + 0.3 { return (w, h, base(f)); }
    let i = texts.get(text, f, Fit::Wrap((most.max(1.0) * s * 64.0).round() / 64.0, side(&c.style)));
    (texts.labels[i].w / s, texts.labels[i].h / s, base(f))
}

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
    fn element(&mut self, id: u32, pseudo: u8, up: &Rc<Style>, parent: usize) -> Option<usize> {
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
/// <br> の改行は残し、もとの HTML の改行と空白はまとめる
fn squash_lines(s: &str, white: White) -> String {
    if white == White::Pre || white == White::PreLine { return s.to_owned(); }
    s.split('\n').map(|l| squash(l, white).trim().to_owned()).collect::<Vec<_>>().join("\n").trim_matches('\n').to_owned()
}
