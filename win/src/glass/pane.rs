//! 動かない板（曇った板・カード・バーの楕円）と、スイッチのつまみ。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI の書き写し。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
use super::{HAIR, HAIR_DEPTH, Pointer};
use crate::gfx::Glass;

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
/// ぼけながら消える物の範囲と、ぼけの広さ blur（CSS の px）。影とにじみが届く所まで広げておく
pub fn haze(rect: [f32; 4], blur: f32, s: f32) -> Glass {
    let [x, y, w, h] = rect;
    let more = 40.0 + 2.5 * blur;
    Glass {
        at: [(x + w * 0.5) * s, (y + h * 0.5) * s, s, 1.0],
        size: [w * 0.5 + more, h * 0.5 + more, 0.0, 0.0],
        blur: [0.0, 0.0, blur, 1.0],
        depth: [1.0; 4],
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
