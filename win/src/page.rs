//! 1枚の画面。画面のコードから届いた木を並べ、送った量・動き・押した所を持ち、「いま何がどこにあるか」に答える。
//! 描く中身を作るのは paint.rs。
use crate::css::{Cursor, Css, Display, Flow, Len, Motion, Paint, Pos, Rgba, Shadow, Style, Xf, same_inherit};
use crate::field::Field;
use crate::gfx::Art;
use crate::glass::{Lens, Plate, Pointer, Spring};
use crate::js::Host;
use crate::layout::{Layout, NONE, Retext, What};
use crate::text::{Fit, Texts};
use crate::tree::{F_ACCT, F_ACTBTN, F_CHIPROW, F_CHIPTRACK, F_COROW, F_DLGWRAP, F_GMENU, F_MERGING, F_ON, F_ROW, F_SHEET, F_SIDE, F_STRIPITEM, F_SW, F_TABBAR, F_TABSEG, F_TAB_OR_RADIO, F_WHEEL, F_WI, Kind, Map, Node, Tree, atom};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// 箱が今どこに見えているか（窓の左上からの CSS の px）
#[derive(Clone, Copy, Debug)]
pub struct Geo {
    pub r: [f32; 4],
    /// 拡大の割合。1 なら文字を画面の点にそろえられる
    pub k: [f32; 2],
    pub alpha: f32,
    pub clip: [f32; 4],
    pub rot: f32,
    /// 子の位置（この箱の左上から）を窓の位置へ直す：拡大 x, y, ずれ x, y
    map: [f32; 4],
    kid_clip: [f32; 4],
    /// いちばん近い「送れる箱」の上と下。貼り付く見出しの基準
    port: [f32; 2],
    /// チップを並べた箱
    pub chips: bool,
    /// 上の端で薄れて消える箱の中：消えきる y・はっきり見える y（窓の位置）・薄くする強さ
    pub top: Option<[f32; 3]>,
    /// 消える途中（visibility の遷移の間）の箱の中。hidden になっていても、終わるまでは見せておく
    pub keep: bool,
}
impl Geo {
    fn window(w: f32, h: f32) -> Self { let c = [0.0, 0.0, w, h]; Geo { r: c, k: [1.0; 2], alpha: 1.0, clip: c, rot: 0.0, map: [1.0, 1.0, 0.0, 0.0], kid_clip: c, port: [0.0, h], chips: false, top: None, keep: false } }
    pub fn seen(&self) -> bool { self.alpha > 0.004 && self.clip[2] > self.clip[0] && self.clip[3] > self.clip[1] }
}

/// 動かせる見た目
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub opacity: f32, pub xf: Xf, pub zoom: f32, pub color: Rgba, pub bg: Vec<Paint>, pub edge: Rgba, pub shadow: Vec<Shadow>, pub dash: f32, pub sheen: f32, pub shown: bool,
    /// 幅を動かす箱だけが持つ。中に何も入っていない飾り（つまみの後ろの塗り）用で、並べ直さずに幅だけ変える
    pub width: Option<Len>,
    /// 幅の上限と余白を動かす箱だけが持つ。まわりの箱もずれるので、途中の値で並べ直す
    pub fold: Option<Fold>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fold { pub most: Len, pub pad: [Len; 4], pub margin: [Len; 4] }
impl Look {
    pub fn of(s: &Style) -> Self { Look { opacity: s.opacity, xf: s.xf, zoom: s.zoom, color: s.color, bg: s.bg.clone(), edge: s.border_color[0], shadow: s.shadow.clone(), dash: s.dash[1], sheen: s.sheen_at, shown: s.shown,
        width: s.moves.iter().any(|m| m.name == "width").then_some(s.w), fold: s.moves.iter().any(|m| m.name == "max-width").then_some(Fold { most: s.max_w, pad: s.pad, margin: s.margin }) } }
}
struct Play { m: Motion, t: f32, ended: bool }
struct Anim { from: Option<(Look, f32)>, plays: Vec<Play>, now: Look }

fn lerp(a: f32, b: f32, k: f32) -> f32 { a + (b - a) * k }
/// 幅などの途中の値。auto は数が決まらないので、すぐに切り替わる（CSS と同じ）
fn between(a: Len, b: Len, k: f32) -> Len { if a.auto || b.auto { b } else { Len { px: lerp(a.px, b.px, k), pct: lerp(a.pct, b.pct, k), auto: false } } }
/// 影の途中の値。数や内と外が食い違うときは、すぐに切り替わる（CSS と同じ）
fn mix_shadow(a: &[Shadow], b: &[Shadow], k: f32) -> Vec<Shadow> {
    if k >= 1.0 || a.len() != b.len() || a.iter().zip(b).any(|(a, b)| a.inset != b.inset) { return b.to_vec(); }
    a.iter().zip(b).map(|(a, b)| Shadow { inset: b.inset, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), blur: lerp(a.blur, b.blur, k).max(0.0), spread: lerp(a.spread, b.spread, k), color: mix(a.color, b.color, k) }).collect()
}
pub fn mix(a: Rgba, b: Rgba, k: f32) -> Rgba {
    // 透明な側の色は見えていないので、色は見えている側に合わせる
    let al = lerp(a[3], b[3], k);
    if al <= 0.0 { return [b[0], b[1], b[2], 0.0]; }
    let f = |i: usize| (a[i] * a[3] * (1.0 - k) + b[i] * b[3] * k) / al;
    [f(0), f(1), f(2), al]
}
fn thin(p: &Paint, k: f32) -> Paint {
    let f = |c: Rgba| [c[0], c[1], c[2], c[3] * k];
    match p { Paint::Color(c) => Paint::Color(f(*c)), Paint::Linear(a, s) => Paint::Linear(*a, s.iter().map(|x| (x.0, f(x.1))).collect()) }
}
fn mix_bg(a: &[Paint], b: &[Paint], k: f32) -> Vec<Paint> {
    if k >= 1.0 || a == b { return b.to_vec(); }
    let same = a.len() == b.len() && a.iter().zip(b).all(|p| match p { (Paint::Color(_), Paint::Color(_)) => true, (Paint::Linear(x, s), Paint::Linear(y, t)) => x == y && s.len() == t.len(), _ => false });
    if same {
        return a.iter().zip(b).map(|p| match p {
            (Paint::Color(x), Paint::Color(y)) => Paint::Color(mix(*x, *y, k)),
            (Paint::Linear(d, x), Paint::Linear(_, y)) => Paint::Linear(*d, x.iter().zip(y).map(|(x, y)| (y.0, mix(x.1, y.1, k))).collect()),
            _ => unreachable!(),
        }).collect();
    }
    a.iter().map(|p| thin(p, 1.0 - k)).chain(b.iter().map(|p| thin(p, k))).collect()
}

/// 描く順番。After は、その箱の中身を全部描いたあと（端の薄れや、すべるつまみを重ねる）
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Op { Draw(usize), After(usize) }

#[derive(Default, Clone, Copy)]
struct Roll { now: [f32; 2], to: [f32; 2] }

