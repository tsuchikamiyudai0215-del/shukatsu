//! ガラスの動きと、シェーダーに渡す値。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）の engine.ts・glass-layer.tsx・glass-tabs.tsx から、
//! ばね・光・板（Plate）・すべるつまみ（Lens）を書き写したもの。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
//! 長さは CSS の px で考え、シェーダーへ渡すときに画面の点へ直す。
use crate::gfx::Glass;

pub fn lerp(a: f32, b: f32, t: f32) -> f32 { a + (b - a) * t }
fn smooth(a: f32, b: f32, x: f32) -> f32 { let t = ((x - a) / (b - a)).clamp(0.0, 1.0); t * t * (3.0 - 2.0 * t) }

#[derive(Clone, Copy, Default)]
pub struct Spring { pub x: f32, pub v: f32 }
impl Spring {
    pub fn at(x: f32) -> Self { Self { x, v: 0.0 } }
    /// 式で解くばね。コマの間隔が乱れても、同じ時刻には同じ所に来る。動いているあいだ true
    pub fn step(&mut self, to: f32, (omega, zeta): (f32, f32), dt: f32) -> bool {
        if self.x == to && self.v == 0.0 { return false; }
        let d = self.x - to;
        if zeta > 0.9995 {
            let b = self.v + omega * d;
            let e = (-omega * dt).exp();
            self.x = to + (d + b * dt) * e;
            self.v = (self.v - omega * b * dt) * e;
        } else {
            let wd = omega * (1.0 - zeta * zeta).sqrt();
            let b = (self.v + zeta * omega * d) / wd;
            let e = (-zeta * omega * dt).exp();
            let (sin, cos) = (wd * dt).sin_cos();
            let x = (d * cos + b * sin) * e;
            self.x = to + x;
            self.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
        }
        let scale = to.abs().max(1.0);
        let done = (self.x - to).abs() < 5e-4 * scale && self.v.abs() < 0.005 * scale;
        if done { *self = Self::at(to); }
        !done
    }
}
const PRESS: (f32, f32) = (16.0, 0.6);
/// しずくが離れるときと、戻って溶け込むとき
const DROP_OUT: (f32, f32) = (5.0, 0.72);
const DROP_IN: (f32, f32) = (13.0, 0.7);
const HOVER_X: (f32, f32) = (17.0, 0.42);
const HOVER_Y: (f32, f32) = (12.0, 0.34);
const SLIDE: (f32, f32) = (14.0, 0.75);
const DRAG: (f32, f32) = (40.0, 0.999);

/// 押した所から広がって消える光（元の GLOW）。色は足さず、そこにある色を明るくする
#[derive(Default)]
struct Flash { glow: Spring, spread: Spring, x: f32, y: f32, hold: f32, level: f32, small: f32, height: f32, held: bool }
impl Flash {
    fn hit(&mut self, x: f32, y: f32, (w, h): (f32, f32)) {
        // まだ明るい光は、いまの広がりから続ける
        if self.glow.x < 0.08 { self.spread = Spring::default(); }
        (self.x, self.y, self.height) = (x, y, h);
        self.small = 1.0 - smooth(2.0, 2.4, w / h.max(1.0));
        self.level = (self.glow.x.max(0.0) + 1.0).min(3.0);
        self.hold = 0.2;
    }
    fn step(&mut self, dt: f32) -> bool {
        let lit = self.held || self.hold > 0.0;
        let holding = self.hold > 0.0;
        self.hold = (self.hold - dt).max(0.0);
        let (rise, fade, wide) = (lerp(60.0, 24.0, self.small), 5.5, 5.0);
        let a = self.glow.step(if lit { self.level } else { 0.0 }, (if lit { rise } else { fade }, 1.0), dt);
        let b = self.spread.step(if lit || self.glow.x > 0.004 { 1.0 } else { 0.0 }, (wide, 1.0), dt);
        holding || a || (b && self.glow.x > 0.004)
    }
    fn lit(&self) -> bool { self.glow.x > 0.004 }
    /// x, y, 半径（px）, 強さ
    fn value(&self) -> [f32; 4] {
        if !self.lit() { return [0.0, 0.0, 1.0, 0.0]; }
        let r = lerp(1.65, 0.7, self.small) + lerp(3.0, 0.7, self.small) * self.spread.x.clamp(0.0, 1.0);
        [self.x, self.y, self.height * r, self.glow.x * 3.55]
    }
}
/// 押しているあいだ、その場所に灯る白い光（元の LIGHT）
#[derive(Default)]
struct Light { glow: Spring, x: f32, y: f32, held: bool }
impl Light {
    fn step(&mut self, dt: f32) -> bool {
        let to = if self.held { 1.0 } else { 0.0 };
        let turn = std::f32::consts::TAU;
        self.glow.step(to, if self.held { (turn / 0.24, 0.8) } else { (turn / 0.42, 1.0) }, dt)
    }
    fn value(&self, side: f32) -> [f32; 4] {
        [self.x, self.y, (1.8 * side).clamp(36.0, 180.0), self.glow.x.clamp(0.0, 1.0) * 0.16]
    }
}

/// マウスの位置（画面の点）と、窓の中にいる割合
#[derive(Clone, Copy)]
pub struct Pointer { pub x: f32, pub y: f32, pub mix: f32 }
impl Pointer {
    fn aim(&self, cx: f32, cy: f32, tint: f32) -> [f32; 4] {
        let (dx, dy) = (self.x - cx, self.y - cy);
        let d = dx.hypot(dy);
        let clear = ((1.0 - tint) / 0.4).clamp(0.0, 1.0);
        if self.mix > 0.0 && d > 0.5 { [dx / d, dy / d, self.mix, clear] } else { [0.0, -1.0, self.mix, clear] }
    }
}

