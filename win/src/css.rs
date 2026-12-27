//! 今のアプリの CSS（v2/css/app.css）を読んで、要素ごとの見た目を決める係。
//! ブラウザの CSS を全部は扱わない。app.css が使っている書き方だけを読む。
//! 見た目の値を Rust に書き写さないのは、v2 の CSS を直したときに Windows 版だけ古い見た目で残らないようにするため。
use crate::tree::{Atom, Map, Node, Tree, atom};
use std::collections::HashMap;
use std::rc::Rc;

pub type Rgba = [f32; 4];

// ---------- 値 ----------
/// 長さ。% と px が混ざる式（calc）は、両方を足し合わせた形で持つ
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Len { pub px: f32, pub pct: f32, pub auto: bool }
impl Len {
    pub const AUTO: Len = Len { px: 0.0, pct: 0.0, auto: true };
    pub const ZERO: Len = Len { px: 0.0, pct: 0.0, auto: false };
    pub fn px(px: f32) -> Self { Len { px, ..Self::ZERO } }
    pub fn of(&self, full: f32) -> f32 { self.px + self.pct * full }
}
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Display { None, Contents, #[default] Inline, InlineBlock, InlineFlex, Block, Flex, Grid }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Pos { #[default] Static, Relative, Absolute, Fixed, Sticky }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Flow { #[default] Visible, Clip, Hide, Scroll }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Align { #[default] Normal, Start, End, Center, Stretch, Baseline, Between }
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum White { #[default] Normal, Nowrap, PreLine, Pre }
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Track { Px(f32), Fr(f32), Auto }
#[derive(Clone, PartialEq, Debug)]
pub enum Cols { List(Vec<Track>), Fill(f32) }

#[derive(Clone, PartialEq, Debug)]
pub enum Paint {
    Color(Rgba),
    /// 向き（度。180 が上から下）と、（位置, 色）の並び。位置は箱の長さに対する Len
    Linear(f32, Vec<(Len, Rgba)>),
}
#[derive(Clone, PartialEq, Debug)]
pub struct Shadow { pub inset: bool, pub x: f32, pub y: f32, pub blur: f32, pub spread: f32, pub color: Rgba }

/// 動かせる形にまとめた transform。並び順の違いは、読むときに「移動してから拡大」に直してある
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Xf { pub x: Len, pub y: Len, pub sx: f32, pub sy: f32, pub rot: f32 }
impl Default for Xf { fn default() -> Self { Xf { x: Len::ZERO, y: Len::ZERO, sx: 1.0, sy: 1.0, rot: 0.0 } } }

#[derive(Clone, PartialEq, Debug)]
pub enum Ease { Bezier([f32; 4]), Linear(Rc<Vec<(f32, f32)>>) }
impl Ease {
    pub fn at(&self, t: f32) -> f32 {
        if t <= 0.0 { return 0.0; }
        if t >= 1.0 { return 1.0; }
        match self {
            Ease::Bezier([x1, y1, x2, y2]) => {
                let f = |a: f32, b: f32, u: f32| { let v = 1.0 - u; 3.0 * v * v * u * a + 3.0 * v * u * u * b + u * u * u };
                let (mut lo, mut hi) = (0.0, 1.0);
                for _ in 0..18 { let m = (lo + hi) * 0.5; if f(*x1, *x2, m) < t { lo = m } else { hi = m } }
                f(*y1, *y2, (lo + hi) * 0.5)
            }
            Ease::Linear(p) => {
                let i = p.partition_point(|a| a.0 <= t).clamp(1, p.len() - 1);
                let (a, b) = (p[i - 1], p[i]);
                a.1 + (b.1 - a.1) * ((t - a.0) / (b.0 - a.0).max(1e-6)).clamp(0.0, 1.0)
            }
        }
    }
}
#[derive(Clone, PartialEq, Debug)]
pub struct Motion { pub name: String, pub dur: f32, pub delay: f32, pub ease: Ease, pub forever: bool, pub before: bool, pub after: bool }

#[derive(Clone, PartialEq, Debug)]
pub struct Style {
    pub display: Display, pub pos: Pos, pub inset: [Len; 4],
    pub w: Len, pub h: Len, pub min_w: Len, pub min_h: Len, pub max_w: Len, pub max_h: Len,
    pub margin: [Len; 4], pub pad: [Len; 4],
    pub border: [f32; 4], pub border_color: [Rgba; 4], pub border_on: [bool; 4], pub dotted: bool,
    pub radius: Len, pub squircle: bool, /* 角の曲がり方の指数（2 は丸、4 は squircle） */ pub bend: f32,
    pub over: [Flow; 2],
    pub dir_col: bool, pub wrap: bool, pub grow: f32, pub shrink: f32, pub basis: Len,
    pub items: Align, pub own: Align, pub justify: Align, pub justify_items: Align, pub gap: [f32; 2], pub order: i32, pub cols: Option<Cols>,
    /// 余白が外の余白と重ならない箱（contain: layout・paint）
    pub apart: bool,
    pub z: Option<i32>, pub isolate: bool, pub opacity: f32, pub xf: Xf, pub zoom: f32, pub origin: [Len; 2],
    pub color: Rgba, pub bg: Vec<Paint>, pub shadow: Vec<Shadow>, pub text_shadow: Option<(f32, Rgba)>, pub blur: f32,
    pub mono: bool, pub size: f32, pub weight: u16, pub lh: Option<f32>, pub track: f32, pub text_align: Align, pub white: White, pub dots: bool, pub any_break: bool,
    pub cursor: Cursor, pub hits: bool, pub shown: bool, pub content: Option<String>,
    /// 端の薄れ：左, 上, 右, 下 の（完全に消える位置, 濃くなる位置）
    pub fade: [(Len, Len); 4],
    pub outline: (f32, f32, Rgba), pub snap: bool,
    /// 線を描き足していく絵の、破線の長さとずれ（stroke-dasharray・stroke-dashoffset）
    pub dash: [f32; 2],
    /// 文字の形に切り抜いた塗り（位置と色の並び）と、その塗りを置く位置（background-position の x。1 が 100%）
    pub sheen: Option<Rc<Vec<(f32, Rgba)>>>, pub sheen_at: f32,
    pub moves: Rc<Vec<Motion>>, pub plays: Rc<Vec<Motion>>,
    pub vars: Rc<HashMap<String, String>>,
}
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Cursor { #[default] Default, Pointer, Text, Grab, Grabbing }

impl Default for Style {
    fn default() -> Self {
        let clear = [0.0; 4];
        Style {
            display: Display::Inline, pos: Pos::Static, inset: [Len::AUTO; 4], w: Len::AUTO, h: Len::AUTO, min_w: Len::AUTO, min_h: Len::AUTO, max_w: Len::AUTO, max_h: Len::AUTO,
            margin: [Len::ZERO; 4], pad: [Len::ZERO; 4], border: [0.0; 4], border_color: [clear; 4], border_on: [false; 4], dotted: false, radius: Len::ZERO, squircle: false, bend: 2.0, over: [Flow::Visible; 2],
            dir_col: false, wrap: false, grow: 0.0, shrink: 1.0, basis: Len::AUTO, items: Align::Normal, own: Align::Normal, justify: Align::Normal, justify_items: Align::Normal, gap: [0.0; 2], order: 0, cols: None,
            apart: false, z: None, isolate: false, opacity: 1.0, xf: Xf::default(), zoom: 1.0, origin: [Len { pct: 0.5, ..Len::ZERO }; 2],
            color: [1.0; 4], bg: Vec::new(), shadow: Vec::new(), text_shadow: None, blur: 0.0,
            mono: false, size: 16.0, weight: 400, lh: None, track: 0.0, text_align: Align::Start, white: White::Normal, dots: false, any_break: false,
            cursor: Cursor::Default, hits: true, shown: true, content: None, fade: [(Len::ZERO, Len::ZERO); 4], outline: (0.0, 0.0, clear), snap: false, dash: [0.0; 2], sheen: None, sheen_at: 0.0,
            moves: Default::default(), plays: Default::default(), vars: Default::default(),
        }
    }
}
impl Style {
    /// 子が受け継ぐ値だけを写す
    fn inherit(p: &Style) -> Style {
        Style {
            color: p.color, mono: p.mono, size: p.size, weight: p.weight, lh: p.lh, track: p.track, text_align: p.text_align, white: p.white, any_break: p.any_break,
            cursor: p.cursor, hits: p.hits, shown: p.shown, text_shadow: p.text_shadow, vars: p.vars.clone(), ..Default::default()
        }
    }
}

/// 子へ受け継ぐ値（と子に影響する親の display・radius）が同じか
pub fn same_inherit(a: &Style, b: &Style) -> bool {
    a.display == b.display && a.radius == b.radius && a.color == b.color && a.mono == b.mono && a.size == b.size
        && a.weight == b.weight && a.lh == b.lh && a.track == b.track && a.text_align == b.text_align
        && a.white == b.white && a.any_break == b.any_break && a.cursor == b.cursor && a.hits == b.hits
        && a.shown == b.shown && a.text_shadow == b.text_shadow
        && (Rc::ptr_eq(&a.vars, &b.vars) || a.vars == b.vars)
}

fn test_has_state(x: &Test) -> bool {
    match x {
        Test::Hover | Test::Active => true,
        Test::Is(l) | Test::Not(l) | Test::Has(l) => l.iter().any(|s| s.iter().any(|(_, ts)| ts.iter().any(test_has_state))),
        _ => false,
    }
}

// ---------- 選び方 ----------
#[derive(Clone, Debug)]
enum Test {
    Tag(Atom), Id(Atom), Class(Atom), Attr(Atom, Option<(char, String)>),
    Hover, Active, Focus, FocusVisible, Checked, Empty, First, Last, Only, Nth(usize), Root,
    Is(Vec<Sel>), Not(Vec<Sel>), Has(Vec<Sel>),
}
/// 右から順に持つ。[0] が当てたい要素で、うしろへ行くほど親や兄
type Sel = Vec<(char, Vec<Test>)>;

fn split(s: &str, by: char) -> Vec<&str> {
    let (mut out, mut from, mut d, mut q) = (Vec::new(), 0, 0i32, None);
    for (i, c) in s.char_indices() {
        match (q, c) {
            (Some(x), _) if c == x => q = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => q = Some(c),
            (None, '(' | '[') => d += 1,
            (None, ')' | ']') => d -= 1,
            _ if c == by && d == 0 => { out.push(&s[from..i]); from = i + c.len_utf8(); }
            _ => {}
        }
    }
    out.push(&s[from..]);
    out
}
fn words(s: &str) -> Vec<&str> { split(s, ' ').into_iter().map(str::trim).filter(|x| !x.is_empty()).collect() }

/// 選び方1つを読む。返すのは、選び方・詳しさ・擬似要素（0 なし, 1 ::before, 2 ::after）。知らない書き方なら None
fn selector(s: &str) -> Option<(Sel, u32, u8)> {
    let b = s.trim();
    let mut parts: Vec<(char, Vec<Test>)> = Vec::new();
    let (mut spec, mut pseudo, mut by, mut i) = (0u32, 0u8, ' ', 0usize);
    let ident = |t: &str| t.find(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_')).unwrap_or(t.len());
    if let Some(c @ ('>' | '+' | '~')) = b.chars().next() { by = c; i = 1; }
    while i < b.len() {
        let r = &b[i..];
        let t = r.trim_start();
        if t.len() != r.len() || t.starts_with(['>', '+', '~']) {
            let c = t.chars().next()?;
            if matches!(c, '>' | '+' | '~') { by = c; i = b.len() - t.len() + 1; i += b[i..].len() - b[i..].trim_start().len(); } else { by = ' '; i = b.len() - t.len(); }
            continue;
        }
        let mut tests = Vec::new();
        loop {
            let r = &b[i..];
            let Some(c) = r.chars().next() else { break };
            if c.is_whitespace() || matches!(c, '>' | '+' | '~') { break; }
            match c {
                '*' => i += 1,
                '#' | '.' => {
                    let n = ident(&r[1..]);
                    let a = atom(&r[1..1 + n]);
                    tests.push(if c == '#' { spec += 10_000; Test::Id(a) } else { spec += 100; Test::Class(a) });
                    i += 1 + n;
                }
                '[' => {
                    let e = r.find(']')?;
                    let x = &r[1..e];
                    spec += 100;
                    tests.push(match x.find('=') {
                        None => Test::Attr(atom(x.trim()), None),
                        Some(p) => {
                            let op = x[..p].chars().last()?;
                            let (k, op) = if "^$*~".contains(op) { (&x[..p - 1], op) } else { (&x[..p], '=') };
                            Test::Attr(atom(k.trim()), Some((op, x[p + 1..].trim().trim_matches(['"', '\'']).to_owned())))
                        }
                    });
                    i += e + 1;
                }
                ':' => {
                    let two = r.starts_with("::");
                    let at = if two { 2 } else { 1 };
                    let n = ident(&r[at..]);
                    let name = &r[at..at + n];
                    let mut len = at + n;
                    let arg = r[len..].starts_with('(').then(|| {
                        let mut d = 0;
                        let e = r[len..].char_indices().find(|&(_, c)| { if c == '(' { d += 1 } else if c == ')' { d -= 1 } d == 0 }).map(|x| x.0)?;
                        let a = &r[len + 1..len + e];
                        len += e + 1;
                        Some(a)
                    }).flatten();
                    if two || name == "before" || name == "after" {
                        pseudo = match name { "before" => 1, "after" => 2, _ => return None };
                        spec += 1;
                    } else {
                        let list = |a: &str| -> Option<(Vec<Sel>, u32)> {
                            let l: Vec<_> = split(a, ',').into_iter().map(selector).collect::<Option<_>>()?;
                            let most = l.iter().map(|x| x.1).max().unwrap_or(0);
                            Some((l.into_iter().map(|x| x.0).collect(), most))
                        };
                        if !matches!(name, "is" | "where" | "not" | "has") { spec += 100; }
                        tests.push(match name {
                            "is" => { let (l, m) = list(arg?)?; spec += m; Test::Is(l) }
                            "where" => Test::Is(list(arg?)?.0),
                            "not" => { let (l, m) = list(arg?)?; spec += m; Test::Not(l) }
                            "has" => { let (l, m) = list(arg?)?; spec += m; Test::Has(l) }
                            "hover" => Test::Hover, "active" => Test::Active, "focus" => Test::Focus, "focus-visible" => Test::FocusVisible, "checked" => Test::Checked,
                            "empty" => Test::Empty, "first-child" => Test::First, "last-child" => Test::Last, "only-child" => Test::Only, "root" => Test::Root,
                            "nth-child" => Test::Nth(arg?.trim().parse().ok()?),
                            _ => return None,
                        });
                    }
                    i += len;
                }
                _ => {
                    let n = ident(r);
                    if n == 0 { return None; }
                    spec += 1;
                    tests.push(Test::Tag(atom(&r[..n].to_ascii_lowercase())));
                    i += n;
                }
            }
        }
        parts.push((by, tests));
        by = ' ';
    }
    parts.reverse();
    Some((parts, spec, pseudo))
}

fn elems(t: &Tree, p: &Node) -> impl DoubleEndedIterator<Item = u32> { p.kids.iter().copied().filter(|k| t.get(*k).is_some_and(|n| n.text.is_none())) }
fn test(t: &Tree, id: u32, n: &Node, x: &Test) -> bool {
    let kin = || t.get(n.parent);
    match x {
        Test::Tag(a) => n.tag == *a,
        Test::Id(a) => n.id == *a,
        Test::Class(a) => n.classes.contains(a),
        Test::Attr(a, v) => n.attrs.iter().rev().find(|k| k.0 == *a).is_some_and(|k| v.as_ref().is_none_or(|(op, v)| match op {
            '=' => k.1 == *v, '^' => k.1.starts_with(v), '$' => k.1.ends_with(v), '*' => k.1.contains(v), _ => k.1.split_whitespace().any(|w| w == v),
        })),
        Test::Hover => t.hover.contains(&id),
        Test::Active => t.active.contains(&id),
        Test::Focus => t.focus == id,
        // 文字の欄はマウスで入っても印を出す（ブラウザと同じ）。スイッチは文字の欄ではないので、キーで選んだときだけ
        Test::FocusVisible => t.focus == id && (t.keyboard || (n.name == "input" && n.attr("type") != Some("checkbox")) || n.name == "textarea"),
        Test::Checked => n.checked,
        Test::Empty => n.kids.is_empty(),
        Test::First => kin().is_some_and(|p| elems(t, p).next() == Some(id)),
        Test::Last => kin().is_some_and(|p| elems(t, p).next_back() == Some(id)),
        Test::Only => kin().is_some_and(|p| elems(t, p).count() == 1),
        Test::Nth(k) => kin().is_some_and(|p| elems(t, p).nth(k - 1) == Some(id)),
        Test::Root => t.root == id,
        Test::Is(l) => l.iter().any(|s| hit(t, id, s, 0)),
        Test::Not(l) => !l.iter().any(|s| hit(t, id, s, 0)),
        Test::Has(l) => l.iter().any(|s| has(t, id, id, s)),
    }
}
fn has(t: &Tree, scope: u32, at: u32, s: &Sel) -> bool {
    let Some(n) = t.get(at) else { return false };
    n.kids.iter().any(|&k| {
        let Some(c) = t.get(k) else { return false };
        if c.text.is_some() { return false; }
        // いちばん左のつなぎが > なら、すぐ下の子だけ
        let fits = s.last().is_some_and(|l| l.0 != '>') || (s.len() == 1 && c.parent == scope) || (s.len() > 1);
        (fits && hit(t, k, s, 0)) || has(t, scope, k, s)
    })
}
fn hit(t: &Tree, id: u32, s: &Sel, i: usize) -> bool {
    let Some(n) = t.get(id) else { return false };
    if n.text.is_some() || !s[i].1.iter().all(|x| test(t, id, n, x)) { return false; }
    if i + 1 == s.len() { return true; }
    match s[i].0 {
        '>' => hit(t, n.parent, s, i + 1),
        c @ ('+' | '~') => {
            let Some(p) = t.get(n.parent) else { return false };
            let before: Vec<u32> = elems(t, p).take_while(|k| *k != id).collect();
            if c == '+' { before.last().is_some_and(|k| hit(t, *k, s, i + 1)) } else { before.iter().any(|k| hit(t, *k, s, i + 1)) }
        }
        _ => {
            let mut p = n.parent;
            while let Some(x) = t.get(p) { if hit(t, p, s, i + 1) { return true; } p = x.parent; }
            false
        }
    }
}

// ---------- 規則 ----------
#[derive(Debug)]
struct Decl { name: String, value: String, strong: bool }
struct Rule { sel: Sel, spec: u32, pseudo: u8, media: Option<usize>, decls: Rc<Vec<Decl>> }
type Frames = Rc<Vec<(f32, Rc<Vec<Decl>>)>>;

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

/// ブラウザがはじめから持っている見た目のうち、使う分だけ
const BASE: &str = "
html,body,div,section,nav,details,summary,h1,p,form{display:block}
button,input{display:inline-block;font-size:13.333px;letter-spacing:normal;line-height:normal;font-weight:400;color:#000}
button{text-align:center;padding:1px 6px;border:2px solid #000;background:#efefef;cursor:default}
input{padding:1px 2px;border:2px solid #000;white-space:pre;cursor:text}
button,input{text-shadow:none}
h1{font-size:2em;font-weight:700;margin:.67em 0}
p{margin:1em 0}
b,strong{font-weight:700}
select,option,script,style,head,template{display:none}
svg{display:inline-block;flex-shrink:0}
a{cursor:pointer}
summary{cursor:default}
input[type=checkbox]{border:0;padding:0}
[hidden],input[type=hidden]{display:none}
";

fn strip(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let mut r = src;
    while let Some(i) = r.find("/*") { out.push_str(&r[..i]); r = r[i..].find("*/").map_or("", |e| &r[i + e + 2..]); }
    out.push_str(r);
    out
}
/// { } の中身と、その続きに分ける
fn block(s: &str) -> (&str, &str) {
    let mut d = 0;
    for (i, c) in s.char_indices() {
        match c { '{' => d += 1, '}' => { d -= 1; if d == 0 { return (&s[1..i], &s[i + 1..]); } } _ => {} }
    }
    (&s[1..], "")
}
fn decls(s: &str) -> Vec<Decl> {
    split(s, ';').into_iter().filter_map(|d| {
        let (k, v) = d.split_once(':')?;
        let v = v.split_whitespace().collect::<Vec<_>>().join(" ");
        let (v, strong) = v.strip_suffix("!important").map_or((v.as_str(), false), |x| (x.trim_end(), true));
        Some(Decl { name: k.trim().to_owned(), value: v.to_owned(), strong })
    }).collect()
}
/// このアプリの描き方で「できる」と答えるもの
fn supports(q: &str) -> bool {
    let q = q.trim();
    if q.starts_with("not") { return false; }
    !["content-visibility", "animation-timeline"].iter().any(|x| q.contains(x))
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
    fn read(&mut self, mut s: &str, media: Option<usize>) {
        loop {
            s = s.trim_start();
            let Some(i) = s.find('{') else { return };
            let head = s[..i].trim();
            let (body, rest) = block(&s[i..]);
            s = rest;
            if let Some(q) = head.strip_prefix("@media") {
                self.media.push(q.trim().to_owned());
                self.read(body, Some(self.media.len() - 1));
            } else if let Some(q) = head.strip_prefix("@supports") {
                if supports(q) { self.read(body, media); }
            } else if let Some(name) = head.strip_prefix("@keyframes") {
                let mut list = Vec::new();
                let mut b = body;
                while let Some(i) = b.find('{') {
                    let (d, rest) = block(&b[i..]);
                    let d = Rc::new(decls(d));
                    for k in b[..i].split(',') {
                        let at = match k.trim() { "from" => 0.0, "to" => 1.0, k => k.trim_end_matches('%').parse::<f32>().unwrap_or(0.0) / 100.0 };
                        list.push((at, d.clone()));
                    }
                    b = rest;
                }
                list.sort_by(|a, b| a.0.total_cmp(&b.0));
                self.frames.insert(name.trim().to_owned(), Rc::new(list));
            } else if !head.starts_with('@') {
                let d = Rc::new(decls(body));
                for one in split(head, ',') {
                    let Some((sel, spec, pseudo)) = selector(one) else {
                        #[cfg(test)]
                        self.lost.push(one.trim().to_owned());
                        continue
                    };
                    if !sel.is_empty() { self.rules.push(Rule { sel, spec, pseudo, media, decls: d.clone() }); }
                }
            }
        }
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

// ---------- 値を読む ----------
struct Cx { em: f32, view: (f32, f32), lh: Option<f32>, color: Rgba }

/// 長さの式を読む。数だけの値は px の側に入れ、num を立てる
#[derive(Clone, Copy)]
struct Num { px: f32, pct: f32, num: bool }
struct Expr<'a> { s: &'a str, i: usize, cx: &'a Cx }
impl Expr<'_> {
    fn skip(&mut self) { while self.s[self.i..].starts_with(' ') { self.i += 1; } }
    fn sum(&mut self) -> Option<Num> {
        let mut a = self.product()?;
        loop {
            self.skip();
            let c = self.s[self.i..].chars().next();
            if !matches!(c, Some('+' | '-')) { return Some(a); }
            self.i += 1;
            let b = self.product()?;
            let k = if c == Some('+') { 1.0 } else { -1.0 };
            a = Num { px: a.px + b.px * k, pct: a.pct + b.pct * k, num: a.num && b.num };
        }
    }
    fn product(&mut self) -> Option<Num> {
        let mut a = self.one()?;
        loop {
            self.skip();
            match self.s[self.i..].chars().next() {
                Some('*') => { self.i += 1; let b = self.one()?; let (n, o) = if a.num { (a.px, b) } else { (b.px, a) }; a = Num { px: o.px * n, pct: o.pct * n, num: a.num && b.num }; }
                Some('/') => { self.i += 1; let b = self.one()?; a = Num { px: a.px / b.px, pct: a.pct / b.px, num: a.num }; }
                _ => return Some(a),
            }
        }
    }
    fn one(&mut self) -> Option<Num> {
        self.skip();
        let r = &self.s[self.i..];
        if r.starts_with('(') { self.i += 1; let v = self.sum()?; self.skip(); self.i += 1; return Some(v); }
        if r.starts_with(|c: char| c.is_ascii_alphabetic()) {
            let p = r.find('(')?;
            let name = &r[..p];
            self.i += p + 1;
            if name == "env" { let e = self.s[self.i..].find(')')?; self.i += e + 1; return Some(Num { px: 0.0, pct: 0.0, num: false }); }
            let mut list = vec![self.sum()?];
            loop { self.skip(); let c = self.s[self.i..].chars().next()?; self.i += 1; if c == ',' { list.push(self.sum()?); } else { break; } }
            return Some(match name {
                "calc" => list[0],
                "max" => list.into_iter().reduce(|a, b| if b.px > a.px { b } else { a })?,
                "min" => list.into_iter().reduce(|a, b| if b.px < a.px { b } else { a })?,
                _ => return None,
            });
        }
        let n = r.char_indices().find(|&(i, c)| !(c.is_ascii_digit() || c == '.' || (i == 0 && (c == '-' || c == '+')))).map_or(r.len(), |x| x.0);
        let v: f32 = r[..n].parse().ok()?;
        let u = r[n..].find(|c: char| !(c.is_ascii_alphabetic() || c == '%')).map_or(r.len(), |x| n + x);
        self.i += u;
        let px = |k: f32| Some(Num { px: v * k, pct: 0.0, num: false });
        let (w, h) = self.cx.view;
        match &r[n..u] {
            "" => Some(Num { px: v, pct: 0.0, num: true }),
            "px" | "deg" => px(1.0),
            "%" => Some(Num { px: 0.0, pct: v / 100.0, num: false }),
            "em" => px(self.cx.em),
            "vw" => px(w / 100.0),
            "vh" | "dvh" => px(h / 100.0),
            "lh" => px(self.cx.lh.map_or(self.cx.em * 1.33, |l| l * self.cx.em)),
            "ms" => px(0.001),
            "s" => px(1.0),
            _ => None,
        }
    }
}
fn num(v: &str, cx: &Cx) -> Option<Num> { let mut e = Expr { s: v.trim(), i: 0, cx }; let n = e.sum()?; e.skip(); (e.i == e.s.len()).then_some(n) }
fn len(v: &str, cx: &Cx) -> Option<Len> {
    match v.trim() {
        "auto" | "none" | "max-content" | "normal" | "fit-content" => Some(Len::AUTO),
        v => num(v, cx).map(|n| Len { px: n.px, pct: n.pct, auto: false }),
    }
}
fn px(v: &str, cx: &Cx) -> Option<f32> { num(v, cx).map(|n| n.px) }

fn inner<'a>(v: &'a str, name: &str) -> Option<&'a str> { v.trim().strip_prefix(name)?.strip_prefix('(')?.strip_suffix(')') }
pub fn over(top: Rgba, under: Rgba) -> Rgba {
    let a = top[3] + under[3] * (1.0 - top[3]);
    if a <= 0.0 { return [0.0; 4]; }
    let f = |i: usize| (top[i] * top[3] + under[i] * under[3] * (1.0 - top[3])) / a;
    [f(0), f(1), f(2), a]
}
fn color(v: &str, cx: &Cx) -> Option<Rgba> {
    let v = v.trim();
    if let Some(h) = v.strip_prefix('#') {
        let d = |i: usize, n: usize| u8::from_str_radix(h.get(i..i + n)?, 16).ok().map(|x| if n == 1 { x as f32 / 15.0 } else { x as f32 / 255.0 });
        return match h.len() { 3 => Some([d(0, 1)?, d(1, 1)?, d(2, 1)?, 1.0]), 6 => Some([d(0, 2)?, d(2, 2)?, d(4, 2)?, 1.0]), _ => None };
    }
    if let Some(x) = inner(v, "rgba").or_else(|| inner(v, "rgb")) {
        let p: Vec<f32> = x.split(',').map(|n| n.trim().parse().ok()).collect::<Option<_>>()?;
        return Some([p.first()? / 255.0, p.get(1)? / 255.0, p.get(2)? / 255.0, p.get(3).copied().unwrap_or(1.0)]);
    }
    if let Some(x) = inner(v, "color-mix") {
        let p = split(x, ',');
        let one = |s: &str| { let s = s.trim(); match s.rsplit_once(' ') { Some((c, k)) if k.ends_with('%') => (color(c, cx), k.trim_end_matches('%').parse::<f32>().ok().map(|k| k / 100.0)), _ => (color(s, cx), None) } };
        let ((a, ka), (b, kb)) = (one(p.get(1)?), one(p.get(2)?));
        let (a, b) = (a?, b?);
        let k = ka.unwrap_or_else(|| 1.0 - kb.unwrap_or(0.5));
        let al = a[3] * k + b[3] * (1.0 - k);
        if al <= 0.0 { return Some([0.0; 4]); }
        let f = |i: usize| (a[i] * a[3] * k + b[i] * b[3] * (1.0 - k)) / al;
        return Some([f(0), f(1), f(2), al]);
    }
    Some(match v { "transparent" => [0.0; 4], "currentColor" | "currentcolor" => cx.color, "white" => [1.0; 4], "black" => [0.0, 0.0, 0.0, 1.0], "red" => [1.0, 0.0, 0.0, 1.0], "blue" => [0.0, 0.0, 1.0, 1.0], _ => return None })
}
fn gradient(v: &str, cx: &Cx) -> Option<Paint> {
    let mut p = split(inner(v, "linear-gradient")?, ',');
    let first = p[0].trim();
    let mut angle = 180.0;
    let turn = match first { "to bottom" => Some(180.0), "to right" => Some(90.0), "to top" => Some(0.0), "to left" => Some(270.0), f if f.ends_with("deg") => f.trim_end_matches("deg").parse().ok(), _ => None };
    if let Some(a) = turn { angle = a; p.remove(0); }
    let mut stops: Vec<(Option<Len>, Rgba)> = Vec::new();
    for s in p {
        let w = words(s);
        let k = (1..=w.len()).rev().find(|&k| color(&w[..k].join(" "), cx).is_some())?;
        let c = color(&w[..k].join(" "), cx)?;
        stops.push((w.get(k).and_then(|x| len(x, cx)), c));
    }
    let n = stops.len();
    let mut out: Vec<(Len, Rgba)> = Vec::new();
    for (i, (at, c)) in stops.into_iter().enumerate() {
        out.push((at.unwrap_or(Len { pct: if n > 1 { i as f32 / (n - 1) as f32 } else { 0.0 }, ..Len::ZERO }), c));
    }
    Some(Paint::Linear(angle, out))
}
/// 後ろの塗り
fn background(v: &str, cx: &Cx) -> Vec<Paint> {
    split(v, ',').into_iter().filter_map(|l| {
        let w: Vec<&str> = words(l);
        w.iter().find_map(|x| gradient(x, cx).or_else(|| color(x, cx).map(Paint::Color)))
    }).filter(|p| !matches!(p, Paint::Color(c) if c[3] == 0.0)).collect()
}
fn ease(v: &str) -> Option<Ease> {
    let b = |a, b, c, d| Some(Ease::Bezier([a, b, c, d]));
    match v { "linear" => return b(0.0, 0.0, 1.0, 1.0), "ease" => return b(0.25, 0.1, 0.25, 1.0), "ease-out" => return b(0.0, 0.0, 0.58, 1.0), "ease-in" => return b(0.42, 0.0, 1.0, 1.0), "ease-in-out" => return b(0.42, 0.0, 0.58, 1.0), _ => {} }
    if let Some(x) = inner(v, "cubic-bezier") { let p: Vec<f32> = x.split(',').filter_map(|n| n.trim().parse().ok()).collect(); return b(*p.first()?, *p.get(1)?, *p.get(2)?, *p.get(3)?); }
    let x = inner(v, "linear")?;
    let raw: Vec<(f32, Option<f32>)> = x.split(',').filter_map(|p| { let w: Vec<&str> = p.split_whitespace().collect(); Some((w.first()?.parse().ok()?, w.get(1).and_then(|k| k.trim_end_matches('%').parse::<f32>().ok()).map(|k| k / 100.0))) }).collect();
    let n = raw.len();
    let mut out: Vec<(f32, f32)> = Vec::new();
    for (i, (y, at)) in raw.iter().enumerate() {
        let at = at.unwrap_or_else(|| if raw.iter().all(|r| r.1.is_none()) { i as f32 / (n - 1) as f32 } else if i + 1 == n { 1.0 } else { 0.0 });
        out.push((at, *y));
    }
    Some(Ease::Linear(Rc::new(out)))
}
fn motions(v: &str, cx: &Cx) -> Rc<Vec<Motion>> {
    Rc::new(split(v, ',').into_iter().filter_map(|l| {
        let mut m = Motion { name: String::new(), dur: 0.0, delay: 0.0, ease: ease("ease")?, forever: false, before: false, after: false };
        let mut times = 0;
        for w in words(l) {
            if let Some(e) = ease(w) { m.ease = e; } else if w == "infinite" { m.forever = true; } else if w == "both" { (m.before, m.after) = (true, true); } else if w == "backwards" { m.before = true; } else if w == "forwards" { m.after = true; }
            else if w.starts_with(|c: char| c.is_ascii_digit() || c == '.' || c == '-') || w.starts_with("calc") { if let Some(t) = px(w, cx) { if times == 0 { m.dur = t } else { m.delay = t } times += 1; } }
            else { m.name = w.to_owned(); }
        }
        (m.name != "none" && !m.name.is_empty()).then_some(m)
    }).collect())
}
fn transform(v: &str, cx: &Cx) -> Option<Xf> {
    let mut m = Xf::default();
    if v == "none" { return Some(m); }
    for f in words(v) {
        let (name, a) = f.split_once('(')?;
        let p = split(a.strip_suffix(')')?, ',');
        let n = |i: usize| p.get(i).and_then(|x| px(x, cx));
        match name {
            "translate" | "translate3d" | "translateX" | "translateY" => {
                let l = |i: usize| p.get(i).and_then(|x| len(x, cx)).unwrap_or(Len::ZERO);
                let (x, y) = match name { "translateX" => (l(0), Len::ZERO), "translateY" => (Len::ZERO, l(0)), _ => (l(0), l(1)) };
                let add = |a: Len, b: Len, k: f32| Len { px: a.px + b.px * k, pct: a.pct + b.pct * k, auto: false };
                (m.x, m.y) = (add(m.x, x, m.sx), add(m.y, y, m.sy));
            }
            "scale" => { let x = n(0)?; m.sx *= x; m.sy *= n(1).unwrap_or(x); }
            "scaleX" => m.sx *= n(0)?,
            "scaleY" => m.sy *= n(0)?,
            "rotate" => m.rot += n(0)?,
            // 太鼓のように傾ける動き。奥行きは持たないので、縦に縮めて見せる
            "rotateX" => m.sy *= n(0)?.to_radians().cos().abs(),
            _ => {}
        }
    }
    Some(m)
}
fn four<T: Copy>(v: &str, f: impl Fn(&str) -> Option<T>) -> Option<[T; 4]> {
    let l: Vec<T> = words(v).into_iter().map(f).collect::<Option<_>>()?;
    let g = |i: usize| l.get(i).copied();
    let t = g(0)?;
    let r = g(1).unwrap_or(t);
    let b = g(2).unwrap_or(t);
    Some([t, r, b, g(3).unwrap_or(r)])
}
fn align(v: &str) -> Align {
    match v { "flex-start" | "start" | "left" => Align::Start, "flex-end" | "end" | "right" => Align::End, "center" => Align::Center, "stretch" => Align::Stretch, "baseline" => Align::Baseline, "space-between" => Align::Between, _ => Align::Normal }
}
fn flow(v: &str) -> Flow { match v { "auto" | "scroll" => Flow::Scroll, "hidden" => Flow::Hide, "clip" => Flow::Clip, _ => Flow::Visible } }
fn border(v: &str, cx: &Cx) -> (Option<f32>, Option<Rgba>, bool, bool) {
    let (mut w, mut c, mut on, mut dot) = (None, None, false, false);
    for x in words(v) {
        match x { "none" => { w = Some(0.0); } "solid" => on = true, "dotted" => { on = true; dot = true; } _ => if let Some(k) = color(x, cx) { c = Some(k); } else if let Some(n) = px(x, cx) { w = Some(n); } }
    }
    (w, c, on, dot)
}

/// 名前と値を1つ、見た目に入れる。知らないものは何もしない
fn set(s: &mut Style, parent: &Style, name: &str, v: &str, cx: &Cx) {
    let v = v.trim();
    if v == "inherit" {
        match name { "color" => s.color = parent.color, "background" => s.bg = parent.bg.clone(), "border-radius" => s.radius = parent.radius, "font-family" => s.mono = parent.mono, _ => {} }
        return;
    }
    let l = |v: &str| len(v, cx);
    macro_rules! put { ($to:expr, $v:expr) => { if let Some(x) = $v { $to = x; } } }
    match name {
        "display" => s.display = match v { "none" => Display::None, "contents" => Display::Contents, "inline" => Display::Inline, "inline-block" => Display::InlineBlock, "inline-flex" => Display::InlineFlex, "flex" => Display::Flex, "grid" => Display::Grid, _ => Display::Block },
        "position" => s.pos = match v { "relative" => Pos::Relative, "absolute" => Pos::Absolute, "fixed" => Pos::Fixed, "sticky" => Pos::Sticky, _ => Pos::Static },
        "inset" => put!(s.inset, four(v, l)),
        "top" => put!(s.inset[0], l(v)), "right" => put!(s.inset[1], l(v)), "bottom" => put!(s.inset[2], l(v)), "left" => put!(s.inset[3], l(v)),
        "width" => put!(s.w, l(v)), "height" => put!(s.h, l(v)),
        "min-width" => put!(s.min_w, l(v)), "min-height" => put!(s.min_h, l(v)), "max-width" => put!(s.max_w, l(v)), "max-height" => put!(s.max_h, l(v)),
        "margin" => put!(s.margin, four(v, l)),
        "margin-top" => put!(s.margin[0], l(v)), "margin-right" => put!(s.margin[1], l(v)), "margin-bottom" => put!(s.margin[2], l(v)), "margin-left" => put!(s.margin[3], l(v)),
        "padding" => put!(s.pad, four(v, l)),
        "padding-top" => put!(s.pad[0], l(v)), "padding-right" => put!(s.pad[1], l(v)), "padding-bottom" => put!(s.pad[2], l(v)), "padding-left" => put!(s.pad[3], l(v)),
        "border" | "border-top" | "border-right" | "border-bottom" | "border-left" => {
            let (w, c, on, dot) = border(v, cx);
            let which: &[usize] = match name { "border" => &[0, 1, 2, 3], "border-top" => &[0], "border-right" => &[1], "border-bottom" => &[2], _ => &[3] };
            for &i in which { s.border[i] = if on { w.unwrap_or(3.0) } else { 0.0 }; s.border_color[i] = c.unwrap_or(s.color); s.border_on[i] = on; }
            s.dotted |= dot;
        }
        "border-color" => if let Some(c) = color(v, cx) { s.border_color = [c; 4]; },
        "border-top-color" => put!(s.border_color[0], color(v, cx)), "border-bottom-color" => put!(s.border_color[2], color(v, cx)),
        "border-radius" => {
            // 角ごとに違う指定は、いちばん大きい丸みにそろえる（使っているのは、中身を切り抜くだけの箱）
            if let Some(r) = words(v).into_iter().filter_map(l).reduce(|a, b| if b.of(100.0) > a.of(100.0) { b } else { a }) { s.radius = r; }
        }
        "corner-shape" => {
            // superellipse(k) の指数は 2^k。ピルの 1.12 は丸として渡し、端の形はシェーダーの pill_end で描く
            let k = v.strip_prefix("superellipse(").and_then(|x| x.strip_suffix(')')).and_then(|x| x.trim().parse::<f32>().ok());
            s.bend = match k { _ if v == "squircle" => 4.0, Some(k) if k > 1.2 => k.exp2(), _ => 2.0 };
            s.squircle = s.bend == 4.0;
        }
        "overflow" => { let w = words(v); s.over = [flow(w[0]), flow(w.get(1).unwrap_or(&w[0]))]; }
        "overflow-x" => s.over[0] = flow(v), "overflow-y" => s.over[1] = flow(v),
        "scroll-snap-type" => s.snap = v.contains("mandatory"),
        "flex-direction" => s.dir_col = v.starts_with("column"),
        "flex-wrap" => s.wrap = v == "wrap",
        "flex" => {
            if v == "none" { (s.grow, s.shrink, s.basis) = (0.0, 0.0, Len::AUTO); return; }
            let (mut nums, mut basis) = (Vec::new(), None);
            for w in words(v) { match w.parse::<f32>() { Ok(n) if nums.len() < 2 => nums.push(n), _ => basis = l(w) } }
            if nums.len() == 2 && basis.is_none() && words(v).len() == 3 { basis = Some(Len::ZERO); }
            (s.grow, s.shrink, s.basis) = (nums.first().copied().unwrap_or(1.0), nums.get(1).copied().unwrap_or(1.0), basis.unwrap_or(Len::ZERO));
        }
        "flex-grow" => put!(s.grow, v.parse().ok()), "flex-shrink" => put!(s.shrink, v.parse().ok()), "flex-basis" => put!(s.basis, l(v)),
        "align-items" => s.items = align(v), "align-self" => s.own = align(v), "justify-content" => s.justify = align(v),
        "place-items" => { s.items = align(v); s.justify_items = align(v); }
        "gap" => { let w: Vec<f32> = words(v).into_iter().filter_map(|x| px(x, cx)).collect(); if let Some(&a) = w.first() { s.gap = [a, w.get(1).copied().unwrap_or(a)]; } }
        "order" => put!(s.order, v.parse().ok()),
        "grid-template-columns" => {
            if let Some(r) = inner(v, "repeat") {
                let mm = r.split_once("minmax(").and_then(|x| x.1.split(',').next()).and_then(|x| px(x, cx));
                s.cols = mm.map(Cols::Fill);
            } else {
                s.cols = Some(Cols::List(words(v).into_iter().map(|w| if let Some(f) = w.strip_suffix("fr").and_then(|f| f.parse().ok()) { Track::Fr(f) } else if w.starts_with("minmax") { Track::Fr(1.0) } else { px(w, cx).map_or(Track::Auto, Track::Px) }).collect()));
            }
        }
        "contain" => s.apart = v.contains("layout") || v.contains("paint"),
        "z-index" => s.z = v.parse().ok(),
        "isolation" => s.isolate = v == "isolate",
        "opacity" => put!(s.opacity, px(v, cx)),
        "transform" => put!(s.xf, transform(v, cx)),
        "scale" => put!(s.zoom, px(v, cx)),
        "transform-origin" => { let w: Vec<Len> = words(v).into_iter().filter_map(|w| match w { "top" | "left" => Some(Len::ZERO), "center" => Some(Len { pct: 0.5, ..Len::ZERO }), w => l(w) }).collect(); if w.len() >= 2 { s.origin = [w[0], w[1]]; } }
        "color" => put!(s.color, color(v, cx)),
        "background" => s.bg = background(v, cx),
        "background-clip" if v == "text" => { s.sheen = s.bg.iter().find_map(|b| if let Paint::Linear(_, st) = b { Some(Rc::new(st.iter().map(|x| (x.0.pct, x.1)).collect())) } else { None }); s.bg.clear(); }
        "background-position" => put!(s.sheen_at, words(v).first().and_then(|w| len(w, cx)).map(|l| l.pct)),
        "stroke-dasharray" => put!(s.dash[0], px(v, cx)),
        "stroke-dashoffset" => put!(s.dash[1], px(v, cx)),
        "background-color" => put!(s.bg, color(v, cx).map(|c| vec![Paint::Color(c)])),
        "box-shadow" => s.shadow = if v == "none" { Vec::new() } else { split(v, ',').into_iter().filter_map(|x| {
            let (mut n, mut c, mut inset) = (Vec::new(), cx.color, false);
            for w in words(x) { if w == "inset" { inset = true; } else if let Some(p) = num(w, cx) { n.push(p.px); } else { c = color(w, cx)?; } }
            let g = |i: usize| n.get(i).copied().unwrap_or(0.0);
            Some(Shadow { inset, x: g(0), y: g(1), blur: g(2), spread: g(3), color: c })
        }).collect() },
        "text-shadow" => s.text_shadow = (|| { let w = words(v); Some((px(w.get(1)?, cx)?, color(w.last()?, cx)?)) })(),
        "filter" => s.blur = inner(v, "blur").and_then(|x| px(x, cx)).unwrap_or(0.0),
        "font-family" => s.mono = v.starts_with("ui-monospace"),
        "font-size" => put!(s.size, num(v, cx).map(|n| n.px + n.pct * parent.size)),
        "font-weight" => s.weight = match v { "bold" => 700, "normal" => 400, v => v.parse().unwrap_or(s.weight) },
        "font" => { let w = words(v); if let Some(n) = w.first().and_then(|x| x.parse().ok()) { s.weight = n; } if let Some((a, b)) = w.get(1).and_then(|x| x.split_once('/')) { put!(s.size, px(a, cx)); s.lh = b.parse().ok(); } }
        "line-height" => s.lh = if v == "normal" { None } else { num(v, cx).map(|n| if n.num { n.px } else { n.px / s.size }) },
        "letter-spacing" => s.track = if v == "normal" { 0.0 } else { px(v, cx).unwrap_or(0.0) },
        "text-align" => s.text_align = align(v),
        "white-space" => s.white = match v { "nowrap" => White::Nowrap, "pre-line" => White::PreLine, "pre" => White::Pre, _ => White::Normal },
        "text-overflow" => s.dots = v == "ellipsis",
        "word-break" | "overflow-wrap" => s.any_break = v != "normal",
        "cursor" => s.cursor = match v { "pointer" => Cursor::Pointer, "text" => Cursor::Text, "grab" => Cursor::Grab, "grabbing" => Cursor::Grabbing, _ => Cursor::Default },
        "pointer-events" => s.hits = v != "none",
        "visibility" => s.shown = v != "hidden",
        "content" => s.content = (v != "none").then(|| v.trim_matches(['"', '\'']).to_owned()),
        "mask-image" => if let Some(Paint::Linear(a, st)) = gradient(v, cx) {
            // 透明→濃い、の並びを「端からどこまで薄いか」に直す
            let rev = |l: Len| Len { px: -l.px, pct: 1.0 - l.pct, auto: false };
            let (near, far) = if a == 90.0 { (0, 2) } else { (1, 3) };
            if st.len() >= 2 && st[0].1[3] == 0.0 { s.fade[near] = (st[0].0, st[1].0); }
            let n = st.len();
            if n >= 2 && st[n - 1].1[3] == 0.0 { s.fade[far] = (rev(st[n - 1].0), rev(st[n - 2].0)); }
        },
        "outline" => { let (w, c, on, _) = border(v, cx); s.outline = if on { (w.unwrap_or(2.0), s.outline.1, c.unwrap_or(s.color)) } else { (0.0, 0.0, [0.0; 4]) }; }
        "outline-offset" => put!(s.outline.1, px(v, cx)),
        "transition" => s.moves = if v == "none" { Default::default() } else { motions(v, cx) },
        "animation" => s.plays = if v == "none" { Default::default() } else { motions(v, cx) },
        "animation-delay" => put_each(&mut s.plays, |m| if let Some(t) = px(v, cx) { m.delay = t; }),
        "animation-duration" => {
            // 切り替えのときの行は、名前と長さを別々に受け取る
            if s.plays.is_empty() { s.plays = Rc::new(vec![Motion { name: String::new(), dur: 0.0, delay: 0.0, ease: Ease::Bezier([0.25, 0.1, 0.25, 1.0]), forever: false, before: true, after: false }]); }
            put_each(&mut s.plays, |m| if let Some(t) = px(v, cx) { m.dur = t; });
        }
        "animation-timing-function" => put_each(&mut s.plays, |m| if let Some(e) = ease(v) { m.ease = e; }),
        "animation-name" => put_each(&mut s.plays, |m| m.name = v.to_owned()),
        _ => {}
    }
}
fn put_each(l: &mut Rc<Vec<Motion>>, f: impl Fn(&mut Motion)) { Rc::make_mut(l).iter_mut().for_each(f); }

/// 要素ごとの見た目の表
pub type Styles = Map<(u32, u8), Rc<Style>>;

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
        assert_eq!((row.radius.px, row.squircle, row.pad[0].px, row.shadow.len(), row.bg.len()), (46.0, true, 15.0, 3, 2));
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
    #[test]
    fn 式と色と動きを読める() {
        let cx = Cx { em: 10.0, view: (1000.0, 500.0), lh: None, color: [1.0, 0.0, 0.0, 1.0] };
        assert_eq!(len("calc(100% - 2 * (3px + 1em))", &cx), Some(Len { px: -26.0, pct: 1.0, auto: false }));
        assert_eq!(len("max(10px, calc(40px - 20px))", &cx), Some(Len::px(20.0)));
        assert_eq!(len("calc(-1 * 41px)", &cx), Some(Len::px(-41.0)));
        assert_eq!(color("color-mix(in srgb,currentColor 14%,transparent)", &cx), Some([1.0, 0.0, 0.0, 0.14]));
        let m = transform("scale(.5) translate3d(0,20px,0)", &cx).unwrap();
        assert_eq!((m.y.px, m.sx), (10.0, 0.5));
        let e = ease("linear(0, 0.5 25%, 1)").unwrap();
        assert!((e.at(0.125) - 0.25).abs() < 1e-4 && (e.at(0.625) - 0.75).abs() < 1e-4);
        let m = &motions("enterUp .28s cubic-bezier(.2,.8,.2,1) backwards", &cx)[0];
        assert_eq!((m.name.as_str(), m.dur, m.before, m.after), ("enterUp", 0.28, true, false));
    }
}
