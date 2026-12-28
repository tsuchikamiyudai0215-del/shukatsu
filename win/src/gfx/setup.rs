//! GPU の準備。起動のときと、GPU を探し直したときに1回だけ行う。
use super::keep::BgCache;
use super::send::glass_bind;
use super::shader::{LayoutKind, Maker};
use super::words::warm_atlas;
use super::{FORMAT, Gfx, Glass, Pic, Shape};
use glyphon::{Buffer as Words, Cache, ColorMode, SwashCache, TextAtlas, TextRenderer, Viewport};
use std::collections::HashMap;
use wgpu::*;

/// はじめに用意するガラスの数。足りなければ増やす
const GLASSES: u64 = 64;

impl Gfx {
    pub fn new(adapter: &Adapter) -> Result<Self, RequestDeviceError> {
        let mut limits = Limits::default().using_resolution(adapter.limits());
        // 既定の上限（100万個）のままだと DX12 のデスクリプタ領域だけで 200MB 近く確保される。
        // このアプリで使うのは数百個（ロゴが増えても数千個）なので 8192 に絞る
        limits.max_non_sampler_bindings = 8192;
        let passthrough = adapter.features().contains(Features::PASSTHROUGH_SHADERS);
        let (device, queue) = pollster::block_on(adapter.request_device(&DeviceDescriptor {
            required_features: if passthrough { Features::PASSTHROUGH_SHADERS } else { Features::empty() },
            required_limits: limits,
            // 既定（Performance）は 128MB 単位で塊を取るため、省メモリ設定（8MB〜）にする
            memory_hints: MemoryHints::MemoryUsage,
            ..Default::default()
        }))?;
        let info = adapter.get_info();

        let (g_layout, tex_layout, glass_layout) = layouts(&device);
        let buf = |size, usage| device.create_buffer(&BufferDescriptor { label: None, size, usage: usage | BufferUsages::COPY_DST, mapped_at_creation: false });
        let globals = buf(16, BufferUsages::UNIFORM);
        let glass_buf = buf(GLASSES * size_of::<Glass>() as u64, BufferUsages::UNIFORM);
        let glass_bind = glass_bind(&device, &glass_layout, &glass_buf);
        let inst = buf(4096 * size_of::<Shape>() as u64, BufferUsages::VERTEX);
        let pic_buf = buf(256 * size_of::<Pic>() as u64, BufferUsages::VERTEX);
        let globals_bind = device.create_bind_group(&BindGroupDescriptor { label: None, layout: &g_layout,
            entries: &[BindGroupEntry { binding: 0, resource: globals.as_entire_binding() }] });
        let sampler = device.create_sampler(&SamplerDescriptor {
            mag_filter: FilterMode::Linear, min_filter: FilterMode::Linear, mipmap_filter: MipmapFilterMode::Linear, ..Default::default() });

        const SRC_SHAPE: &str = include_str!("../shape.wgsl");
        const SRC_GLASS: &str = include_str!("../glass/glass.wgsl");
        const SRC_PIC: &str = include_str!("../picture.wgsl");
        let l_pic = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout), Some(&tex_layout)], immediate_size: 0 });
        let l_shape = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout)], immediate_size: 0 });
        let l_glass = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout), Some(&tex_layout), Some(&glass_layout)], immediate_size: 0 });
        let maker = Maker { device: &device, passthrough };
        let make = |src, kind, layout, vs, fs, blend| maker.pipeline(src, kind, layout, vs, fs, blend);
        let pre = Some(BlendState::PREMULTIPLIED_ALPHA_BLENDING);
        let cache = Cache::new(&device);
        let mut atlas = TextAtlas::with_color_mode(&device, &queue, &cache, FORMAT, ColorMode::Web);
        let mut viewport = Viewport::new(&device, &cache);
        let mut swash = SwashCache::new();
        let mut layers = vec![TextRenderer::new(&mut atlas, &device, MultisampleState::default(), None)];
        let empty = Words::new_empty(glyphon::Metrics::new(10.0, 10.0));
        // 初期の 256×256 だと初回描画や高解像度スクロール中に拡張（全文字の再描画）が起きて 6〜50ms 跳ねる。
        // 空のうちに 2048×2048（4MB）まで広げておき、文字描画パイプラインの組み立て自体もここで済ませる
        warm_atlas(&device, &queue, &mut atlas, &mut viewport, &mut layers[0], &mut swash, &empty);
        Ok(Self {
            shape: make(SRC_SHAPE, LayoutKind::Shape, &l_shape, "vs", "fs", pre),
            picture: make(SRC_PIC, LayoutKind::Pic, &l_pic, "vs", "fs", pre), pic_buf, pics: HashMap::new(), pic_scratch: Vec::new(), glyph_scratch: Vec::new(),
            last_globals: [0; 4], last_shapes: Vec::new(), last_pics: Vec::new(), last_glasses: Vec::new(), glass_scratch: Vec::new(), redrew_scratch: Vec::new(), bg_cache: BgCache::default(), era: 0,
            down: make(SRC_GLASS, LayoutKind::Glass, &l_glass, "full", "down", None),
            blit: make(SRC_GLASS, LayoutKind::Glass, &l_glass, "full", "blit", None),
            glass: make(SRC_GLASS, LayoutKind::Glass, &l_glass, "quad", "glass", pre),
            haze: make(SRC_GLASS, LayoutKind::Glass, &l_glass, "quad", "haze", pre),
            viewport,
            adapter: format!("{} ({:?})", info.name, info.backend),
            swash, target: None,
            device, queue, globals, globals_bind, glass_buf, glass_bind, glass_layout, tex_layout, sampler, inst, atlas, cache, layers,
            layer_cache: Vec::new(), layer_meta: ((0, 0), 0, 0), since_trim: 0, icons: Vec::new(), empty: Some(empty),
        })
    }
}
/// シェーダーへの渡し方：画面の大きさ・絵とならし方・ガラスの値
fn layouts(device: &Device) -> (BindGroupLayout, BindGroupLayout, BindGroupLayout) {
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
    (g_layout, tex_layout, glass_layout)
}
