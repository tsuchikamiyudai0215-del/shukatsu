//! 画面の要素の木。中身は画面のコード（win/js/dom.js）から、変わった分だけ届く。
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

/// 名前（タグ・クラス・属性）は数に置き換えて比べる。毎回文字を比べると、行が増えたときに間に合わない
#[derive(Clone, Copy, PartialEq, Eq, Hash, Default, Debug)]
pub struct Atom(pub u32);
thread_local! { static ATOMS: RefCell<HashMap<String, u32>> = RefCell::default(); }
pub fn atom(s: &str) -> Atom {
    ATOMS.with_borrow_mut(|m| {
        if let Some(&n) = m.get(s) { return Atom(n); }
        let n = m.len() as u32 + 1;
        m.insert(s.to_owned(), n);
        Atom(n)
    })
}

pub fn name_of(a: Atom) -> String { ATOMS.with_borrow(|m| m.iter().find(|x| *x.1 == a.0).map(|x| x.0.clone()).unwrap_or_default()) }

/// 番号で引く表のための、軽いハッシュ
#[derive(Default)]
pub struct Quick(u64);
impl Hasher for Quick {
    fn finish(&self) -> u64 { self.0 }
    fn write(&mut self, b: &[u8]) { for &b in b { self.write_u64(b as u64); } }
    fn write_u32(&mut self, n: u32) { self.write_u64(n as u64); }
    fn write_u64(&mut self, n: u64) { self.0 = (self.0.rotate_left(5) ^ n).wrapping_mul(0x517c_c1b7_2722_0a95); }
    fn write_usize(&mut self, n: usize) { self.write_u64(n as u64); }
    fn write_u8(&mut self, n: u8) { self.write_u64(n as u64); }
}
pub type Map<K, V> = HashMap<K, V, BuildHasherDefault<Quick>>;

#[derive(Default, Debug)]
pub struct Node {
    /// 文字だけのノードなら、その文字
    pub text: Option<String>,
    pub name: String,
    pub tag: Atom,
    pub id: Atom,
    pub classes: Vec<Atom>,
    pub attrs: Vec<(Atom, String)>,
    pub kids: Vec<u32>,
    pub parent: u32,
    pub value: Option<String>,
    pub checked: bool,
}
impl Node {
    pub fn attr(&self, name: &str) -> Option<&str> { let a = atom(name); self.attrs.iter().find(|x| x.0 == a).map(|x| x.1.as_str()) }
    pub fn has(&self, name: &str) -> bool { self.attr(name).is_some() }
    pub fn is(&self, class: &str) -> bool { self.classes.contains(&atom(class)) }
}

#[derive(Default)]
pub struct Tree {
    pub nodes: Map<u32, Node>,
    pub root: u32,
    pub focus: u32,
    /// マウスの下にある要素と、その親たち
    pub hover: Vec<u32>,
    /// 押している要素と、その親たち
    pub active: Vec<u32>,
    /// 最後の操作がキーだったか（:focus-visible に使う）
    pub keyboard: bool,
}

#[derive(Deserialize)]
struct Wire {
    i: u32,
    x: Option<String>,
    t: Option<String>,
    #[serde(default)] a: HashMap<String, String>,
    #[serde(default)] c: Vec<u32>,
    v: Option<String>,
    #[serde(default)] k: bool,
}
#[derive(Deserialize)]
struct Batch { n: Vec<Wire>, g: Vec<u32>, f: u32, root: u32 }

/// 何が変わったか。文字だけなら、見た目の計算と並べ直しの多くを省ける
#[derive(Default)]
pub struct Change { pub texts: Vec<u32>, pub shape: bool, pub focus: bool }

/// ガラスで描く部品。v2 の js/ui/glass.js の RULES と同じ割り当て
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind { Bar, Chips, Pane, Menu, Knob, Card, Button, Toast, Badge }

