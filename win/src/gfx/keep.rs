//! 前のコマの絵を使い回すための控え。ガラスのほかが変わっていなければ、変わったガラスの所だけを描き直せる。
use super::{Glass, Pic, Scene, Step};
use crate::text::Placed;
use std::ops::Range;

/// 画面の大きさ・絵の番号のいつのもの・書体の版・画像の数
pub(super) type Meta = ((u32, u32), usize, u64, usize);

#[derive(Clone, PartialEq, Eq)]
enum StepSig { Draw(Range<u32>, Range<u32>, Range<usize>), Glass(Range<usize>) }

/// 各ガラス領域に重なって描き直す必要がある上層 Draw（事前計算済み）
pub(super) struct Overlay { pub step_idx: usize, pub draw_shapes: bool, pub draw_pics: bool, pub text_layer: Option<usize> }

/// 重ならない複数のガラスがある通常画面で、t.scene と t.back（ミップ込み）を使い回すための控え
#[derive(Default)]
pub(super) struct BgCache {
    valid: bool,
    meta: Meta,
    steps: Vec<StepSig>,
    shapes: Vec<u8>,
    pic_ids: Vec<u16>,
    pic_data: Vec<u8>,
    texts: Vec<Placed>,
    /// 各ガラスのコピー範囲と縮小段数（t.back がそのまま使えるかの判定）
    glasses: Vec<([u32; 4], usize)>,
    /// t.scene 作成時に描かれたガラスの生バイト（これと完全一致するガラスは再描画すら省ける）
    scene_glasses: Vec<Glass>,
    /// 各ガラスの UV オフセット（aim_only 時に pack_glass_slots を省く）
    uv_offs: Vec<[f32; 4]>,
    /// 各ガラスの quad_bounds 上に重なる上層ステップ一覧（毎コマの交差走査を省く）
    overlays: Vec<Vec<Overlay>>,
}

