//! 1枚の画面。画面のコードから届いた木を並べ、送った量・動き・押した所を持ち、「いま何がどこにあるか」に答える。
//! 描く中身を作るのは paint.rs。
//!   page/host.rs     画面のコード（JavaScript）との窓口
//!   page/order.rs    描く順番（重なり）
//!   page/place.rs    箱が今どこに見えているか
//!   page/scroll.rs   送る
//!   page/look.rs     見た目の途中の値
//!   page/motion.rs   動きを付けて、進める
//!   page/restyle.rs  乗せた・押したで変わった所だけ、見た目を引き直す
//!   page/step.rs     1コマ進める
//!   page/press.rs    指す・押す
//!   page/lens.rs     すべるつまみ（タブ・チップ）の項目
//!   page/input.rs    入力欄
//!   page/art.rs      印と画像
mod art;
mod host;
mod input;
mod lens;
mod look;
mod motion;
mod order;
mod place;
mod press;
mod restyle;
mod scroll;
mod step;

pub use input::utf16;
pub use look::{Look, mix};
pub use order::Op;
pub use place::{Geo, clip_of};

use crate::css::{Css, Style};
use crate::field::Field;
use crate::gfx::Art;
use crate::glass::{Lens, Plate, Spring};
use crate::layout::{Layout, Retext};
use crate::text::Texts;
use crate::tree::{Kind, Map, Tree, atom};
use motion::Anim;
use scroll::Roll;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::js::Host;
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
    fn 板が広がっても中の文字は動かない() {
        for (outer, attrs) in [(r#""class":"sheet spot is-active""#, r#""class":"spotbox""#), (r#""class":"dlgwrap""#, r#""class":"dlg""#), ("", r#""id":"toast","class":"on""#)] {
            let mut p = page(outer, "div", attrs);
            let word = |p: &Page| p.geo[p.l.cells.iter().position(|c| matches!(c.what, crate::layout::What::Text(_))).unwrap()].r;
            film(&mut p, 1, |_| 0.0);
            let first = (p.rect_of(4).unwrap()[2], word(&p));
            film(&mut p, 60, |_| 0.0);
            assert!(first.0 < p.rect_of(4).unwrap()[2] * 0.96, "{attrs} {first:?}");
            assert_eq!(first.1, word(&p), "{attrs}");
        }
    }
    #[test]
    fn お知らせは消えるときだけぼける() {
        let mut p = page("", "div", r#""id":"toast","class":"on""#);
        let mut scene = crate::gfx::Scene::default();
        let mut hazy = |p: &mut Page| { p.scene_dirty = true; p.paint(&mut scene); scene.steps.iter().filter(|s| matches!(s, crate::gfx::Step::Hold(_) | crate::gfx::Step::Haze(_))).count() };
        film(&mut p, 60, |_| 0.0);
        assert_eq!(hazy(&mut p), 0);
        change(&mut p, "div", r#""id":"toast""#);
        let blur = |p: &Page| p.look(4, 0).map_or(0.0, |l| l.blur);
        let a = film(&mut p, 5, blur);
        assert!(a[0] < a[2] && a[2] < a[4] && a[4] > 2.0 && a[4] < 10.0, "{a:?}");
        // 控えと、ぼかす段が1つずつ
        assert_eq!(hazy(&mut p), 2);
        film(&mut p, 30, blur);
        assert_eq!(hazy(&mut p), 0);
    }
    #[test]
    fn 溝のへこみは影で描き白い線にしない() {
        let mut scene = crate::gfx::Scene::default();
        let mut drawn = |outer: &str, tag: &str, attrs: &str| { let mut p = page(outer, tag, attrs); film(&mut p, 60, |_| 0.0); p.paint(&mut scene); scene.shapes.clone() };
        // 「引いて削除」の溝：上の辺の白い光は無く、縁のすぐ内に黒い影が1枚ある
        let slide = drawn("", "div", r#""class":"slide red""#);
        assert!(slide.iter().all(|s| s.shape[2] == 0.0));
        assert_eq!(slide.iter().filter(|s| s.c0 == [0.0, 0.0, 0.0, 0.35] && s.c1[3] == 0.0 && s.more[1] < 0.1).count(), 1);
        assert!(slide.iter().any(|s| s.shape[3] == crate::glass::HAIR));
        // 選んだチップの、上の辺の白い光は残す
        assert!(drawn(r#""class":"chiprow""#, "button", r#""class":"on""#).iter().any(|s| s.shape[2] == 1.0));
    }
    #[test]
    fn 色の付いた縁に白い線を重ねない() {
        let mut p = page(r#""class":"card""#, "button", r#""class":"f gsel-btn""#);
        let mut scene = crate::gfx::Scene::default();
        let mut hair = |p: &mut Page| { p.scene_dirty = true; p.paint(&mut scene); scene.shapes.iter().map(|s| s.shape[3]).fold(0.0, f32::max) };
        film(&mut p, 60, |_| 0.0);
        assert_eq!(hair(&mut p), crate::glass::HAIR);
        change(&mut p, "button", r#""class":"f gsel-btn menu-open""#);
        film(&mut p, 5, |_| 0.0);
        let mid = hair(&mut p);
        film(&mut p, 60, |_| 0.0);
        assert!(mid > 0.0 && mid < crate::glass::HAIR && hair(&mut p) == 0.0, "{mid}");
    }
    /// 板の中と、広い画面の右の板の中。どちらも欄の縁を消す規則があるので、開いたときの青が負けやすい
    #[test]
    fn 開いている欄は縁が青くなる() {
        for outer in [r#""class":"card""#, r#""id":"side""#] {
            for kind in ["dtf-btn", "gsel-btn"] {
                let mut p = page(outer, "button", &format!(r#""class":"f {kind}""#));
                let edge = |p: &Page| p.l.cells[p.cell(4).unwrap()].style.border_color[0];
                assert_eq!(edge(&p)[3], 0.0, "{outer} {kind}");
                change(&mut p, "button", &format!(r#""class":"f {kind} menu-open""#));
                assert_eq!(edge(&p), [10.0 / 255.0, 132.0 / 255.0, 1.0, 1.0], "{outer} {kind}");
            }
        }
    }
    /// 縁の内側だけを塗る部品（padding-box）は、塗りも白い線も縁の分だけ内側に描く。外まで塗ると、iPhone 版より縁の分だけ大きく見える
    #[test]
    fn 縁の内側だけを塗る部品は縁の分だけ小さく描く() {
        let mut p = page(r#""class":"card""#, "button", r#""class":"f dtf-btn""#);
        let mut scene = crate::gfx::Scene::default();
        film(&mut p, 60, |_| 0.0);
        let b = p.rect_of(4).unwrap();
        let near = |r: [f32; 4], e: f32| (0..4).all(|i| (r[i] - (if i < 2 { b[i] + e } else { b[i] - 2.0 * e })).abs() < 0.6);
        p.scene_dirty = true;
        p.paint(&mut scene);
        let line: Vec<_> = scene.shapes.iter().filter(|s| s.shape[3] > 0.0 && near(s.rect, 1.0)).collect();
        assert_eq!(line.len(), 1, "{b:?}");
        assert!(line[0].c0[3] > 0.0 && !scene.shapes.iter().any(|s| s.rect[2] == b[2] && near(s.rect, 0.0)));
        // 開いているときの青い縁は、外の四角のまま
        change(&mut p, "button", r#""class":"f dtf-btn menu-open""#);
        film(&mut p, 60, |_| 0.0);
        p.scene_dirty = true;
        p.paint(&mut scene);
        assert!(scene.shapes.iter().any(|s| s.edge[2] == 1.0 && s.edge[3] == 1.0 && s.rect[2] == b[2] && near(s.rect, 0.0)));
    }
    /// 一直線に切ると、送っている途中のカードの角が四角く見える
    #[test]
    fn 検索の消すボタンは区分のしずくが引っ込む間も欄の右端にくっつく() {
        let tree = |field: &str| {
            let bud = |i: u32, k: u32| node(i, "button", r#""class":"qbud""#, &k.to_string());
            let (q, x, buds) = (node(6, "input", r#""id":"q","class":"has-drop""#, ""), node(7, "button", r#""class":"fclear on""#, ""), node(8, "div", r#""class":"qbuds""#, "9,10"));
            let boxes = [node(1, "html", "", "2"), node(2, "body", "", "3"), node(3, "div", r#""class":"sheet spot is-active""#, "4"), node(4, "div", r#""class":"spotbox""#, "5"), node(5, "div", field, "6,7,8")];
            format!(r#"{{"n":[{},{q},{x},{buds},{},{},{{"i":11,"x":"インターン"}},{{"i":12,"x":"本選考"}}],"g":[],"f":0,"root":1}}"#, boxes.join(","), bud(9, 11), bud(10, 12))
        };
        let gap = |p: &Page| { let (q, x) = (p.rect_of(6).unwrap(), p.rect_of(7).unwrap()); q[0] + q[2] - x[0] - x[2] };
        let mut p = Page::new((390.0, 800.0), 1.0);
        p.commit(&tree(r#""class":"qfield fdrop-host budding""#));
        p.ready();
        film(&mut p, 120, |_| 0.0);
        let narrow = p.rect_of(6).unwrap()[2];
        assert!((gap(&p) - 8.0).abs() < 0.6, "{}", gap(&p));
        p.commit(&tree(r#""class":"qfield fdrop-host""#));
        p.ready();
        let gaps = film(&mut p, 60, gap);
        assert!(p.rect_of(6).unwrap()[2] > narrow + 100.0, "しずくが引っ込んで、欄が広がるはず");
        assert!(gaps.iter().all(|g| (g - 8.0).abs() < 0.6), "{gaps:?}");
    }

    #[test]
    fn 途中まで送ったカードは見える範囲の四隅を丸く切る() {
        let mut p = Page::new((390.0, 800.0), 1.0);
        let (sheet, card, box_, ig) = (r#""class":"sheet is-active""#, r#""class":"card dataView""#, r#""class":"add-in""#, r#""class":"ig""#);
        p.commit(&format!(r#"{{"n":[{},{},{},{},{},{},{{"i":5,"x":"同期"}}],"g":[],"f":0,"root":1}}"#, node(1, "html", "", "2"), node(2, "body", "", "3"), node(3, "div", sheet, "7"), node(7, "div", card, "4"), node(4, "div", box_, "6"), node(6, "div", ig, "5")));
        p.ready();
        film(&mut p, 90, |_| 0.0);
        let b = p.rect_of(4).unwrap();
        let mut scene = crate::gfx::Scene::default();
        p.scene_dirty = true;
        p.paint(&mut scene);
        let cut: Vec<_> = scene.shapes.iter().filter(|s| s.more[2] > 0.0).collect();
        // 左右は、影とスクロールのためにはみ出させた 12px の内側で切る
        let want = [b[0] + 12.0, b[1], b[0] + b[2] - 12.0, b[1] + b[3]];
        assert!(!cut.is_empty() && cut.iter().all(|s| s.more[2] == 18.0 && (0..4).all(|i| (s.clip[i] - want[i]).abs() < 0.6)), "{b:?}");
    }
    /// 後ろが画面の地だけの所に影を落とすと、黒に近い地の上で濃さが段になり、うっすら枠に見える
    #[test]
    fn 右の板には影を付けない() {
        let mut scene = crate::gfx::Scene::default();
        let mut dark = |outer: &str| { let mut p = page(outer, "div", r#""class":"card""#); film(&mut p, 90, |_| 0.0); p.scene_dirty = true; p.paint(&mut scene); scene.shapes.iter().filter(|s| s.shadow[2] > 0.0).count() };
        assert_eq!((dark(r#""id":"side""#), dark(r#""class":"sheet is-active""#)), (0, 1));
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
    #[test]
    fn リールの輪はホイール1目盛りで3つ進み端まで飛ばない() {
        let mut p = Page::new((1280.0, 800.0), 1.0);
        let ids = (10..70).map(|i| i.to_string()).collect::<Vec<_>>().join(",");
        let items = (10..70).map(|i| format!(r#"{},{{"i":{},"x":"{:02}"}}"#, node(i, "div", r#""class":"wi""#, &(i + 100).to_string()), i + 100, i - 10)).collect::<Vec<_>>().join(",");
        p.commit(&format!(r#"{{"n":[{},{},{},{},{},{items}],"g":[],"f":0,"root":1}}"#, node(1, "html", "", "2"), node(2, "body", "", "3"),
            node(3, "div", r#""class":"reel""#, "4"), node(4, "div", r#""class":"wheel wm""#, "5"), node(5, "div", r#""class":"wtrack""#, &ids)));
        p.ready();
        let mut turn = |d: f32, times: usize| {
            for _ in 0..times { p.wheel(20, [0.0, d], false); }
            for _ in 0..60 { p.step(1.0 / 60.0, 0.0); }
            p.roll(4)[1] / 36.0
        };
        assert_eq!([turn(110.0, 1), turn(110.0, 1), turn(-110.0, 1)], [3.0, 6.0, 3.0]);
        // タッチパッドの細かい送りは、合わせた量の分だけ進む
        assert_eq!([turn(9.0, 3), turn(9.0, 1), turn(-9.0, 4)], [3.0, 4.0, 3.0]);
        // 端では止まる
        assert_eq!([turn(-110.0, 3), turn(110.0, 40)], [0.0, 59.0]);
    }
}
