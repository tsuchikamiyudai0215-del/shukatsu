//! 画面（page.rs）を、GPU が描ける四角・文字・ガラスの列に直す係。
use crate::css::{Align, Flow, Paint, Rgba, Shadow, Style, White, over};
use crate::gfx::{Glass, Pic, Scene, Shape, Step};
use crate::glass;
use crate::layout::What;
use crate::page::{Look, Op, Page, clip_of, mix};
use crate::text::Placed;
use crate::tree::{F_CARD, F_CHIPROW, F_CRISP_SVG, F_GMENU, F_MUTED, F_ON, F_ROW, F_SHEET, F_SIDE, F_TAB_OR_RADIO, F_WHEEL, Kind};

const PAGE: Rgba = [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0];
/// 選んだ項目の下の平らな板
const PICKED: Rgba = [64.0 / 255.0, 64.0 / 255.0, 64.0 / 255.0, 1.0];
const MUTED: Rgba = [163.0 / 255.0, 163.0 / 255.0, 163.0 / 255.0, 1.0];
const BLUE: Rgba = [10.0 / 255.0, 132.0 / 255.0, 1.0, 1.0];
const WHITE: Rgba = [1.0; 4];
/// 板（検索・確認・シート）の、曇ったガラス越しの色。端の薄れはこの色へなじませる
const PANE: Rgba = [2.0 / 255.0, 2.0 / 255.0, 2.0 / 255.0, 1.0];
const SIDE: Rgba = [8.0 / 255.0, 8.0 / 255.0, 8.0 / 255.0, 1.0];

/// 主役のカードの色。元の GlassCard の #262626・濃さ 0.62 を、画面の地に重ねたもの
const CARD: Rgba = [25.5 / 255.0, 25.5 / 255.0, 25.5 / 255.0, 1.0];

/// ガラスの色の濃さ（元の GlassCard）。残りは後ろの地が透ける
const CARD_TINT: f32 = 0.62;

/// 重ねた塗りを、地の上で平らな1色にまとめる。元のカードと同じく、面の中に濃淡を付けない
fn flat(bg: &[Paint]) -> Rgba {
    bg.iter().rev().fold(PAGE, |under, p| match p {
        Paint::Color(c) => over(*c, under),
        Paint::Linear(_, s) if !s.is_empty() => { let (a, b) = (s[0].1, s[s.len() - 1].1); over([0, 1, 2, 3].map(|i| (a[i] + b[i]) * 0.5), under) }
        _ => under,
    })
}
fn fade(c: Rgba, a: f32) -> Rgba { [c[0], c[1], c[2], c[3] * a] }
fn blank() -> Shape { bytemuck::Zeroable::zeroed() }

/// 動いていない箱で Look::of(&style)（背景 Vec の複製）を省くための参照ビュー
#[derive(Clone, Copy)]
struct ViewLook<'a> { color: Rgba, bg: &'a [Paint], edge: Rgba, shadow: &'a [Shadow], sheen: f32 }
impl<'a> ViewLook<'a> {
    fn new(style: &'a Style, anim: Option<&'a Look>) -> Self {
        match anim {
            Some(l) => Self { color: l.color, bg: &l.bg, edge: l.edge, shadow: &l.shadow, sheen: l.sheen },
            None => Self { color: style.color, bg: &style.bg, edge: style.border_color[0], shadow: &style.shadow, sheen: style.sheen_at },
        }
    }
}

const EMPTY_BB: [f32; 4] = [f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY];

