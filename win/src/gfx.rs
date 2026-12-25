//! GPU に描く係。何をどこに置くかは知らず、渡された1画面分（Scene）を描くだけにする。
use crate::text::{Placed, Texts, color};
use bytemuck::{Pod, Zeroable};
use glyphon::{Cache, ColorMode, Resolution, SwashCache, TextArea, TextAtlas, TextBounds, TextRenderer, Viewport};
use wgpu::*;

/// 色を直線に直さずに混ぜる形式。CSS と同じ混ざり方になる
pub const FORMAT: TextureFormat = TextureFormat::Bgra8Unorm;
/// ガラスの後ろをぼかすための、だんだん小さい写しの段数
const MIPS: u32 = 7;
/// 1枚の画面に出すガラスの数の上限（板3・つまみ3・検索の板1）
const GLASSES: u64 = 8;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub struct Shape {
    pub rect: [f32; 4],
    pub clip: [f32; 4],
    pub c0: [f32; 4],
    pub c1: [f32; 4],
    pub shape: [f32; 4],
    pub shadow: [f32; 4],
    pub glow: [f32; 4],
}
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable, Default)]
/// 中身の意味は glass/glass.wgsl の Glass にある。組み立ては glass::plate などがする
pub struct Glass {
    pub at: [f32; 4], pub size: [f32; 4], pub bend: [f32; 4], pub blur: [f32; 4], pub tint: [f32; 4], pub surface: [f32; 4],
    pub depth: [f32; 4], pub rim: [f32; 4], pub top: [f32; 4], pub shadow: [f32; 4], pub line: [f32; 4], pub aim: [f32; 4],
    pub mirror: [f32; 4], pub extra: [f32; 4], pub glow: [f32; 4], pub press: [f32; 4],
}
impl Glass {
    /// 後ろを読む範囲（左, 上, 右, 下）。ぼかしと映り込みが届く所まで
    fn reads(&self) -> [f32; 4] {
        let m = (self.blur[2] * 4.0).max(self.mirror[3] * 4.0).max(self.bend[0]) * self.at[2] + 24.0;
        let (w, h) = (self.size[0] * self.at[2] + m, self.size[1] * self.at[2] + m);
        [self.at[0] - w, self.at[1] - h, self.at[0] + w, self.at[1] + h]
    }
}

/// 重なりの1段。四角を先に、文字をその上に描く
#[derive(Default)]
pub struct Layer { pub shapes: Vec<Shape>, pub texts: Vec<Placed> }

#[derive(Default)]
pub struct Scene {
    /// 一覧と右の板。ここまでがガラスに透ける
    pub under: Layer,
    /// つまみの後ろにあるもの（溝の色と、選んだ色の文字）。つまみは画面ではなくこれを曲げて見せる
    pub back: Layer,
    pub plates: Vec<Glass>,
    /// 板の上の文字とアイコン
    pub labels: Layer,
    pub lenses: Vec<Glass>,
    /// つまみの上の文字。つまみが透けるほど薄くなる
    pub front: Vec<Placed>,
    /// 検索を開いているあいだ、画面全体を暗くする幕
    pub scrim: Layer,
    pub panel: Option<Glass>,
    pub over: Layer,
}
impl Scene {
    pub fn clear(&mut self) {
        for l in [&mut self.under, &mut self.back, &mut self.labels, &mut self.scrim, &mut self.over] { l.shapes.clear(); l.texts.clear(); }
        self.plates.clear();
        self.lenses.clear();
        self.front.clear();
        self.panel = None;
    }
}

/// 描いた絵と、そのだんだん小さい写し。binds[i] は i 段目だけ、all は全部の段を読む
struct Picture { mips: Vec<TextureView>, binds: Vec<BindGroup> }
struct Target { scene: Picture, back: Picture, plate: BindGroup, lens: BindGroup, size: (u32, u32) }

pub struct Gfx {
    pub device: Device,
    pub queue: Queue,
    pub adapter: String,
    shape: RenderPipeline,
    down: RenderPipeline,
    blit: RenderPipeline,
    glass: RenderPipeline,
    globals: Buffer,
    globals_bind: BindGroup,
    glass_buf: Buffer,
    glass_bind: BindGroup,
    tex_layout: BindGroupLayout,
    sampler: Sampler,
    inst: Buffer,
    target: Option<Target>,
    swash: SwashCache,
    viewport: Viewport,
    atlas: TextAtlas,
    layers: [TextRenderer; 5],
}

