//! ガラスの後ろの絵を用意する係。描いた絵を写し、ぼかすためにだんだん小さくしていく。
use super::draw::pass;
use super::{FORMAT, Gfx, Glass};
use wgpu::*;

/// ガラスの後ろをぼかすための、だんだん小さい写しの段数
const MIPS: u32 = 7;

/// 描いた絵と、そのだんだん小さい写し。binds[i] は i 段目だけ、all は全部の段を読む
pub(super) struct Picture { tex: Texture, pub mips: Vec<TextureView>, pub binds: Vec<BindGroup> }
/// scene に描き、ガラスの前に back へ写す。front はつまみが動くときと、ぼけながら消える物があるときだけ作る（ふだんは 20MB 以上節約できる）
pub(super) struct Target { pub scene: Picture, pub back: Picture, back_all: TextureView, pub front: Option<(Picture, BindGroup)>, pub plate: BindGroup, size: (u32, u32) }

impl Gfx {
    fn make_picture(&self, size: (u32, u32), mips_want: u32) -> (Picture, TextureView) {
        let levels = mips_want.min(size.0.min(size.1).ilog2() + 1);
        let tex = self.device.create_texture(&TextureDescriptor {
            label: Some("scene"), size: Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 },
            mip_level_count: levels, sample_count: 1, dimension: TextureDimension::D2, format: FORMAT,
            usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_SRC | TextureUsages::COPY_DST, view_formats: &[] });
        let mips: Vec<_> = (0..tex.mip_level_count()).map(|m| tex.create_view(&TextureViewDescriptor { base_mip_level: m, mip_level_count: Some(1), ..Default::default() })).collect();
        let all = tex.create_view(&Default::default());
        let binds = mips.iter().map(|v| self.bind_tex(v, v)).collect();
        (Picture { binds, mips, tex }, all)
    }
    pub(super) fn bind_tex(&self, back: &TextureView, near: &TextureView) -> BindGroup {
        self.device.create_bind_group(&BindGroupDescriptor { label: None, layout: &self.tex_layout, entries: &[
            BindGroupEntry { binding: 0, resource: BindingResource::TextureView(back) },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(near) },
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&self.sampler) },
        ] })
    }

    pub(super) fn fit(&mut self, size: (u32, u32), need_front: bool) {
        if self.target.as_ref().is_none_or(|t| t.size != size) {
            // scene は 0 段目しか読まないため mipmap を作らない（メモリと作成手間を減らす）
            let (scene, _) = self.make_picture(size, 1);
            let (back, back_all) = self.make_picture(size, MIPS);
            let plate = self.bind_tex(&back_all, &back_all);
            self.target = Some(Target { plate, scene, back, back_all, front: None, size });
            self.bg_cache.drop_all();
        }
        if need_front && self.target.as_ref().is_some_and(|t| t.front.is_none()) {
            let (front, front_all) = self.make_picture(size, MIPS);
            let lens = self.bind_tex(&front_all, &self.target.as_ref().unwrap().back_all);
            self.target.as_mut().unwrap().front = Some((front, lens));
        }
    }

    /// 絵を半分ずつ縮めていく。縮めるのはガラスが読む所だけ。画面全部を縮めると、その分むだになる
    pub(super) fn shrink(&self, enc: &mut CommandEncoder, pic: &Picture, size: (u32, u32), glasses: &[Glass]) {
        // 必要な最大段数より深い段の空パスは開かない
        let max_step = glasses.iter().map(Glass::steps).max().unwrap_or(0).min(pic.mips.len().saturating_sub(1));
        if max_step == 0 { return; }
        for i in 1..=max_step {
            let mut p = pass(enc, &pic.mips[i], LoadOp::Load);
            p.set_pipeline(&self.down);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, &pic.binds[i - 1], &[]);
            p.set_bind_group(2, &self.glass_bind, &[0]);
            let (w, h, k) = ((size.0 >> i).max(1), (size.1 >> i).max(1), (1u32 << i) as f32);
            for g in glasses {
                if i > g.steps() { continue; }
                // 縮めた絵は、読む点のとなりの粒とも混ざる。粒2つぶん広く用意する
                let r = g.reads();
                let (dx, dy) = (g.uv_off[2], g.uv_off[3]);
                let x0 = (((r[0].max(0.0) + dx) / k - 2.0).max(0.0) as u32).min(w - 1);
                let y0 = (((r[1].max(0.0) + dy) / k - 2.0).max(0.0) as u32).min(h - 1);
                let x1 = (((r[2].min(size.0 as f32) + dx) / k + 2.0).ceil().max(0.0) as u32).clamp(x0 + 1, w);
                let y1 = (((r[3].min(size.1 as f32) + dy) / k + 2.0).ceil().max(0.0) as u32).clamp(y0 + 1, h);
                p.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
                p.draw(0..3, 0..1);
            }
        }
    }

    /// 後ろの絵を to へ写す。ガラスが読む所と本体を描く所をまとめて写す（uv_off で空き領域へずらせる）
    pub(super) fn copy(&self, enc: &mut CommandEncoder, t: &Target, to: &Picture, glasses: &[Glass]) {
        for g in glasses {
            let r = g.copy_rect();
            let (x0, y0) = (r[0].clamp(0.0, t.size.0 as f32) as u32, r[1].clamp(0.0, t.size.1 as f32) as u32);
            let (x1, y1) = (r[2].ceil().clamp(0.0, t.size.0 as f32) as u32, r[3].ceil().clamp(0.0, t.size.1 as f32) as u32);
            if x1 <= x0 || y1 <= y0 { continue; }
            let dx = g.uv_off[2] as i32;
            let dy = g.uv_off[3] as i32;
            let dst_x = (x0 as i32 + dx).clamp(0, t.size.0 as i32) as u32;
            let dst_y = (y0 as i32 + dy).clamp(0, t.size.1 as i32) as u32;
            let src = TexelCopyTextureInfo { texture: &t.scene.tex, mip_level: 0, origin: Origin3d { x: x0, y: y0, z: 0 }, aspect: TextureAspect::All };
            let dst = TexelCopyTextureInfo { texture: &to.tex, mip_level: 0, origin: Origin3d { x: dst_x, y: dst_y, z: 0 }, aspect: TextureAspect::All };
            enc.copy_texture_to_texture(src, dst, Extent3d { width: x1 - x0, height: y1 - y0, depth_or_array_layers: 1 });
        }
    }
}