/// 板のガラスの、部品ごとの違い。glow は、押した光を暗い紺の上の光として足す割合（0 なら、後ろの色をそのまま明るくする）。
/// crisp は、全体をぼかさずに透かして、縁を強く曲げるか。
/// band は、縁の内側でまわりの物を映す帯の深さ（高さの半分に対する割合）。帯はぼんやり映るので、深いと全体がすりガラスに、
/// 無いとただの板に見える
#[derive(Clone, Copy)]
pub struct Look { pub color: [f32; 3], pub tint: f32, pub blur: f32, pub line: f32, pub glow: f32, pub crisp: bool, pub band: f32 }
/// 縁の線の濃さと、内側へ薄れる深さ（px）。タイル・カード・板・ボタンのどれも同じで、iPhone の部品と同じく、ほぼ見えないくらいにする：上下の辺だけの細い光で、角を回りながらゆっくり消えて、左右には出ない。
/// まわりを映す帯（band）と縁の光は、縁だけが明るくなって枠に見えるので、線を持つ板では使わない
pub const HAIR: f32 = 0.8;
const HAIR_DEPTH: f32 = 0.3;
/// つまみの乗る溝（下のタブバー・上の区分・詳細のタブ）の色と濃さ。縁の線がほぼ無いので、地と同じ黒だと形が見えない
const TRACK: Look = Look { color: [22.0 / 255.0; 3], tint: 0.73, blur: 0.0, line: HAIR, glow: 0.99, crisp: false, band: 0.0 };
/// 下のタブバー。ぼかさずに、後ろを一律に暗くして文字を読ませる（iPhone のバーと同じ。後ろの明るさは約27%残る）。
/// 地が灰色なので、光はほぼ紺だけから作る。灰色を混ぜると、青紫が白っぽくなる
pub fn tabbar() -> Plate { Plate::new(Look { crisp: true, ..TRACK }, None) }
/// 詳細のタブ。中身が下をくぐるので、文字が重なって読めなくならないようによくぼかす
pub fn tabs() -> Plate { Plate::new(TRACK, None) }
/// アカウントの丸いボタン。隣の区分の溝と同じ色と濃さで透かす。ふつうのボタンの灰色だと、並んだときにここだけ透けていない板に見える
pub fn acct() -> Plate { Plate::new(Look { glow: 0.0, ..TRACK }, None) }
/// 部品の種類ごとの板
pub fn plate_for(k: crate::tree::Kind) -> Plate {
    use crate::tree::Kind;
    match k {
        Kind::Bar => Plate::new(TRACK, None),
        Kind::Knob => Plate::new(Look { color: [0.95; 3], tint: 0.86, blur: 6.0, line: 0.0, glow: 0.0, crisp: false, band: 0.58 }, None),
        _ => Plate::new(Look { color: [58.0 / 255.0; 3], tint: 0.35, blur: 0.0, line: HAIR, glow: 0.0, crisp: false, band: 0.0 }, None),
    }
}

/// 離してから、元の濃さに戻るまでの秒数
const RETURN: f32 = 0.7;

