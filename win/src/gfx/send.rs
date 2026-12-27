//! 四角・ガラス・画像の値を GPU へ渡す係。前のコマと同じ値は送り直さない。
use super::back::pack_glass_slots;
use super::{Art, Gfx, Glass, Pic, Scene, Shape};
use wgpu::*;

/// GPU の入れ物に入れる。前に入れた値（last）と同じなら何もしない。入れ物が足りないときは、先に grown で広げておく
fn write(queue: &Queue, buf: &Buffer, last: &mut Vec<u8>, bytes: &[u8]) {
    if last.as_slice() == bytes { return; }
    queue.write_buffer(buf, 0, bytes);
    last.clear();
    last.extend_from_slice(bytes);
}
/// 足りなければ倍の大きさで作り直した入れ物を返す
fn grown(device: &Device, buf: &Buffer, need: u64, usage: BufferUsages) -> Option<Buffer> {
    (need > buf.size()).then(|| device.create_buffer(&BufferDescriptor { label: None, size: need * 2, usage: usage | BufferUsages::COPY_DST, mapped_at_creation: false }))
}
/// ガラス1枚分ずつ読めるようにした入れ物の口
pub(super) fn glass_bind(device: &Device, layout: &BindGroupLayout, buffer: &Buffer) -> BindGroup {
    device.create_bind_group(&BindGroupDescriptor { label: None, layout, entries: &[BindGroupEntry { binding: 0,
        resource: BindingResource::Buffer(BufferBinding { buffer, offset: 0, size: std::num::NonZeroU64::new(size_of::<Glass>() as u64) }) }] })
}

