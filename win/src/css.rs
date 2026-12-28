//! 今のアプリの CSS（v2/css/app.css）を読んで、要素ごとの見た目を決める係。
//! ブラウザの CSS を全部は扱わない。app.css が使っている書き方だけを読む。
//! 見た目の値を Rust に書き写さないのは、v2 の CSS を直したときに Windows 版だけ古い見た目で残らないようにするため。
//!   css/style.rs   見た目の値の形
//!   css/select.rs  選び方（.row:hover など）を読んで、要素に当てる
//!   css/read.rs    CSS の文章を、規則の並びに分ける
//!   css/value.rs   値（長さ・色・動き）を読む
//!   css/set.rs     名前と値を1つずつ、見た目に入れる
mod read;
mod select;
mod set;
mod style;
mod value;

pub use style::{Align, Cols, Cursor, Display, Flow, Len, Motion, Paint, Pos, Rgba, Shadow, Style, Track, White, Xf, same_inherit};
pub use value::over;

use crate::tree::{Atom, Map, Node, Tree};
use read::{BASE, Decl, Frames, Rule, decls, strip};
use select::{Test, hit, split, test_has_state};
use set::set;
use std::collections::HashMap;
use std::rc::Rc;
use value::Cx;

/// 要素ごとの見た目の表
pub type Styles = Map<(u32, u8), Rc<Style>>;

pub struct Css {
    rules: Vec<Rule>,
    /// 擬似要素（0: 本体, 1: ::before, 2: ::after）ごとに分けて引く
    by_key: [HashMap<Atom, Vec<u32>>; 3],
    loose: [Vec<u32>; 3],
    /// 先祖に :hover / :active を持つ規則（例: .row:hover .sub）が1つでもあるか
    pub has_ancestor_state: bool,
    /// background: inherit を使う規則の対象キー（その子だけ親の背景変化を伝播する）
    bg_inherit_keys: Vec<Atom>,
    bg_inherit_loose: bool,
    media: Vec<String>,
    on: Vec<bool>,
    frames: HashMap<String, Frames>,
    pub view: (f32, f32),
    /// 読めずに捨てた選び方（試験で、使う規則が落ちていないかを見る）
    #[cfg(test)]
    lost: Vec<String>,
    /// 目印は親の見た目の番地なので、親も一緒に持っておく。親が捨てられると、同じ番地に来た別の部品の見た目を拾ってしまう
    cache: HashMap<(usize, Vec<u32>, String, u8), (Rc<Style>, Rc<Style>)>,
    /// いちばん外の親。毎回作ると、上の表が使い回せない（top は窓、bare は絵の中の線）
    pub top: Rc<Style>,
    pub bare: Rc<Style>,
}

