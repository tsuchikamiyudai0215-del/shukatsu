//! 筆。四角・文字・画像・ガラスを、重なりの段に分けながら積む係。
use super::color::fade;
use crate::css::Rgba;
use crate::gfx::{Glass, Pic, Scene, Shape, Step};
use crate::glass;
use crate::page::clip_of;
use crate::text::Placed;

const EMPTY_BB: [f32; 4] = [f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY];

pub(super) struct Pen<'a> {
    pub out: &'a mut Scene,
    pub s: f32,
    /// いま積んでいる段の始まり（四角・文字・画像）
    pub from: (usize, usize, usize),
    /// 横に続く列の右端（画面の点）。ここへ向かって薄くする
    pub end: Option<f32>,
    /// 上の端で薄れて消える箱の中（消えきる y・はっきり見える y は画面の点、薄くする強さ）
    pub top: Option<[f32; 3]>,
    /// 今の段に積んだ文字・画像の外接矩形。重なり判定の多くを O(1) で弾く
    text_bb: [f32; 4],
    pic_bb: [f32; 4],
    pub layers: Vec<Shape>,
    pub rings: Vec<(f32, Rgba)>,
}
impl<'a> Pen<'a> {
    pub fn new(out: &'a mut Scene, s: f32) -> Self { Pen { out, s, from: (0, 0, 0), text_bb: EMPTY_BB, pic_bb: EMPTY_BB, layers: Vec::new(), rings: Vec::new(), end: None, top: None } }
}
impl Pen<'_> {
    pub fn cut(&mut self) {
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
    pub fn shape(&mut self, s: Shape) {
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
    pub fn text(&mut self, t: Placed, w: f32, h: f32) {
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
    pub fn pic(&mut self, id: u16, p: Pic) {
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
    pub fn glass(&mut self, mut g: Glass) {
        // ガラスは1枚ずつ後ろを写すので帯に分けず、真ん中の高さの濃さで全体を薄くする
        g.fade[0] *= self.dim(g.at[1]);
        self.cut();
        // 続けて並ぶガラスは、後ろの絵を1回だけ写して一緒に描く
        let n = self.out.glasses.len();
        self.out.glasses.push(g);
        if let Some(Step::Glass(r)) = self.out.steps.last_mut() && r.end == n && !self.out.glasses[r.clone()].iter().any(|o| touch(o, &g)) { r.end = n + 1; return; }
        self.out.steps.push(Step::Glass(n..n + 1));
    }
    /// ここから hazed までに積む物を、まとめてぼかす。返すのは、hazed に渡す番号
    pub fn hold(&mut self, rect: [f32; 4], blur: f32) -> usize {
        self.cut();
        let n = self.out.glasses.len();
        self.out.glasses.push(glass::haze(rect, blur, self.s));
        self.out.steps.push(Step::Hold(n));
        n
    }
    pub fn hazed(&mut self, n: usize) {
        self.cut();
        self.out.steps.push(Step::Haze(n));
    }
    /// 止まっているカード（元の GlassCard を、黒い地の上で計算した結果）。平らな色に、上下の辺の細い線だけを引く
    pub fn card(&mut self, base: Shape, color: Rgba, glow: [f32; 4]) {
        self.shape(Shape { c0: color, c1: color, shape: [base.shape[0], base.shape[1], 0.0, glass::HAIR * color[3]], glow, ..base });
    }
    /// 角の丸い箱からはみ出す所を切り落とす。同じ形を箱の大きさで描き、子の四角で切り抜くと、丸い角がそのまま残る
    pub fn inside(base: Shape, host: Shape) -> Shape {
        let r = base.rect;
        Shape { rect: host.rect, shape: host.shape, clip: clip_of(base.clip, [r[0], r[1], r[0] + r[2], r[1] + r[3]]), ..base }
    }
    /// 画面の点にそろえた四角。文字の横の細い線がにじまないようにする
    pub fn snap(&self, r: [f32; 4], whole: bool) -> [f32; 4] {
        let s = self.s;
        if !whole { return r.map(|v| v * s); }
        let (x, y) = ((r[0] * s).round(), (r[1] * s).round());
        [x, y, ((r[0] + r[2]) * s).round() - x, ((r[1] + r[3]) * s).round() - y]
    }
    pub fn plain(&self, r: [f32; 4], clip: [f32; 4], c: Rgba, radius: f32) -> Shape {
        Shape { rect: r, clip: clip.map(|v| v * self.s), c0: c, c1: c, shape: [radius * self.s, 2.0, 0.0, 0.0], more: [0.0, 1.0, 0.0, 0.0], ..blank() }
    }
}
/// 濃さを a 倍にした四角
fn thin(s: Shape, a: f32) -> Shape {
    Shape { c0: fade(s.c0, a), c1: fade(s.c1, a), edge: fade(s.edge, a), shape: [s.shape[0], s.shape[1], s.shape[2] * a, s.shape[3] * a], glow: [s.glow[0], s.glow[1], s.glow[2], s.glow[3] * a], ..s }
}
pub(super) fn blank() -> Shape { bytemuck::Zeroable::zeroed() }
fn touch(a: &Glass, b: &Glass) -> bool {
    let f = |g: &Glass| (g.at[0] - g.size[0] * g.at[2], g.at[1] - g.size[1] * g.at[2], g.at[0] + g.size[0] * g.at[2], g.at[1] + g.size[1] * g.at[2]);
    let (a, b) = (f(a), f(b));
    a.0 < b.2 && b.0 < a.2 && a.1 < b.3 && b.1 < a.3
}
/// 真ん中をそのままに、z 倍にした四角
pub(super) fn grow(r: [f32; 4], z: f32) -> [f32; 4] { [r[0] - r[2] * (z - 1.0) * 0.5, r[1] - r[3] * (z - 1.0) * 0.5, r[2] * z, r[3] * z] }
