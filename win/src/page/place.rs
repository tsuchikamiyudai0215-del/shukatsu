//! すべての箱が、いま窓のどこに見えているかを計算する係。
use super::Page;
use crate::css::{Flow, Pos, Xf};
use crate::layout::{Cell, NONE};
use crate::tree::{F_CHIPROW, F_CHIPTRACK, F_WHEEL, F_WI, Kind};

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
    /// 途中まで送った物の角を丸く切る範囲（左, 上, 右, 下）と、その丸さ。送れる箱のすぐ中の物だけが持つ
    pub round: Option<([f32; 4], f32)>,
    kid_round: Option<([f32; 4], f32)>,
    /// チップを並べた箱
    pub chips: bool,
    /// 上の端で薄れて消える箱の中：消えきる y・はっきり見える y（窓の位置）・薄くする強さ
    pub top: Option<[f32; 3]>,
    /// 消える途中（visibility の遷移の間）の箱の中。hidden になっていても、終わるまでは見せておく
    pub keep: bool,
}
impl Geo {
    pub(super) fn window(w: f32, h: f32) -> Self { let c = [0.0, 0.0, w, h]; Geo { r: c, k: [1.0; 2], alpha: 1.0, clip: c, rot: 0.0, map: [1.0, 1.0, 0.0, 0.0], kid_clip: c, port: [0.0, h], round: None, kid_round: None, chips: false, top: None, keep: false } }
    pub fn seen(&self) -> bool { self.alpha > 0.004 && self.clip[2] > self.clip[0] && self.clip[3] > self.clip[1] }
}

/// 2つの範囲（左, 上, 右, 下）の重なり
pub fn clip_of(a: [f32; 4], b: [f32; 4]) -> [f32; 4] { [a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])] }

impl Page {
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
            // 広がりながら出てくる板の、中身の置き方。板だけを広げて、中の文字は初めから止まったときの大きさと位置に置く
            let mut held = None;
            if xf != Xf::default() || zoom != 1.0 {
                let (ox, oy) = (st.origin[0].of(w), st.origin[1].of(h));
                // 弾みの終わりの、目に見えないほどの伸び縮みは等倍とみなす。文字を毎コマ作り直して、ふるえて見えるのを防ぐ
                let near = |v: f32| if (v - 1.0).abs() < 0.012 { 1.0 } else { v };
                let (sx, sy) = (near(xf.sx * zoom), near(xf.sy * zoom));
                let (mut dx, mut dy) = ((xf.x.of(w) + ox * (1.0 - sx)) * kx, (xf.y.of(h) + oy * (1.0 - sy)) * ky);
                // 動かすだけのときは、ずらす量を画面の点にそろえる。中の文字が1つずつ別々に丸められて、ばらばらに揺れて見えるため
                let whole = |v: f32| (v * self.s).round() / self.s;
                if sx == 1.0 && sy == 1.0 { (dx, dy) = (whole(dx), whole(dy)); }
                else if c.pseudo == 0 && matches!(c.node_kind, Some(Kind::Pane | Kind::Menu | Kind::Toast)) { held = Some([kx, ky, x + whole(xf.x.of(w) * kx), y + whole(xf.y.of(h) * ky)]); }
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
            let mut g = Geo { r, k: [kx, ky], alpha: p.alpha * alpha.clamp(0.0, 1.0), clip, rot: xf.rot + p.rot, map: held.unwrap_or([kx, ky, x, y]), kid_clip: clip, port: p.port, round: if c.base == NONE { None } else { b.kid_round }, kid_round: if c.base == NONE { None } else { b.kid_round }, chips: p.chips || c.pseudo == 0 && c.node_flags & F_CHIPTRACK != 0, top: if c.base == NONE { None } else { p.top }, keep: p.keep || look.is_some_and(|l| l.shown && !st.shown) };
            // まだ小さい板から、中身がはみ出して見えないようにする
            if held.is_some() { g.kid_clip = clip_of(clip, [r[0], r[1], r[0] + r[2], r[1] + r[3]]); }
            if i > 0 && st.over != [Flow::Visible; 2] { self.frame(&mut g, c, roll); }
            // ガラスの板がふくらんでも、上の文字は動かさない。4％の伸び縮みに合わせて文字を毎コマ作り直すと、字がふるえて見える
            self.geo[i] = g;
        }
        self.need_resolve = false;
        self.scene_dirty = true;
    }
    /// 中身を切り取る箱。見える範囲・送った量・上の端の薄れを、中の箱へ伝える
    fn frame(&self, g: &mut Geo, c: &Cell, roll: [f32; 2]) {
        let (st, r, h, [x, y, ..], [kx, ky]) = (&c.style, g.r, c.r[3], g.r, g.k);
        let e = st.border;
        let inner = [x + e[3] * kx, y + e[0] * ky, x + r[2] - e[1] * kx, y + r[3] - e[2] * ky];
        if st.over[0] != Flow::Visible { (g.kid_clip[0], g.kid_clip[2]) = (g.kid_clip[0].max(inner[0]), g.kid_clip[2].min(inner[2])); }
        if st.over[1] != Flow::Visible { (g.kid_clip[1], g.kid_clip[3]) = (g.kid_clip[1].max(inner[1]), g.kid_clip[3].min(inner[3])); g.port = [inner[1] + st.pad[0].of(c.r[2]) * ky, inner[3] - st.pad[2].of(c.r[2]) * ky]; }
        // 中のもう1つの箱で切られる物は、角から離れているので丸めなくてよい
        g.kid_round = st.port.map(|[r, side]| (clip_of(g.kid_clip, [x + side * kx, y, x + g.r[2] - side * kx, y + g.r[3]]), r * ky));
        // 上へ送ってある分だけ薄くする。先頭まで戻っているときは、何も隠れていないので薄くしない
        let (none, full) = (st.fade[1].0.of(h) * ky, st.fade[1].1.of(h) * ky);
        let much = (roll[1] / 16.0).clamp(0.0, 1.0);
        if full > none && much > 0.0 && c.node_flags & (F_WHEEL | F_CHIPROW) == 0 { g.top = Some([y + none, y + full, much]); }
        // 文字がにじまないように、送った量は画面の点にそろえる
        let f = |v: f32| (v * self.s).round() / self.s;
        g.map[2] -= f(roll[0]) * g.map[0];
        g.map[3] -= f(roll[1]) * g.map[1];
    }
}
