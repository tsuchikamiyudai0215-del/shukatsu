//! 描いた絵をファイルに書き出す係。計測と試しで使う。
use super::{FORMAT, Gfx};
use wgpu::*;

impl Gfx {
    /// 描き終わるまで待つ（計測と画像の書き出しで使う）
    pub fn wait(&self) { let _ = self.device.poll(PollType::Wait { submission_index: None, timeout: None }); }

    pub fn offscreen(&self, size: (u32, u32)) -> Texture {
        self.device.create_texture(&TextureDescriptor {
            label: None, size: Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 }, mip_level_count: 1, sample_count: 1,
            dimension: TextureDimension::D2, format: FORMAT, usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC, view_formats: &[] })
    }

    pub fn save(&self, tex: &Texture, path: &str) {
        let (w, h) = (tex.width(), tex.height());
        let row = (w * 4).next_multiple_of(COPY_BYTES_PER_ROW_ALIGNMENT);
        let buf = self.device.create_buffer(&BufferDescriptor { label: None, size: (row * h) as u64, usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ, mapped_at_creation: false });
        let mut enc = self.device.create_command_encoder(&Default::default());
        enc.copy_texture_to_buffer(tex.as_image_copy(), TexelCopyBufferInfo { buffer: &buf,
            layout: TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: None } }, tex.size());
        self.queue.submit([enc.finish()]);
        buf.map_async(MapMode::Read, .., |r| r.unwrap());
        self.wait();
        let data = buf.get_mapped_range(..).unwrap();
        let mut img = image::RgbaImage::new(w, h);
        for (x, y, px) in img.enumerate_pixels_mut() {
            let i = (y * row + x * 4) as usize;
            *px = image::Rgba([data[i + 2], data[i + 1], data[i], 255]);
        }
        img.save(path).expect("画像を書き出せません");
    }
}