impl Tree {
    pub fn apply(&mut self, json: &str) -> Change {
        let b: Batch = serde_json::from_str(json).expect("木の知らせが読めません");
        let mut ch = Change { focus: b.f != self.focus, ..Default::default() };
        self.focus = b.f;
        self.root = b.root;
        for id in b.g { self.nodes.remove(&id); ch.shape = true; }
        let links: Vec<(u32, Vec<u32>)> = b.n.iter().filter(|w| w.x.is_none()).map(|w| (w.i, w.c.clone())).collect();
        for w in b.n {
            if let Some(x) = w.x {
                match self.nodes.get_mut(&w.i) {
                    Some(n) => { if n.text.as_ref() != Some(&x) { n.text = Some(x); ch.texts.push(w.i); } }
                    None => { self.nodes.insert(w.i, Node { text: Some(x), ..Default::default() }); ch.shape = true; }
                }
                continue;
            }
            ch.shape = true;
            let name = w.t.unwrap_or_default();
            let mut n = Node { tag: atom(&name.to_ascii_lowercase()), name, kids: w.c, value: w.v, checked: w.k, parent: self.nodes.get(&w.i).map_or(0, |n| n.parent), ..Default::default() };
            for (k, v) in w.a {
                match k.as_str() {
                    "id" => n.id = atom(&v),
                    "class" => n.classes = v.split_whitespace().map(atom).collect(),
                    _ => {}
                }
                n.attrs.push((atom(&k), v));
            }
            mark(&mut n);
            self.nodes.insert(w.i, n);
        }
        for (p, kids) in links { for k in kids { if let Some(n) = self.nodes.get_mut(&k) { n.parent = p; } } }
        ch
    }
    pub fn get(&self, id: u32) -> Option<&Node> { self.nodes.get(&id) }
    /// その要素から根までの番号
    pub fn chain(&self, mut id: u32) -> Vec<u32> {
        let mut out = Vec::new();
        while let Some(n) = self.nodes.get(&id) { out.push(id); id = n.parent; }
        out
    }
    pub fn up(&self, id: u32, test: impl Fn(&Node) -> bool) -> Option<u32> { self.chain(id).into_iter().find(|i| test(&self.nodes[i])) }
    pub fn within(&self, id: u32, of: u32) -> bool { self.chain(id).contains(&of) }
    pub fn text_of(&self, id: u32, out: &mut String) {
        let Some(n) = self.nodes.get(&id) else { return };
        if let Some(t) = &n.text { out.push_str(t); }
        for &k in &n.kids { self.text_of(k, out); }
    }
}

pub fn kind(n: &Node) -> Option<Kind> {
    thread_local! { static K: (Vec<(Atom, Kind)>, Vec<(Atom, Kind)>) = (
        [("tabbar", Kind::Bar), ("seg", Kind::Bar), ("toast", Kind::Toast), ("stale", Kind::Badge)].map(|(s, k)| (atom(s), k)).to_vec(),
        [("tabseg", Kind::Bar), ("chiptrack", Kind::Chips), ("card", Kind::Pane), ("spotbox", Kind::Pane), ("dlg", Kind::Pane), ("gmenu", Kind::Menu), ("slide-knob", Kind::Knob),
            ("hero", Kind::Card), ("stripitem", Kind::Card), ("pcard", Kind::Card), ("big", Kind::Button), ("gh", Kind::Button), ("sideclose", Kind::Button), ("acct", Kind::Button), ("btngroup", Kind::Button)]
            .map(|(s, k)| (atom(s), k)).to_vec(),
    ) }
    K.with(|(ids, classes)| ids.iter().find(|x| x.0 == n.id).or_else(|| classes.iter().find(|x| n.classes.contains(&x.0))).map(|x| x.1))
}
/// ガラスになる要素に、CSS が見る印を付ける。画面のコードは印を使わないので、Rust の側だけにある
fn mark(n: &mut Node) {
    let mut put = |k: &str, v: &str| n.attrs.push((atom(k), v.into()));
    match kind(&Node { id: n.id, classes: n.classes.clone(), ..Default::default() }) {
        Some(Kind::Bar) => { put("data-glass-ready", ""); put("data-glass-lens", ""); }
        Some(Kind::Chips) => put("data-glass-lens", ""),
        Some(Kind::Pane) => { put("data-glass-ready", ""); put("data-glass-look", "pane"); }
        Some(Kind::Menu) => { put("data-glass-ready", ""); put("data-glass-look", "menu"); }
        Some(Kind::Card) => { put("data-glass-ready", ""); put("data-glass-host", ""); }
        Some(k) => {
            put("data-glass-ready", "");
            // 青などの塗りは色を残す。白や灰色の塗りは、どれも同じガラスにそろえる
            let paint = n.attrs.iter().find(|a| a.0 == atom("style")).map(|a| a.1.clone()).unwrap_or_default();
            let colored = ["--blue", "--hot", "--go", "--wait", "--indigo", "--fail"].iter().any(|c| paint.split(';').any(|d| d.trim_start().starts_with("background") && d.contains(c)));
            if k == Kind::Button && !colored { n.attrs.push((atom("data-glass-plain"), String::new())); }
        }
        None => {}
    }
    if n.name == "html" { n.classes.push(atom("glass-on")); }
    if n.name == "button" {
        let role = match (n.id, n.attr("data-act")) {
            (i, _) if [atom("tb-list"), atom("tb-pass"), atom("sg0"), atom("sg1")].contains(&i) => "tab",
            (_, Some("tab")) => "tab",
            (_, Some("filt")) => "radio",
            _ => return,
        };
        n.attrs.push((atom("role"), role.into()));
    }
}