struct Pen<'a> {
    out: &'a mut Scene,
    s: f32,
    /// いま積んでいる段の始まり（四角・文字・画像）
    from: (usize, usize, usize),
    /// 横に続く列の右端（画面の点）。ここへ向かって薄くする
    end: Option<f32>,
    /// 上の端で薄れて消える箱の中（消えきる y・はっきり見える y は画面の点、薄くする強さ）
    top: Option<[f32; 3]>,
    /// 今の段に積んだ文字・画像の外接矩形。重なり判定の多くを O(1) で弾く
    text_bb: [f32; 4],
    pic_bb: [f32; 4],
    layers: Vec<Shape>,
    rings: Vec<(f32, Rgba)>,
}
impl Pen<'_> {
    fn cut(&mut self) {
        let to = (self.out.shapes.len(), self.out.texts.len(), self.out.pics.len());
        if to != self.from { self.out.steps.push(Step::Draw { shapes: self.from.0 as u32..to.0 as u32, pics: self.from.2 as u32..to.2 as u32, texts: self.from.1..to.1 }); }
        self.from = to;
        self.text_bb = EMPTY_BB;
        self.pic_bb = EMPTY_BB;
    }
    /// 列の右端で切れる物を、細い縦の帯に分けて少しずつ薄くする。後ろを行がくぐるので、地の色を重ねる作りにはできない
    fn ends(&self, clip: [f32; 4], x1: f32) -> Option<Vec<([f32; 4], f32)>> {
        let end = self.end?;
        let (step, n) = ((2.0 * self.s).round().max(1.0), 14);
        let from = end.round() - step * n as f32;
        if x1.min(clip[2]) <= from { return None; }
        let mut v = vec![([clip[0], clip[1], clip[2].min(from), clip[3]], 1.0)];
        for k in 0..n { v.push(([clip[0].max(from + step * k as f32), clip[1], clip[2].min(from + step * (k + 1) as f32), clip[3]], 1.0 - (k as f32 + 0.5) / n as f32)); }
        Some(v)
    }
    /// 高さ y での、上の端の薄れの濃さ
    fn dim(&self, y: f32) -> f32 { self.top.map_or(1.0, |[a, b, much]| 1.0 - much * (1.0 - ((y - a) / (b - a)).clamp(0.0, 1.0))) }
    /// 上の端にかかる物を、細い横の帯に分けて少しずつ薄くする。後ろの板はぼかした絵で場所ごとに色が違うので、地の色を重ねると四角い縁が見える
    fn tops(&self, clip: [f32; 4], y0: f32) -> Option<Vec<([f32; 4], f32)>> {
        let [a, b, much] = self.top?;
        let (a, b) = (a.round(), b.round());
        if y0.max(clip[1]) >= b || b <= a { return None; }
        let step = self.s.round().max(1.0) * 2.0;
        let n = ((b - a) / step).ceil() as usize;
        let mut v = Vec::with_capacity(n + 2);
        if much < 1.0 { v.push(([clip[0], clip[1], clip[2], clip[3].min(a)], 1.0 - much)); }
        for k in 0..n {
            let (p, q) = (a + step * k as f32, (a + step * (k + 1) as f32).min(b));
            v.push(([clip[0], clip[1].max(p), clip[2], clip[3].min(q)], self.dim((p + q) * 0.5)));
        }
        v.push(([clip[0], clip[1].max(b), clip[2], clip[3]], 1.0));
        Some(v)
    }
    fn shape(&mut self, s: Shape) {
        if let Some(v) = self.tops(s.clip, s.rect[1]) {
            let top = self.top.take();
            for (clip, a) in v {
                if clip[3] <= clip[1].max(s.rect[1]) || clip[1] >= s.rect[1] + s.rect[3] { continue; }
                self.shape(Shape { clip, ..thin(s, a) });
            }
            self.top = top;
            return;
        }
        if let Some(v) = self.ends(s.clip, s.rect[0] + s.rect[2]) {
            let end = self.end.take();
            for (clip, a) in v { self.shape(Shape { clip, ..thin(s, a) }); }
            self.end = end;
            return;
        }
        // 1つの段は四角が先、文字があと。先に置いた文字の上に重なる四角は、次の段に回す
        let r = &s.rect;
        let (x0, y0, x1, y1) = (r[0].max(s.clip[0]), r[1].max(s.clip[1]), (r[0] + r[2]).min(s.clip[2]), (r[1] + r[3]).min(s.clip[3]));
        if x1 <= x0 || y1 <= y0 { return; }
        let hit_text = self.text_bb[0] < x1 && self.text_bb[2] > x0 && self.text_bb[1] < y1 && self.text_bb[3] > y0 && {
            let labels = &self.out.boxes;
            self.out.texts[self.from.1..].iter().zip(&labels[self.from.1..]).any(|(t, b)| b[0].max(t.clip[0]) < x1 && b[2].min(t.clip[2]) > x0 && b[1].max(t.clip[1]) < y1 && b[3].min(t.clip[3]) > y0)
        };
        let hit_pic = !hit_text && self.pic_bb[0] < x1 && self.pic_bb[2] > x0 && self.pic_bb[1] < y1 && self.pic_bb[3] > y0 && {
            self.out.pics[self.from.2..].iter().any(|(_, p)| p.rect[0] < x1 && p.rect[0] + p.rect[2] > x0 && p.rect[1] < y1 && p.rect[1] + p.rect[3] > y0)
        };
        if hit_text || hit_pic { self.cut(); }
        self.out.shapes.push(s);
    }
    fn text(&mut self, t: Placed, w: f32, h: f32) {
        if let Some(v) = self.tops(t.clip, t.y) {
            let top = self.top.take();
            for (clip, a) in v { if clip[3] > clip[1].max(t.y) && clip[1] < t.y + h { self.text(Placed { clip, color: fade(t.color, a), ..t }, w, h); } }
            self.top = top;
            return;
        }
        if let Some(v) = self.ends(t.clip, t.x + w) {
            let end = self.end.take();
            for (clip, a) in v { if clip[2] > clip[0].max(t.x) { self.text(Placed { clip, color: fade(t.color, a), ..t }, w, h); } }
            self.end = end;
            return;
        }
        let bx0 = t.x.max(t.clip[0]);
        let by0 = t.y.max(t.clip[1]);
        let bx1 = (t.x + w).min(t.clip[2]);
        let by1 = (t.y + h).min(t.clip[3]);
        if bx1 > bx0 && by1 > by0 {
            self.text_bb[0] = self.text_bb[0].min(bx0);
            self.text_bb[1] = self.text_bb[1].min(by0);
            self.text_bb[2] = self.text_bb[2].max(bx1);
            self.text_bb[3] = self.text_bb[3].max(by1);
        }
        self.out.boxes.push([t.x, t.y, t.x + w, t.y + h]);
        self.out.texts.push(t);
    }
    fn pic(&mut self, id: u16, p: Pic) {
        if let Some(v) = self.tops(p.clip, p.rect[1]) {
            let top = self.top.take();
            for (clip, a) in v { if clip[3] > clip[1].max(p.rect[1]) && clip[1] < p.rect[1] + p.rect[3] { self.pic(id, Pic { clip, more: [p.more[0] * a, p.more[1], p.more[2], p.more[3]], ..p }); } }
            self.top = top;
            return;
        }
        self.pic_bb[0] = self.pic_bb[0].min(p.rect[0]);
        self.pic_bb[1] = self.pic_bb[1].min(p.rect[1]);
        self.pic_bb[2] = self.pic_bb[2].max(p.rect[0] + p.rect[2]);
        self.pic_bb[3] = self.pic_bb[3].max(p.rect[1] + p.rect[3]);
        self.out.pics.push((id, p));
    }
    fn glass(&mut self, mut g: Glass) {
        // ガラスは1枚ずつ後ろを写すので帯に分けず、真ん中の高さの濃さで全体を薄くする
        g.fade[0] *= self.dim(g.at[1]);
        self.cut();
        // 続けて並ぶガラスは、後ろの絵を1回だけ写して一緒に描く
        let n = self.out.glasses.len();
        self.out.glasses.push(g);
        if let Some(Step::Glass(r)) = self.out.steps.last_mut() && r.end == n && !self.out.glasses[r.clone()].iter().any(|o| touch(o, &g)) { r.end = n + 1; return; }
        self.out.steps.push(Step::Glass(n..n + 1));
    }
    /// 止まっているカード（元の GlassCard を、黒い地の上で計算した結果）。平らな色に、上下の辺の細い線だけを引く
    fn card(&mut self, base: Shape, color: Rgba, glow: [f32; 4]) {
        self.shape(Shape { c0: color, c1: color, shape: [base.shape[0], base.shape[1], 0.0, glass::HAIR * color[3]], glow, ..base });
    }
    /// 角の丸い箱からはみ出す所を切り落とす。同じ形を箱の大きさで描き、子の四角で切り抜くと、丸い角がそのまま残る
    fn inside(base: Shape, host: Shape) -> Shape {
        let r = base.rect;
        Shape { rect: host.rect, shape: host.shape, clip: clip_of(base.clip, [r[0], r[1], r[0] + r[2], r[1] + r[3]]), ..base }
    }
    /// 画面の点にそろえた四角。文字の横の細い線がにじまないようにする
    fn snap(&self, r: [f32; 4], whole: bool) -> [f32; 4] {
        let s = self.s;
        if !whole { return r.map(|v| v * s); }
        let (x, y) = ((r[0] * s).round(), (r[1] * s).round());
        [x, y, ((r[0] + r[2]) * s).round() - x, ((r[1] + r[3]) * s).round() - y]
    }
    fn plain(&self, r: [f32; 4], clip: [f32; 4], c: Rgba, radius: f32) -> Shape {
        Shape { rect: r, clip: clip.map(|v| v * self.s), c0: c, c1: c, shape: [radius * self.s, 2.0, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() }
    }
}
/// 濃さを a 倍にした四角
fn thin(s: Shape, a: f32) -> Shape {
    Shape { c0: fade(s.c0, a), c1: fade(s.c1, a), edge: fade(s.edge, a), shape: [s.shape[0], s.shape[1], s.shape[2] * a, s.shape[3] * a], glow: [s.glow[0], s.glow[1], s.glow[2], s.glow[3] * a], ..s }
}
/// 白や灰色ではない、意味のある色が付いているか
fn tinted(c: Rgba) -> bool { c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]) > 0.1 }
fn touch(a: &Glass, b: &Glass) -> bool {
    let f = |g: &Glass| (g.at[0] - g.size[0] * g.at[2], g.at[1] - g.size[1] * g.at[2], g.at[0] + g.size[0] * g.at[2], g.at[1] + g.size[1] * g.at[2]);
    let (a, b) = (f(a), f(b));
    a.0 < b.2 && b.0 < a.2 && a.1 < b.3 && b.1 < a.3
}