pub struct Page {
    pub tree: Tree,
    pub css: Css,
    pub l: Layout,
    pub texts: Texts,
    /// 窓の大きさ（CSS の px）と倍率
    pub size: (f32, f32),
    pub s: f32,
    dirty: bool,
    /// resolve() をやり直す必要があるか（位置・動き・スクロールが変わったときだけ立てる）
    need_resolve: bool,
    /// Scene を最初から組み立て直す必要があるか（マウスの光向きだけの変化なら既存の Scene を更新する）
    pub scene_dirty: bool,
    was_glass_busy: bool,
    pub scene_ver: u64,
    /// 前回の paint() でポインタの向き（aim）に反応するガラスの番号一覧
    pub aim_slots: Vec<usize>,
    changed: Vec<u32>,
    walk: Vec<usize>,
    pub order: Vec<Op>,
    pub geo: Vec<Geo>,
    rolls: Map<u32, Roll>,
    /// 前のコマのあとに送られた箱（0 は画面全体）
    pub rolled: Vec<u32>,
    seen: Map<(u32, u8), Rc<Style>>,
    anims: Map<(u32, u8), Anim>,
    /// 終わった動き。画面のコードへ知らせる
    pub ended: Vec<(u32, &'static str, String)>,
    pub plates: Map<u32, Plate>,
    /// 切り替えのつまみの、ガラスになっている割合と、前のコマの左端
    pub knobs: Map<u32, (Spring, f32)>,
    pub lenses: Map<u32, Lens>,
    /// 毎コマ全セルを走査しなくて済むよう、ガラス部品・つまみ・スイッチの箱番号だけ控えておく
    sw_cells: Vec<usize>,
    plate_cells: Vec<(usize, Kind)>,
    lens_cells: Vec<(usize, Kind)>,
    lens_ids: Vec<u32>,
    /// 押した光：行, 行の左上からの x, y, 経った時間
    pub press: Vec<(u32, f32, f32, f32)>,
    pub mouse: (f32, f32),
    pub inside: bool,
    /// マウスが窓の中にいる割合（光の向きを、出入りでなめらかに変える）
    pub mix: f32,
    pub field: Field,
    pub field_of: u32,
    /// カーソルの点滅の時刻
    pub blink: f32,
    pub shift: f32,
    /// つぎのコマで、選ばれなかったつまみを戻す
    pub settle_later: bool,
    pub art: Art,
    /// 画像の URL から番号を引く
    pub pic_ids: HashMap<String, u16>,
    icon_ids: HashMap<String, u16>,
    pub icon_of: Map<u32, (u16, bool)>,
}

/// 画面を作り直した回数
static ERA: AtomicUsize = AtomicUsize::new(1);

pub fn hit(r: [f32; 4], p: (f32, f32)) -> bool { p.0 >= r[0] && p.1 >= r[1] && p.0 < r[0] + r[2] && p.1 < r[1] + r[3] }
fn cross(a: [f32; 4], b: [f32; 4]) -> [f32; 4] { [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])] }
fn text_input(n: &Node) -> bool { n.name == "input" && !matches!(n.attr("type"), Some("checkbox" | "file" | "hidden")) }
/// 大きさや並びに効く値が同じか。同じなら、並べ直さずに見た目だけ差し替える
fn same_box(a: &Style, b: &Style) -> bool {
    a.display == b.display && a.pos == b.pos && a.inset == b.inset && a.w == b.w && a.h == b.h && a.min_w == b.min_w && a.min_h == b.min_h && a.max_w == b.max_w && a.max_h == b.max_h
        && a.margin == b.margin && a.pad == b.pad && a.border == b.border && a.over == b.over && a.size == b.size && a.weight == b.weight && a.lh == b.lh && a.track == b.track && a.mono == b.mono
        && a.white == b.white && a.text_align == b.text_align && a.dots == b.dots && a.content == b.content && a.gap == b.gap && a.grow == b.grow && a.z == b.z
}
pub fn utf16(s: &str, at: usize) -> usize { s[..at].encode_utf16().count() }
fn bytes(s: &str, at: usize) -> usize {
    let mut n = 0;
    for (i, c) in s.char_indices() { if n >= at { return i; } n += c.len_utf16(); }
    s.len()
}

impl Page {
    pub fn new(size: (f32, f32), s: f32) -> Self {
        let mut css = Css::new(concat!(include_str!("../../v2/css/app.css"), include_str!("win.css")));
        css.resize(size.0, size.1);
        Page {
            tree: Tree::default(), css, l: Layout::new(), texts: Texts::new(), size, s, dirty: true, need_resolve: true, scene_dirty: true, was_glass_busy: false, scene_ver: 0, aim_slots: Vec::new(), changed: Vec::new(), walk: Vec::new(), order: Vec::new(), geo: Vec::new(),
            rolls: Map::default(), rolled: Vec::new(), seen: Map::default(), anims: Map::default(), ended: Vec::new(), plates: Map::default(), knobs: Map::default(), lenses: Map::default(),
            sw_cells: Vec::new(), plate_cells: Vec::new(), lens_cells: Vec::new(), lens_ids: Vec::new(), press: Vec::new(),
            mouse: (-1e4, -1e4), inside: false, mix: 0.0, field: Field::default(), field_of: 0, blink: 0.0, shift: 0.0, settle_later: false, art: Art { era: ERA.fetch_add(1, Ordering::Relaxed), icons: Vec::new(), pics: Vec::new() }, pic_ids: HashMap::new(), icon_ids: HashMap::new(), icon_of: Map::default(),
        }
    }
    pub fn resize(&mut self, size: (f32, f32), s: f32) {
        (self.size, self.s) = (size, s);
        self.css.resize(size.0, size.1);
        self.texts.clear();
        self.dirty = true;
        self.need_resolve = true;
        self.scene_dirty = true;
    }
    pub fn cell(&self, id: u32) -> Option<usize> { self.l.of.get(&id).copied() }
    pub fn rect_of(&self, id: u32) -> Option<[f32; 4]> { self.cell(id).map(|i| self.geo[i].r) }

    /// 届いた変わりを、並べ方と位置に反映する
    pub fn ready(&mut self) {
        if self.tree.root == 0 { return; }
        if !self.dirty && self.changed.is_empty() { return; }
        // 覚えた文字は、並べる前にだけ捨てる。途中で捨てると、箱が持っている番号がずれる
        if self.texts.len() > 6000 { self.texts.clear(); self.dirty = true; }
        let words = std::mem::take(&mut self.changed);
        let retext = if self.dirty { Retext::Rebuild } else { self.l.retext(&self.tree, &mut self.texts, &words) };
        match retext {
            Retext::SameLayout => { self.scene_dirty = true; return; }
            Retext::Solved => {
                self.scene_dirty = true;
                self.refresh_lenses();
            }
            Retext::Rebuild => {
                self.scene_dirty = true;
                self.css.trim();
                self.l.build(&self.tree, &mut self.css, &mut self.texts, self.size, self.s);
                self.dirty = false;
                self.icon_of.clear();
                self.sort();
                self.notice();
                let t = &self.tree;
                self.plates.retain(|k, _| t.get(*k).is_some());
                self.lenses.retain(|k, _| t.get(*k).is_some());
                self.rolls.retain(|k, _| t.get(*k).is_some());
                self.refresh_lenses();
            }
        }
        self.resolve();
        self.limit();
    }
    /// レンズ（タブ・チップ）の項目位置と選択を、レイアウト更新時だけ同期しておく
    fn refresh_lenses(&mut self) {
        self.lens_ids.clear();
        for &(i, kind) in &self.lens_cells {
            let id = self.l.cells[i].node;
            let (opts, sel, row) = self.options(id, i);
            let framed = (kind == Kind::Bar).then_some(([self.l.cells[i].r[2], self.l.cells[i].r[3]], 2.0));
            let first = !self.lenses.contains_key(&id);
            let l = self.lenses.entry(id).or_insert_with(|| Lens::new([42.0 / 255.0; 3]));
            (l.opts, l.row, l.frame) = (opts, row, framed);
            l.veil = self.plates.get(&id).is_some_and(|p| p.clear());
            // 透けた楕円（glass::chosen）を、後ろに何も無い溝に重ねたときの色
            if l.veil { l.color = [46.0 / 255.0; 3]; }
            if first { l.sel = sel; } else { l.select(sel); }
            l.settle();
            self.lens_ids.push(id);
        }
    }
    /// 描く順番を決める。CSS の重なりの決まり（z-index と、位置の決まった箱は後）に合わせる
    fn sort(&mut self) {
        fn is_context(s: &Style) -> bool { s.z.is_some() || matches!(s.pos, Pos::Fixed | Pos::Sticky) || s.opacity < 1.0 || s.isolate || s.xf != Xf::default() || s.fade.iter().any(|f| f.0 != f.1) }
        fn context(l: &Layout, i: usize) -> Vec<Op> {
            let (mut mine, mut rest) = (Vec::new(), Vec::new());
            visit(l, i, &mut mine, &mut rest);
            rest.sort_by_key(|r: &(i32, Vec<Op>)| r.0);
            let end = if mine.last() == Some(&Op::After(i)) { mine.pop() } else { None };
            let mut out = vec![mine[0]];
            for r in rest.iter().filter(|r| r.0 < 0) { out.extend(&r.1); }
            out.extend(&mine[1..]);
            for r in rest.iter().filter(|r| r.0 >= 0) { out.extend(&r.1); }
            out.extend(end);
            out
        }
        fn visit(l: &Layout, i: usize, out: &mut Vec<Op>, rest: &mut Vec<(i32, Vec<Op>)>) {
            out.push(Op::Draw(i));
            for &k in &l.cells[i].kids {
                let s = &l.cells[k].style;
                // 文字と、行のまとめ役の箱は、親の見た目を写しているだけなので重なりには関わらない
                if l.cells[k].pseudo == 9 { visit(l, k, out, rest); }
                else if is_context(s) { rest.push((s.z.unwrap_or(0), context(l, k))); }
                else if s.pos != Pos::Static { let at = rest.len(); rest.push((0, Vec::new())); let mut sub = Vec::new(); visit(l, k, &mut sub, rest); rest[at].1 = sub; }
                else { visit(l, k, out, rest); }
            }
            if l.cells[i].pseudo != 9 { out.push(Op::After(i)); }
        }
        self.order = if self.l.cells.is_empty() { Vec::new() } else { context(&self.l, 0) };
        self.walk.clear();
        let mut stack = if self.l.cells.is_empty() { Vec::new() } else { vec![0] };
        while let Some(i) = stack.pop() { self.walk.push(i); stack.extend(self.l.cells[i].kids.iter().rev()); }
        self.sw_cells.clear();
        self.plate_cells.clear();
        self.lens_cells.clear();
        for (i, c) in self.l.cells.iter().enumerate() {
            if c.pseudo == 2 && c.node_flags & F_SW != 0 {
                self.sw_cells.push(i);
                continue;
            }
            if c.pseudo != 0 { continue; }
            let Some(kind) = c.node_kind else { continue };
            if !matches!(kind, Kind::Chips | Kind::Badge | Kind::Pane | Kind::Menu) { self.plate_cells.push((i, kind)); }
            if matches!(kind, Kind::Bar | Kind::Chips) { self.lens_cells.push((i, kind)); }
        }
    }

