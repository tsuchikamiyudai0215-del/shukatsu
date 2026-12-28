//! ガラスの動きと、シェーダーに渡す値。
//! MIT License — Copyright (c) 2026 Bilal Abdullah Gürşen。全文は同じフォルダの LICENSE にある。
//! Liquid Glass UI（https://github.com/bilalgursen/liquid-glass）の engine.ts・glass-layer.tsx・glass-tabs.tsx から、
//! ばね・光・板（Plate）・すべるつまみ（Lens）を書き写したもの。数字は元のまま。変えると手ざわりが変わるので、勘で直さない。
//! 長さは CSS の px で考え、シェーダーへ渡すときに画面の点へ直す。
//!   spring.rs  ばね
//!   light.rs   押した光
//!   plate.rs   ふくらむ板（バー・区分・ボタン）
//!   pane.rs    動かない板（曇った板・カード・楕円）と、スイッチのつまみ
//!   lens.rs    すべるつまみ（タブ・チップ）。動きは lens.rs、見え方（濃さとガラスの値）は lens/look.rs
mod lens;
mod light;
mod pane;
mod plate;
mod spring;

pub use lens::Lens;
pub use pane::{BADGE, MENU, PANE, TOAST, card, chosen, haze, knob, pane, tinted};
pub use plate::{Plate, acct, plate_for, tabbar, tabs};
pub use spring::Spring;

pub fn lerp(a: f32, b: f32, t: f32) -> f32 { a + (b - a) * t }
fn smooth(a: f32, b: f32, x: f32) -> f32 { let t = ((x - a) / (b - a)).clamp(0.0, 1.0); t * t * (3.0 - 2.0 * t) }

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

/// 縁の線の濃さと、内側へ薄れる深さ（px）。タイル・カード・板・ボタンのどれも同じで、iPhone の部品と同じく、ほぼ見えないくらいにする：上下の辺だけの細い光で、角を回りながらゆっくり消えて、左右には出ない。
/// まわりを映す帯（band）と縁の光は、縁だけが明るくなって枠に見えるので、線を持つ板では使わない。
/// 線の光の量は「濃さ×深さ」で決まり、app.css の --hair（太さ 0.35px・白 30%）と同じにしてある。深くすると、線が内側ににじんで太く見える
pub const HAIR: f32 = 0.8;
const HAIR_DEPTH: f32 = 0.13;