impl Gfx {
    pub(super) fn send_globals(&mut self, size: (u32, u32), scale: f32) {
        let data = [size.0 as f32, size.1 as f32, 0.0, scale];
        let bits = data.map(f32::to_bits);
        if bits == self.last_globals { return; }
        self.queue.write_buffer(&self.globals, 0, bytemuck::cast_slice(&data));
        self.last_globals = bits;
    }
    /// 重なる複数ガラスを back 内の 64px 揃えの空き領域へずらして配置できるか試す（追加 VRAM ゼロで全ガラスのミップを保持）
    pub(super) fn place_glasses(&mut self, scene: &Scene, size: (u32, u32), has_lens: bool, fast_aim: bool) -> bool {
        self.glass_scratch.clear();
        self.glass_scratch.extend_from_slice(&scene.glasses);
        if fast_aim {
            for (g, off) in self.glass_scratch.iter_mut().zip(self.bg_cache.uv_offs()) { g.uv_off = *off; }
            return true;
        }
        let ok = !has_lens && !self.glass_scratch.is_empty() && pack_glass_slots(&mut self.glass_scratch, size);
        if !ok { for g in &mut self.glass_scratch { g.uv_off = [0.0; 4]; } }
        ok
    }
    pub(super) fn send_glasses(&mut self) {
        if self.glass_scratch.is_empty() { return; }
        let bytes: &[u8] = bytemuck::cast_slice(&self.glass_scratch);
        if let Some(b) = grown(&self.device, &self.glass_buf, bytes.len() as u64, BufferUsages::UNIFORM) {
            self.glass_buf = b;
            self.glass_bind = glass_bind(&self.device, &self.glass_layout, &self.glass_buf);
            self.last_glasses.clear();
        }
        write(&self.queue, &self.glass_buf, &mut self.last_glasses, bytes);
    }
    pub(super) fn send_shapes(&mut self, scene: &Scene, size: (u32, u32), has_lens: bool) {
        // つまみの下地塗り（画面全体ではなく読む範囲だけ塗る）を末尾 1 件に置けるよう余裕を見る
        let count = scene.shapes.len() + has_lens as usize;
        if count == 0 { return; }
        if let Some(b) = grown(&self.device, &self.inst, (count * size_of::<Shape>()) as u64, BufferUsages::VERTEX) {
            self.inst = b;
            self.last_shapes.clear();
        }
        // 末尾に下地を足すコマは控えと形が違うので、控えを捨てて必ず送る
        if has_lens { self.last_shapes.clear(); }
        if !scene.shapes.is_empty() {
            let bytes: &[u8] = bytemuck::cast_slice(&scene.shapes);
            if has_lens { self.queue.write_buffer(&self.inst, 0, bytes); } else { write(&self.queue, &self.inst, &mut self.last_shapes, bytes); }
        }
        if !has_lens { return; }
        let all = [0.0, 0.0, size.0 as f32, size.1 as f32];
        let ground = [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0];
        let clear = Shape { rect: all, clip: all, c0: ground, c1: ground, shape: [0.0, 2.0, 0.0, 0.0], edge: [0.0; 4], shadow: [0.0; 4], glow: [0.0; 4], more: [0.0, 1.0, 0.0, 0.0] };
        self.queue.write_buffer(&self.inst, (scene.shapes.len() * size_of::<Shape>()) as u64, bytemuck::bytes_of(&clear));
    }
    pub(super) fn send_pics(&mut self, scene: &Scene) {
        self.pic_scratch.clear();
        if scene.pics.is_empty() { return; }
        if let Some(b) = grown(&self.device, &self.pic_buf, (scene.pics.len() * size_of::<Pic>()) as u64, BufferUsages::VERTEX) {
            self.pic_buf = b;
            self.last_pics.clear();
        }
        self.pic_scratch.extend(scene.pics.iter().map(|p| p.1));
        write(&self.queue, &self.pic_buf, &mut self.last_pics, bytemuck::cast_slice(&self.pic_scratch));
    }
    /// 初めて出す画像を GPU に渡す
    pub(super) fn load_pics(&mut self, scene: &Scene, art: &Art) {
        for (id, p) in &scene.pics {
            let key = (*id, p.more[3] as u16);
            if !self.pics.contains_key(&key) && let Some(i) = art.pics.get(*id as usize) {
                // 倍率を何度も変えると写しがたまる。描くたびに要る分は作り直せるので、多すぎたら捨てる
                if self.pics.len() > 600 { self.pics.clear(); }
                let b = self.upload(i, key.1);
                self.pics.insert(key, b);
            }
        }
    }
    /// 画像を、画面に出す幅ちょうどに縮めて GPU に渡す。半分ずつ縮めた写しを混ぜると、小さいロゴの文字がぼやける
    fn upload(&self, i: &image::RgbaImage, wide: u16) -> BindGroup {
        let (iw, ih) = i.dimensions();
        let (w, h) = if wide == 0 || wide as u32 >= iw { (iw, ih) } else { (wide as u32, ((ih * wide as u32) as f32 / iw as f32).round().max(1.0) as u32) };
        let tex = self.device.create_texture(&TextureDescriptor { label: Some("picture"), size: Extent3d { width: w, height: h, depth_or_array_layers: 1 }, mip_level_count: 1, sample_count: 1,
            dimension: TextureDimension::D2, format: TextureFormat::Rgba8Unorm, usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST, view_formats: &[] });
        // 透けた所の色が縁ににじまないように、先に濃さをかけておく
        let mut now = i.clone();
        for p in now.pixels_mut() { let a = p.0[3] as u32; for c in &mut p.0[..3] { *c = ((*c as u32 * a + 127) / 255) as u8; } }
        if (w, h) != (iw, ih) { now = image::imageops::resize(&now, w, h, image::imageops::FilterType::Lanczos3); }
        self.queue.write_texture(TexelCopyTextureInfo { texture: &tex, mip_level: 0, origin: Origin3d::ZERO, aspect: TextureAspect::All }, &now,
            TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 4), rows_per_image: None }, Extent3d { width: w, height: h, depth_or_array_layers: 1 });
        let view = tex.create_view(&Default::default());
        self.bind_tex(&view, &view)
    }
}