/// 各ガラスの back 領域（縮小ミップの余白込み）が互いに重ならないよう、64px 単位で空き場所へ配置する。
/// 0 番目のガラスは必ずオフセット (0, 0) のまま残す（blit(t.scene) がオフセット 0 を共有するため）。
pub(super) fn pack_glass_slots(glasses: &mut [Glass], size: (u32, u32)) -> bool {
    let (w, h) = (size.0 as i32, size.1 as i32);
    let mut placed: Vec<[i32; 4]> = Vec::with_capacity(glasses.len());
    for g in glasses.iter_mut() {
        let r = g.copy_rect();
        let x0 = r[0].clamp(0.0, size.0 as f32) as i32;
        let y0 = r[1].clamp(0.0, size.1 as f32) as i32;
        let x1 = r[2].ceil().clamp(0.0, size.0 as f32) as i32;
        let y1 = r[3].ceil().clamp(0.0, size.1 as f32) as i32;
        let pad = (2i32 << g.steps().min(6)).max(64);
        let fits = |dx: i32, dy: i32, placed: &[[i32; 4]]| -> bool {
            let (nx0, ny0, nx1, ny1) = (x0 + dx, y0 + dy, x1 + dx, y1 + dy);
            if nx0 < 0 || ny0 < 0 || nx1 > w || ny1 > h { return false; }
            !placed.iter().any(|p| nx0 - pad < p[2] && nx1 + pad > p[0] && ny0 - pad < p[3] && ny1 + pad > p[1])
        };
        let found = if fits(0, 0, &placed) {
            Some((0, 0))
        } else if placed.is_empty() {
            None
        } else {
            // 上端・下端のクランプ精度を保つため、まず横ずらし（dy=0）を探し、無ければ縦も探す
            let mut pick = None;
            'search: for dy_step in [0, 1, -1, 2, -2, 4, -4, 6, -6, 8, -8] {
                let dy = dy_step * 64;
                if y0 + dy < 0 || y1 + dy > h { continue; }
                let mut k = 1;
                while k * 64 < w {
                    for sgn in [1, -1] {
                        let dx = sgn * k * 64;
                        if fits(dx, dy, &placed) { pick = Some((dx, dy)); break 'search; }
                    }
                    k += 1;
                }
                if dy != 0 && fits(0, dy, &placed) { pick = Some((0, dy)); break 'search; }
            }
            pick
        };
        let Some((dx, dy)) = found else { return false };
        g.uv_off = [dx as f32 / size.0 as f32, dy as f32 / size.1 as f32, dx as f32, dy as f32];
        placed.push([x0 + dx - pad, y0 + dy - pad, x1 + dx + pad, y1 + dy + pad]);
    }
    true
}