    /// 見た目が変わった要素に、動きを付け始める
    fn notice(&mut self) {
        let old = std::mem::take(&mut self.seen);
        let mut next: Map<(u32, u8), Rc<Style>> = Map::default();
        for c in &self.l.cells {
            if c.pseudo == 9 { continue; }
            next.insert((c.node, c.pseudo), c.style.clone());
            // 絵の中の線は箱を持たない。動かす指定のある線（つまみのチェック）だけ、ここで拾う
            if c.what == What::Svg && let Some(n) = self.tree.get(c.node) {
                for &k in &n.kids {
                    if self.tree.get(k).is_none_or(|k| k.classes.is_empty()) { continue; }
                    let bare = self.css.bare.clone();
                    if let Some(s) = self.css.style(&self.tree, k, 0, &bare) && !s.moves.is_empty() { next.insert((k, 0), s); }
                }
            }
        }
        for (key, st) in &next { self.begin(*key, st, old.get(key)); }
        self.anims.retain(|k, _| next.contains_key(k));
        self.seen = next;
        self.play(0.0);
    }
    fn play(&mut self, dt: f32) -> bool {
        let mut busy = false;
        let (mut done, mut folds) = (Vec::new(), Vec::new());
        for (key, a) in &mut self.anims {
            let Some(st) = self.seen.get(key) else { continue };
            let to = Look::of(st);
            let mut now = to.clone();
            if let Some((from, t)) = &mut a.from {
                *t += dt;
                let t = *t;
                let mut left = false;
                let mut k = |names: &[&str], differs: bool| -> f32 {
                    let Some(m) = st.moves.iter().rev().find(|m| names.contains(&m.name.as_str()) || m.name == "all") else { return 1.0 };
                    if !differs || m.dur <= 0.0 { return 1.0; }
                    let p = (t - m.delay) / m.dur;
                    if p < 1.0 { left = true; } else if p - dt / m.dur < 1.0 { self.ended.push((key.0, "transitionend", names[0].to_owned())); }
                    m.ease.at(p)
                };
                now.opacity = lerp(from.opacity, to.opacity, k(&["opacity"], from.opacity != to.opacity));
                let p = k(&["transform"], from.xf != to.xf);
                if p != 1.0 {
                    let (a, b) = (from.xf, to.xf);
                    now.xf = Xf { x: between(a.x, b.x, p), y: between(a.y, b.y, p), sx: lerp(a.sx, b.sx, p), sy: lerp(a.sy, b.sy, p), rot: lerp(a.rot, b.rot, p) };
                }
                now.zoom = lerp(from.zoom, to.zoom, k(&["scale"], from.zoom != to.zoom));
                now.color = mix(from.color, to.color, k(&["color"], from.color != to.color));
                now.bg = mix_bg(&from.bg, &to.bg, k(&["background", "background-color"], from.bg != to.bg));
                now.edge = mix(from.edge, to.edge, k(&["border-color"], from.edge != to.edge));
                now.shadow = mix_shadow(&from.shadow, &to.shadow, k(&["box-shadow"], from.shadow != to.shadow));
                now.dash = lerp(from.dash, to.dash, k(&["stroke-dashoffset"], from.dash != to.dash));
                // 消えるときは、最後のコマまで見えたままにする（出るときはすぐに見える）
                now.shown = to.shown || k(&["visibility"], from.shown != to.shown) < 1.0;
                if let (Some(a), Some(b)) = (from.width, to.width) { now.width = Some(between(a, b, k(&["width"], a != b))); }
                if let (Some(a), Some(b)) = (from.fold, to.fold) {
                    let (p, m) = (k(&["padding"], a.pad != b.pad), k(&["margin"], a.margin != b.margin));
                    let f = Fold { most: between(a.most, b.most, k(&["max-width"], a.most != b.most)), pad: std::array::from_fn(|i| between(a.pad[i], b.pad[i], p)), margin: std::array::from_fn(|i| between(a.margin[i], b.margin[i], m)) };
                    now.fold = Some(f);
                    if a != b { folds.push((*key, f)); }
                }
                if !left { a.from = None; } else { busy = true; }
            }
            for p in &mut a.plays {
                p.t += dt;
                let t = p.t - p.m.delay;
                let k = if p.m.dur > 0.0 { t / p.m.dur } else { 1.0 };
                let at = if t < 0.0 { p.m.before.then_some(0.0) } else if p.m.forever { Some(k.fract()) } else if k < 1.0 { Some(k) } else { p.m.after.then_some(1.0) };
                if k < 1.0 || p.m.forever { busy = true; } else if !p.ended { p.ended = true; self.ended.push((key.0, "animationend", p.m.name.clone())); }
                if let Some((o, x, z, g)) = at.and_then(|at| self.css.frame(st, &p.m, at)) {
                    if let Some(o) = o { now.opacity = o; }
                    if let Some(x) = x { now.xf = x; }
                    if let Some(z) = z { now.zoom = z; }
                    if let Some(g) = g { now.sheen = g; }
                }
            }
            if a.from.is_none() && a.plays.iter().all(|p| p.ended && !p.m.after) { done.push(*key); }
            a.now = now;
        }
        for k in done { self.anims.remove(&k); }
        let mut shifted = false;
        for ((id, p), f) in folds { if p == 0 && let Some(&i) = self.l.of.get(&id) { shifted |= self.l.squeeze(i, &f); } }
        if shifted { self.l.solve(&mut self.texts); self.need_resolve = true; }
        busy
    }
    /// いまの見た目。動いていなければ None（決まった見た目のまま）
    pub fn look(&self, id: u32, pseudo: u8) -> Option<&Look> { self.anims.get(&(id, pseudo)).map(|a| &a.now) }