/// すべるつまみ1つ分の、項目の文字がどこに積まれたか
struct Track { host: u32, items: Vec<(u32, usize, usize)>, fills: Vec<Shape> }

impl Page {
    /// いまの画面を組み立てる
    pub fn paint(&mut self, scene: &mut Scene) {
        self.ready();
        // 位置・見た目・動きが変わらずポインタ座標だけが変わったコマは、ガラスの光の向き（aim）だけを差し替えて Scene 全体を再利用する
        if !self.scene_dirty && self.scene_ver != 0 && scene.ver == self.scene_ver {
            let ptr = self.pointer();
            for &gi in &self.aim_slots {
                let g = &mut scene.glasses[gi];
                let (dx, dy) = (ptr.x - g.at[0], ptr.y - g.at[1]);
                let d = dx.hypot(dy);
                if ptr.mix > 0.0 && d > 0.5 {
                    g.aim[0] = dx / d;
                    g.aim[1] = dy / d;
                    g.aim[2] = ptr.mix;
                } else {
                    g.aim[0] = 0.0;
                    g.aim[1] = -1.0;
                    g.aim[2] = ptr.mix;
                }
            }
            scene.aim_only = true;
            return;
        }
        scene.clear();
        self.aim_slots.clear();
        let mut pen = Pen { out: scene, s: self.s, from: (0, 0, 0), text_bb: EMPTY_BB, pic_bb: EMPTY_BB, layers: Vec::new(), rings: Vec::new(), end: None, top: None };
        let mut tracks: Vec<Track> = Vec::new();
        let order = std::mem::take(&mut self.order);
        let edge = self.size;
        for op in &order {
            let i = match *op { Op::Draw(i) | Op::After(i) => i };
            let g = self.geo[i];
            let (node, pseudo, flags, node_kind) = {
                let c = &self.l.cells[i];
                (c.node, c.pseudo, c.node_flags, c.node_kind)
            };
            if let Op::After(_) = op {
                if pseudo != 0 { continue; }
                if let Some(t) = tracks.last_mut() && let Some(it) = t.items.last_mut() && it.0 == node { it.2 = pen.out.texts.len(); }
                if tracks.last().is_some_and(|t| t.host == node) { let t = tracks.pop().unwrap(); self.lens(&mut pen, t, i); }
                self.edges(&mut pen, i);
                continue;
            }
            let r = g.r;
            pen.end = g.chips.then_some(g.clip[2] * self.s);
            pen.top = g.top.map(|[a, b, m]| [a * self.s, b * self.s, m]);
            // 見えていない箱は組み立てない。何社あっても重さが変わらないようにする
            let far = r[0] > edge.0 + 60.0 || r[1] > edge.1 + 60.0 || r[0] + r[2] < -60.0 || r[1] + r[3] < -60.0;
            if !g.seen() || far || !(self.l.cells[i].style.shown || g.keep) {
                // 見えない板でも、つまみの記録は始めと終わりをそろえておく
                if pseudo == 0 && self.lenses.contains_key(&node) { tracks.push(Track { host: node, items: Vec::new(), fills: Vec::new() }); }
                continue;
            }
            let style = self.l.cells[i].style.clone();
            let anim = if pseudo == 9 { self.look(node, 0).cloned() } else { self.look(node, pseudo).cloned() };
            let look = ViewLook::new(&style, anim.as_ref());
            enum Tag { Text, Img, Svg, Box, Field }
            let tag = match &self.l.cells[i].what { What::Text(_) => Tag::Text, What::Img => Tag::Img, What::Svg => Tag::Svg, What::Box => Tag::Box, What::Field => Tag::Field };
            match tag {
                Tag::Text => self.words(&mut pen, i, &style, look),
                Tag::Img => {
                    let Some(id) = self.tree.get(node).and_then(|n| n.attr("src")).and_then(|u| self.pic_ids.get(u)).copied() else { continue };
                    let (hole, round) = self.hole(i);
                    let gray = self.tree.up(node, |n| n.flags & (F_ROW | F_MUTED) == F_ROW | F_MUTED).is_some();
                    let (w, h) = self.art.pics[id as usize].dimensions();
                    let k = (r[2] / w as f32).min(r[3] / h as f32);
                    let (w, h) = (w as f32 * k, h as f32 * k);
                    let s = self.s;
                    // 出す点の数ちょうどに縮めた写しを、画面の点にそろえて置く。ふくらんでいるあいだも、元の大きさの写しを使う
                    let fine = (w / g.k[0].max(0.01) * s).round().max(1.0);
                    let mut q = [r[0] + (r[2] - w) * 0.5, r[1] + (r[3] - h) * 0.5, w, h].map(|v| v * s);
                    if (g.k[0] - 1.0).abs() < 1e-3 { q = [q[0].round(), q[1].round(), fine, (h * s).round().max(1.0)]; }
                    pen.pic(id, Pic { rect: q, clip: g.clip.map(|v| v * s), hole: hole.map(|v| v * s), more: [g.alpha, if gray { 1.0 } else { 0.0 }, round * s, fine] });
                }
                Tag::Svg if flags & F_CRISP_SVG != 0 => {
                    // QR。1色の印ではなく白と黒の絵なので、画面の点にそろえた画像にして置く
                    let q = pen.snap(r, true);
                    if let Some(id) = self.code(node, q[2] as u32, q[3] as u32) { let round = self.hole(i).1; pen.pic(id, Pic { rect: q, clip: g.clip.map(|v| v * self.s), hole: q, more: [g.alpha, 0.0, round * self.s, 0.0] }); }
                }
                Tag::Svg => {
                    let (id, tinted) = self.icon(node, g.rot);
                    let q = [r[0] * self.s, r[1] * self.s, r[2] * self.s, r[3] * self.s];
                    let c = fade(if tinted { look.color } else { WHITE }, g.alpha);
                    pen.text(Placed { id: 0, icon: Some((id, q[2], q[3])), x: q[0], y: q[1], scale: 1.0, color: c, clip: g.clip.map(|v| v * self.s) }, q[2], q[3]);
                }
                // 文字と小さな箱をまとめるために足した箱。地の色や縁は、元の要素が描いている
                Tag::Box if pseudo == 9 => {}
                what => {
                    let glassy = if pseudo == 0 { node_kind } else { None };
                    if let Some(t) = tracks.last_mut() && pseudo == 0 && flags & F_TAB_OR_RADIO != 0 {
                        let n = pen.out.texts.len();
                        t.items.push((node, n, n));
                    }
                    match glassy {
                        Some(k) if self.pane(&mut pen, i, k, &style, look) => {}
                        _ => self.body(&mut pen, i, &style, look, tracks.last_mut()),
                    }
                    if pseudo == 0 && self.lenses.contains_key(&node) { tracks.push(Track { host: node, items: Vec::new(), fills: Vec::new() }); self.under_lens(&mut pen, i); }
                    if matches!(what, Tag::Field) { self.field(&mut pen, i, &style, look); }
                }
            }
        }
        self.order = order;
        pen.cut();
        self.scene_ver += 1;
        scene.ver = self.scene_ver;
        self.scene_dirty = false;
    }