impl Css {
    pub fn new(src: &str) -> Self {
        let mut c = Css { rules: Vec::new(), by_key: Default::default(), loose: Default::default(), has_ancestor_state: false, bg_inherit_keys: Vec::new(), bg_inherit_loose: false, media: Vec::new(), on: Vec::new(), frames: HashMap::new(), view: (0.0, 0.0), cache: HashMap::new(),
            top: Rc::new(Style { display: Display::Block, ..Default::default() }), bare: Default::default(),
            #[cfg(test)]
            lost: Vec::new() };
        c.read(BASE, None);
        for r in &mut c.rules { r.spec = 0; }
        c.read(&strip(src), None);
        for (i, r) in c.rules.iter().enumerate() {
            if r.sel.len() > 1 && r.sel[1..].iter().any(|(_, ts)| ts.iter().any(test_has_state)) { c.has_ancestor_state = true; }
            let p = r.pseudo as usize;
            let last = &r.sel[0].1;
            let key = last.iter().find_map(|t| if let Test::Id(a) = t { Some(*a) } else { None })
                .or_else(|| last.iter().find_map(|t| if let Test::Class(a) = t { Some(*a) } else { None }))
                .or_else(|| last.iter().find_map(|t| if let Test::Tag(a) = t { Some(*a) } else { None }));
            if r.decls.iter().any(|d| d.name == "background" && d.value == "inherit") {
                match key { Some(k) if !c.bg_inherit_keys.contains(&k) => c.bg_inherit_keys.push(k), Some(_) => {} None => c.bg_inherit_loose = true }
            }
            match key { Some(k) => c.by_key[p].entry(k).or_default().push(i as u32), None => c.loose[p].push(i as u32) }
        }
        c
    }
    pub fn may_inherit_bg(&self, n: &Node) -> bool {
        self.bg_inherit_loose || self.bg_inherit_keys.iter().any(|k| n.id == *k || n.tag == *k || n.classes.contains(k))
    }
    /// 窓の大きさが変わった。幅で切り替わる規則を選び直す
    pub fn resize(&mut self, w: f32, h: f32) {
        self.view = (w, h);
        self.cache.clear();
        self.on = self.media.iter().map(|q| split(q, ' ').join(" ").split(" and ").all(|p| {
            let p = p.trim().trim_matches(['(', ')']);
            let Some((k, v)) = p.split_once(':') else { return false };
            let n = v.trim().trim_end_matches("px").parse::<f32>().unwrap_or(0.0);
            match k.trim() { "min-width" => w >= n, "max-width" => w <= n, "max-height" => h <= n, "orientation" => (v.trim() == "landscape") == (w >= h), _ => false }
        })).collect();
    }

    /// 要素の見た目。親の見た目と当たる規則の組が同じなら、前に計算したものを使い回す
    pub fn style(&mut self, t: &Tree, id: u32, pseudo: u8, parent: &Rc<Style>) -> Option<Rc<Style>> {
        let n = t.get(id)?;
        let p = pseudo as usize;
        let mut hits: Vec<u32> = Vec::with_capacity(16);
        let by = &self.by_key[p];
        let lists = std::iter::once(&n.id).chain(&n.classes).chain(std::iter::once(&n.tag)).filter_map(|a| by.get(a)).chain(std::iter::once(&self.loose[p]));
        for l in lists { for &i in l {
            let r = &self.rules[i as usize];
            if r.media.is_none_or(|m| self.on[m]) && hit(t, id, &r.sel, 0) { hits.push(i); }
        } }
        if pseudo > 0 && hits.is_empty() { return None; }
        hits.sort_by_key(|&i| (self.rules[i as usize].spec, i));
        let inline = if pseudo == 0 { n.attr("style").unwrap_or_default() } else { "" };
        let key = (Rc::as_ptr(parent) as usize, hits, inline.to_owned(), pseudo);
        if let Some(s) = self.cache.get(&key) { return Some(s.1.clone()); }
        let own = decls(inline);
        let mut list: Vec<&Decl> = key.1.iter().flat_map(|&i| self.rules[i as usize].decls.iter()).chain(&own).collect();
        list.sort_by_key(|d| d.strong);
        let mut s = Style::inherit(parent);
        self.fill(&mut s, parent, &list);
        // 擬似要素の横並び・縦並びの中では、文字扱いの箱も箱になる（flex の子はブロックになる決まり）
        if matches!(parent.display, Display::Flex | Display::InlineFlex | Display::Grid) || matches!(s.pos, Pos::Absolute | Pos::Fixed) {
            s.display = match s.display { Display::Inline | Display::InlineBlock => Display::Block, Display::InlineFlex => Display::Flex, d => d };
        }
        let s = Rc::new(s);
        self.cache.insert(key, (parent.clone(), s.clone()));
        Some(s)
    }
    /// 使い回しの表が大きくなりすぎたら捨てる（動かしている間は、毎コマ違う style 属性が来るため）
    pub fn trim(&mut self) -> bool { if self.cache.len() > 6000 { self.cache.clear(); true } else { false } }