    /// 1つの要素の見た目変化から、動きを付け始める
    fn notice_one(&mut self, key: (u32, u8), st: &Rc<Style>) {
        let old = self.seen.insert(key, st.clone());
        self.begin(key, st, old.as_ref());
    }
    /// 前の見た目 old から st へ変わる動きを付ける
    fn begin(&mut self, key: (u32, u8), st: &Rc<Style>, old: Option<&Rc<Style>>) {
        if old.is_some_and(|o| Rc::ptr_eq(o, st)) { return; }
        let plays = |s: &Style| s.plays.iter().map(|m| m.name.clone()).collect::<Vec<_>>();
        let to = Look::of(st);
        let was = self.anims.remove(&key);
        // 前の見た目との差。動いている途中なら、いま見えている所から続ける
        let from = old.and_then(|o| {
            let now = was.as_ref().map_or_else(|| Look::of(o), |a| a.now.clone());
            (!st.moves.is_empty() && now != to).then_some((now, 0.0))
        });
        let list = if old.is_some_and(|o| plays(o) == plays(st)) { was.map_or(Vec::new(), |a| a.plays) } else { st.plays.iter().filter(|m| !m.name.is_empty()).map(|m| Play { m: m.clone(), t: 0.0, ended: false }).collect() };
        if from.is_some() || !list.is_empty() { self.anims.insert(key, Anim { now: from.as_ref().map_or(to, |f| f.0.clone()), from, plays: list }); }
    }

    /// 要素の状態（乗せた・押した）が変わった。その要素と必要な中身だけ見た目を引き直す
    fn restyle(&mut self, ids: &[u32]) {
        if ids.is_empty() || self.dirty { return; }
        // 親から子の順に並べて処理し、受け継ぐ値が変わらない要素は子孫の走査を省く
        let mut order: Vec<(u32, u32)> = ids.iter().copied().map(|id| {
            let mut d = 0u32;
            let mut cur = id;
            while let Some(n) = self.tree.get(cur) { d += 1; cur = n.parent; }
            (d, id)
        }).collect();
        order.sort_unstable();
        let mut visited: Vec<u32> = Vec::with_capacity(order.len() * 2);
        let mut moved: Vec<u32> = Vec::new();
        let mut stack: Vec<u32> = Vec::new();
        for (_, root_id) in order {
            if visited.contains(&root_id) { continue; }
            stack.push(root_id);
            while let Some(id) = stack.pop() {
                if visited.contains(&id) { continue; }
                visited.push(id);
                let Some(n) = self.tree.get(id) else { continue };
                if n.text.is_some() { continue; }
                let Some(up) = self.l.styles.get(&(n.parent, 0)).cloned() else { continue };
                // 箱の無い要素（隠れているもの）は、前の見た目も無い
                let Some(old) = self.l.styles.get(&(id, 0)).cloned() else { continue };
                let Some(new) = self.css.style(&self.tree, id, 0, &up) else { continue };
                let mut diff = !Rc::ptr_eq(&old, &new);
                for p in [1, 2] {
                    let (a, b) = (self.l.styles.get(&(id, p)).cloned(), self.css.style(&self.tree, id, p, &new));
                    match (a, b) {
                        (Some(a), Some(b)) => if !Rc::ptr_eq(&a, &b) { if !same_box(&a, &b) { self.dirty = true; return; } self.l.styles.insert((id, p), b); diff = true; },
                        (None, None) => {}
                        _ => { self.dirty = true; return; }
                    }
                }
                if new.display == Display::None && old.display == Display::None { continue; }
                if !same_box(&old, &new) { self.dirty = true; return; }
                if self.css.has_ancestor_state || !same_inherit(&old, &new) {
                    stack.extend(n.kids.iter().copied());
                } else if old.bg != new.bg {
                    for &k in &n.kids {
                        if self.tree.get(k).is_some_and(|c| self.css.may_inherit_bg(c)) { stack.push(k); }
                    }
                }
                if diff { self.l.styles.insert((id, 0), new); moved.push(id); }
            }
        }
        if moved.is_empty() { return; }
        // 変わった要素のセルだけを直接更新し、seen の全再構築（1500件）を避ける
        let mut unmapped = false;
        let mut keys: Vec<((u32, u8), Rc<Style>)> = Vec::with_capacity(moved.len() * 2);
        let mut q: Vec<usize> = Vec::new();
        for &id in &moved {
            let Some(&ci) = self.l.of.get(&id) else { unmapped = true; continue };
            q.clear();
            q.push(ci);
            while let Some(i) = q.pop() {
                let c = &mut self.l.cells[i];
                let key = if c.pseudo == 9 { if matches!(c.what, What::Text(_)) { Some((c.node, 0)) } else { None } } else { Some((c.node, c.pseudo)) };
                if let Some(key) = key && let Some(s) = self.l.styles.get(&key) {
                    c.style = s.clone();
                    if c.pseudo != 9 { keys.push((key, s.clone())); }
                }
                for &k in &self.l.cells[i].kids { if self.l.cells[k].node == id { q.push(k); } }
            }
        }
        if unmapped {
            let set: std::collections::HashSet<u32> = moved.into_iter().collect();
            for c in &mut self.l.cells {
                if !set.contains(&c.node) { continue; }
                let key = if c.pseudo == 9 { if matches!(c.what, What::Text(_)) { (c.node, 0) } else { continue } } else { (c.node, c.pseudo) };
                if let Some(s) = self.l.styles.get(&key) {
                    c.style = s.clone();
                    if c.pseudo != 9 { keys.push((key, s.clone())); }
                }
            }
        }
        for (key, st) in keys { self.notice_one(key, &st); }
        self.play(0.0);
        self.need_resolve = true;
        self.scene_dirty = true;
    }
    fn chains(&mut self, hover: Option<Vec<u32>>, active: Option<Vec<u32>>) {
        let mut ids = Vec::new();
        let mut swap = |old: &mut Vec<u32>, new: Vec<u32>| {
            ids.extend(old.iter().filter(|i| !new.contains(i)).chain(new.iter().filter(|i| !old.contains(i))).copied());
            *old = new;
        };
        if let Some(h) = hover { swap(&mut self.tree.hover, h); }
        if let Some(a) = active { swap(&mut self.tree.active, a); }
        self.restyle(&ids);
    }