/// ふくらむ板（タブバー・区分の切り替え・丸いボタン）
pub struct Plate {
    look: Look,
    /// 押しているあいだだけ濃くする値。無ければ濃さは変えない
    deep: Option<f32>,
    /// 離してからの秒数。押しているあいだはマイナス
    since: f32,
    press: Spring,
    grow_x: Spring,
    grow_y: Spring,
    scale: Spring,
    flash: Flash,
    light: Light,
    held: bool,
    /// ふくらませない板（上の帯・記録のカード）。ふくらむと隣や下の見出しに重なり、当たる範囲より大きく見えて引っかかる
    pub still: bool,
    /// つまみの乗る溝。中身と同じ割合でだけふくらませ、つまみとの隙間をどの向きも同じに保つ
    pub even: bool,
    /// 右端のしずく（進むボタン）。1 で離れ、0 で本体に溶け込んでいる
    drop: Option<Spring>,
    /// 左, 上, 幅, 高さ（CSS の px）
    pub rect: [f32; 4],
}
impl Plate {
    pub fn new(look: Look, deep: Option<f32>) -> Self {
        Self { look, deep, since: 99.0, press: Spring::default(), grow_x: Spring::default(), grow_y: Spring::default(), scale: Spring::at(1.0),
            flash: Flash::default(), light: Light::default(), held: false, still: false, even: false, drop: None, rect: [0.0, 0.0, 10.0, 10.0] }
    }
    fn from_mid(&self, x: f32, y: f32) -> (f32, f32) { (x - self.rect[0] - self.rect[2] * 0.5, y - self.rect[1] - self.rect[3] * 0.5) }
    /// 押した所から板を光らせる。light は白い光も灯すか。つまみの上を押したときは、つまみの方が灯る
    pub fn down(&mut self, x: f32, y: f32, light: bool) {
        let (x, y) = self.from_mid(x, y);
        self.held = true;
        self.flash.hit(x, y, (self.rect[2], self.rect[3]));
        self.flash.held = true;
        if light { (self.light.x, self.light.y, self.light.held) = (x, y, true); }
        self.since = -1.0;
    }
    pub fn up(&mut self) {
        if self.held { self.since = 0.0; }
        self.held = false;
        self.flash.held = false;
        self.light.held = false;
    }
    pub fn step(&mut self, hover: bool, dt: f32) -> bool {
        let most = 1.0 + 12.0 / self.rect[2].max(1.0);
        let h = if hover && !self.still { 1.0 } else { 0.0 };
        let to = if self.still { 1.0 } else if self.held { most.min(1.08) } else if hover { most.min(1.04) } else { 1.0 };
        let mut busy = self.press.step(if self.held { 1.0 } else { 0.0 }, PRESS, dt);
        busy |= self.grow_x.step(h, HOVER_X, dt);
        busy |= self.grow_y.step(h, HOVER_Y, dt);
        busy |= self.scale.step(to, PRESS, dt);
        busy |= self.flash.step(dt);
        busy |= self.light.step(dt);
        if self.deep.is_some() && self.since >= 0.0 && self.since < RETURN { self.since += dt; busy = true; }
        busy
    }
    /// 離したら、ゆっくり元の濃さに戻す
    fn tint(&self) -> f32 {
        let Some(deep) = self.deep else { return self.look.tint };
        if self.since < 0.0 { return deep; }
        let t = (self.since / RETURN).clamp(0.0, 1.0);
        let e = if t < 0.5 { 2.0 * t * t } else { 1.0 - (2.0 - 2.0 * t).powi(2) * 0.5 };
        lerp(deep, self.look.tint, e)
    }
    /// 上に乗っている文字やつまみも、板と一緒にこの割合でふくらむ
    pub fn zoom(&self) -> f32 { self.scale.x.max(0.5) }
    /// 全体を透かして見せるバーか。選んでいる項目は、平らな板ではなく曇ったガラスにする
    pub fn clear(&self) -> bool { self.look.crisp }
    /// しずくを離すか、溶け込ませるか
    pub fn droplet(&mut self, apart: bool, dt: f32) -> bool {
        let d = self.drop.get_or_insert(Spring::at(if apart { 1.0 } else { 0.0 }));
        d.step(if apart { 1.0 } else { 0.0 }, if apart { DROP_OUT } else { DROP_IN }, dt)
    }
    /// 光っているか、ふくらんでいるあいだ true
    pub fn stirred(&self) -> bool { self.flash.lit() || self.light.glow.x > 0.004 || (self.zoom() - 1.0).abs() > 5e-4 }
    /// 1枚板のガラスに、この板の押した光を移す（1単位が 1px のとき）
    pub fn light(&self, g: &mut Glass) {
        let l = self.light.value(self.rect[3]);
        g.glow = self.flash.value();
        g.press = l;
    }
    pub fn glass(&self, s: f32, ptr: Pointer) -> Glass {
        let [x, y, w, h] = self.rect;
        let (k, grow) = if self.even { (self.zoom(), 0.0) } else { (lerp(1.0, (1.0 + 12.0 / w).min(1.08), self.press.x.clamp(-0.12, 1.15)), h * 0.08) };
        let (hx, hy) = (w * 0.5 * k + grow * self.grow_x.x, h * 0.5 * k + grow * self.grow_y.x);
        let pc = self.press.x.clamp(0.0, 1.0);
        let unit = h / 120.0 * self.zoom();
        let u = |px: f32| px / unit;
        let tint = self.tint();
        let hair = self.look.line > 0.0;
        let clear = if hair { 0.0 } else { ((1.0 - tint) / 0.4).clamp(0.0, 1.0) };
        let reach = (h * 0.55).clamp(24.0, 96.0);
        let (cx, cy) = ((x + w * 0.5) * s, (y + h * 0.5) * s);
        let g = self.flash.value();
        let l = self.light.value(hx.max(hy));
        // 本体の右端が引っ込み、そこにしずくが残る。離れるまでは、間に橋がかかる
        let t = self.drop.map_or(0.0, |d| d.x.clamp(0.0, 1.06));
        let pull = h * 1.25 * t * k;
        let bridge = h * 0.34 * smooth(0.0, 0.15, t) * (1.0 - smooth(0.8, 1.0, t));
        let at = (w * 0.5 - h * 0.5) * k + grow * lerp(self.grow_x.x - self.grow_y.x, self.grow_x.x * 0.5, smooth(0.0, 0.15, t));
        let (hx, cx) = (hx - pull * 0.5, cx - pull * 0.5 * s);
        let fade = if t > 0.001 { [1.0, u(at + pull * 0.5), u(hy), u(bridge)] } else { [1.0, 0.0, 0.0, 0.0] };
        let mut out = Glass {
            at: [cx, cy, unit * s, u(1.0)],
            size: [u(hx), u(hy), u(hx.min(hy) - 0.5), 0.0],
            bend: [lerp(72.0, 60.0, pc), 0.0, 0.26, 1.6],
            blur: [0.35, 2.2, u(self.look.blur), 1.0],
            tint: [self.look.color[0], self.look.color[1], self.look.color[2], tint],
            surface: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
            depth: [lerp(120.0 * 0.42, 62.0, pc), 0.35, 1.0, 1.0],
            rim: [if hair { 0.0 } else { 0.95 }, 1.0, 0.04, 0.1],
            top: [0.3, 0.02, 0.08, 0.0],
            shadow: [0.12 * lerp(0.55, 1.0, pc), 34.0 * lerp(0.6, 1.0, pc), 22.0 * lerp(0.5, 1.0, pc), if hair { 1.0 } else { 0.0 }],
            line: [u(HAIR_DEPTH), self.look.line, 0.0, 0.0],
            aim: ptr.aim(cx, cy, tint),
            mirror: [clear, clear, (self.look.band * u(hx.min(hy).min(reach))).max(1.0), u(reach)],
            extra: [u(reach), 0.0, 0.0, self.look.glow],
            glow: [u(g[0]), u(g[1]), u(g[2]), g[3]],
            press: [u(l[0]), u(l[1]), u(l[2]), l[3]],
            fade,
            ..Default::default()
        };
        if self.look.crisp {
            (out.bend[0], out.bend[2]) = (84.0, 0.3);
            (out.blur[1], out.blur[3]) = (1.2, 0.0);
            out.surface[3] = 0.85;
            out.depth = [64.0, 0.35, 0.35, 1.1];
            out.rim[3] = 0.04;
            out.top[2] = 0.0;
        }
        out
    }
}