    fn fill(&self, s: &mut Style, parent: &Style, list: &[&Decl]) {
        if list.iter().any(|d| d.name.starts_with("--")) {
            let mut vars = (*s.vars).clone();
            for d in list.iter().filter(|d| d.name.starts_with("--")) { vars.insert(d.name.clone(), d.value.clone()); }
            // 変数の中の変数は、その場で開いておく。子が別の値で上書きしても、親で決まった値が変わらないように
            let names: Vec<String> = list.iter().filter(|d| d.name.starts_with("--")).map(|d| d.name.clone()).collect();
            for k in names { let v = open(&vars[&k], &vars, 0); vars.insert(k, v); }
            s.vars = Rc::new(vars);
        }
        let vars = s.vars.clone();
        let cx = |s: &Style| Cx { em: s.size, view: self.view, lh: s.lh, color: s.color };
        // 文字の大きさと色は、ほかの値の基準になるので先に決める
        for first in [true, false] { for d in list {
            let early = matches!(d.name.as_str(), "font-size" | "color" | "font");
            if d.name.starts_with("--") || early != first { continue; }
            let v = if d.value.contains("var(") { open(&d.value, &vars, 0) } else { d.value.clone() };
            let mut c = cx(s);
            if first { c.em = parent.size; if d.name == "color" { c.color = parent.color; } }
            set(s, parent, &d.name, &v, &c);
        } }
    }
    /// keyframes の、割合 t のときの見た目。動くのは opacity・transform・scale だけ
    pub fn frame(&self, base: &Style, m: &Motion, t: f32) -> Option<(Option<f32>, Option<Xf>, Option<f32>, Option<f32>)> {
        let f = self.frames.get(&m.name)?;
        let get = |names: &[&str], read: &dyn Fn(&Style) -> [f32; 7]| -> Option<[f32; 7]> {
            let at: Vec<(f32, [f32; 7])> = f.iter().filter(|(_, d)| d.iter().any(|d| names.contains(&d.name.as_str()))).map(|(k, d)| {
                let mut s = base.clone();
                self.fill(&mut s, base, &d.iter().filter(|d| names.contains(&d.name.as_str())).collect::<Vec<_>>());
                (*k, read(&s))
            }).collect();
            let own = read(base);
            if at.is_empty() { return None; }
            let i = at.partition_point(|a| a.0 <= t);
            let (a, b) = (if i > 0 { at[i - 1] } else { (0.0, own) }, if i < at.len() { at[i] } else if at[at.len() - 1].0 >= 1.0 { return Some(at[at.len() - 1].1) } else { (1.0, own) });
            let k = m.ease.at(((t - a.0) / (b.0 - a.0).max(1e-6)).clamp(0.0, 1.0));
            Some(std::array::from_fn(|i| a.1[i] + (b.1[i] - a.1[i]) * k))
        };
        let o = get(&["opacity"], &|s| [s.opacity, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]).map(|v| v[0]);
        let x = get(&["transform"], &|s| [s.xf.x.px, s.xf.x.pct, s.xf.y.px, s.xf.y.pct, s.xf.sx, s.xf.sy, s.xf.rot]).map(|x| Xf { x: Len { px: x[0], pct: x[1], auto: false }, y: Len { px: x[2], pct: x[3], auto: false }, sx: x[4], sy: x[5], rot: x[6] });
        let z = get(&["scale"], &|s| [s.zoom, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]).map(|v| v[0]);
        let g = get(&["background-position"], &|s| [s.sheen_at, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]).map(|v| v[0]);
        Some((o, x, z, g))
    }
}