    /// すべての箱の、窓の中での位置を計算する
    pub fn resolve(&mut self) {
        let win = Geo::window(self.size.0, self.size.1);
        let n = self.l.cells.len();
        if self.geo.len() != n { self.geo.resize(n, win); }
        let has_anims = !self.anims.is_empty();
        let has_rolls = !self.rolls.is_empty();
        let (mut veil, mut stuck) = (1.0f32, 0u32);
        for &i in &self.walk {
            let c = &self.l.cells[i];
            let b = if c.base == NONE { win } else { self.geo[c.base] };
            let p = if c.parent == NONE { win } else { self.geo[c.parent] };
            let st = &c.style;
            let look = if !has_anims || c.pseudo == 9 { None } else { self.anims.get(&(c.node, c.pseudo)).map(|a| &a.now) };
            let [mut kx, mut ky, tx, ty] = b.map;
            let (mut x, mut y, mut w, h) = (c.r[0] * kx + tx, c.r[1] * ky + ty, c.r[2], c.r[3]);
            if let Some(l) = look.and_then(|l| l.width) && !l.auto && c.base != NONE { w = l.of(self.l.cells[c.base].r[2]); }
            let need_roll = has_rolls && c.pseudo == 0 && (i == 0 || st.over != [Flow::Visible; 2]);
            let roll = if need_roll { self.rolls.get(&c.node).map_or([0.0; 2], |r| r.now) } else { [0.0; 2] };
            if i == 0 { y -= (roll[1] * self.s).round() / self.s; }
            if st.pos == Pos::Sticky {
                // 親の箱から出ない範囲で、画面の端に付いていく
                let (top, bottom) = (p.r[1], p.r[1] + p.r[3]);
                let free = y;
                if !st.inset[0].auto { y = y.max((p.port[0] + st.inset[0].px).min(bottom - h * ky)); }
                if !st.inset[2].auto { y = y.min((p.port[1] - st.inset[2].px - h * ky).max(top)); }
                // 下に貼り付くボタンの幕は、貼り付いているあいだだけ出す
                veil = ((free - y) / 24.0).clamp(0.0, 1.0);
                stuck = c.node;
            }
            let (alpha, xf, zoom) = if c.pseudo == 9 { (1.0, Xf::default(), 1.0) } else { look.map_or((st.opacity, st.xf, st.zoom), |l| (l.opacity, l.xf, l.zoom)) };
            if xf != Xf::default() || zoom != 1.0 {
                let (ox, oy) = (st.origin[0].of(w), st.origin[1].of(h));
                // 弾みの終わりの、目に見えないほどの伸び縮みは等倍とみなす。文字を毎コマ作り直して、ふるえて見えるのを防ぐ
                let near = |v: f32| if (v - 1.0).abs() < 0.012 { 1.0 } else { v };
                let (sx, sy) = (near(xf.sx * zoom), near(xf.sy * zoom));
                let (mut dx, mut dy) = ((xf.x.of(w) + ox * (1.0 - sx)) * kx, (xf.y.of(h) + oy * (1.0 - sy)) * ky);
                // 動かすだけのときは、ずらす量を画面の点にそろえる。中の文字が1つずつ別々に丸められて、ばらばらに揺れて見えるため
                if sx == 1.0 && sy == 1.0 { (dx, dy) = ((dx * self.s).round() / self.s, (dy * self.s).round() / self.s); }
                x += dx;
                y += dy;
                kx *= sx;
                ky *= sy;
            }
            // 日時のリールは、真ん中から離れた行ほど薄くする
            let alpha = if c.pseudo == 0 && c.node_flags & F_WI != 0 {
                let t = (y + h * ky * 0.5 - p.port[0]) / (p.port[1] - p.port[0]).max(1.0);
                alpha * (t.min(1.0 - t) / 0.34).clamp(0.0, 1.0)
            } else { alpha };
            let alpha = if c.pseudo == 1 && c.node == stuck && c.style.z.is_some_and(|z| z < 0) { alpha * veil } else { alpha };
            let r = [x, y, w * kx, h * ky];
            let clip = if c.base == NONE && c.parent != NONE { win.clip } else { b.kid_clip };
            let mut g = Geo { r, k: [kx, ky], alpha: p.alpha * alpha.clamp(0.0, 1.0), clip, rot: xf.rot + p.rot, map: [kx, ky, x, y], kid_clip: clip, port: p.port, chips: p.chips || c.pseudo == 0 && c.node_flags & F_CHIPTRACK != 0, top: if c.base == NONE { None } else { p.top }, keep: p.keep || look.is_some_and(|l| l.shown && !st.shown) };
            if i > 0 && st.over != [Flow::Visible; 2] {
                let e = st.border;
                let inner = [x + e[3] * kx, y + e[0] * ky, x + r[2] - e[1] * kx, y + r[3] - e[2] * ky];
                if st.over[0] != Flow::Visible { (g.kid_clip[0], g.kid_clip[2]) = (g.kid_clip[0].max(inner[0]), g.kid_clip[2].min(inner[2])); }
                if st.over[1] != Flow::Visible { (g.kid_clip[1], g.kid_clip[3]) = (g.kid_clip[1].max(inner[1]), g.kid_clip[3].min(inner[3])); g.port = [inner[1] + st.pad[0].of(c.r[2]) * ky, inner[3] - st.pad[2].of(c.r[2]) * ky]; }
                // 上へ送ってある分だけ薄くする。先頭まで戻っているときは、何も隠れていないので薄くしない
                let (none, full) = (st.fade[1].0.of(h) * ky, st.fade[1].1.of(h) * ky);
                let much = (roll[1] / 16.0).clamp(0.0, 1.0);
                if full > none && much > 0.0 && c.node_flags & (F_WHEEL | F_CHIPROW) == 0 { g.top = Some([y + none, y + full, much]); }
                // 文字がにじまないように、送った量は画面の点にそろえる
                let f = |v: f32| (v * self.s).round() / self.s;
                g.map[2] -= f(roll[0]) * kx;
                g.map[3] -= f(roll[1]) * ky;
            }
            // ガラスの板がふくらんでも、上の文字は動かさない。4％の伸び縮みに合わせて文字を毎コマ作り直すと、字がふるえて見える
            self.geo[i] = g;
        }
        self.need_resolve = false;
        self.scene_dirty = true;
    }

    // ---------- 送る ----------
    fn most(&self, i: usize) -> [f32; 2] {
        let c = &self.l.cells[i];
        if i == 0 { return [0.0, (c.r[3] - self.size.1).max(0.0)]; }
        let f = |a: usize| if matches!(c.style.over[a], Flow::Scroll | Flow::Hide) && c.full[a] > 0.6 { c.full[a] } else { 0.0 };
        [f(0), f(1)]
    }
    /// 送れる箱の、まだ隠れている量（左・上・右・下）
    pub fn hidden(&self, i: usize) -> [f32; 4] {
        let (m, r) = (self.most(i), self.rolls.get(&self.l.cells[i].node).map_or([0.0; 2], |r| r.now));
        [r[0], r[1], m[0] - r[0], m[1] - r[1]]
    }
    fn limit(&mut self) {
        let ids: Vec<u32> = self.rolls.keys().copied().collect();
        for id in ids {
            let most = self.cell(id).map_or([0.0; 2], |i| self.most(i));
            let r = self.rolls.get_mut(&id).unwrap();
            for a in 0..2 {
                r.to[a] = r.to[a].clamp(0.0, most[a]);
                if r.now[a] > most[a] { r.now[a] = most[a]; }
            }
        }
    }
    fn roll_to(&mut self, i: usize, to: [Option<f32>; 2], smooth: bool) {
        let (id, most) = (self.l.cells[i].node, self.most(i));
        let r = self.rolls.entry(id).or_default();
        let was = r.now;
        for a in 0..2 { if let Some(v) = to[a] { r.to[a] = v.clamp(0.0, most[a]); if !smooth { r.now[a] = r.to[a]; } } }
        if r.now != was { self.rolled.push(if i == 0 { 0 } else { id }); self.need_resolve = true; }
    }
    pub fn roll(&self, id: u32) -> [f32; 2] { self.rolls.get(&id).map_or([0.0; 2], |r| r.now) }
    /// ホイール。乗っている所から外へ向かって、まだ送れる箱を探す
    pub fn wheel(&mut self, id: u32, d: [f32; 2], smooth: bool) {
        self.ready();
        for n in self.tree.chain(id) {
            if self.wheel_box(n, d, smooth) { return; }
            // 詳細や追加などの板の上では、板の中だけを送る。端まで来ても、送る所の無い見出しの上でも、後ろの一覧は動かさない
            let Some(x) = self.tree.get(n) else { continue };
            let panel = (x.has_flag(F_SIDE) && x.attr("data-id").is_some_and(|v| !v.is_empty())) || x.has_flag(F_SHEET | F_GMENU | F_DLGWRAP);
            if !panel { continue; }
            let inner = self.l.cells.iter().map(|c| c.node).find(|&k| k != n && self.cell(k).is_some_and(|i| self.l.cells[i].style.over[1] == Flow::Scroll && !self.l.cells[i].style.snap && self.most(i)[1] > 0.0) && self.tree.within(k, n));
            if let Some(k) = inner { self.wheel_box(k, d, smooth); }
            return;
        }
    }
    /// 1つの箱を送る。動かせたら true
    fn wheel_box(&mut self, n: u32, d: [f32; 2], smooth: bool) -> bool {
        let Some(i) = self.cell(n) else { return false };
        let st = self.l.cells[i].style.clone();
        let locked = i == 0 && (st.over[1] == Flow::Hide || self.l.cells.get(1).is_some_and(|b| b.style.over[1] == Flow::Hide));
        if locked || (i > 0 && !st.over.contains(&Flow::Scroll)) { return false; }
        let most = self.most(i);
        let at = self.rolls.get(&n).copied().unwrap_or_default().to;
        let mut to = [None; 2];
        for a in 0..2 {
            // 横にしか送れない箱の上では、縦のホイールで横に動かさない（一覧の上下を止めないため）
            if d[a] == 0.0 || most[a] == 0.0 { continue; }
            let v = (at[a] + d[a]).clamp(0.0, most[a]);
            if (v - at[a]).abs() > 0.01 { to[a] = Some(v); }
        }
        if st.snap {
            // 輪は1項目ずつ止まる
            let step = self.l.cells[i].kids.iter().find(|&&k| self.l.cells[k].pseudo == 0).map_or(36.0, |&k| self.l.cells[k].r[3]);
            if let Some(v) = &mut to[1] { let n = ((*v - at[1]) / step).round(); *v = ((at[1] / step).round() + if n == 0.0 { d[1].signum() } else { n }) * step; }
        }
        if to == [None; 2] { return false; }
        self.roll_to(i, to, !smooth);
        true
    }