/// 色付きのガラス（元の tinted）。後ろは映さず、自分の色を縁に向かって薄くする。
/// 縁の線は上下だけの決まりだが、押してほしいボタンは浮いて見せたいので、横まで光らせる（iPhone のアプリと同じ強さ）
pub fn tinted(g: &mut Glass, c: [f32; 3]) {
    g.tint = [c[0], c[1], c[2], 0.0];
    g.extra[2] = 0.2;
    g.blur = [0.0; 4];
    (g.mirror[0], g.mirror[1], g.line[1], g.aim[3]) = (0.0, 0.0, 0.0, 0.0);
    g.rim = [0.55, 1.0, 0.02, 0.1];
    g.shadow[3] = 0.0;
}

/// 曇ったガラスの板（元の Dialog）の、部品ごとの違い
/// crisp は縁の細い帯をぼかさずに見せる割合、curve は曲がりが縁に寄る強さ、bright は後ろの明るさ
#[derive(Clone, Copy)]
pub struct Haze { pub tint: f32, pub blur: f32, pub mix: f32, pub pull: f32, pub crisp: f32, pub curve: f32, pub bright: f32 }
/// 文字を並べる板は、縁まで全体を曇らせて、後ろの文字を見せない。透かすのは、この上に乗るタブやボタンのほう
pub const PANE: Haze = Haze { tint: 0.50, blur: 12.0, mix: 1.0, pull: 0.7, crisp: 0.0, curve: 7.0, bright: 1.35 };
pub const MENU: Haze = Haze { tint: 0.50, blur: 12.0, mix: 1.0, pull: 0.5, crisp: 0.0, curve: 7.0, bright: 1.3 };
pub const TOAST: Haze = Haze { tint: 0.62, blur: 0.0, mix: 0.0, pull: 0.8, crisp: 0.9, curve: 6.0, bright: 1.1 };
/// 上の更新の札（更新中のくるくる・取れなかった知らせ）。低いので、縁の帯は入れない
pub const BADGE: Haze = Haze { tint: 0.72, blur: 0.0, mix: 0.0, pull: 0.6, crisp: 0.0, curve: 12.0, bright: 1.0 };
/// 下のバーで選んでいる項目の楕円。バーと同じくぼかさず、少しだけ明るくする
pub fn chosen(rect: [f32; 4], s: f32) -> Glass {
    let [x, y, w, h] = rect;
    Glass {
        at: [(x + w * 0.5) * s, (y + h * 0.5) * s, s, 1.0],
        size: [w * 0.5, h * 0.5, h * 0.5, 0.0],
        bend: [0.0, 0.0, 0.0, 1.6],
        blur: [0.0, 0.0, 0.0, 1.0],
        tint: [0.55, 0.55, 0.55, 0.2],
        surface: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
        depth: [12.0, 0.35, 1.0, 1.0],
        rim: [0.0, 1.0, 0.0, 0.0],
        line: [0.0; 4],
        aim: [0.0, -1.0, 0.0, 0.0],
        mirror: [0.0, 0.0, 1.0, 0.0],
        glow: [0.0, 0.0, 1.0, 0.0],
        press: [0.0, 0.0, 1.0, 0.0],
        ..Default::default()
    }
}
/// 検索・シート・確認・開いた一覧の板。縁だけ強く曲げる
pub fn pane(rect: [f32; 4], window: (f32, f32), radius: f32, squircle: bool, s: f32, k: Haze) -> Glass {
    let [x, y, w, h] = rect;
    let unit = h / 120.0;
    let u = |px: f32| px / unit;
    Glass {
        at: [(x + w * 0.5) * s, (y + h * 0.5) * s, unit * s, u(1.0)],
        size: [u(w * 0.5), u(h * 0.5), u(radius), if squircle { 1.0 } else { 0.0 }],
        bend: [0.0, 0.0, 0.0, k.curve],
        blur: [k.crisp, 0.0, u(k.blur), k.mix],
        tint: [0.0, 0.0, 0.0, k.tint],
        surface: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, k.bright],
        depth: [50.4_f32.min(u(radius) * 1.2), 0.35 * 0.7, 1.15, 1.0],
        shadow: [0.0, 0.0, 0.0, 1.0],
        line: [u(HAIR_DEPTH), HAIR, u(0.065 * window.0 * k.pull), u(0.065 * window.1 * k.pull)],
        aim: [0.0, -1.0, 0.0, 0.0],
        mirror: [0.0, 0.0, 1.0, 0.0],
        rim: [0.0, 1.0, 0.0, 0.0],
        glow: [0.0, 0.0, 1.0, 0.0],
        press: [0.0, 0.0, 1.0, 0.0],
        ..Default::default()
    }
}

