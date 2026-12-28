//! 描く係。値はもう GPU に渡してあるので、重なりの順に「描け」と言うだけにする。
use super::{Gfx, Glass, Scene, Step};
use std::ops::Range;
use wgpu::*;

/// 画面の地の色
const GROUND: Color = Color { r: 5.0 / 255.0, g: 5.0 / 255.0, b: 5.0 / 255.0, a: 1.0 };

pub(super) fn pass<'a>(enc: &'a mut CommandEncoder, view: &TextureView, load: LoadOp<Color>) -> RenderPass<'a> {
    enc.begin_render_pass(&RenderPassDescriptor {
        color_attachments: &[Some(RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: Operations { load, store: StoreOp::Store } })],
        ..Default::default()
    })
}
/// 描く所を、範囲 r（左, 上, 右, 下）だけに絞る
fn scissor(p: &mut RenderPass, r: [f32; 4], size: (u32, u32)) {
    let x0 = (r[0].floor().clamp(0.0, size.0 as f32) as u32).min(size.0.saturating_sub(1));
    let y0 = (r[1].floor().clamp(0.0, size.1 as f32) as u32).min(size.1.saturating_sub(1));
    let x1 = (r[2].ceil().clamp(0.0, size.0 as f32) as u32).clamp(x0 + 1, size.0);
    let y1 = (r[3].ceil().clamp(0.0, size.1 as f32) as u32).clamp(y0 + 1, size.1);
    p.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
}