    // ---------- 1コマ進める ----------
    /// 動いているものがあれば true
    pub fn step(&mut self, dt: f32, real: f32) -> bool {
        self.ready();
        let had_anims = !self.anims.is_empty();
        let mut busy = self.play(dt);
        let k = 1.0 - (-dt * 18.0).exp();
        let root = self.tree.root;
        let mut any_rolled = false;
        for (&id, r) in &mut self.rolls {
            let mut moved = false;
            for a in 0..2 {
                let gap = r.to[a] - r.now[a];
                if gap == 0.0 { continue; }
                r.now[a] = if gap.abs() < 0.3 { r.to[a] } else { r.now[a] + gap * k };
                busy = true;
                moved = true;
            }
            if moved { any_rolled = true; self.rolled.push(if id == root { 0 } else { id }); }
        }
        let had_press = !self.press.is_empty();
        for p in &mut self.press { p.3 += dt; }
        self.press.retain(|p| p.3 < 0.72);
        busy |= !self.press.is_empty();
        if had_press { self.scene_dirty = true; }
        let to = if self.inside { 1.0 } else { 0.0 };
        self.mix += (to - self.mix) * (dt * 6.0).min(1.0);
        if (self.mix - to).abs() < 0.002 { self.mix = to; } else { busy = true; }
        self.blink += real;
        if self.editing() { self.scene_dirty = true; }
        if self.need_resolve || had_anims || !self.anims.is_empty() || any_rolled || self.geo.len() != self.l.cells.len() {
            self.resolve();
        }
        // ガラスの板とつまみ（構築時に集めた該当セルだけを更新する）
        let later = std::mem::take(&mut self.settle_later);
        let mut glass_changed = false;
        for &i in &self.sw_cells {
            let id = self.l.cells[i].node;
            let x = self.geo[i].r[0] - self.l.of.get(&id).map_or(0.0, |&j| self.geo[j].r[0]);
            let held = self.tree.active.contains(&id);
            let k = self.knobs.entry(id).or_insert((Spring::default(), x));
            let was_x = k.0.x;
            let on = held || (x - k.1).abs() > 0.2;
            k.1 = x;
            let b = k.0.step(if on { 1.0 } else { 0.0 }, (16.0, 0.6), dt);
            busy |= b;
            if b || k.0.x != was_x { glass_changed = true; }
        }
        for &(i, kind) in &self.plate_cells {
            let c = &self.l.cells[i];
            let (id, r, flags) = (c.node, self.geo[i].r, c.node_flags);
            let is_new = !self.plates.contains_key(&id);
            let p = self.plates.entry(id).or_insert_with(|| {
                if flags & F_TABBAR != 0 { crate::glass::tabbar() }
                else if flags & F_TABSEG != 0 { crate::glass::tabs() }
                else if flags & F_ACCT != 0 { crate::glass::acct() }
                else { crate::glass::plate_for(kind) }
            });
            if is_new {
                p.still = kind == Kind::Card;
                p.even = kind == Kind::Bar;
            }
            let was_stirred = p.stirred();
            if p.rect != r { p.rect = r; glass_changed = true; }
            let mut b = p.step(self.tree.hover.contains(&id), dt);
            // 押した瞬間にしずくを溶かす。押したまま外へずらしたら、また離す
            if flags & F_ACTBTN != 0 { b |= p.droplet(flags & F_MERGING == 0 && !(self.tree.active.contains(&id) && self.tree.hover.contains(&id)), dt); }
            busy |= b;
            if is_new || b || was_stirred || p.stirred() { glass_changed = true; }
        }
        for &id in &self.lens_ids {
            if let Some(l) = self.lenses.get_mut(&id) {
                let was_mov = l.moving();
                l.settle();
                // 選ぶ処理が終わったあと、何も選ばれなかったつまみは戻す
                if later { l.cancel(); }
                let b = l.step(dt);
                busy |= b;
                if b || was_mov || l.moving() { glass_changed = true; }
            }
        }
        if glass_changed || self.was_glass_busy { self.scene_dirty = true; }
        self.was_glass_busy = glass_changed;
        busy
    }
    /// 項目（タブ・チップ）の要素
    pub fn choices(&self, id: u32) -> Vec<u32> {
        fn walk(t: &Tree, id: u32, out: &mut Vec<u32>) {
            let Some(n) = t.get(id) else { return };
            for &k in &n.kids {
                let Some(c) = t.get(k) else { continue };
                if c.has_flag(F_TAB_OR_RADIO) { out.push(k); } else { walk(t, k, out); }
            }
        }
        let mut out = Vec::new();
        walk(&self.tree, id, &mut out);
        out
    }
    /// 項目の真ん中 x と幅・選ばれている番号・高さの真ん中と高さ（どれも箱の左上から）
    fn options(&self, id: u32, at: usize) -> (Vec<[f32; 2]>, usize, [f32; 2]) {
        let (mut opts, mut sel, mut row) = (Vec::new(), 0, [0.0; 2]);
        for (n, k) in self.choices(id).into_iter().enumerate() {
            let Some(i) = self.cell(k) else { continue };
            let (mut x, mut y) = (0.0, 0.0);
            let mut j = i;
            while j != at && j != NONE { x += self.l.cells[j].r[0]; y += self.l.cells[j].r[1]; j = self.l.cells[j].base; }
            let r = self.l.cells[i].r;
            opts.push([x + r[2] * 0.5, r[2]]);
            row = [y + r[3] * 0.5, r[3]];
            if self.tree.get(k).is_some_and(|n| n.has_flag(F_ON)) { sel = n; }
        }
        (opts, sel, row)
    }
    pub fn pointer(&self) -> Pointer { Pointer { x: self.mouse.0 * self.s, y: self.mouse.1 * self.s, mix: self.mix } }