/// 後ろに何も無いカード（元の GlassCard）。黒い地の上では、曲げて見せるものが無いので、平らな色と縁の線だけになる。
/// 色は、地に重ね終えたもの
pub fn card(rect: [f32; 4], radius: f32, squircle: bool, color: [f32; 3], s: f32) -> Glass {
    let [x, y, w, h] = rect;
    // 1単位を 1px とみなす
    Glass {
        at: [(x + w * 0.5) * s, (y + h * 0.5) * s, s, 1.0],
        size: [w * 0.5, h * 0.5, radius, if squircle { 1.0 } else { 0.0 }],
        bend: [0.0, 0.0, 0.0, 1.6],
        tint: [color[0], color[1], color[2], 1.0],
        surface: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
        depth: [22.0, 0.35, 1.0, 1.0],
        rim: [0.0, 1.0, 0.0, 0.0],
        shadow: [0.0, 0.0, 0.0, 1.0],
        line: [HAIR_DEPTH, HAIR, 0.0, 0.0],
        aim: [0.0, -1.0, 0.0, 0.0],
        mirror: [0.0, 0.0, 1.0, 0.0],
        extra: [1.0, 0.0, 0.0, 0.0],
        glow: [0.0, 0.0, 1.0, 0.0],
        press: [0.0, 0.0, 1.0, 0.0],
        ..Default::default()
    }
}
/// 切り替えスイッチの、動いているつまみ。k は透けている割合
pub fn knob(rect: [f32; 4], k: f32, s: f32, ptr: Pointer) -> Glass {
    let [x, y, w, h] = rect;
    let (cx, cy) = ((x + w * 0.5) * s, (y + h * 0.5) * s);
    Glass {
        at: [cx, cy, s, 1.0],
        size: [w * 0.5, h * 0.5, h * 0.5, 0.0],
        bend: [15.0, 0.0, 0.14, 1.6],
        tint: [1.0, 1.0, 1.0, (1.0 - k).clamp(0.04, 1.0)],
        surface: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
        depth: [13.0, 1.0, 1.0, 1.15],
        rim: [0.62, 0.55, 0.05, 0.06],
        top: [0.0, 0.0, 0.06, 0.0],
        line: [0.7, 0.30 * k, 0.0, 0.0],
        aim: ptr.aim(cx, cy, 0.4),
        mirror: [0.0, 0.0, 12.0, 24.0],
        extra: [10.0, 0.0, 0.0, 0.0],
        glow: [0.0, 0.0, 1.0, 0.0],
        press: [0.0, 0.0, 1.0, 0.0],
        ..Default::default()
    }
}

/// 選んでいない項目を、これより長く押したら（秒）、つまみを待たずに押した所へガラスを出す。
/// ふつうのクリックは 0.1 秒前後なので、短くすると、押し方しだいで滑ったり飛んだりして見える
const HOLD: f32 = 0.35;
/// 引いたと見なす動き（px）。選んでいない項目では、クリック中の手ぶれでガラスが出ないように大きめにする
const PULL: f32 = 4.0;
const PULL_OTHER: f32 = 10.0;
/// 行き先までの残りがこの割合（項目の幅に対する）を切ったら、平らな板の色に戻し始める。着いてから戻すと、止まったあとに色が変わって見える
const ARRIVE: f32 = 0.25;
/// 透けた楕円へ移す前に待つ秒数と、移すのにかける秒数。押した光が引く前に透かすと、楕円の中が青く変わって見える
const MELT_WAIT: f32 = 0.35;
const MELT: f32 = 0.6;

/// 選んだ項目の上にある平らな板が、動くあいだだけ透明なガラスになってすべる（元の GlassTabs）。
/// 位置は、項目を並べた箱の左上からの px
pub struct Lens {
    /// 項目の真ん中 x と幅
    pub opts: Vec<[f32; 2]>,
    pub sel: usize,
    /// 項目の真ん中 y と高さ
    pub row: [f32; 2],
    /// 箱の大きさと、ふくらんでも箱の内側に残すすき間（箱に縁が無ければ None）
    pub frame: Option<([f32; 2], f32)>,
    pub track: [f32; 3],
    /// 止まっているときの板の色。透けた楕円のときは、溝に重ねて見える色を入れる
    pub color: [f32; 3],
    /// 止まっているときの板が透けているか。そのときは、着いたつまみを薄くしながら下の楕円へ移す
    pub veil: bool,
    melt: Option<f32>,
    active: bool,
    pressed: bool,
    moved: bool,
    drag: Option<f32>,
    down_x: f32,
    /// 選んでいない項目を長押しして、そこに芽を出したガラス
    apart: bool,
    leaving: bool,
    hold: Option<f32>,
    fade: f32,
    x: Spring,
    w: Spring,
    press: Spring,
    bud: Spring,
    light: Light,
}
impl Lens {
    pub fn new(track: [f32; 3]) -> Self {
        Self { opts: Vec::new(), sel: 0, row: [0.0; 2], frame: None, track, color: [64.0 / 255.0; 3], veil: false, melt: None, active: false, pressed: false, moved: false, drag: None, down_x: 0.0, apart: false, leaving: false,
            hold: None, fade: 1.0, x: Spring::default(), w: Spring::default(), press: Spring::default(), bud: Spring::at(1.0), light: Light::default() }
    }
    fn target(&self) -> [f32; 2] { self.opts.get(self.sel).copied().unwrap_or_default() }
    fn nearest(&self, x: f32) -> usize {
        (0..self.opts.len()).min_by(|&a, &b| (self.opts[a][0] - x).abs().total_cmp(&(self.opts[b][0] - x).abs())).unwrap_or(0)
    }
    fn dragged(&self, x: f32) -> [f32; 2] {
        let (first, last) = (self.opts.first().map_or(0.0, |o| o[0]), self.opts.last().map_or(0.0, |o| o[0]));
        [x.clamp(first, last), self.opts.get(self.nearest(x)).map_or(0.0, |o| o[1])]
    }
    fn place(&mut self, [x, w]: [f32; 2]) { self.x = Spring::at(x); self.w = Spring::at(w); }
    fn start(&mut self) {
        self.melt = None;
        if self.active { return; }
        self.place(self.target());
        self.active = true;
    }
    fn stop(&mut self) {
        self.active = false;
        self.melt = None;
        self.apart = false;
        self.leaving = false;
        self.press = Spring::default();
        self.bud = Spring::at(1.0);
        self.fade = 1.0;
        self.place(self.target());
    }
    /// 選び直す。すべっていく（並びが変わっただけなら、下の settle で合わせる）
    pub fn select(&mut self, i: usize) {
        if i == self.sel { return; }
        if self.apart { self.apart = false; self.leaving = false; } else { self.start(); }
        self.sel = i;
    }
    pub fn settle(&mut self) { if !self.active { self.place(self.target()); } }