impl BgCache {
    pub fn drop_all(&mut self) { self.valid = false; }
    /// 光の向きだけが変わったコマで、ガラスの置き場所をそのまま使えるか
    pub fn same_place(&self, meta: Meta, glasses: usize) -> bool { self.valid && self.meta == meta && self.uv_offs.len() == glasses }
    pub fn uv_offs(&self) -> &[[f32; 4]] { &self.uv_offs }
    /// 控えを作ったときから、ガラスのほかが変わっていないか
    pub fn fits(&self, meta: Meta, scene: &Scene, pics: &[Pic], glasses: &[Glass]) -> bool {
        self.valid
            && self.meta == meta
            && self.steps.len() == scene.steps.len()
            && self.steps.iter().zip(&scene.steps).all(|(c, st)| match (c, st) {
                (StepSig::Draw(sa, sc, sb), Step::Draw { shapes, pics, texts }) => sa == shapes && sc == pics && sb == texts,
                (StepSig::Glass(sr), Step::Glass(r)) => sr == r,
                _ => false,
            })
            && self.shapes.as_slice() == bytemuck::cast_slice::<_, u8>(&scene.shapes)
            && self.pic_ids.len() == scene.pics.len()
            && self.pic_ids.iter().zip(&scene.pics).all(|(a, b)| *a == b.0)
            && self.pic_data.as_slice() == bytemuck::cast_slice::<_, u8>(pics)
            && self.texts.len() == scene.texts.len()
            && self.texts.iter().zip(&scene.texts).all(|(a, b)| a.same(b))
            && self.glasses.len() == glasses.len()
            && self.glasses.iter().zip(glasses).all(|(c, g)| c.0 == g.copy_rect().map(f32::to_bits) && c.1 == g.steps())
    }
    /// いま描いた画面を控える
    pub fn keep(&mut self, meta: Meta, scene: &Scene, pics: &[Pic], glasses: &[Glass]) {
        self.meta = meta;
        self.steps.clear();
        for st in &scene.steps {
            match st {
                Step::Draw { shapes, pics, texts } => self.steps.push(StepSig::Draw(shapes.clone(), pics.clone(), texts.clone())),
                Step::Glass(r) => self.steps.push(StepSig::Glass(r.clone())),
                Step::Lens { .. } | Step::Hold(_) | Step::Haze(_) => {}
            }
        }
        self.shapes.clear();
        self.shapes.extend_from_slice(bytemuck::cast_slice(&scene.shapes));
        self.pic_ids.clear();
        self.pic_ids.extend(scene.pics.iter().map(|p| p.0));
        self.pic_data.clear();
        self.pic_data.extend_from_slice(bytemuck::cast_slice(pics));
        self.texts.clear();
        self.texts.extend_from_slice(&scene.texts);
        self.glasses.clear();
        self.glasses.extend(glasses.iter().map(|g| (g.copy_rect().map(f32::to_bits), g.steps())));
        self.scene_glasses.clear();
        self.scene_glasses.extend_from_slice(glasses);
        self.uv_offs.clear();
        self.uv_offs.extend(glasses.iter().map(|g| g.uv_off));
        self.find_overlays(scene, glasses);
        self.valid = true;
    }
    /// このガラスを、控えを作ったときのまま使えるか
    pub fn unchanged(&self, i: usize, g: &Glass) -> bool { bytemuck::bytes_of(g) == bytemuck::bytes_of(&self.scene_glasses[i]) }
    pub fn overlays(&self, i: usize) -> &[Overlay] { &self.overlays[i] }
    /// 各ガラス領域に重なる上層ステップだけ事前に洗い出しておく
    fn find_overlays(&mut self, scene: &Scene, glasses: &[Glass]) {
        let mut layer_of: Vec<Option<usize>> = Vec::with_capacity(scene.steps.len());
        let mut li = 0usize;
        for st in &scene.steps {
            match st {
                Step::Draw { texts: b, .. } if !b.is_empty() => { layer_of.push(Some(li)); li += 1; }
                _ => layer_of.push(None),
            }
        }
        self.overlays.clear();
        self.overlays.resize_with(glasses.len(), Vec::new);
        for (idx, st) in scene.steps.iter().enumerate() {
            let Step::Glass(r) = st else { continue };
            for gi in r.clone() {
                let q = glasses[gi].quad_bounds();
                for j in (idx + 1)..scene.steps.len() {
                    if let Some(o) = overlay(scene, j, layer_of[j], q) { self.overlays[gi].push(o); }
                }
            }
        }
    }
}
/// j 番目の段が、範囲 q（左, 上, 右, 下）に描くもの。何も描かなければ None
fn overlay(scene: &Scene, j: usize, layer: Option<usize>, q: [f32; 4]) -> Option<Overlay> {
    let Step::Draw { shapes: a, pics: c, texts: b } = &scene.steps[j] else { return None };
    let draw_shapes = !a.is_empty() && scene.shapes[a.start as usize..a.end as usize].iter().any(|s| {
        let pad = if s.shadow[0] > 0.0 { s.shadow[0] * 3.0 + s.shadow[1].abs() } else { 0.0 };
        let sx0 = (s.rect[0] - pad).max(s.clip[0]);
        let sy0 = (s.rect[1] - pad).max(s.clip[1]);
        let sx1 = (s.rect[0] + s.rect[2] + pad).min(s.clip[2]);
        let sy1 = (s.rect[1] + s.rect[3] + pad).min(s.clip[3]);
        sx1 > q[0] && sx0 < q[2] && sy1 > q[1] && sy0 < q[3]
    });
    let draw_pics = !c.is_empty() && scene.pics[c.start as usize..c.end as usize].iter().any(|(_, pic)| {
        pic.rect[0] + pic.rect[2] > q[0] && pic.rect[0] < q[2] && pic.rect[1] + pic.rect[3] > q[1] && pic.rect[1] < q[3]
    });
    let text_layer = layer.filter(|_| {
        scene.boxes[b.clone()].iter().zip(&scene.texts[b.clone()]).any(|(bx, tx)| {
            bx[2].min(tx.clip[2]) > q[0] && bx[0].max(tx.clip[0]) < q[2] && bx[3].min(tx.clip[3]) > q[1] && bx[1].max(tx.clip[1]) < q[3]
        })
    });
    (draw_shapes || draw_pics || text_layer.is_some()).then_some(Overlay { step_idx: j, draw_shapes, draw_pics, text_layer })
}