    // ---------- 指す・押す ----------
    /// その場所でいちばん手前にある要素
    pub fn at(&self, p: (f32, f32)) -> u32 {
        for op in self.order.iter().rev() {
            let Op::Draw(i) = *op else { continue };
            let (g, c) = (&self.geo[i], &self.l.cells[i]);
            if !c.style.hits || !c.style.shown || c.r[2] <= 0.0 { continue; }
            // 透明でも、置いてあるもの（透けた入力欄など）は押せる
            if p.0 < g.clip[0] || p.1 < g.clip[1] || p.0 >= g.clip[2] || p.1 >= g.clip[3] || !hit(g.r, p) { continue; }
            return c.node;
        }
        self.tree.root
    }
    pub fn hover(&mut self, p: Option<(f32, f32)>) -> u32 {
        self.ready();
        self.inside = p.is_some();
        if let Some(p) = p { self.mouse = p; }
        let id = p.map_or(0, |p| self.at(p));
        if !self.tree.same_chain(id, &self.tree.hover) {
            let chain = self.tree.chain(id);
            self.chains(Some(chain), None);
        }
        id
    }
    pub fn cursor(&self) -> Cursor {
        let Some(&id) = self.tree.hover.first() else { return Cursor::Default };
        self.l.styles.get(&(id, 0)).map_or(Cursor::Default, |s| s.cursor)
    }
    /// 押し始め。ガラスの光と、行の光を灯す
    pub fn down(&mut self, id: u32) {
        self.scene_dirty = true;
        let chain = self.tree.chain(id);
        let (x, y) = self.mouse;
        for &n in &chain {
            let Some(r) = self.rect_of(n) else { continue };
            let Some(node) = self.tree.get(n) else { continue };
            if node.has_flag(F_ROW | F_COROW | F_STRIPITEM) { self.press.push((n, x - r[0], y - r[1], 0.0)); }
            let on = self.lenses.contains_key(&n).then(|| self.choices(n).iter().position(|c| chain.contains(c))).flatten();
            if let Some(p) = self.plates.get_mut(&n) { p.down(x, y, on.is_none_or(|i| self.lenses[&n].sel != i)); }
            if let (Some(i), Some(l)) = (on, self.lenses.get_mut(&n)) { l.down(i, x - r[0], y - r[1]); }
        }
        self.chains(None, Some(chain));
    }
    pub fn drag(&mut self) {
        self.scene_dirty = true;
        let x = self.mouse.0;
        let ids: Vec<u32> = self.lenses.keys().copied().collect();
        for id in ids { if let Some(r) = self.rect_of(id) { self.lenses.get_mut(&id).unwrap().drag_to(x - r[0]); } }
    }
    /// 離した。つまみを引いて選んだときは、その項目を返す
    pub fn up(&mut self) -> Option<u32> {
        self.scene_dirty = true;
        for p in self.plates.values_mut() { p.up(); }
        let mut pick = None;
        let ids: Vec<u32> = self.lenses.keys().copied().collect();
        for id in ids { if let Some(i) = self.lenses.get_mut(&id).unwrap().up() { pick = self.choices(id).get(i).copied(); } }
        self.chains(None, Some(Vec::new()));
        pick
    }
    /// 計測用。つまみを、端から端までの割合 x の所へ引く
    pub fn pose(&mut self, id: u32, x: f32) {
        self.scene_dirty = true;
        let Some(l) = self.lenses.get_mut(&id) else { return };
        let (Some(a), Some(b)) = (l.opts.first().map(|o| o[0]), l.opts.last().map(|o| o[0])) else { return };
        if !l.moving() { let sel = l.sel; l.down(sel, a, l.row[0]); }
        l.drag_to(a + (b - a) * x);
    }

    // ---------- 入力欄 ----------
    pub fn editing(&self) -> bool { self.field_of != 0 }
    fn focus(&mut self) {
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

    /// 要素の SVG を、絵の番号にする。白で描くものと、文字の色で描くものがある
    pub fn icon(&mut self, id: u32, turn: f32) -> (u16, bool) {
        let turn = (turn / 6.0).round() * 6.0;
        // 線を動かしている間は、毎回その時の形の絵にする
        let live = !self.anims.is_empty() && self.tree.get(id).is_some_and(|n| n.kids.iter().any(|&k| self.anims.contains_key(&(k, 0))));
        if turn == 0.0 && !live && let Some(&i) = self.icon_of.get(&id) { return i; }
        let mut s = String::new();
        self.svg(id, true, turn, &mut s);
        let tinted = s.contains("currentColor");
        let s = s.replace("currentColor", "#fff");
        let n = self.art.icons.len() as u16;
        let i = *self.icon_ids.entry(s.clone()).or_insert(n);
        if i == n { self.art.icons.push(s); }
        if turn == 0.0 && !live { self.icon_of.insert(id, (i, tinted)); }
        (i, tinted)
    }
    /// 右下の角だけの線で作った「開く印」。回した形の絵にする
    pub fn chevron(&mut self, turn: f32) -> u16 {
        let turn = (turn / 5.0).round() * 5.0;
        let s = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 18 18\"><g transform=\"rotate({turn} 9 9)\"><path d=\"M12.5 4.5v8h-8\" fill=\"none\" stroke=\"#fff\" stroke-width=\"2\"/></g></svg>");
        let n = self.art.icons.len() as u16;
        let i = *self.icon_ids.entry(s.clone()).or_insert(n);
        if i == n { self.art.icons.push(s); }
        i
    }
    /// 読めた画像を、番号で引けるようにする
    pub fn picture(&mut self, url: String, i: image::RgbaImage) {
        let n = self.art.pics.len() as u16;
        if let std::collections::hash_map::Entry::Vacant(e) = self.pic_ids.entry(url) { e.insert(n); self.art.pics.push(Arc::new(i)); self.scene_dirty = true; }
    }
    /// QR の絵を、描く大きさちょうどの画像にする
    pub fn code(&mut self, id: u32, w: u32, h: u32) -> Option<u16> {
        let mut s = String::new();
        self.svg(id, true, 0.0, &mut s);
        let key = format!("{w}x{h} {s}");
        if !self.pic_ids.contains_key(&key) {
            let t = resvg::usvg::Tree::from_str(&s, &Default::default(), &Default::default()).ok()?;
            let i = crate::picture::raster(&t, w, h)?;
            self.picture(key.clone(), i);
        }
        self.pic_ids.get(&key).copied()
    }
    fn svg(&mut self, id: u32, top: bool, turn: f32, out: &mut String) {
        let Some(n) = self.tree.get(id) else { return };
        if n.text.is_some() { return; }
        out.push('<');
        out.push_str(&n.name);
        if top { out.push_str(" xmlns=\"http://www.w3.org/2000/svg\""); }
        for (_, k) in n.attrs.iter().enumerate() {
            let name = crate::tree::name_of(k.0);
            if matches!(name.as_str(), "class" | "style") || name.starts_with("aria") { continue; }
            out.push_str(&format!(" {name}=\"{}\"", k.1.replace('"', "&quot;")));
        }
        out.push('>');
        let kids = n.kids.clone();
        let view: Vec<f32> = n.attr("viewBox").map(|v| v.split_whitespace().filter_map(|x| x.parse().ok()).collect()).unwrap_or_default();
        if turn != 0.0 && view.len() == 4 { out.push_str(&format!("<g transform=\"rotate({turn} {} {})\">", view[2] * 0.5, view[3] * 0.5)); }
        for k in kids {
            let bare = self.css.bare.clone();
            let (mut opacity, mut dash) = self.css.style(&self.tree, k, 0, &bare).map_or((1.0, [0.0; 2]), |s| (s.opacity, s.dash));
            if let Some(l) = self.look(k, 0) { (opacity, dash[1]) = (l.opacity, l.dash); }
            // 途中の形の絵が増えすぎないように、濃さは 10、線は 24 くらいの段にそろえる
            (opacity, dash[1]) = ((opacity * 10.0).round() / 10.0, dash[1].round());
            // CSS で消してある線（決まる前のチェックなど）は描かない
            if opacity <= 0.0 { continue; }
            let part = opacity < 1.0 || dash[1] != 0.0;
            if part { out.push_str(&format!("<g opacity=\"{opacity}\"")); }
            if part && dash[1] != 0.0 { out.push_str(&format!(" stroke-dasharray=\"{0}\" stroke-dashoffset=\"{1}\"", dash[0], dash[1])); }
            if part { out.push('>'); }
            self.svg(k, false, 0.0, out);
            if part { out.push_str("</g>"); }
        }
        if turn != 0.0 && view.len() == 4 { out.push_str("</g>"); }
        out.push_str(&format!("</{}>", self.tree.get(id).unwrap().name));
    }