    /// 項目 i を x で押した
    pub fn down(&mut self, i: usize, x: f32, y: f32) {
        if self.leaving { self.stop(); }
        self.pressed = true;
        self.moved = false;
        self.down_x = x;
        if !self.active && i != self.sel { self.hold = Some(HOLD); } else {
            self.start();
            (self.light.x, self.light.y, self.light.held) = (x - self.x.x, y - self.row[0], true);
        }
    }
    pub fn drag_to(&mut self, x: f32) {
        let slop = if self.hold.is_some() { PULL_OTHER } else { PULL };
        if !self.pressed || (!self.moved && (x - self.down_x).abs() < slop) { return; }
        self.moved = true;
        self.drag = Some(x);
        if self.hold.take().is_some() { self.appear(); }
    }
    /// 離した。引いていたなら、いちばん近い項目を返す
    pub fn up(&mut self) -> Option<usize> {
        if !self.pressed { return None; }
        self.pressed = false;
        self.light.held = false;
        self.hold = None;
        let pick = (self.moved && self.drag.is_some()).then(|| self.nearest(self.drag.unwrap()));
        if pick == Some(self.sel) { self.apart = false; }
        self.drag = None;
        pick
    }
    /// 離したあと、何も選ばれなかった。芽を出したガラスは引っこむ
    pub fn cancel(&mut self) { if self.apart && !self.pressed { self.leaving = true; } }

    fn appear(&mut self) {
        if !self.pressed || self.active { return; }
        let x = self.drag.unwrap_or(self.down_x);
        self.place(self.dragged(x));
        self.bud = Spring::default();
        self.press = Spring::at(1.0);
        self.apart = true;
        self.active = true;
        self.drag = Some(x);
        // 押し続けているあいだは、出てきたつまみ自体も灯す
        (self.light.x, self.light.y, self.light.held) = (x - self.x.x, 0.0, true);
    }

    pub fn step(&mut self, dt: f32) -> bool {
        let mut waiting = false;
        if let Some(t) = self.hold {
            waiting = true;
            if t <= dt { self.hold = None; self.appear(); } else { self.hold = Some(t - dt); }
        }
        if !self.active { return waiting; }
        if let Some(t) = &mut self.melt {
            *t += dt;
            if *t >= MELT_WAIT + MELT { self.stop(); }
            return true;
        }
        let target = self.target();
        let (goal, spring) = match self.drag {
            Some(x) => (self.dragged(x), DRAG),
            None if self.apart => ([self.x.x, self.w.x], SLIDE),
            None => (target, SLIDE),
        };
        let mut busy = self.x.step(goal[0], spring, dt);
        busy |= self.w.step(goal[1], spring, dt);
        let travelling = self.drag.is_none() && (self.x.x - goal[0]).abs() > target[1] * ARRIVE;
        busy |= self.press.step(if self.pressed || travelling || self.apart { 1.0 } else { 0.0 }, PRESS, dt);
        busy |= self.bud.step(if self.leaving { 0.0 } else { 1.0 }, PRESS, dt);
        busy |= self.light.step(dt);
        let to = if self.apart && !self.leaving { 0.0 } else { 1.0 };
        self.fade += (to - self.fade).clamp(-dt / 0.14, dt / 0.14);
        busy |= self.fade != to;
        if self.leaving && self.bud.x < 0.02 { self.stop(); return false; }
        if !busy && !self.pressed && !self.apart {
            if self.veil { self.melt = Some(0.0); return true; }
            self.stop();
        }
        busy || waiting
    }