impl Gfx {
    pub fn new(adapter: &Adapter) -> Self {
        let (device, queue) = pollster::block_on(adapter.request_device(&DeviceDescriptor {
            required_limits: Limits::default().using_resolution(adapter.limits()),
            ..Default::default()
        })).expect("GPU を使えません");
        let info = adapter.get_info();

        let uniform = |binding, vis| BindGroupLayoutEntry {
            binding, visibility: vis, count: None,
            ty: BindingType::Buffer { ty: BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
        };
        let g_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &[uniform(0, ShaderStages::VERTEX_FRAGMENT)] });
        let tex_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &[
            BindGroupLayoutEntry { binding: 0, visibility: ShaderStages::FRAGMENT, count: None,
                ty: BindingType::Texture { sample_type: TextureSampleType::Float { filterable: true }, view_dimension: TextureViewDimension::D2, multisampled: false } },
            BindGroupLayoutEntry { binding: 1, visibility: ShaderStages::FRAGMENT, count: None,
                ty: BindingType::Texture { sample_type: TextureSampleType::Float { filterable: true }, view_dimension: TextureViewDimension::D2, multisampled: false } },
            BindGroupLayoutEntry { binding: 2, visibility: ShaderStages::FRAGMENT, count: None, ty: BindingType::Sampler(SamplerBindingType::Filtering) },
        ] });
        let glass_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor { label: None, entries: &[BindGroupLayoutEntry {
            binding: 0, visibility: ShaderStages::VERTEX_FRAGMENT, count: None,
            ty: BindingType::Buffer { ty: BufferBindingType::Uniform, has_dynamic_offset: true, min_binding_size: None },
        }] });
        let buf = |size, usage| device.create_buffer(&BufferDescriptor { label: None, size, usage: usage | BufferUsages::COPY_DST, mapped_at_creation: false });
        let globals = buf(16, BufferUsages::UNIFORM);
        let glass_buf = buf(GLASSES * size_of::<Glass>() as u64, BufferUsages::UNIFORM);
        let glass_bind = device.create_bind_group(&BindGroupDescriptor { label: None, layout: &glass_layout, entries: &[BindGroupEntry { binding: 0,
            resource: BindingResource::Buffer(BufferBinding { buffer: &glass_buf, offset: 0, size: std::num::NonZeroU64::new(size_of::<Glass>() as u64) }) }] });
        let inst = buf(4096 * size_of::<Shape>() as u64, BufferUsages::VERTEX);
        let globals_bind = device.create_bind_group(&BindGroupDescriptor { label: None, layout: &g_layout,
            entries: &[BindGroupEntry { binding: 0, resource: globals.as_entire_binding() }] });
        let sampler = device.create_sampler(&SamplerDescriptor {
            mag_filter: FilterMode::Linear, min_filter: FilterMode::Linear, mipmap_filter: MipmapFilterMode::Linear, ..Default::default() });

        let m_shape = device.create_shader_module(ShaderModuleDescriptor { label: Some("shape"), source: ShaderSource::Wgsl(include_str!("shape.wgsl").into()) });
        let m_glass = device.create_shader_module(ShaderModuleDescriptor { label: Some("glass"), source: ShaderSource::Wgsl(include_str!("glass/glass.wgsl").into()) });
        let l_shape = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout)], immediate_size: 0 });
        let l_glass = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout), Some(&tex_layout), Some(&glass_layout)], immediate_size: 0 });
        let attrs = vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4, 6 => Float32x4];
        let make = |module: &ShaderModule, layout: &PipelineLayout, vs: &str, fs: &str, blend: Option<BlendState>| {
            let inst = vs == "vs";
            let vb = [Some(VertexBufferLayout { array_stride: size_of::<Shape>() as u64, step_mode: VertexStepMode::Instance, attributes: &attrs })];
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some(fs), layout: Some(layout),
                vertex: VertexState { module, entry_point: Some(vs), compilation_options: Default::default(), buffers: if inst { &vb } else { &[] } },
                primitive: PrimitiveState { topology: if vs != "full" { PrimitiveTopology::TriangleStrip } else { PrimitiveTopology::TriangleList }, ..Default::default() },
                depth_stencil: None, multisample: Default::default(),
                fragment: Some(FragmentState { module, entry_point: Some(fs), compilation_options: Default::default(),
                    targets: &[Some(ColorTargetState { format: FORMAT, blend, write_mask: ColorWrites::ALL })] }),
                multiview_mask: None, cache: None,
            })
        };
        let pre = Some(BlendState::PREMULTIPLIED_ALPHA_BLENDING);
        let cache = Cache::new(&device);
        let mut atlas = TextAtlas::with_color_mode(&device, &queue, &cache, FORMAT, ColorMode::Web);
        let layers = std::array::from_fn(|_| TextRenderer::new(&mut atlas, &device, MultisampleState::default(), None));
        Self {
            shape: make(&m_shape, &l_shape, "vs", "fs", pre),
            down: make(&m_glass, &l_glass, "full", "down", None),
            blit: make(&m_glass, &l_glass, "full", "blit", None),
            glass: make(&m_glass, &l_glass, "quad", "glass", pre),
            viewport: Viewport::new(&device, &cache),
            adapter: format!("{} ({:?})", info.name, info.backend),
            swash: SwashCache::new(), target: None,
            device, queue, globals, globals_bind, glass_buf, glass_bind, tex_layout, sampler, inst, atlas, layers,
        }
    }

    fn fit(&mut self, size: (u32, u32)) {
        if self.target.as_ref().is_some_and(|t| t.size == size) { return; }
        let bind = |back: &TextureView, near: &TextureView| self.device.create_bind_group(&BindGroupDescriptor { label: None, layout: &self.tex_layout, entries: &[
            BindGroupEntry { binding: 0, resource: BindingResource::TextureView(back) },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(near) },
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&self.sampler) },
        ] });
        let picture = || {
            let tex = self.device.create_texture(&TextureDescriptor {
                label: Some("scene"), size: Extent3d { width: size.0, height: size.1, depth_or_array_layers: 1 },
                mip_level_count: MIPS.min(size.0.min(size.1).ilog2() + 1), sample_count: 1, dimension: TextureDimension::D2, format: FORMAT,
                usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING, view_formats: &[] });
            let mips: Vec<_> = (0..tex.mip_level_count()).map(|m| tex.create_view(&TextureViewDescriptor { base_mip_level: m, mip_level_count: Some(1), ..Default::default() })).collect();
            (Picture { binds: mips.iter().map(|v| bind(v, v)).collect(), mips }, tex.create_view(&Default::default()))
        };
        let ((scene, all), (back, back_all)) = (picture(), picture());
        self.target = Some(Target { plate: bind(&all, &all), lens: bind(&back_all, &all), scene, back, size });
    }

    /// 絵を半分ずつ縮めていく。縮めるのはガラスが読む所だけ。画面全部を縮めると、その分むだになる
    fn shrink(&self, enc: &mut CommandEncoder, pic: &Picture, size: (u32, u32), glasses: &[Glass]) {
        if glasses.is_empty() { return; }
        for i in 1..pic.mips.len() {
            let mut p = pass(enc, &pic.mips[i], LoadOp::Load);
            p.set_pipeline(&self.down);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, &pic.binds[i - 1], &[]);
            p.set_bind_group(2, &self.glass_bind, &[0]);
            let (w, h, k) = ((size.0 >> i).max(1), (size.1 >> i).max(1), (1u32 << i) as f32);
            for g in glasses {
                // 縮めた絵は、読む点のとなりの粒とも混ざる。粒2つぶん広く用意する
                let r = g.reads();
                let x0 = ((r[0] / k - 2.0).max(0.0) as u32).min(w - 1);
                let y0 = ((r[1] / k - 2.0).max(0.0) as u32).min(h - 1);
                let x1 = ((r[2] / k + 2.0).ceil().max(0.0) as u32).clamp(x0 + 1, w);
                let y1 = ((r[3] / k + 2.0).ceil().max(0.0) as u32).clamp(y0 + 1, h);
                p.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
                p.draw(0..3, 0..1);
            }
        }
    }

    pub fn render(&mut self, out: &TextureView, size: (u32, u32), scale: f32, scene: &Scene, texts: &mut Texts) {
        self.fit(size);
        self.queue.write_buffer(&self.globals, 0, bytemuck::cast_slice(&[size.0 as f32, size.1 as f32, 0.0, scale]));
        let glasses: Vec<Glass> = scene.plates.iter().chain(&scene.lenses).chain(&scene.panel).copied().collect();
        assert!(glasses.len() as u64 <= GLASSES);
        self.queue.write_buffer(&self.glass_buf, 0, bytemuck::cast_slice(&glasses));

        let stride = size_of::<Shape>() as u64;
        let lists = [&scene.under.shapes, &scene.back.shapes, &scene.labels.shapes, &scene.scrim.shapes, &scene.over.shapes];
        let total: u64 = lists.iter().map(|l| l.len() as u64).sum();
        if total * stride > self.inst.size() {
            self.inst = self.device.create_buffer(&BufferDescriptor { label: None, size: total * stride * 2,
                usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false });
        }
        let mut at = 0u32;
        let ranges = lists.map(|l| {
            self.queue.write_buffer(&self.inst, at as u64 * stride, bytemuck::cast_slice(l));
            let r = at..at + l.len() as u32;
            at = r.end;
            r
        });

        self.viewport.update(&self.queue, Resolution { width: size.0, height: size.1 });
        for (r, list) in self.layers.iter_mut().zip([&scene.under.texts, &scene.back.texts, &scene.labels.texts, &scene.front, &scene.over.texts]) {
            let areas = list.iter().map(|p| TextArea {
                buffer: &texts.labels[p.id].buf, left: p.x, top: p.y, scale: p.scale, default_color: color(p.color), custom_glyphs: &[],
                bounds: TextBounds { left: p.clip[0] as i32, top: p.clip[1] as i32, right: p.clip[2] as i32, bottom: p.clip[3] as i32 },
            });
            r.prepare(&self.device, &self.queue, &mut texts.fonts, &mut self.atlas, &self.viewport, areas, &mut self.swash).expect("文字を用意できません");
        }

        let t = self.target.as_ref().unwrap();
        let shapes = |p: &mut RenderPass, r: std::ops::Range<u32>| {
            if r.is_empty() { return; }
            p.set_pipeline(&self.shape);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_vertex_buffer(0, self.inst.slice(..));
            p.draw(0..4, r);
        };
        let glass = |p: &mut RenderPass, pic: &BindGroup, r: std::ops::Range<usize>| for i in r {
            p.set_pipeline(&self.glass);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, pic, &[]);
            p.set_bind_group(2, &self.glass_bind, &[(i * size_of::<Glass>()) as u32]);
            p.draw(0..4, 0..1);
        };
        let text = |p: &mut RenderPass, i: usize| self.layers[i].render(&self.atlas, &self.viewport, p).unwrap();
        let [under, back, labels, scrim, over] = ranges;
        let (n, m) = (scene.plates.len(), scene.plates.len() + scene.lenses.len());

        let mut enc = self.device.create_command_encoder(&Default::default());
        {
            let mut p = pass(&mut enc, &t.scene.mips[0], LoadOp::Clear(Color { r: 5.0 / 255.0, g: 5.0 / 255.0, b: 5.0 / 255.0, a: 1.0 }));
            shapes(&mut p, under);
            text(&mut p, 0);
        }
        self.shrink(&mut enc, &t.scene, size, &glasses);
        if !scene.lenses.is_empty() {
            {
                let mut p = pass(&mut enc, &t.back.mips[0], LoadOp::Clear(Color { r: 5.0 / 255.0, g: 5.0 / 255.0, b: 5.0 / 255.0, a: 1.0 }));
                shapes(&mut p, back);
                text(&mut p, 1);
            }
            self.shrink(&mut enc, &t.back, size, &scene.lenses);
        }
        {
            let mut p = pass(&mut enc, out, LoadOp::Clear(Color::BLACK));
            p.set_pipeline(&self.blit);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, &t.plate, &[]);
            p.set_bind_group(2, &self.glass_bind, &[0]);
            p.draw(0..3, 0..1);
            glass(&mut p, &t.plate, 0..n);
            shapes(&mut p, labels);
            text(&mut p, 2);
            glass(&mut p, &t.lens, n..m);
            text(&mut p, 3);
            shapes(&mut p, scrim);
            glass(&mut p, &t.plate, m..glasses.len());
            shapes(&mut p, over);
            text(&mut p, 4);
        }
        self.queue.submit([enc.finish()]);
        self.atlas.trim();
    }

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

fn pass<'a>(enc: &'a mut CommandEncoder, view: &TextureView, load: LoadOp<Color>) -> RenderPass<'a> {
    enc.begin_render_pass(&RenderPassDescriptor {
        color_attachments: &[Some(RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: Operations { load, store: StoreOp::Store } })],
        ..Default::default()
    })
}
