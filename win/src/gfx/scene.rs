//! 描いてもらう1画面分の形。組み立てるのは paint。
use crate::text::Placed;
use bytemuck::{Pod, Zeroable};
use std::ops::Range;
use std::sync::Arc;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Shape {
    pub rect: [f32; 4],
    pub clip: [f32; 4],
    pub c0: [f32; 4],
    pub c1: [f32; 4],
    pub shape: [f32; 4],
    pub edge: [f32; 4],
    pub shadow: [f32; 4],
    pub glow: [f32; 4],
    pub more: [f32; 4],
}
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default)]
/// 中身の意味は glass/glass.wgsl の Glass にある。組み立ては glass::plate などがする
pub struct Glass {
    pub at: [f32; 4], pub size: [f32; 4], pub bend: [f32; 4], pub blur: [f32; 4], pub tint: [f32; 4], pub surface: [f32; 4],
    pub depth: [f32; 4], pub rim: [f32; 4], pub top: [f32; 4], pub shadow: [f32; 4], pub line: [f32; 4], pub aim: [f32; 4],
    pub mirror: [f32; 4], pub extra: [f32; 4], pub glow: [f32; 4], pub press: [f32; 4],
    pub fade: [f32; 4], pub clip: [f32; 4],
    /// back テクスチャ内でのずらし量（UV 単位 x, y、ピクセル単位 dx, dy）
    pub uv_off: [f32; 4],
    /// 256バイトの倍数にそろえるための空き
    pub rest: [[f32; 4]; 13],
}
impl Glass {
    /// 縮めた絵を何段使うか。ぼかしも映り込みも無いガラスは、縁のにじみの分だけでよい
    pub(super) fn steps(&self) -> usize {
        // glass.wgsl が読む段と同じ式。すりガラスは広がりから、映り込みは柔らかさから決まる
        let s = self.at[2];
        let frost = if self.blur[2] > 0.0 { (self.blur[2] * self.depth[2].max(1.0) * 0.8 * s).max(1.0).log2() } else { 0.0 };
        let mirror = if self.mirror[0] + self.mirror[1] > 0.0 { (self.extra[0] * s).max(1.0).log2() } else { 0.0 };
        let edge = if self.blur[0].max(self.blur[1]) > 0.0 { 3.0 } else { 0.0 };
        frost.max(mirror).max(edge).ceil() as usize
    }
    /// 後ろを読む範囲（左, 上, 右, 下）。ぼかしと映り込みが届く所まで
    pub(super) fn reads(&self) -> [f32; 4] {
        let m = (self.blur[2] * 4.0).max(self.mirror[3] * 4.0).max(self.bend[0]) * self.at[2] + 24.0;
        let (w, h) = (self.size[0].max(self.fade[1] + self.fade[2]) * self.at[2] + m, self.size[1] * self.at[2] + m);
        [self.at[0] - w, self.at[1] - h, self.at[0] + w, self.at[1] + h]
    }
    /// ガラス本体と影が描き込む範囲（glass.wgsl の quad と同じ式に少し余裕を足したもの）
    pub(super) fn quad_bounds(&self) -> [f32; 4] {
        let m = 4.0 + if self.shadow[0] > 0.0 { self.shadow[1] * 1.5 + self.shadow[2] * 1.6 } else { 0.0 };
        let hx = (self.size[0].max(self.fade[1] + self.fade[2]) + m) * self.at[2] + 2.0;
        let hy = (self.size[1] + m) * self.at[2] + 2.0;
        [self.at[0] - hx, self.at[1] - hy, self.at[0] + hx, self.at[1] + hy]
    }
    /// back へ写しておく範囲（後ろを読む範囲と、描き直すときに元へ戻す範囲の両方を含む）
    pub(super) fn copy_rect(&self) -> [f32; 4] {
        let (a, b) = (self.reads(), self.quad_bounds());
        [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
    }
}

/// 画像1枚の置き場所
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Pic {
    pub rect: [f32; 4],
    pub clip: [f32; 4],
    /// 切り抜く形（左, 上, 幅, 高さ）
    pub hole: [f32; 4],
    /// 濃さ, 色を抜く割合, 切り抜く形の角の丸み, 縮めておく幅（点の数。0 ならそのまま）
    pub more: [f32; 4],
}
/// 番号で引く絵。画面のコードを読み直すと番号が振り直されるので、いつのものかの印を付けておく
pub struct Art { pub era: usize, pub icons: Vec<String>, pub pics: Vec<Arc<image::RgbaImage>> }

/// 重なりの1段
pub enum Step {
    /// 四角・画像・文字の順に、その上へ描く
    Draw { shapes: Range<u32>, pics: Range<u32>, texts: Range<usize> },
    /// ここまでの絵を写して、それを曲げて見せる
    Glass(Range<usize>),
    /// すべるつまみ。画面ではなく、ここで渡す四角と文字（選んだ色の文字）を曲げて見せる
    Lens { shapes: Range<u32>, texts: Range<usize>, glass: usize },
    /// ここまでの絵を控える。番号のガラスは、範囲とぼけの広さだけを持つ
    Hold(usize),
    /// 控えたあとに描いた物だけをぼかす（CSS の filter:blur）
    Haze(usize),
}
impl Step {
    /// 写しをもう1枚（front）使う段か
    pub(super) fn wants_front(&self) -> bool { matches!(self, Step::Lens { .. } | Step::Hold(_)) }
}
#[derive(Default)]
pub struct Scene {
    pub shapes: Vec<Shape>,
    pub texts: Vec<Placed>,
    /// 文字が占める四角（左, 上, 右, 下）
    pub boxes: Vec<[f32; 4]>,
    pub glasses: Vec<Glass>,
    /// 画像の番号と置き場所
    pub pics: Vec<(u16, Pic)>,
    pub steps: Vec<Step>,
    /// 直前の paint と同じ Scene に対し、ガラスの光の向き（aim）だけを更新したか
    pub aim_only: bool,
    /// この Scene を組み立てたときの版番号（別の Scene との取り違えを防ぐ）
    pub ver: u64,
}
impl Scene {
    pub fn clear(&mut self) { self.shapes.clear(); self.texts.clear(); self.boxes.clear(); self.glasses.clear(); self.pics.clear(); self.steps.clear(); self.aim_only = false; }
}