    /// 平らな板の、真ん中 x・幅・濃さ。ガラスが代わりに出ているあいだは描かない
    pub fn flat(&self) -> Option<(f32, f32, f32)> {
        let [x, w] = self.target();
        if !self.active || self.melt.is_some() { Some((x, w, 1.0)) } else { (self.apart && self.fade > 0.0).then_some((x, w, self.fade)) }
    }
    /// 上に重ねる、くっきりした文字の濃さ（1 なら平らな板と同じ）。つまみがすりガラスになるほど濃くする。
    /// 着く前に出すと、曲がって見える下の文字と二重になるので、項目の真ん中に近づいてから出す
    pub fn frost(&self) -> f32 {
        let [x, w] = self.target();
        (1.0 - self.press.x.clamp(0.0, 1.0)) * (1.0 - smooth(0.04, 0.25, (self.x.x - x).abs() / w.max(1.0)))
    }
    pub fn moving(&self) -> bool { self.active }
    /// 着いたつまみを楕円へ移している途中か
    pub fn melting(&self) -> bool { self.melt.is_some() }
    /// つまみの濃さ。楕円の真上で薄くしていくので、1コマで入れ替えたときの色の段差が出ない
    pub fn solid(&self) -> f32 { 1.0 - smooth(MELT_WAIT, MELT_WAIT + MELT, self.melt.unwrap_or(0.0)) }