    /// 文字
    fn words(&mut self, pen: &mut Pen, i: usize, style: &Style, look: ViewLook) {
        let (g, c) = (self.geo[i], &self.l.cells[i]);
        let l = &self.texts.labels[c.label];
        // 書体は縦横を別々に縮められない。リールの奥の行は、間を取った大きさで描く
        let (s, k) = (self.s, if g.k[0] == g.k[1] { g.k[0] } else { (g.k[0] * g.k[1]).sqrt() });
        let (w, h) = (l.w * k, l.h * k);
        let room = g.r[2] * s;
        // 折り返した文字は、組むときに行ごとにそろえてある
        let one = l.h <= c.r[3] * s && !(matches!(style.white, White::Normal | White::PreLine) && l.h > style.size * s * 2.6);
        let ax = match style.text_align { Align::Center if one => 0.5, Align::End if one => 1.0, _ => 0.0 };
        let (mut x, mut y) = (g.r[0] * s + (room - w).max(0.0) * ax, g.r[1] * s);
        if k == 1.0 { (x, y) = (x.round(), y.round()); }
        let clip = g.clip.map(|v| v * s);
        let put = |dy: f32, c: Rgba| Placed { id: i, icon: None, x, y: y + dy, scale: k, color: fade(c, g.alpha), clip };
        let label = c.label;
        // 端の1行をぼかさず重ねるだけの影。数字を少し厚く見せる
        if let Some((dy, sc)) = style.text_shadow && sc[3] > 0.0 { pen.text(Placed { id: label, ..put(dy * s, sc) }, w, h); }
        // 文字の上を流れる光の帯。文字は1つの色でしか描けないので、縦に細く切って、帯のかかる所だけ色を変える
        if let Some(stops) = &style.sheen && let Some(&host) = self.l.of.get(&c.node) {
            let b = self.geo[host].r;
            // 塗りは箱の3倍の幅（app.css の 300%）。置く位置 p は、100% で右の端どうし、0% で左の端どうしがそろう
            let (left, wide) = ((b[0] - 2.0 * b[2] * look.sheen) * s, 3.0 * b[2] * s);
            let at = |x: f32| {
                let t = (x - left) / wide;
                let i = stops.partition_point(|a| a.0 <= t);
                if i == 0 { stops[0].1 } else if i == stops.len() { stops[i - 1].1 } else { let (a, b) = (stops[i - 1], stops[i]); mix(a.1, b.1, (t - a.0) / (b.0 - a.0).max(1e-6)) }
            };
            let (mut from, end) = (x.floor(), (x + w).ceil());
            while from < end {
                // 同じ色が続く所は、まとめて1回で描く
                let color = at(from + 2.0);
                let mut to = from + 4.0;
                while to < end && at(to + 2.0) == color { to += 4.0; }
                let cut = [clip[0].max(from), clip[1], clip[2].min(to), clip[3]];
                if cut[2] > cut[0] { pen.text(Placed { id: label, clip: cut, ..put(0.0, color) }, w, h); }
                from = to;
            }
            return;
        }
        pen.text(Placed { id: label, ..put(0.0, look.color) }, w, h);
    }