    /// 要素の道筋と位置。今のアプリの見本と突き合わせる
    #[allow(dead_code)]
    pub fn dump(&self, id: u32, path: &str, out: &mut String) {
        let Some(n) = self.tree.get(id) else { return };
        if n.text.is_some() { return; }
        let skip = |c: &&str| !["enter", "swap", "glow-", "filt-in", "opening", "fdrop-host"].iter().any(|p| c.starts_with(p));
        let class: Vec<&str> = n.attr("class").unwrap_or_default().split_whitespace().filter(skip).collect();
        let p = format!("{path}/{}{}{}", n.name, n.attr("id").map_or(String::new(), |i| format!("#{i}")), if class.is_empty() { String::new() } else { format!(".{}", class.join(".")) });
        if let Some(r) = self.rect_of(id) && (r[2] > 0.0 || r[3] > 0.0) {
            let f = |v: f32| (v * 10.0).round() / 10.0;
            out.push_str(&format!("{p}\t{}\t{}\t{}\t{}\n", f(r[0]), f(r[1]), f(r[2]), f(r[3])));
        }
        if n.name != "svg" { for &k in &n.kids { self.dump(k, &p, out); } }
    }
    /// id="…" の要素
    #[allow(dead_code)]
    pub fn by_id(&self, id: &str) -> u32 { let a = atom(id); self.tree.nodes.iter().find(|n| n.1.id == a).map_or(0, |n| *n.0) }
}

impl Host for Page {
    fn picture(&mut self, url: String, i: image::RgbaImage) { Page::picture(self, url, i) }
    fn commit(&mut self, json: &str) {
        let c = self.tree.apply(json);
        self.dirty |= c.shape || c.focus;
        self.changed.extend(c.texts);
        if c.focus || (self.field_of != 0 && self.tree.focus != self.field_of) { self.focus(); }
        // 画面のコードが欄の値を書き換えた（消すボタン・候補を選ぶなど）
        if self.field_of != 0 && let Some(v) = self.tree.get(self.field_of).and_then(|n| n.value.clone()) && v != self.field.text { self.field.text = v; self.field.set(usize::MAX, false); }
    }
    fn rect(&mut self, id: u32) -> [f64; 14] {
        self.ready();
        let Some(i) = self.cell(id) else { return [0.0; 14] };
        let (g, c) = (&self.geo[i], &self.l.cells[i]);
        let b = c.style.border;
        // offsetLeft は、位置の決まった先祖から数える
        let (mut x, mut y, mut j) = (c.r[0], c.r[1], c.base);
        while j != NONE && self.l.cells[j].style.pos == Pos::Static { x += self.l.cells[j].r[0]; y += self.l.cells[j].r[1]; j = self.l.cells[j].base; }
        let (cw, ch) = if i == 0 { self.size } else { (c.r[2] - b[1] - b[3], c.r[3] - b[0] - b[2]) };
        let most = self.most(i);
        let roll = self.roll(id);
        [g.r[0], g.r[1], g.r[2], g.r[3], x, y, c.r[2], c.r[3], cw, ch, cw + most[0].max(c.full[0] * (i > 0) as u8 as f32), ch + most[1].max(c.full[1] * (i > 0) as u8 as f32), roll[0], roll[1]].map(|v| v as f64)
    }
    fn scroll(&mut self, id: u32, x: f64, y: f64, smooth: bool) {
        self.ready();
        let Some(i) = (if id == 0 { (!self.l.cells.is_empty()).then_some(0) } else { self.cell(id) }) else { return };
        self.roll_to(i, [(x >= 0.0).then_some(x as f32), (y >= 0.0).then_some(y as f32)], smooth);
        self.resolve();
    }
    fn reveal(&mut self, id: u32, smooth: bool) {
        self.ready();
        let Some(mut r) = self.rect_of(id) else { return };
        for n in self.tree.chain(id).into_iter().skip(1) {
            let Some(i) = self.cell(n) else { continue };
            if self.most(i) == [0.0; 2] { continue; }
            let port = if i == 0 { [0.0, 0.0, self.size.0, self.size.1] } else { self.geo[i].r };
            let now = self.roll(n);
            let mut to = [None; 2];
            for a in 0..2 {
                let d = if r[a] < port[a] { r[a] - port[a] - 12.0 } else if r[a] + r[a + 2] > port[a] + port[a + 2] { r[a] + r[a + 2] - port[a] - port[a + 2] + 12.0 } else { continue };
                to[a] = Some(now[a] + d);
                r[a] -= d;
            }
            self.roll_to(i, to, smooth);
        }
        self.resolve();
    }
    fn hit(&mut self, x: f64, y: f64) -> u32 { self.ready(); self.at((x as f32, y as f32)) }
    fn size(&self) -> [f64; 3] { [self.size.0 as f64, self.size.1 as f64, self.s as f64] }
    fn select(&mut self, id: u32, from: usize, to: usize) {
        if id != self.field_of { return; }
        self.scene_dirty = true;
        let (a, b) = (bytes(&self.field.text, from), bytes(&self.field.text, to));
        self.field.anchor = a;
        self.field.caret = b;
        self.blink = 0.0;
    }
}
pub fn clip_of(a: [f32; 4], b: [f32; 4]) -> [f32; 4] { cross(a, b) }

#[cfg(test)]
mod tests {
    use super::*;
    fn node(i: u32, tag: &str, attrs: &str, kids: &str) -> String { format!(r#"{{"i":{i},"t":"{tag}","a":{{{attrs}}},"c":[{kids}]}}"#) }
    /// 入れ子の箱を1列に並べた画面。最後の箱だけ、あとから印（attrs）を変えて動きを見る
    fn page(outer: &str, tag: &str, attrs: &str) -> Page {
        let mut p = Page::new((1280.0, 800.0), 1.0);
        p.commit(&format!(r#"{{"n":[{},{},{},{},{{"i":5,"x":"あと3日の会社"}}],"g":[],"f":0,"root":1}}"#, node(1, "html", "", "2"), node(2, "body", "", "3"), node(3, "div", outer, "4"), node(4, tag, attrs, "5")));
        p.ready();
        p
    }
    fn change(p: &mut Page, tag: &str, attrs: &str) {
        p.commit(&format!(r#"{{"n":[{}],"g":[],"f":0,"root":1}}"#, node(4, tag, attrs, "5")));
        p.ready();
    }
    /// コマを進めながら、最後の箱の値を集める
    fn film(p: &mut Page, n: usize, see: impl Fn(&Page) -> f32) -> Vec<f32> {
        (0..n).map(|_| { p.play(1.0 / 60.0); p.resolve(); see(p) }).collect()
    }
    #[test]
    fn 待つ幕は薄くなり終わるまで見えている() {
        let mut p = page("", "div", r#""id":"busy","class":"on""#);
        film(&mut p, 30, |_| 0.0);
        change(&mut p, "div", r#""id":"busy""#);
        let a = film(&mut p, 30, |p| { let g = &p.geo[p.cell(4).unwrap()]; if g.keep { g.alpha } else { -1.0 } });
        assert!(a[1] > 0.6 && a[1] < 1.0 && a[5] > 0.0 && a[5] < a[1], "{a:?}");
        // 終わったら、見せておく印も外れる
        assert_eq!(a[29], -1.0);
    }
    #[test]
    fn 検索のしずくは少しずつ芽吹く() {
        let mut p = page(r#""class":"qfield""#, "button", r#""class":"qbud","aria-pressed":"false""#);
        let wide = |p: &Page| p.rect_of(4).unwrap()[2];
        let shut = wide(&p);
        change(&mut p, "button", r#""class":"qbud","aria-pressed":"true""#);
        let a = film(&mut p, 90, wide);
        let open = a[89];
        assert!(shut < 1.0 && open > 40.0, "{shut} {open}");
        assert!(a.iter().filter(|w| **w > shut + 1.0 && **w < open - 1.0).count() >= 4, "{a:?}");
    }
}