impl Gfx {
    fn shapes(&self, p: &mut RenderPass, r: &Range<u32>) {
        if r.is_empty() { return; }
        p.set_pipeline(&self.shape);
        p.set_bind_group(0, &self.globals_bind, &[]);
        p.set_vertex_buffer(0, self.inst.slice(..));
        p.draw(0..4, r.clone());
    }
    fn pics(&self, p: &mut RenderPass, scene: &Scene, r: &Range<u32>) {
        for i in r.clone() {
            let (id, pic) = &scene.pics[i as usize];
            let Some(b) = self.pics.get(&(*id, pic.more[3] as u16)) else { continue };
            p.set_pipeline(&self.picture);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, b, &[]);
            p.set_vertex_buffer(0, self.pic_buf.slice(..));
            p.draw(0..4, i..i + 1);
        }
    }
    /// 用意してある n 段目の文字
    fn words(&self, p: &mut RenderPass, n: usize) { self.layers[n].render(&self.atlas, &self.viewport, p).unwrap(); }
    fn glass(&self, p: &mut RenderPass, look: &RenderPipeline, back: &BindGroup, r: Range<usize>) {
        for i in r {
            p.set_pipeline(look);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, back, &[]);
            p.set_bind_group(2, &self.glass_bind, &[(i * size_of::<Glass>()) as u32]);
            p.draw(0..4, 0..1);
        }
    }
    /// 絵を等倍で写す。glass 番のガラスのずらし量だけ、読む場所をずらす。0 番のずらし量は必ず 0 なので、そのまま写すときは 0 を渡す
    fn blit(&self, p: &mut RenderPass, from: &BindGroup, glass: usize) {
        p.set_pipeline(&self.blit);
        p.set_bind_group(0, &self.globals_bind, &[]);
        p.set_bind_group(1, from, &[]);
        p.set_bind_group(2, &self.glass_bind, &[(glass * size_of::<Glass>()) as u32]);
        p.draw(0..3, 0..1);
    }

    /// 控えの絵を出して、変わったガラスの所だけを描き直す
    pub(super) fn redraw_glasses(&mut self, enc: &mut CommandEncoder, out: &TextureView, size: (u32, u32), scene: &Scene) {
        let mut redrew = std::mem::take(&mut self.redrew_scratch);
        redrew.clear();
        let t = self.target.as_ref().unwrap();
        let mut p = pass(enc, out, LoadOp::DontCare(unsafe { LoadOpDontCare::enabled() }));
        self.blit(&mut p, &t.scene.binds[0], 0);
        for st in &scene.steps {
            let Step::Glass(r) = st else { continue };
            for gi in r.clone() {
                let g = &self.glass_scratch[gi];
                let q = g.quad_bounds();
                let overlapped = redrew.iter().any(|p| p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1]);
                if self.bg_cache.unchanged(gi, g) && !overlapped { continue; }
                // 描き直したばかりのガラスの中に乗っているもの（下のバーの楕円）は、背景を戻さず上に重ねる。
                // 控えの背景は前のコマの光を含むので、戻すと楕円のまわりだけ古い光が残る
                let inside = g.fade[0] >= 1.0 && redrew.iter().any(|p| p[0] <= q[0] && p[1] <= q[1] && p[2] >= q[2] && p[3] >= q[3]);
                redrew.push(q);
                scissor(&mut p, q, size);
                // t.back の 0 段目（uv_off のずらし込み）からガラスの下の背景を戻し、新しいガラスと事前計算した上層だけ描き直す
                if !inside { self.blit(&mut p, &t.back.binds[0], gi); }
                self.glass(&mut p, &self.glass, &t.plate, gi..gi + 1);
                for ov in self.bg_cache.overlays(gi) {
                    let Step::Draw { shapes, pics, .. } = &scene.steps[ov.step_idx] else { continue };
                    if ov.draw_shapes { self.shapes(&mut p, shapes); }
                    if ov.draw_pics { self.pics(&mut p, scene, pics); }
                    if let Some(k) = ov.text_layer { self.words(&mut p, k); }
                }
            }
        }
        drop(p);
        self.redrew_scratch = redrew;
    }

    /// はじめから全部を描く
    pub(super) fn draw_all(&self, enc: &mut CommandEncoder, out: &TextureView, size: (u32, u32), scene: &Scene) {
        let t = self.target.as_ref().unwrap();
        // 文字は、用意した段の順に使う
        let mut n = 0;
        let mut words = |p: &mut RenderPass, r: &Range<usize>| if !r.is_empty() { self.words(p, n); n += 1; };
        // 続けて描ける段は、1つの「描く区切り」にまとめる。区切りを開け閉めするたびに GPU が待つため
        let mut at = 0;
        let mut first = true;
        while at < scene.steps.len() || first {
            // 後ろを写して縮めるのは、描く区切りの外でしかできない
            let glasses = match scene.steps.get(at) {
                Some(Step::Glass(r)) => {
                    let list = &self.glass_scratch[r.clone()];
                    self.copy(enc, t, &t.back, list);
                    self.shrink(enc, &t.back, size, list);
                    Some((&self.glass, r.clone(), &t.plate))
                }
                Some(Step::Hold(g)) => {
                    let one = &self.glass_scratch[*g..*g + 1];
                    let (front, _) = t.front.as_ref().unwrap();
                    self.copy(enc, t, front, one);
                    self.shrink(enc, front, size, one);
                    at += 1;
                    None
                }
                Some(Step::Haze(g)) => {
                    let one = &self.glass_scratch[*g..*g + 1];
                    self.copy(enc, t, &t.back, one);
                    self.shrink(enc, &t.back, size, one);
                    Some((&self.haze, *g..*g + 1, &t.front.as_ref().unwrap().1))
                }
                Some(Step::Lens { shapes, texts, glass: g }) => {
                    let one = &self.glass_scratch[*g..*g + 1];
                    let (front, lens_bind) = t.front.as_ref().unwrap();
                    self.copy(enc, t, &t.back, one);
                    self.shrink(enc, &t.back, size, one);
                    // front の画面全体（約 20MB）を毎コマ消さず、つまみが読む範囲（縮小の余白込み）だけを地色で塗る
                    let r = one[0].reads();
                    let mut p = pass(enc, &front.mips[0], LoadOp::Load);
                    scissor(&mut p, [r[0] - 64.0, r[1] - 64.0, r[2] + 64.0, r[3] + 64.0], size);
                    let ground = scene.shapes.len() as u32;
                    self.shapes(&mut p, &(ground..ground + 1));
                    self.shapes(&mut p, shapes);
                    words(&mut p, texts);
                    drop(p);
                    self.shrink(enc, front, size, one);
                    Some((&self.glass, *g..*g + 1, lens_bind))
                }
                _ => None,
            };
            let mut p = pass(enc, &t.scene.mips[0], if first { LoadOp::Clear(GROUND) } else { LoadOp::Load });
            first = false;
            if let Some((look, r, back)) = glasses { self.glass(&mut p, look, back, r); at += 1; }
            while let Some(Step::Draw { shapes, pics, texts }) = scene.steps.get(at) {
                self.shapes(&mut p, shapes);
                self.pics(&mut p, scene, pics);
                words(&mut p, texts);
                at += 1;
            }
        }
        // 写すと画面の全画素を上書きするため、直前のクリア（20MB 書込み）を省く
        let mut p = pass(enc, out, LoadOp::DontCare(unsafe { LoadOpDontCare::enabled() }));
        self.blit(&mut p, &t.scene.binds[0], 0);
    }
}