    /// ふつうの箱：地の色・縁・影・押した光
    fn body(&mut self, pen: &mut Pen, i: usize, st: &Style, look: ViewLook, track: Option<&mut Track>) {
        let g = self.geo[i];
        if g.rot != 0.0 && self.l.cells[i].pseudo != 0 && st.border[1] > 0.0 && st.border[2] > 0.0 && st.border[0] == 0.0 {
            // 四角の2辺を回して作った「開く印」。四角は回して描けないので、線の絵にする
            let id = self.chevron(g.rot);
            let s = self.s;
            let (x, y, q) = ((g.r[0] + g.r[2] * 0.5 - 9.0) * s, (g.r[1] + g.r[3] * 0.5 - 9.0) * s, 18.0 * s);
            return pen.text(Placed { id: 0, icon: Some((id, q, q)), x: x.round(), y: y.round(), scale: 1.0, color: fade(st.border_color[1], g.alpha), clip: g.clip.map(|v| v * s) }, q, q);
        }
        let c = &self.l.cells[i];
        if c.pseudo == 2 && let Some((p, _)) = self.knobs.get(&c.node) && p.x > 0.01 {
            // 切り替えのつまみ。押しているあいだと動いているあいだは、ふくらんで透明なガラスになる
            let k = p.x.clamp(0.0, 1.1);
            let q = grow(g.r, 1.0 + 0.42 * k);
            let mut gl = glass::knob(q, k, self.s, self.pointer());
            gl.fade[0] = g.alpha;
            gl.clip = g.clip.map(|v| v * self.s);
            return { let idx = pen.out.glasses.len(); pen.glass(gl); self.aim_slots.push(idx); };
        }
        if g.r[2] <= 0.0 || g.r[3] <= 0.0 { return; }
        if c.pseudo == 1 && self.tree.get(c.node).is_some_and(|n| n.is("primary")) { return self.veil(pen, i); }
        let s = self.s;
        let whole = g.k == [1.0; 2] && g.rot == 0.0;
        let rect = pen.snap(g.r, whole);
        let clip = g.clip.map(|v| v * s);
        let radius = (st.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5) * s;
        let n = st.bend;
        let row = c.pseudo == 0 && c.node_flags & F_ROW != 0;
        let mut base = Shape { rect, clip, shape: [radius, n, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() };
        // 棒グラフのように、角の丸い箱の中を塗り分けるとき
        if radius == 0.0 && let Some(up) = self.l.cells.get(c.parent) && up.style.over == [Flow::Clip; 2] && look.bg.iter().all(|p| matches!(p, Paint::Color(_))) {
            let h = &self.geo[c.parent];
            let round = up.style.radius.of(up.r[2].min(up.r[3])) * h.k[0];
            if round > 0.0 && h.rot == 0.0 { base = Pen::inside(base, Shape { rect: pen.snap(h.r, h.k == [1.0; 2]), shape: [round.min(h.r[2].min(h.r[3]) * 0.5) * s, up.style.bend, 0.0, 0.0], ..base }); }
        }
        let a = g.alpha;
        // 会社を選ぶ前の右の板も、選んだあとと同じカードにする
        let empty = c.pseudo == 0 && c.node_flags & F_SIDE != 0 && self.tree.get(c.node).is_some_and(|n| !n.kids.iter().any(|k| self.tree.get(*k).is_some_and(|k| k.has_flag(F_CARD))));
        if row || empty {
            let glow = self.glow(c.node, rect);
            let f = if empty { SIDE } else { flat(look.bg) };
            pen.card(base, fade(f, a), glow);
            return self.outline(pen, st, rect, radius, n, clip, a);
        }
        let on = c.node_flags & F_ON != 0;

        // 影は、板そのものの外側だけに出る
        for sh in look.shadow.iter().filter(|x| !x.inset && x.color[3] > 0.0) {
            let e = sh.spread * s;
            let r = [rect[0] - e, rect[1] - e, rect[2] + 2.0 * e, rect[3] + 2.0 * e];
            if r[2] <= 0.0 || r[3] <= 0.0 { continue; }
            // ぼかさずに広げただけの影は、周りを囲む色の輪（進み具合の今の点・入力中の欄）
            if sh.blur == 0.0 && sh.x == 0.0 && sh.y == 0.0 && e > 0.0 {
                pen.shape(Shape { rect: r, shape: [radius + e, n, 0.0, 0.0], shadow: [0.0, 0.0, 0.0, e], edge: fade(sh.color, a), ..base });
                continue;
            }
            pen.shape(Shape { rect: r, shape: [(radius + e).max(0.0), n, 0.0, 0.0], shadow: [(sh.blur * s).max(0.5), sh.y * s, sh.color[3] * a, 0.0], ..base });
        }
        let mut layers = std::mem::take(&mut pen.layers);
        layers.clear();
        for p in look.bg.iter().rev() {
            match p {
                Paint::Color(c) => layers.push(Shape { c0: fade(*c, a), c1: fade(*c, a), ..base }),
                Paint::Linear(_, stops) => {
                    let at = |l: crate::css::Len| l.of(c.r[3]) / c.r[3].max(0.01);
                    let (first, last) = (stops[0], stops[stops.len() - 1]);
                    if stops.len() > 2 {
                        // 3色以上のぼかしは、区切りごとに分けて塗る
                        for w in stops.windows(2) {
                            let (y0, y1) = (rect[1] + rect[3] * at(w[0].0), rect[1] + rect[3] * at(w[1].0));
                            layers.push(Shape { c0: fade(w[0].1, a), c1: fade(w[1].1, a), more: [at(w[0].0), at(w[1].0), 0.0, 0.0], clip: clip_of(clip, [clip[0], y0.round(), clip[2], y1.round()]), ..base });
                        }
                    } else { layers.push(Shape { c0: fade(first.1, a), c1: fade(last.1, a), more: [at(first.0), at(last.0), 0.0, 0.0], ..base }); }
                }
            }
        }
        // 縁の輪・上の辺の光・上下の細い線。同じ四角に重ねて描けるものは1つにまとめる
        let mut rings = std::mem::take(&mut pen.rings);
        rings.clear();
        let (mut top, mut hair) = (0.0, 0.0);
        for sh in look.shadow.iter().filter(|x| x.inset && x.color[3] > 0.0) {
            // 広がりがマイナスの内側の影は、app.css の --hair（上下の辺だけの細い線）
            if sh.spread < 0.0 { hair = glass::HAIR; } else if sh.spread > 0.0 { rings.push(((sh.spread * s).max(0.5), sh.color)); } else if sh.x != 0.0 { pen.shape(Shape { rect: [rect[0], rect[1], sh.x.abs() * s, rect[3]], c0: fade(sh.color, a), c1: fade(sh.color, a), ..base }); } else { top = sh.color[3]; }
        }
        let b = st.border;
        let even = b[0] > 0.0 && b.iter().all(|v| *v == b[0]);
        if even && look.edge[3] > 0.0 && !st.dotted { rings.push(((b[0] * s * g.k[0]).max(1.0), look.edge)); }
        if top > 0.0 || hair > 0.0 || !rings.is_empty() {
            if layers.is_empty() { layers.push(base); }
            let l = layers.last_mut().unwrap();
            (l.shape[2], l.shape[3]) = (top * a, hair * a);
            if let Some((w, c)) = rings.first() { l.shadow[3] = *w; l.edge = fade(*c, a); }
            for (w, c) in rings.iter().skip(1) { layers.push(Shape { shadow: [0.0, 0.0, 0.0, *w], edge: fade(*c, a), ..base }); }
        }
        pen.rings = rings;
        if c.pseudo == 0 && !self.press.is_empty() && self.press.iter().any(|p| p.0 == c.node) {
            if layers.is_empty() { layers.push(base); }
            layers.last_mut().unwrap().glow = self.glow(c.node, rect);
        }
        // つまみの下になる項目は、地の色をつまみの側で描く
        if let Some(t) = track && t.items.last().is_some_and(|x| x.0 == c.node) && c.pseudo == 0 {
            t.fills.extend(layers.iter().copied());
            if on && !self.lenses.get(&t.host).is_some_and(|l| l.moving()) { layers.clear(); }
        }
        for &l in &layers { pen.shape(l); }
        pen.layers = layers;
        if !even || st.dotted {
            for (e, w) in b.into_iter().enumerate() {
                let col = fade(if even { look.edge } else { st.border_color[e] }, a);
                if w <= 0.0 || !st.border_on[e] || col[3] <= 0.0 { continue; }
                let t = (w * s).max(1.0).round();
                let r = match e { 0 => [rect[0], rect[1], rect[2], t], 1 => [rect[0] + rect[2] - t, rect[1], t, rect[3]], 2 => [rect[0], rect[1] + rect[3] - t, rect[2], t], _ => [rect[0], rect[1], t, rect[3]] };
                let col = if st.dotted { fade(col, 0.55) } else { col };
                pen.shape(Shape { rect: r, shape: [0.0, 2.0, 0.0, 0.0], c0: col, c1: col, ..base });
            }
        }
        self.outline(pen, st, rect, radius, n, clip, a);
    }
    /// 押した所から広がる光（x, y, 半径, 強さ）
    fn glow(&self, id: u32, rect: [f32; 4]) -> [f32; 4] {
        let Some(p) = self.press.iter().rev().find(|p| p.0 == id) else { return [0.0; 4] };
        let k = p.3 / 0.72;
        let grow = 0.15 + 0.85 * (1.0 - (1.0 - k).powi(3));
        let e = if k < 0.18 { k / 0.18 } else if k < 0.55 { glass::lerp(1.0, 0.75, (k - 0.18) / 0.37) } else { 0.75 * (1.0 - (k - 0.55) / 0.45) };
        [rect[0] + p.1 * self.s, rect[1] + p.2 * self.s, 210.0 * grow * self.s, 0.30 * e]
    }
    fn outline(&self, pen: &mut Pen, st: &Style, r: [f32; 4], radius: f32, n: f32, clip: [f32; 4], a: f32) {
        let (w, off, c) = st.outline;
        if w <= 0.0 || c[3] <= 0.0 { return; }
        let e = (w + off) * self.s;
        let big = [clip[0] - e, clip[1] - e, clip[2] + e, clip[3] + e];
        pen.shape(Shape { rect: [r[0] - e, r[1] - e, r[2] + 2.0 * e, r[3] + 2.0 * e], clip: big, shape: [radius + e, n, 0.0, 0.0], shadow: [0.0, 0.0, 0.0, w * self.s], edge: fade(c, a), more: [0.0, 1.0, 0.0, 0.0], ..blank() });
    }

    /// ガラスの部品。描いたら true
    fn pane(&mut self, pen: &mut Pen, i: usize, k: Kind, st: &Style, look: ViewLook) -> bool {
        let g = self.geo[i];
        let c = &self.l.cells[i];
        let id = c.node;
        if g.r[2] < 2.0 || g.r[3] < 2.0 { return true; }
        let (s, ptr) = (self.s, self.pointer());
        let radius = (st.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5);
        let n = st.bend;
        // 右の板は、画面の地の上に置いてあるだけの板。後ろに何も来ない
        let side = k == Kind::Pane && self.tree.up(id, |n| n.has_flag(F_SIDE)).is_some();
        let whole = pen.snap(g.r, g.k == [1.0; 2]);
        if matches!(k, Kind::Pane | Kind::Menu | Kind::Toast) {
            // 影は、板より少し小さい四角を下へずらしてぼかす
            let r = [whole[0] + 10.0 * s, whole[1] + 10.0 * s, whole[2] - 20.0 * s, whole[3] - 20.0 * s];
            pen.shape(Shape { rect: r, clip: [-1e5, -1e5, 1e5, 1e5], shape: [radius * s, n, 0.0, 0.0], shadow: [if k == Kind::Toast { 28.0 } else { 56.0 } * s, 20.0 * s, 0.8 * g.alpha, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() });
        }
        // 後ろに何も無いカードは、動いているあいだだけガラスの式で描き、止まっているときは同じ見た目の四角で済ませる
        let plate = self.plates.get(&id).filter(|_| k == Kind::Card);
        let swell = plate.map_or(1.0, |p| p.zoom());
        // 色の付いたカード（記録の選考中・合格など）は、その色のガラスにする
        let stat = st.vars.contains_key("--glass-tint") && st.vars.contains_key("--stat") && look.color[3] > 0.0;
        let fill = match look.bg.first() { Some(Paint::Linear(_, p)) if stat => over(fade(p[p.len() - 1].1, CARD_TINT), PAGE), _ => CARD };
        if side || (k == Kind::Card && !plate.is_some_and(|p| p.stirred())) {
            let base = Shape { rect: whole, clip: g.clip.map(|v| v * s), shape: [radius * s, n, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() };
            pen.card(base, fade(if side { SIDE } else { fill }, g.alpha), [0.0; 4]);
            self.outline(pen, st, whole, radius * s, n, base.clip, g.alpha);
            return true;
        }
        let mut gl = match k {
            Kind::Chips => return true,
            Kind::Pane => glass::pane(g.r, self.size, radius, st.squircle, s, glass::PANE),
            Kind::Menu => glass::pane(g.r, self.size, radius, st.squircle, s, glass::MENU),
            // 今のアプリのガラスと同じく、端は半円にする
            Kind::Toast => glass::pane(g.r, self.size, radius, false, s, glass::TOAST),
            Kind::Badge => glass::pane(g.r, self.size, radius, st.squircle, s, glass::BADGE),
            Kind::Card => glass::card(grow(g.r, swell), radius * swell, st.squircle, [fill[0], fill[1], fill[2]], s),
            _ => {
                let Some(p) = self.plates.get(&id) else { return false };
                let mut o = p.glass(s, ptr);
                let bg = look.bg.iter().find_map(|b| if let Paint::Color(c) = b { Some(*c) } else { None });
                if matches!(k, Kind::Button) && let Some(c) = bg && accent(c) { glass::tinted(&mut o, [c[0], c[1], c[2]]); }
                o
            }
        };
        if let Some(p) = plate { p.light(&mut gl); }
        gl.fade[0] = g.alpha;
        gl.clip = g.clip.map(|v| v * s);
        let uses_aim = !matches!(k, Kind::Chips | Kind::Pane | Kind::Menu | Kind::Toast | Kind::Badge | Kind::Card);
        let gl_idx = pen.out.glasses.len();
        pen.glass(gl);
        if uses_aim { self.aim_slots.push(gl_idx); }
        self.outline(pen, st, whole, radius * s, n, g.clip.map(|v| v * s), g.alpha);
        true
    }
    /// 画像を切り抜く形。外の箱（ロゴの丸い下地・QR の白い板）と、その角の丸み
    fn hole(&self, i: usize) -> ([f32; 4], f32) {
        let up = self.l.cells[i].parent;
        let (c, g) = (&self.l.cells[up], &self.geo[up]);
        (g.r, (c.style.radius.of(c.r[2].min(c.r[3])) * g.k[0]).min(g.r[2].min(g.r[3]) * 0.5))
    }
    /// つまみが止まっているときの平らな板。文字より下に描く
    fn under_lens(&mut self, pen: &mut Pen, i: usize) {
        let g = self.geo[i];
        let id = self.l.cells[i].node;
        let Some(l) = self.lenses.get(&id) else { return };
        if l.opts.is_empty() || l.row[1] <= 0.0 { return; }
        if let Some((cx, w, a)) = l.flat() {
            let z = self.plates.get(&id).map_or(1.0, |p| p.zoom());
            let (mx, my) = (g.r[2] * 0.5, g.r[3] * 0.5);
            let (h, x, y) = (l.row[1], g.r[0] + mx + (cx - mx) * z, g.r[1] + my + (l.row[0] - my) * z);
            let r = pen.snap([x - w * 0.5 * z, y - h * 0.5 * z, w * z, h * z], z == 1.0);
            if self.plates.get(&id).is_some_and(|p| p.clear()) {
                let mut gl = glass::chosen(r.map(|v| v / self.s), self.s);
                gl.fade = [a * g.alpha, 0.0, 0.0, 0.0];
                gl.clip = g.clip.map(|v| v * self.s);
                return pen.glass(gl);
            }
            let sh = pen.plain(r, g.clip, fade(PICKED, a * g.alpha), h * 0.5 * z);
            pen.shape(sh);
        }
    }
    /// すべっているつまみ。下の文字を曲げて見せ、その上に選んだ文字を薄く重ねる
    fn lens(&mut self, pen: &mut Pen, t: Track, i: usize) {
        let g = self.geo[i];
        let Some(l) = self.lenses.get(&t.host) else { return };
        if t.items.is_empty() || !l.moving() { return; }
        let z = self.plates.get(&t.host).map_or(1.0, |p| p.zoom());
        let Some(mut gl) = l.glass((g.r[0], g.r[1]), (g.r[0] + g.r[2] * 0.5, g.r[1] + g.r[3] * 0.5), z, self.s, self.pointer()) else { return };
        gl.fade = [g.alpha * l.solid(), 0.0, 0.0, 0.0];
        gl.clip = g.clip.map(|v| v * self.s);
        let frost = l.frost();
        // 透けるバーの文字は、選んでいなくても白のまま
        let rest = if self.plates.get(&t.host).is_some_and(|p| p.clear()) { WHITE } else { MUTED };
        let mut copy: Vec<(Placed, [f32; 4], u32)> = Vec::new();
        // 横に送られて見えない項目は並びに入っていない。番号で数えるとずれるので、要素そのもので照らし合わせる
        let chosen = self.choices(t.host).get(l.sel).copied().unwrap_or(0);
        for it in &t.items {
            for k in it.1..it.2 {
                copy.push((pen.out.texts[k], pen.out.boxes[k], it.0));
                // 動いているあいだ、下の文字は選ばれていない色に戻す。社数の青や黄色はそのまま残す
                if it.0 == chosen { let c = &mut pen.out.texts[k].color; if !tinted(*c) { *c = [rest[0], rest[1], rest[2], c[3]]; }
                    // 薄くなっていくつまみから下の文字が透けると、上の文字と重なって太く見える
                    if l.melting() { c[3] = 0.0; } }
            }
        }
        pen.cut();
        let (a0, b0) = (pen.out.shapes.len(), pen.out.texts.len());
        if t.fills.is_empty() || matches!(self.l.cells[i].node_kind, Some(Kind::Bar)) {
            // つまみは溝の色だけを透かす。板の光まで透かすと、選んだ文字が読みにくくなる
            let c = [l.track[0], l.track[1], l.track[2], 1.0];
            let r = pen.snap([g.r[0] - 60.0, g.r[1] - 40.0, g.r[2] + 120.0, g.r[3] + 80.0], true);
            pen.out.shapes.push(Shape { clip: [-1e5, -1e5, 1e5, 1e5], ..pen.plain(r, g.clip, c, 0.0) });
        } else { pen.out.shapes.extend(&t.fills); }
        for (p, b, _) in &copy { pen.out.boxes.push(*b); pen.out.texts.push(Placed { color: if tinted(p.color) { p.color } else { [1.0, 1.0, 1.0, p.color[3].max(0.7)] }, ..*p }); }
        let (a1, b1) = (pen.out.shapes.len(), pen.out.texts.len());
        let n = pen.out.glasses.len();
        pen.out.glasses.push(gl);
        pen.out.steps.push(Step::Lens { shapes: a0 as u32..a1 as u32, texts: b0..b1, glass: n });
        pen.from = (a1, b1, pen.out.pics.len());
        let (w, h) = (gl.size[0] * gl.at[2], gl.size[1] * gl.at[2]);
        let clip = [gl.at[0] - w, gl.at[1] - h, gl.at[0] + w, gl.at[1] + h];
        for (p, b, _) in copy.iter().filter(|c| c.2 == chosen) { pen.text(Placed { color: fade(p.color, frost), clip: clip_of(p.clip, clip), ..*p }, b[2] - b[0], b[3] - b[1]); }
    }

    /// 部品が乗っている板の色
    fn back(&self, id: u32) -> Rgba {
        if self.tree.up(id, |n| n.has_flag(F_GMENU)).is_some() { [20.0 / 255.0, 20.0 / 255.0, 20.0 / 255.0, 1.0] } else if self.tree.up(id, |n| n.has_flag(F_SIDE)).is_some() { SIDE } else if self.tree.up(id, |n| n.has_flag(F_SHEET)).is_some() { PANE } else { PAGE }
    }

    /// 下に貼り付くボタンの後ろの幕。中身をボタンの手前で消す。
    /// 途中で終わったり板と色が違ったりすると四角の縁が見えるので、板と同じ色で、板の丸い角に沿って下の端まで塗る
    fn veil(&self, pen: &mut Pen, i: usize) {
        let (c, g) = (&self.l.cells[i], &self.geo[i]);
        let (s, col) = (self.s, fade(self.back(c.node), g.alpha));
        let y = (g.r[1] * s).round();
        let mid = y + (18.0 * g.k[1] * s).round();
        let mut up = c.parent;
        while let Some(p) = self.l.cells.get(up) {
            if p.pseudo == 0 && self.tree.get(p.node).is_some_and(|n| n.is("card")) {
                let h = &self.geo[up];
                let round = (p.style.radius.of(p.r[2].min(p.r[3])) * h.k[0]).min(h.r[2].min(h.r[3]) * 0.5);
                // 板の縁の細い線は隠さない
                let e = 1.0;
                let r = [h.r[0] + e, h.r[1] + e, h.r[2] - 2.0 * e, h.r[3] - 2.0 * e].map(|v| v * s);
                let base = pen.plain([0.0; 4], [r[0] / s, g.clip[1], (r[0] + r[2]) / s, g.clip[3]], col, 0.0);
                pen.shape(Shape { rect: [r[0], y, r[2], mid - y], c0: fade(col, 0.0), ..base });
                return pen.shape(Shape { rect: r, shape: [(round - e).max(0.0) * s, p.style.bend, 0.0, 0.0], clip: clip_of(base.clip, [r[0], mid, r[0] + r[2], r[1] + r[3]]), ..base });
            }
            up = p.parent;
        }
    }

    /// 端の薄れ。後ろの色を上に重ねて、中身がにじんで消えるように見せる
    fn edges(&mut self, pen: &mut Pen, i: usize) {
        let fade_spec = self.l.cells[i].style.fade;
        if fade_spec.iter().all(|f| f.0 == f.1) { return; }
        let g = self.geo[i];
        if !g.seen() || g.r[2] <= 0.0 { return; }
        let c = &self.l.cells[i];
        // リールとチップは、項目そのものを薄くしてある
        if c.node_flags & (F_WHEEL | F_CHIPROW) != 0 { return; }
        let id = c.node;
        let back = self.back(id);
        let c = fade(back, g.alpha);
        let clear = fade(back, 0.0);
        let r = g.r;
        // 端まで送ってあって、向こうに何も隠れていないなら、重ねる必要も無い
        let hidden = self.hidden(i);
        for (e, (none, full)) in fade_spec.into_iter().enumerate() {
            let much = (hidden[e] / 16.0).clamp(0.0, 1.0);
            // 上の端は、中の物を1つずつ薄くしてある（Pen の tops）
            if much <= 0.0 || e == 1 { continue; }
            let c = fade(c, much);
            let len = if e % 2 == 0 { r[2] } else { r[3] };
            let (a, b) = (none.of(len), full.of(len));
            if b <= a { continue; }
            let (q, dir) = match e {
                0 => ([r[0], r[1], b, r[3]], true),
                2 => ([r[0] + r[2] - b, r[1], b, r[3]], true),
                _ => ([r[0], r[1] + r[3] - b, r[2], b], false),
            };
            let near = e == 0;
            // 完全に消える所と、薄れていく所の境目
            let k = a / b;
            let more = if near { [k, 1.0, 0.0, dir as u8 as f32] } else { [0.0, 1.0 - k, 0.0, dir as u8 as f32] };
            let (c0, c1) = if near { (c, clear) } else { (clear, c) };
            pen.shape(Shape { c0, c1, more, ..pen.plain(pen.snap(q, true), g.clip, c, 0.0) });
        }
    }

    /// 入力欄の中：文字・選択・変換中の下線・カーソル
    fn field(&mut self, pen: &mut Pen, i: usize, st: &Style, look: ViewLook) {
        let id = self.l.cells[i].node;
        let g = self.geo[i];
        let Some((x, label)) = self.field_line(id) else { return };
        let s = self.s;
        let l = &self.texts.labels[label];
        let (w, h) = (l.w, l.h);
        let y = ((g.r[1] + g.r[3] * 0.5) * s - h * 0.5).round();
        let pad = (st.pad[3].px + st.border[3], st.pad[1].px + st.border[1]);
        let clip = clip_of(g.clip, [g.r[0] + pad.0 - 1.5, g.r[1], g.r[0] + g.r[2] - pad.1 + 1.5, g.r[1] + g.r[3]]);
        let mut put = |id: usize, w: f32, x: f32, c: Rgba| pen.text(Placed { id, icon: None, x: (x * s).round(), y, scale: 1.0, color: fade(c, g.alpha), clip: clip.map(|v| v * s) }, w, h);
        let mine = id == self.field_of;
        let empty = if mine { self.field.shown().is_empty() } else { self.tree.get(id).is_none_or(|n| n.value.as_deref().unwrap_or("").is_empty()) };
        if empty {
            let hint = self.tree.get(id).and_then(|n| n.attr("placeholder")).unwrap_or("").to_owned();
            if !hint.is_empty() {
                let f = crate::layout::font(st, &self.texts, &hint, s);
                let k = self.texts.get(&hint, f, crate::text::Fit::Free);
                let w = self.texts.labels[k].w;
                put(k, w, x, fade(look.color, 0.46));
            }
        } else { put(label, w, x, look.color); }
        if !mine { return; }
        let ox = (x * s).round();
        let l = &self.texts.labels[label];
        let line = |x0: f32, x1: f32, y: f32, h: f32, c: Rgba| Shape { rect: [ox + x0, y, (x1 - x0).max(1.0), h], ..pen.plain([0.0; 4], clip, fade(c, g.alpha), 0.0) };
        let (a, b) = self.field.selection();
        let mut list = Vec::new();
        if let Some((pre, at)) = &self.field.preedit {
            // 変換中の文字は下線を引き、いま変換している区切りだけ線を太くする
            let base = y + h - s;
            list.push(line(l.x_at(a), l.x_at(a + pre.len()), base, s.round(), fade(WHITE, 0.55)));
            if let Some((p0, p1)) = at && p1 > p0 { list.push(line(l.x_at(a + p0), l.x_at(a + p1), base - s, (2.0 * s).round(), BLUE)); }
        } else if a != b {
            list.push(line(l.x_at(self.shown_at(a)), l.x_at(self.shown_at(b)), y - s, h + 2.0 * s, fade(BLUE, 0.55)));
        }
        if a == b && self.blink % 1.06 < 0.53 { let cx = l.x_at(self.shown_at(self.field.shown_caret())); list.push(line(cx, cx + (1.5 * s).round(), y, h, WHITE)); }
        // 選んだ所の青は文字の下。同じ段の四角は文字より先に描かれるので、段を分けずに積む
        pen.out.shapes.extend(list);
    }
}
fn grow(r: [f32; 4], z: f32) -> [f32; 4] { [r[0] - r[2] * (z - 1.0) * 0.5, r[1] - r[3] * (z - 1.0) * 0.5, r[2] * z, r[3] * z] }
/// 青などの、色の付いた塗りか。白や灰色の塗りは、ふつうのガラスにそろえる
pub fn accent(c: Rgba) -> bool { c[3] > 0.5 && c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]) > 60.0 / 255.0 }