/// var() を中身に置き換える
fn open(v: &str, vars: &HashMap<String, String>, deep: u8) -> String {
    let Some(i) = v.find("var(") else { return v.to_owned() };
    if deep > 12 { return String::new(); }
    let mut d = 0;
    let e = v[i + 3..].char_indices().find(|&(_, c)| { if c == '(' { d += 1 } else if c == ')' { d -= 1 } d == 0 }).map_or(v.len() - 1, |x| i + 3 + x.0);
    let inner = &v[i + 4..e];
    let (name, or) = inner.split_once(',').map_or((inner, None), |(a, b)| (a, Some(b)));
    let to = vars.get(name.trim()).map(String::as_str).or(or).unwrap_or("").trim();
    open(&format!("{}{}{}", &v[..i], to, &v[e + 1..]), vars, deep + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    const APP: &str = include_str!("../../v2/css/app.css");
    fn page(html: &str) -> Tree {
        let mut t = Tree::default();
        t.apply(html);
        t
    }
    fn node(i: u32, tag: &str, attrs: &str, kids: &str) -> String { format!(r#"{{"i":{i},"t":"{tag}","a":{{{attrs}}},"c":[{kids}]}}"#) }
    fn walk(css: &mut Css, t: &Tree, path: &[u32]) -> Rc<Style> {
        let mut s = Rc::new(Style::default());
        for &i in path { s = css.style(t, i, 0, &s).unwrap(); }
        s
    }
    #[test]
    fn 今のアプリの見た目を読める() {
        let mut css = Css::new(APP);
        css.resize(1440.0, 900.0);
        assert_eq!(css.lost.iter().filter(|s| !s.contains("::-webkit")).collect::<Vec<_>>(), Vec::<&String>::new());
        let t = page(&format!(r#"{{"n":[{},{},{},{},{},{}],"g":[],"f":0,"root":1}}"#,
            node(1, "html", "", "2"), node(2, "body", "", "3,5"), node(3, "div", r#""class":"row is-hot","style":"animation-delay:18ms""#, "4"),
            node(4, "b", r#""class":"name""#, ""), node(5, "div", r#""class":"card detail""#, "6"), node(6, "input", r#""class":"f""#, "")));
        let body = walk(&mut css, &t, &[1, 2]);
        assert_eq!((body.display, body.gap, body.pad[3].px, body.pad[0].px), (Display::Flex, [28.0; 2], 36.0, 28.0));
        let row = walk(&mut css, &t, &[1, 2, 3]);
        assert_eq!((row.radius.px, row.squircle, row.pad[0].px, row.shadow.len(), row.bg.len()), (46.0, true, 15.0, 3, 1));
        // 入力欄は、丸と squircle の間の曲がり方
        let field = walk(&mut css, &t, &[1, 2, 5, 6]);
        assert!(field.radius.px == 21.0 && !field.squircle && (field.bend - 2.6).abs() < 0.01, "{:?} {}", field.radius.px, field.bend);
        assert_eq!(row.moves.len(), 2);
        let name = walk(&mut css, &t, &[1, 2, 3, 4]);
        assert_eq!((name.weight, name.white, name.dots), (600, White::Nowrap, true));
        assert!((name.track + 0.022 * 17.5).abs() < 1e-4);
        // 幅が狭ければ、同じ要素でも別の規則になる
        css.resize(420.0, 820.0);
        assert_eq!(walk(&mut css, &t, &[1, 2]).display, Display::Block);
    }
    #[test]
    fn 光の輪はスイッチではキーで選んだときだけ出る() {
        let mut css = Css::new("input:focus-visible{opacity:.5}");
        css.resize(1000.0, 500.0);
        for (kind, keyboard, shown) in [("checkbox", false, false), ("checkbox", true, true), ("text", false, true)] {
            let mut t = page(&format!(r#"{{"n":[{}],"g":[],"f":1,"root":1}}"#, node(1, "input", &format!(r#""type":"{kind}""#), "")));
            t.keyboard = keyboard;
            assert_eq!(walk(&mut css, &t, &[1]).opacity == 0.5, shown, "{kind} {keyboard}");
        }
    }
    #[test]
    fn 親が捨てられても別の親の見た目を拾わない() {
        let mut css = Css::new("b{color:red}");
        css.resize(1000.0, 500.0);
        let t = page(&format!(r#"{{"n":[{}],"g":[],"f":0,"root":1}}"#, node(1, "b", "", "")));
        // 親を作っては捨てると、同じ番地に次の親が来やすい
        for n in 1..200 {
            let parent = Rc::new(Style { size: n as f32, ..Default::default() });
            assert_eq!(css.style(&t, 1, 0, &parent).unwrap().size, n as f32);
        }
    }
}