    /// 箱の左上 ox, oy と、板のふくらみ（真ん中 pivot を中心に zoom 倍）から、つまみのガラスを組み立てる
    pub fn glass(&self, (ox, oy): (f32, f32), pivot: (f32, f32), zoom: f32, s: f32, ptr: Pointer) -> Option<Glass> {
        if !self.active { return None; }
        let size = self.bud.x.clamp(0.0, 1.15);
        if size < 0.02 { return None; }
        const OPTICS: f32 = 80.0 * 1.35 / 120.0;
        let p = self.press.x.clamp(-0.12, 1.15);
        let pc = self.press.x.clamp(0.0, 1.0);
        let [cy, tall] = self.row;
        let mut unit = tall / 80.0 * size;
        let mut hx = self.w.x * 0.5 * (1.0 + 0.12 * p) * size;
        let raw = tall * 0.5 * (1.0 + 0.35 * p) * size;
        let mut hy = raw;
        let mut cx = self.x.x;
        // 箱の縁より外へふくらませない。縮めた分だけ、光と曲がりも小さくする
        if let Some(([w, h], inset)) = self.frame {
            hy = hy.min(h * 0.5 - inset - (cy - h * 0.5).abs()).max(1.0);
            hx = hx.min(w * 0.5 - inset).max(hy);
            cx = cx.clamp(inset + hx, w - inset - hx);
            unit *= (hy / raw).min(1.0);
        }
        let squeeze = (hy / raw).min(1.0);
        unit *= zoom;
        let u = |px: f32| px * zoom / unit;
        let frost = 1.0 - pc;
        let clear = (pc / 0.4).clamp(0.0, 1.0) * pc;
        let reach = (tall * 0.55).clamp(24.0, 96.0);
        let mx = (pivot.0 + (ox + cx - pivot.0) * zoom) * s;
        let my = (pivot.1 + (oy + cy - pivot.1) * zoom) * s;
        let l = self.light.value(hx.max(hy));
        Some(Glass {
            at: [mx, my, unit * s, 1.0 / unit],
            size: [u(hx), u(hy), u(hx.min(hy) - 0.5), 0.0],
            bend: [lerp(6.0, 37.0, pc) * OPTICS * lerp(0.06, 1.0, pc) * squeeze, 0.12 * pc, 0.12 * pc, 1.6],
            blur: [lerp(0.35, 4.0, frost), lerp(2.2, 4.0, frost), 0.0, 1.0],
            tint: [self.color[0], self.color[1], self.color[2], frost],
            surface: [self.track[0], self.track[1], self.track[2], 1.0],
            depth: [lerp(80.0 * 0.42, 62.0 * OPTICS, pc), 0.35, 1.0, 1.0],
            rim: [0.55 * pc, 1.0, 0.02, 0.1 * pc],
            top: [0.3 * pc, 0.02 * pc, 0.08 * pc, 0.0],
            shadow: [0.12 * lerp(0.55, 1.0, pc) * pc, 34.0 * OPTICS * lerp(0.6, 1.0, pc), 22.0 * OPTICS * lerp(0.5, 1.0, pc), 0.0],
            line: [0.0; 4],
            aim: ptr.aim(mx, my, frost),
            mirror: [clear, 0.7 * clear, 0.58 * u(hx.min(hy).min(reach)), u(reach)],
            extra: [u(reach), 0.0, 0.0, 0.0],
            glow: [0.0, 0.0, 1.0, 0.0],
            press: [u(l[0]), u(l[1]), u(l[2]), l[3]],
            ..Default::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lens() -> Lens {
        let mut l = Lens::new([0.0; 3]);
        l.opts = vec![[50.0, 88.0], [140.0, 88.0]];
        l.row = [25.0, 37.0];
        l.settle();
        l
    }
    fn run(l: &mut Lens, t: f32) { for _ in 0..(t * 120.0) as u32 { l.step(1.0 / 120.0); } }

    #[test]
    fn 溝は真ん中と縁の明るさをそろえ下のバーはぼかさない() {
        for mut p in [tabbar(), tabs(), plate_for(crate::tree::Kind::Bar)] {
            p.rect = [0.0, 0.0, 320.0, 47.0];
            let g = p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
            assert!(g.mirror[0] == 0.0 && g.mirror[1] == 0.0 && g.rim[0] == 0.0, "縁だけが明るいと、真ん中に影が落ちて見える");
            assert!(g.shadow[3] == 1.0 && g.line[0] * g.at[2] <= 0.31, "縁の線は細い光");
            assert!(g.tint[3] > 0.6 && g.tint[0] > 0.08, "線がほぼ無いので、板の灰色で形を見せる");
        }
        assert_eq!(chosen([0.0, 0.0, 88.0, 37.0], 1.0).blur[2], 0.0);
    }
    #[test]
    fn アカウントのボタンは隣の溝と同じ濃さ() {
        let of = |mut p: Plate| { p.rect = [0.0, 0.0, 47.0, 47.0]; p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 }).tint };
        assert_eq!(of(acct()), of(plate_for(crate::tree::Kind::Bar)));
    }
    #[test]
    fn 色つきのボタンだけ横の縁も光る() {
        let mut p = plate_for(crate::tree::Kind::Button);
        p.rect = [0.0, 0.0, 320.0, 47.0];
        let mut g = p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
        assert!(g.rim[0] == 0.0 && g.shadow[3] == 1.0, "ふつうのボタンは上下の線だけ");
        tinted(&mut g, [0.0, 0.5, 1.0]);
        assert!(g.rim[0] > 0.5 && g.shadow[3] == 0.0);
    }
    #[test]
    fn 乗せてもつまみとの隙間はどの向きも同じ() {
        let mut p = plate_for(crate::tree::Kind::Bar);
        (p.even, p.rect) = (true, [0.0, 0.0, 320.0, 47.0]);
        for _ in 0..240 {
            p.step(true, 1.0 / 120.0);
            let g = p.glass(1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
            // つまみは溝の内側 5px から始まり、溝と同じ割合でふくらむ
            let (left, top) = (g.size[0] * g.at[2] - 155.0 * p.zoom(), g.size[1] * g.at[2] - 18.5 * p.zoom());
            assert!((left - top).abs() < 0.05 && left > 4.5, "{left} {top}");
        }
        assert!(p.zoom() > 1.02);
    }
    #[test]
    fn ふつうに押して離せばいつも元の所からすべる() {
        for held in [0.05, 0.13, 0.25] {
            let mut l = lens();
            l.down(1, 140.0, 25.0);
            l.drag_to(146.0);
            run(&mut l, held);
            assert!(l.up().is_none());
            l.select(1);
            run(&mut l, 0.02);
            assert!(l.x.x < 70.0, "{held} 秒押すと飛んだ：{}", l.x.x);
        }
    }
    #[test]
    fn 長く押すと押した所に出る() {
        let mut l = lens();
        l.down(1, 140.0, 25.0);
        run(&mut l, 0.5);
        assert!(l.apart && l.x.x == 140.0);
    }
    #[test]
    fn 選び直すとすべって着いて平らな板に戻る() {
        let mut l = lens();
        l.select(1);
        run(&mut l, 0.1);
        assert!(l.moving() && l.x.x > 50.0 && l.x.x < 140.0 && l.frost() < 1.0);
        run(&mut l, 4.0);
        assert!(!l.moving());
        assert_eq!(l.flat(), Some((140.0, 88.0, 1.0)));
    }
    #[test]
    fn 着いたあとは色が変わらない() {
        let mut l = lens();
        l.select(1);
        let at = |l: &Lens| l.glass((0.0, 0.0), (0.0, 0.0), 1.0, 1.0, Pointer { x: 0.0, y: 0.0, mix: 0.0 });
        while (l.x.x - 140.0).abs() > 2.0 { l.step(1.0 / 120.0); }
        run(&mut l, 0.12);
        while let Some(g) = at(&l) {
            assert!(g.tint[3] > 0.9 && g.glow[3] == 0.0, "止まったあとに色が動いた：{}", g.tint[3]);
            l.step(1.0 / 120.0);
        }
    }
    #[test]
    fn 透けた楕円へは1コマで入れ替えずに移す() {
        let mut l = lens();
        l.veil = true;
        l.select(1);
        let mut last = l.solid();
        for _ in 0..600 {
            l.step(1.0 / 120.0);
            if !l.moving() { break; }
            assert!(last - l.solid() < 0.05);
            assert!(!l.melting() || l.flat() == Some((140.0, 88.0, 1.0)));
            last = l.solid();
        }
        assert!(!l.moving() && last < 0.05);
        // 移している途中で選び直したら、つまみに戻ってすべる
        l.select(0);
        while !l.melting() { l.step(1.0 / 120.0); }
        run(&mut l, 0.5);
        l.select(1);
        assert!(l.moving() && !l.melting() && l.solid() == 1.0);
    }
    #[test]
    fn 引いて離すと近い方を返す() {
        let mut l = lens();
        l.down(0, 50.0, 25.0);
        l.drag_to(120.0);
        run(&mut l, 0.5);
        assert_eq!(l.up(), Some(1));
    }
    #[test]
    fn 長押しで出た芽は選ばれなければ引っこむ() {
        let mut l = lens();
        l.down(1, 140.0, 25.0);
        run(&mut l, 0.5);
        assert!(l.apart && l.light.glow.x > 0.9, "押しているあいだは、つまみ自体も灯る");
        l.up();
        l.cancel();
        run(&mut l, 3.0);
        assert!(!l.moving() && l.sel == 0);
    }
    #[test]
    fn ばねはコマの刻みが違っても同じ所に来る() {
        let (mut a, mut b) = (Spring::at(0.0), Spring::at(0.0));
        for _ in 0..30 { a.step(1.0, SLIDE, 0.01); }
        for _ in 0..10 { b.step(1.0, SLIDE, 0.03); }
        assert!((a.x - b.x).abs() < 1e-3);
    }
}
