//! GPU に描く係。何をどこに置くかは知らず、渡された1画面分（Scene）を描くだけにする。
use crate::text::{Placed, Texts, color};
use bytemuck::{Pod, Zeroable};
use glyphon::{Buffer as Words, Cache, ContentType, CustomGlyph, RasterizedCustomGlyph, ColorMode, Resolution, SwashCache, TextArea, TextAtlas, TextBounds, TextRenderer, Viewport};
use std::collections::HashMap;
use std::borrow::Cow;
use std::ops::Range;
use std::sync::Arc;
use resvg::{tiny_skia, usvg};
use wgpu::*;

/// 色を直線に直さずに混ぜる形式。CSS と同じ混ざり方になる
pub const FORMAT: TextureFormat = TextureFormat::Bgra8Unorm;
/// ガラスの後ろをぼかすための、だんだん小さい写しの段数
const MIPS: u32 = 7;
/// はじめに用意するガラスの数。足りなければ増やす
const GLASSES: u64 = 64;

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
    fn steps(&self) -> usize {
        // glass.wgsl が読む段と同じ式。すりガラスは広がりから、映り込みは柔らかさから決まる
        let s = self.at[2];
        let frost = if self.blur[2] > 0.0 { (self.blur[2] * self.depth[2].max(1.0) * 0.8 * s).max(1.0).log2() } else { 0.0 };
        let mirror = if self.mirror[0] + self.mirror[1] > 0.0 { (self.extra[0] * s).max(1.0).log2() } else { 0.0 };
        let edge = if self.blur[0].max(self.blur[1]) > 0.0 { 3.0 } else { 0.0 };
        frost.max(mirror).max(edge).ceil() as usize
    }
    /// 後ろを読む範囲（左, 上, 右, 下）。ぼかしと映り込みが届く所まで
    fn reads(&self) -> [f32; 4] {
        let m = (self.blur[2] * 4.0).max(self.mirror[3] * 4.0).max(self.bend[0]) * self.at[2] + 24.0;
        let (w, h) = (self.size[0].max(self.fade[1] + self.fade[2]) * self.at[2] + m, self.size[1] * self.at[2] + m);
        [self.at[0] - w, self.at[1] - h, self.at[0] + w, self.at[1] + h]
    }
    /// ガラス本体と影が描き込む範囲（glass.wgsl の quad と同じ式に少し余裕を足したもの）
    fn quad_bounds(&self) -> [f32; 4] {
        let m = 4.0 + if self.shadow[0] > 0.0 { self.shadow[1] * 1.5 + self.shadow[2] * 1.6 } else { 0.0 };
        let hx = (self.size[0].max(self.fade[1] + self.fade[2]) + m) * self.at[2] + 2.0;
        let hy = (self.size[1] + m) * self.at[2] + 2.0;
        [self.at[0] - hx, self.at[1] - hy, self.at[0] + hx, self.at[1] + hy]
    }
    /// back へ写しておく範囲（後ろを読む範囲と、描き直すときに元へ戻す範囲の両方を含む）
    fn copy_rect(&self) -> [f32; 4] {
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

/// 描いた絵と、そのだんだん小さい写し。binds[i] は i 段目だけ、all は全部の段を読む
struct Picture { tex: Texture, mips: Vec<TextureView>, binds: Vec<BindGroup> }
/// scene に描き、ガラスの前に back へ写す。front はつまみが動くときだけ作る（ふだんは 20MB 以上節約できる）
struct Target { scene: Picture, back: Picture, back_all: TextureView, front: Option<(Picture, BindGroup)>, plate: BindGroup, size: (u32, u32) }

#[derive(Clone, PartialEq, Eq)]
enum StepSig { Draw(Range<u32>, Range<u32>, Range<usize>), Glass(Range<usize>) }

/// 各ガラス領域に重なって描き直す必要がある上層 Draw（事前計算済み）
struct Overlay { step_idx: usize, draw_shapes: bool, draw_pics: bool, text_layer: Option<usize> }

/// 重ならない複数のガラスがある通常画面で、t.scene と t.back（ミップ込み）を使い回すための控え
#[derive(Default)]
struct BgCache {
    valid: bool,
    meta: ((u32, u32), usize, u64, usize),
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
    glass_layout: BindGroupLayout,
    tex_layout: BindGroupLayout,
    sampler: Sampler,
    inst: Buffer,
    picture: RenderPipeline,
    pic_buf: Buffer,
    /// 画像の番号と、縮めた幅で引く
    pics: HashMap<(u16, u16), BindGroup>,
    pic_scratch: Vec<Pic>,
    glyph_scratch: Vec<CustomGlyph>,
    last_globals: [u32; 4],
    last_shapes: Vec<u8>,
    last_pics: Vec<u8>,
    last_glasses: Vec<u8>,
    glass_scratch: Vec<Glass>,
    redrew_scratch: Vec<[f32; 4]>,
    bg_cache: BgCache,
    era: usize,
    target: Option<Target>,
    swash: SwashCache,
    viewport: Viewport,
    atlas: TextAtlas,
    cache: Cache,
    layers: Vec<TextRenderer>,
    /// 各 TextRenderer に最後に積んだ文字の並び。同じなら prepare と頂点転送を省く
    layer_cache: Vec<Vec<Placed>>,
    layer_meta: ((u32, u32), usize, u64),
    since_trim: u32,
    /// アイコンの SVG を読んだもの（番号で引く）
    icons: Vec<Option<usvg::Tree>>,
    /// アイコンだけを置くときの、空の文字
    empty: Option<Words>,
}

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
        let glass_bind = glass_bind(&device, &glass_layout, &glass_buf);
        let inst = buf(4096 * size_of::<Shape>() as u64, BufferUsages::VERTEX);
        let pic_buf = buf(256 * size_of::<Pic>() as u64, BufferUsages::VERTEX);
        let globals_bind = device.create_bind_group(&BindGroupDescriptor { label: None, layout: &g_layout,
            entries: &[BindGroupEntry { binding: 0, resource: globals.as_entire_binding() }] });
        let sampler = device.create_sampler(&SamplerDescriptor {
            mag_filter: FilterMode::Linear, min_filter: FilterMode::Linear, mipmap_filter: MipmapFilterMode::Linear, ..Default::default() });

        const SRC_SHAPE: &str = include_str!("shape.wgsl");
        const SRC_GLASS: &str = include_str!("glass/glass.wgsl");
        const SRC_PIC: &str = include_str!("picture.wgsl");
        let l_pic = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout), Some(&tex_layout)], immediate_size: 0 });
        let l_shape = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout)], immediate_size: 0 });
        let l_glass = device.create_pipeline_layout(&PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&g_layout), Some(&tex_layout), Some(&glass_layout)], immediate_size: 0 });
        let attrs = vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4, 8 => Float32x4];
        // FXC（d3dcompiler_47）による WGSL→DXBC 変換は起動のたびに 500〜800ms かかる。
        // 変換済みの DXBC を一時フォルダに控えて再利用し、失敗時だけ元の WGSL 経路へ落とす
        let make = |src: &str, kind: LayoutKind, layout: &PipelineLayout, vs: &str, fs: &str, blend: Option<BlendState>| {
            let inst = vs == "vs";
            let few = kind == LayoutKind::Pic;
            let vb = [Some(VertexBufferLayout { array_stride: if few { size_of::<Pic>() } else { size_of::<Shape>() } as u64, step_mode: VertexStepMode::Instance, attributes: if few { &attrs[..4] } else { &attrs } })];
            let pair = passthrough.then(|| {
                let v = cached_dxbc(src, kind, naga::ShaderStage::Vertex, vs, Some(fs))?;
                let f = cached_dxbc(src, kind, naga::ShaderStage::Fragment, fs, None)?;
                let mk = |ep: &str, bytes: &[u8]| unsafe {
                    device.create_shader_module_passthrough(ShaderModuleDescriptorPassthrough {
                        label: Some(ep),
                        entry_points: Cow::Borrowed(&[PassthroughShaderEntryPoint { name: Cow::Borrowed(ep), workgroup_size: (0, 0, 0) }]),
                        dxil: Some(Cow::Borrowed(bytes)),
                        ..Default::default()
                    })
                };
                Some((mk(vs, &v), mk(fs, &f)))
            }).flatten();
            let (vm, fm) = match pair {
                Some(p) => p,
                None => {
                    let m = device.create_shader_module(ShaderModuleDescriptor { label: Some(fs), source: ShaderSource::Wgsl(src.into()) });
                    (m.clone(), m)
                }
            };
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some(fs), layout: Some(layout),
                vertex: VertexState { module: &vm, entry_point: Some(vs), compilation_options: Default::default(), buffers: if inst { &vb } else { &[] } },
                primitive: PrimitiveState { topology: if vs != "full" { PrimitiveTopology::TriangleStrip } else { PrimitiveTopology::TriangleList }, ..Default::default() },
                depth_stencil: None, multisample: Default::default(),
                fragment: Some(FragmentState { module: &fm, entry_point: Some(fs), compilation_options: Default::default(),
                    targets: &[Some(ColorTargetState { format: FORMAT, blend, write_mask: ColorWrites::ALL })] }),
                multiview_mask: None, cache: None,
            })
        };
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
            viewport,
            adapter: format!("{} ({:?})", info.name, info.backend),
            swash, target: None,
            device, queue, globals, globals_bind, glass_buf, glass_bind, glass_layout, tex_layout, sampler, inst, atlas, cache, layers,
            layer_cache: Vec::new(), layer_meta: ((0, 0), 0, 0), since_trim: 0, icons: Vec::new(), empty: Some(empty),
        })
    }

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
    fn bind_tex(&self, back: &TextureView, near: &TextureView) -> BindGroup {
        self.device.create_bind_group(&BindGroupDescriptor { label: None, layout: &self.tex_layout, entries: &[
            BindGroupEntry { binding: 0, resource: BindingResource::TextureView(back) },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(near) },
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&self.sampler) },
        ] })
    }

    fn fit(&mut self, size: (u32, u32), need_front: bool) {
        if self.target.as_ref().is_none_or(|t| t.size != size) {
            // scene は 0 段目しか読まないため mipmap を作らない（メモリと作成手間を減らす）
            let (scene, _) = self.make_picture(size, 1);
            let (back, back_all) = self.make_picture(size, MIPS);
            let plate = self.bind_tex(&back_all, &back_all);
            self.target = Some(Target { plate, scene, back, back_all, front: None, size });
            self.bg_cache.valid = false;
        }
        if need_front && self.target.as_ref().is_some_and(|t| t.front.is_none()) {
            let (front, front_all) = self.make_picture(size, MIPS);
            let lens = self.bind_tex(&front_all, &self.target.as_ref().unwrap().back_all);
            self.target.as_mut().unwrap().front = Some((front, lens));
        }
    }

    /// 絵を半分ずつ縮めていく。縮めるのはガラスが読む所だけ。画面全部を縮めると、その分むだになる
    fn shrink(&self, enc: &mut CommandEncoder, pic: &Picture, size: (u32, u32), glasses: &[Glass]) {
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

    /// 後ろの絵を写す。ガラスが読む所と本体を描く所をまとめて写す（uv_off で空き領域へずらせる）
    fn copy(&self, enc: &mut CommandEncoder, t: &Target, glasses: &[Glass]) {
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
            let dst = TexelCopyTextureInfo { texture: &t.back.tex, mip_level: 0, origin: Origin3d { x: dst_x, y: dst_y, z: 0 }, aspect: TextureAspect::All };
            enc.copy_texture_to_texture(src, dst, Extent3d { width: x1 - x0, height: y1 - y0, depth_or_array_layers: 1 });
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
        self.device.create_bind_group(&BindGroupDescriptor { label: None, layout: &self.tex_layout, entries: &[
            BindGroupEntry { binding: 0, resource: BindingResource::TextureView(&view) },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(&view) },
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&self.sampler) },
        ] })
    }

    pub fn render(&mut self, out: &TextureView, size: (u32, u32), scale: f32, scene: &Scene, texts: &mut Texts, art: &Art) {
        if self.era != art.era {
            if self.era != 0 {
                // 番号が振り直された。前の絵を覚えたままだと、違う絵が出る
                self.icons.clear();
                self.pics.clear();
                self.layers.truncate(1);
                self.layer_cache.clear();
                self.since_trim = 0;
                self.bg_cache.valid = false;
                self.atlas = TextAtlas::with_color_mode(&self.device, &self.queue, &self.cache, FORMAT, ColorMode::Web);
                let empty = self.empty.get_or_insert_with(|| Words::new_empty(glyphon::Metrics::new(10.0, 10.0)));
                warm_atlas(&self.device, &self.queue, &mut self.atlas, &mut self.viewport, &mut self.layers[0], &mut self.swash, empty);
            }
            self.era = art.era;
        }
        for (id, p) in &scene.pics {
            let key = (*id, p.more[3] as u16);
            if !self.pics.contains_key(&key) && let Some(i) = art.pics.get(*id as usize) {
                // 倍率を何度も変えると写しがたまる。描くたびに要る分は作り直せるので、多すぎたら捨てる
                if self.pics.len() > 600 { self.pics.clear(); }
                let b = self.upload(i, key.1);
                self.pics.insert(key, b);
            }
        }
        let icons = &art.icons;
        let has_lens = scene.steps.iter().any(|s| matches!(s, Step::Lens { .. }));
        self.fit(size, has_lens);
        let globals_data = [size.0 as f32, size.1 as f32, 0.0, scale];
        let globals_bits = globals_data.map(f32::to_bits);
        if globals_bits != self.last_globals {
            self.queue.write_buffer(&self.globals, 0, bytemuck::cast_slice(&globals_data));
            self.last_globals = globals_bits;
        }
        let bg_meta = (size, art.era, texts.rev, self.pics.len());
        let fast_aim = scene.aim_only && !has_lens && self.bg_cache.valid && self.bg_cache.meta == bg_meta && self.bg_cache.uv_offs.len() == scene.glasses.len();

        // 重なる複数ガラスを back 内の 64px 揃えの空き領域へずらして配置できるか試す（追加 VRAM ゼロで全ガラスのミップを保持）
        self.glass_scratch.clear();
        self.glass_scratch.extend_from_slice(&scene.glasses);
        let packed_glasses = if fast_aim {
            for (g, off) in self.glass_scratch.iter_mut().zip(&self.bg_cache.uv_offs) { g.uv_off = *off; }
            true
        } else {
            let ok = !has_lens && !self.glass_scratch.is_empty() && pack_glass_slots(&mut self.glass_scratch, size);
            if !ok { for g in &mut self.glass_scratch { g.uv_off = [0.0; 4]; } }
            ok
        };
        if !self.glass_scratch.is_empty() {
            let bytes: &[u8] = bytemuck::cast_slice(&self.glass_scratch);
            let need = bytes.len() as u64;
            if need > self.glass_buf.size() {
                self.glass_buf = self.device.create_buffer(&BufferDescriptor { label: None, size: need * 2, usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST, mapped_at_creation: false });
                self.glass_bind = glass_bind(&self.device, &self.glass_layout, &self.glass_buf);
                self.last_glasses.clear();
            }
            if self.last_glasses.as_slice() != bytes {
                self.queue.write_buffer(&self.glass_buf, 0, bytes);
                self.last_glasses.clear();
                self.last_glasses.extend_from_slice(bytes);
            }
        }
        // つまみの下地塗り（画面全体ではなく読む範囲だけ塗る）を末尾 1 件に置けるよう余裕を見る
        let extra_shape = if has_lens { 1 } else { 0 };
        let shape_count = scene.shapes.len() + extra_shape;
        if shape_count > 0 && !fast_aim {
            let need = (shape_count * size_of::<Shape>()) as u64;
            if need > self.inst.size() {
                self.inst = self.device.create_buffer(&BufferDescriptor { label: None, size: need * 2, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false });
                self.last_shapes.clear();
            }
            if !scene.shapes.is_empty() {
                let bytes: &[u8] = bytemuck::cast_slice(&scene.shapes);
                if has_lens || self.last_shapes.as_slice() != bytes {
                    self.queue.write_buffer(&self.inst, 0, bytes);
                    if has_lens {
                        self.last_shapes.clear();
                    } else {
                        self.last_shapes.clear();
                        self.last_shapes.extend_from_slice(bytes);
                    }
                }
            }
            if has_lens {
                let clear_shape = Shape {
                    rect: [0.0, 0.0, size.0 as f32, size.1 as f32],
                    clip: [0.0, 0.0, size.0 as f32, size.1 as f32],
                    c0: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
                    c1: [5.0 / 255.0, 5.0 / 255.0, 5.0 / 255.0, 1.0],
                    shape: [0.0, 2.0, 0.0, 0.0], edge: [0.0; 4], shadow: [0.0; 4], glow: [0.0; 4], more: [0.0, 1.0, 0.0, 0.0],
                };
                self.queue.write_buffer(&self.inst, (scene.shapes.len() * size_of::<Shape>()) as u64, bytemuck::bytes_of(&clear_shape));
            }
        }

        if !fast_aim {
            self.pic_scratch.clear();
            if !scene.pics.is_empty() {
                let need = (scene.pics.len() * size_of::<Pic>()) as u64;
                if need > self.pic_buf.size() {
                    self.pic_buf = self.device.create_buffer(&BufferDescriptor { label: None, size: need * 2, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false });
                    self.last_pics.clear();
                }
                self.pic_scratch.extend(scene.pics.iter().map(|p| p.1));
                let bytes: &[u8] = bytemuck::cast_slice(&self.pic_scratch);
                if self.last_pics.as_slice() != bytes {
                    self.queue.write_buffer(&self.pic_buf, 0, bytes);
                    self.last_pics.clear();
                    self.last_pics.extend_from_slice(bytes);
                }
            }
        }

        // 文字は段ごとに分けて用意する。間にガラスが入るので、まとめて1回では描けない
        let mut any_prepared = false;
        let mut any_skipped = false;
        let mut used_layers = 0usize;
        if !fast_aim {
            self.viewport.update(&self.queue, Resolution { width: size.0, height: size.1 });
            while self.icons.len() < icons.len() { self.icons.push(usvg::Tree::from_str(&icons[self.icons.len()], &Default::default(), &Default::default()).ok()); }
            let empty = self.empty.get_or_insert_with(|| Words::new_empty(glyphon::Metrics::new(10.0, 10.0)));
            let meta = (size, art.era, texts.rev);
            if meta != self.layer_meta || self.since_trim >= 300 {
                for c in &mut self.layer_cache { c.clear(); }
                self.layer_meta = meta;
            }
            let mut n = 0;
            for st in &scene.steps {
                let (Step::Draw { texts: list, .. } | Step::Lens { texts: list, .. }) = st else { continue };
                if list.is_empty() { continue; }
                if n == self.layers.len() { self.layers.push(TextRenderer::new(&mut self.atlas, &self.device, MultisampleState::default(), None)); }
                if n == self.layer_cache.len() { self.layer_cache.push(Vec::new()); }
                let list = &scene.texts[list.clone()];
                if self.layer_cache[n].len() == list.len() && self.layer_cache[n].iter().zip(list).all(|(a, b)| a.same(b)) {
                    any_skipped = true;
                    n += 1;
                    continue;
                }
                any_prepared = true;
                self.glyph_scratch.clear();
                self.glyph_scratch.extend(list.iter().map(|p| { let (id, w, h) = p.icon.unwrap_or_default(); CustomGlyph { id, left: 0.0, top: 0.0, width: w, height: h, color: None, snap_to_physical_pixel: true, metadata: 0 } }));
                let areas = list.iter().zip(&self.glyph_scratch).map(|(p, g)| TextArea {
                    buffer: if p.icon.is_some() { &*empty } else { &texts.labels[p.id].buf },
                    left: p.x, top: p.y, scale: p.scale, default_color: color(p.color), custom_glyphs: if p.icon.is_some() { std::slice::from_ref(g) } else { &[] },
                    bounds: TextBounds { left: p.clip[0] as i32, top: p.clip[1] as i32, right: p.clip[2] as i32, bottom: p.clip[3] as i32 },
                });
                let trees = &self.icons;
                self.layers[n].prepare_with_custom(&self.device, &self.queue, &mut texts.fonts, &mut self.atlas, &self.viewport, areas, &mut self.swash, |q| {
                    if q.id == u16::MAX { return Some(RasterizedCustomGlyph { data: vec![0u8; q.width as usize * q.height as usize], content_type: ContentType::Mask }); }
                    let mut map = tiny_skia::Pixmap::new(q.width as u32, q.height as u32)?;
                    if let Some(Some(t)) = trees.get(q.id as usize) {
                        let k = (q.width as f32 / t.size().width()).min(q.height as f32 / t.size().height());
                        let (dx, dy) = ((q.width as f32 - t.size().width() * k) * 0.5, (q.height as f32 - t.size().height() * k) * 0.5);
                        resvg::render(t, tiny_skia::Transform::from_scale(k, k).post_translate(dx, dy), &mut map.as_mut());
                    }
                    Some(RasterizedCustomGlyph { data: map.data().chunks_exact(4).map(|p| p[3]).collect(), content_type: ContentType::Mask })
                }).expect("文字を用意できません");
                self.layer_cache[n].clear();
                self.layer_cache[n].extend_from_slice(list);
                n += 1;
            }
            used_layers = n;
        }

        let t = self.target.as_ref().unwrap();
        let shapes = |p: &mut RenderPass, r: &Range<u32>| {
            if r.is_empty() { return; }
            p.set_pipeline(&self.shape);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_vertex_buffer(0, self.inst.slice(..));
            p.draw(0..4, r.clone());
        };
        let pics = |p: &mut RenderPass, r: &Range<u32>| for i in r.clone() {
            let (id, pic) = &scene.pics[i as usize];
            let Some(b) = self.pics.get(&(*id, pic.more[3] as u16)) else { continue };
            p.set_pipeline(&self.picture);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, b, &[]);
            p.set_vertex_buffer(0, self.pic_buf.slice(..));
            p.draw(0..4, i..i + 1);
        };
        let glass = |p: &mut RenderPass, pic: &BindGroup, r: Range<usize>| for i in r {
            p.set_pipeline(&self.glass);
            p.set_bind_group(0, &self.globals_bind, &[]);
            p.set_bind_group(1, pic, &[]);
            p.set_bind_group(2, &self.glass_bind, &[(i * size_of::<Glass>()) as u32]);
            p.draw(0..4, 0..1);
        };
        let ground = Color { r: 5.0 / 255.0, g: 5.0 / 255.0, b: 5.0 / 255.0, a: 1.0 };

        let mut enc = self.device.create_command_encoder(&Default::default());
        let mut n = 0;
        let text = |p: &mut RenderPass, r: &Range<usize>, n: &mut usize| if !r.is_empty() { self.layers[*n].render(&self.atlas, &self.viewport, p).unwrap(); *n += 1; };

        let shapes_bytes: &[u8] = bytemuck::cast_slice(&scene.shapes);
        let pics_bytes: &[u8] = bytemuck::cast_slice(&self.pic_scratch);
        let cache_hit = fast_aim || (packed_glasses
            && self.bg_cache.valid
            && self.bg_cache.meta == bg_meta
            && self.bg_cache.steps.len() == scene.steps.len()
            && self.bg_cache.steps.iter().zip(&scene.steps).all(|(c, st)| match (c, st) {
                (StepSig::Draw(sa, sc, sb), Step::Draw { shapes, pics, texts }) => sa == shapes && sc == pics && sb == texts,
                (StepSig::Glass(sr), Step::Glass(r)) => sr == r,
                _ => false,
            })
            && self.bg_cache.shapes.as_slice() == shapes_bytes
            && self.bg_cache.pic_ids.len() == scene.pics.len()
            && self.bg_cache.pic_ids.iter().zip(&scene.pics).all(|(a, b)| *a == b.0)
            && self.bg_cache.pic_data.as_slice() == pics_bytes
            && self.bg_cache.texts.len() == scene.texts.len()
            && self.bg_cache.texts.iter().zip(&scene.texts).all(|(a, b)| a.same(b))
            && self.bg_cache.glasses.len() == self.glass_scratch.len()
            && self.bg_cache.glasses.iter().zip(&self.glass_scratch).all(|(c, g)| c.0 == g.copy_rect().map(f32::to_bits) && c.1 == g.steps()));

        if cache_hit {
            let mut redrew = std::mem::take(&mut self.redrew_scratch);
            redrew.clear();
            {
                let mut p = pass(&mut enc, out, LoadOp::DontCare(unsafe { LoadOpDontCare::enabled() }));
                p.set_pipeline(&self.blit);
                p.set_bind_group(0, &self.globals_bind, &[]);
                p.set_bind_group(1, &t.scene.binds[0], &[]);
                // 0 番目のガラスは必ず uv_off == 0 のため、blit(t.scene) はオフセット 0 で等倍コピーになる
                p.set_bind_group(2, &self.glass_bind, &[0]);
                p.draw(0..3, 0..1);

                for st in &scene.steps {
                    let Step::Glass(r) = st else { continue };
                    for gi in r.clone() {
                        let g = &self.glass_scratch[gi];
                        let q = g.quad_bounds();
                        let changed = bytemuck::bytes_of(g) != bytemuck::bytes_of(&self.bg_cache.scene_glasses[gi]);
                        let overlapped = redrew.iter().any(|p| p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1]);
                        if !changed && !overlapped { continue; }
                        // 描き直したばかりのガラスの中に乗っているもの（下のバーの楕円）は、背景を戻さず上に重ねる。
                        // 控えの背景は前のコマの光を含むので、戻すと楕円のまわりだけ古い光が残る
                        let inside = g.fade[0] >= 1.0 && redrew.iter().any(|p| p[0] <= q[0] && p[1] <= q[1] && p[2] >= q[2] && p[3] >= q[3]);
                        redrew.push(q);
                        let x0 = (q[0].floor().clamp(0.0, size.0 as f32) as u32).min(size.0.saturating_sub(1));
                        let y0 = (q[1].floor().clamp(0.0, size.1 as f32) as u32).min(size.1.saturating_sub(1));
                        let x1 = (q[2].ceil().clamp(0.0, size.0 as f32) as u32).clamp(x0 + 1, size.0);
                        let y1 = (q[3].ceil().clamp(0.0, size.1 as f32) as u32).clamp(y0 + 1, size.1);
                        p.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
                        // t.back の 0 段目（uv_off のずらし込み）からガラスの下の背景を戻し、新しいガラスと事前計算した上層だけ描き直す
                        if !inside {
                            p.set_pipeline(&self.blit);
                            p.set_bind_group(0, &self.globals_bind, &[]);
                            p.set_bind_group(1, &t.back.binds[0], &[]);
                            p.set_bind_group(2, &self.glass_bind, &[(gi * size_of::<Glass>()) as u32]);
                            p.draw(0..3, 0..1);
                        }
                        glass(&mut p, &t.plate, gi..gi + 1);
                        for ov in &self.bg_cache.overlays[gi] {
                            if let Step::Draw { shapes: a, pics: c, .. } = &scene.steps[ov.step_idx] {
                                if ov.draw_shapes { shapes(&mut p, a); }
                                if ov.draw_pics { pics(&mut p, c); }
                                if let Some(k) = ov.text_layer {
                                    self.layers[k].render(&self.atlas, &self.viewport, &mut p).unwrap();
                                }
                            }
                        }
                    }
                }
            }
            self.redrew_scratch = redrew;
        } else {
            // 続けて描ける段は、1つの「描く区切り」にまとめる。区切りを開け閉めするたびに GPU が待つため
            let mut at = 0;
            let mut first = true;
            while at < scene.steps.len() || first {
                let glasses = match scene.steps.get(at) { Some(Step::Glass(r)) => { self.copy(&mut enc, t, &self.glass_scratch[r.clone()]); self.shrink(&mut enc, &t.back, size, &self.glass_scratch[r.clone()]); Some((r.clone(), &t.plate)) }
                    Some(Step::Lens { shapes: a, texts: b, glass: g }) => {
                        let one = &self.glass_scratch[*g..*g + 1];
                        let (front, lens_bind) = t.front.as_ref().unwrap();
                        self.copy(&mut enc, t, one);
                        self.shrink(&mut enc, &t.back, size, one);
                        // front の画面全体（約 20MB）を毎コマ消さず、つまみが読む範囲（縮小の余白込み）だけを地色で塗る
                        {
                            let r = one[0].reads();
                            let x0 = ((r[0] - 64.0).floor().clamp(0.0, size.0 as f32) as u32).min(size.0.saturating_sub(1));
                            let y0 = ((r[1] - 64.0).floor().clamp(0.0, size.1 as f32) as u32).min(size.1.saturating_sub(1));
                            let x1 = ((r[2] + 64.0).ceil().clamp(0.0, size.0 as f32) as u32).clamp(x0 + 1, size.0);
                            let y1 = ((r[3] + 64.0).ceil().clamp(0.0, size.1 as f32) as u32).clamp(y0 + 1, size.1);
                            let mut p = pass(&mut enc, &front.mips[0], LoadOp::Load);
                            p.set_scissor_rect(x0, y0, x1 - x0, y1 - y0);
                            let clear_idx = scene.shapes.len() as u32;
                            shapes(&mut p, &(clear_idx..clear_idx + 1));
                            shapes(&mut p, a);
                            text(&mut p, b, &mut n);
                        }
                        self.shrink(&mut enc, front, size, one);
                        Some((*g..*g + 1, lens_bind))
                    }
                    _ => None };
                let mut p = pass(&mut enc, &t.scene.mips[0], if first { LoadOp::Clear(ground) } else { LoadOp::Load });
                first = false;
                if let Some((r, pic)) = glasses { glass(&mut p, pic, r); at += 1; }
                while let Some(Step::Draw { shapes: a, pics: c, texts: b }) = scene.steps.get(at) { shapes(&mut p, a); pics(&mut p, c); text(&mut p, b, &mut n); at += 1; }
            }
            {
                // blit は画面の全画素を上書きするため、直前のクリア（20MB 書込み）を省く
                let mut p = pass(&mut enc, out, LoadOp::DontCare(unsafe { LoadOpDontCare::enabled() }));
                p.set_pipeline(&self.blit);
                p.set_bind_group(0, &self.globals_bind, &[]);
                p.set_bind_group(1, &t.scene.binds[0], &[]);
                p.set_bind_group(2, &self.glass_bind, &[0]);
                p.draw(0..3, 0..1);
            }
            if packed_glasses {
                self.bg_cache.meta = bg_meta;
                self.bg_cache.steps.clear();
                for st in &scene.steps {
                    match st {
                        Step::Draw { shapes, pics, texts } => self.bg_cache.steps.push(StepSig::Draw(shapes.clone(), pics.clone(), texts.clone())),
                        Step::Glass(r) => self.bg_cache.steps.push(StepSig::Glass(r.clone())),
                        Step::Lens { .. } => {}
                    }
                }
                self.bg_cache.shapes.clear();
                self.bg_cache.shapes.extend_from_slice(shapes_bytes);
                self.bg_cache.pic_ids.clear();
                self.bg_cache.pic_ids.extend(scene.pics.iter().map(|p| p.0));
                self.bg_cache.pic_data.clear();
                self.bg_cache.pic_data.extend_from_slice(pics_bytes);
                self.bg_cache.texts.clear();
                self.bg_cache.texts.extend_from_slice(&scene.texts);
                self.bg_cache.glasses.clear();
                self.bg_cache.glasses.extend(self.glass_scratch.iter().map(|g| (g.copy_rect().map(f32::to_bits), g.steps())));
                self.bg_cache.scene_glasses.clear();
                self.bg_cache.scene_glasses.extend_from_slice(&self.glass_scratch);
                self.bg_cache.uv_offs.clear();
                self.bg_cache.uv_offs.extend(self.glass_scratch.iter().map(|g| g.uv_off));
                // 各ガラス領域に重なる上層ステップだけ事前に洗い出しておく
                let mut layer_of: Vec<Option<usize>> = Vec::with_capacity(scene.steps.len());
                let mut li = 0usize;
                for st in &scene.steps {
                    match st {
                        Step::Draw { texts: b, .. } if !b.is_empty() => { layer_of.push(Some(li)); li += 1; }
                        _ => layer_of.push(None),
                    }
                }
                self.bg_cache.overlays.clear();
                self.bg_cache.overlays.resize_with(self.glass_scratch.len(), Vec::new);
                for (idx, st) in scene.steps.iter().enumerate() {
                    let Step::Glass(r) = st else { continue };
                    for gi in r.clone() {
                        let q = self.glass_scratch[gi].quad_bounds();
                        let ovs = &mut self.bg_cache.overlays[gi];
                        for j in (idx + 1)..scene.steps.len() {
                            if let Step::Draw { shapes: a, pics: c, texts: b } = &scene.steps[j] {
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
                                let text_layer = layer_of[j].filter(|_| {
                                    scene.boxes[b.clone()].iter().zip(&scene.texts[b.clone()]).any(|(bx, tx)| {
                                        bx[2].min(tx.clip[2]) > q[0] && bx[0].max(tx.clip[0]) < q[2] && bx[3].min(tx.clip[3]) > q[1] && bx[1].max(tx.clip[1]) < q[3]
                                    })
                                });
                                if draw_shapes || draw_pics || text_layer.is_some() {
                                    ovs.push(Overlay { step_idx: j, draw_shapes, draw_pics, text_layer });
                                }
                            }
                        }
                    }
                }
                self.bg_cache.valid = true;
            } else {
                self.bg_cache.valid = false;
            }
        }
        self.queue.submit([enc.finish()]);
        if any_prepared {
            if !any_skipped {
                // 使われなくなった層に残っている古いキャッシュを無効化してから未使用グリフを解放する
                for c in &mut self.layer_cache[used_layers..] { c.clear(); }
                self.atlas.trim();
                self.since_trim = 0;
            } else {
                self.since_trim += 1;
            }
        }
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

fn glass_bind(device: &Device, layout: &BindGroupLayout, buffer: &Buffer) -> BindGroup {
    device.create_bind_group(&BindGroupDescriptor { label: None, layout, entries: &[BindGroupEntry { binding: 0,
        resource: BindingResource::Buffer(BufferBinding { buffer, offset: 0, size: std::num::NonZeroU64::new(size_of::<Glass>() as u64) }) }] })
}

/// 各ガラスの back 領域（縮小ミップの余白込み）が互いに重ならないよう、64px 単位で空き場所へ配置する。
/// 0 番目のガラスは必ずオフセット (0, 0) のまま残す（blit(t.scene) がオフセット 0 を共有するため）。
fn pack_glass_slots(glasses: &mut [Glass], size: (u32, u32)) -> bool {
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

fn pass<'a>(enc: &'a mut CommandEncoder, view: &TextureView, load: LoadOp<Color>) -> RenderPass<'a> {
    enc.begin_render_pass(&RenderPassDescriptor {
        color_attachments: &[Some(RenderPassColorAttachment { view, depth_slice: None, resolve_target: None, ops: Operations { load, store: StoreOp::Store } })],
        ..Default::default()
    })
}

/// 空の TextAtlas に幅 1025×高さ 1 のダミー印を 1 回だけ置き、再描画ゼロで 2048×2048 まで広げておく
fn warm_atlas(device: &Device, queue: &Queue, atlas: &mut TextAtlas, viewport: &mut Viewport, layer: &mut TextRenderer, swash: &mut SwashCache, empty: &Words) {
    let mut fonts = glyphon::FontSystem::new_with_locale_and_db("ja-JP".into(), glyphon::cosmic_text::fontdb::Database::new());
    viewport.update(queue, Resolution { width: 2048, height: 16 });
    let dummy = CustomGlyph { id: u16::MAX, left: 0.0, top: 0.0, width: 1025.0, height: 1.0, color: None, snap_to_physical_pixel: true, metadata: 0 };
    let area = TextArea { buffer: empty, left: 0.0, top: 0.0, scale: 1.0, default_color: glyphon::Color::rgba(0, 0, 0, 0),
        custom_glyphs: std::slice::from_ref(&dummy), bounds: TextBounds { left: 0, top: 0, right: 2048, bottom: 16 } };
    let _ = layer.prepare_with_custom(device, queue, &mut fonts, atlas, viewport, [area], swash, |q| {
        Some(RasterizedCustomGlyph { data: vec![0u8; q.width as usize * q.height as usize], content_type: ContentType::Mask })
    });
    atlas.trim();
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LayoutKind { Shape, Pic, Glass }

/// WGSL を naga→FXC で DXBC に変換し、一時フォルダに控えて使い回す
fn cached_dxbc(src: &str, kind: LayoutKind, stage: naga::ShaderStage, ep: &str, frag: Option<&str>) -> Option<Vec<u8>> {
    let tag = match kind { LayoutKind::Shape => "s", LayoutKind::Pic => "p", LayoutKind::Glass => "g" };
    let st = match stage { naga::ShaderStage::Vertex => "vs_5_1", naga::ShaderStage::Fragment => "ps_5_1", _ => return None };
    let mut key_in = format!("dxbc-v1|{tag}|{st}|{ep}|{}|", frag.unwrap_or(""));
    key_in.push_str(src);
    let name: String = crate::crypt::sha256(key_in.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join("shukatsu-win-dxbc");
    let path = dir.join(format!("{name}.dxbc"));
    if let Ok(b) = std::fs::read(&path) && b.len() >= 32 && &b[..4] == b"DXBC" { return Some(b); }

    let bytes = compile_wgsl_to_dxbc(src, kind, stage, ep, frag, st)?;
    if std::fs::create_dir_all(&dir).is_ok() {
        let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
        if std::fs::write(&tmp, &bytes).is_ok() { let _ = std::fs::rename(tmp, &path); }
    }
    Some(bytes)
}

fn compile_wgsl_to_dxbc(src: &str, kind: LayoutKind, stage: naga::ShaderStage, ep: &str, frag: Option<&str>, target: &str) -> Option<Vec<u8>> {
    use naga::back::hlsl;
    let module = naga::front::wgsl::parse_str(src).ok()?;
    let info = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).ok()?;
    let mut binding_map = hlsl::BindingMap::default();
    let mut sampler_buffer_binding_map = hlsl::SamplerIndexBufferBindingMap::default();
    let bt = |space, register| hlsl::BindTarget { space, register, binding_array_size: None, dynamic_storage_buffer_offsets_index: None, restrict_indexing: false };
    binding_map.insert(naga::ResourceBinding { group: 0, binding: 0 }, bt(0, 0));
    if matches!(kind, LayoutKind::Pic | LayoutKind::Glass) {
        binding_map.insert(naga::ResourceBinding { group: 1, binding: 0 }, bt(0, 0));
        binding_map.insert(naga::ResourceBinding { group: 1, binding: 1 }, bt(0, 1));
        binding_map.insert(naga::ResourceBinding { group: 1, binding: 2 }, bt(255, 0));
        sampler_buffer_binding_map.insert(hlsl::SamplerIndexBufferKey { group: 1 }, bt(0, 2));
    }
    let special_reg = if kind == LayoutKind::Glass {
        binding_map.insert(naga::ResourceBinding { group: 2, binding: 0 }, hlsl::BindTarget { restrict_indexing: true, ..bt(0, 1) });
        2
    } else { 1 };
    let opts = hlsl::Options {
        shader_model: hlsl::ShaderModel::V5_1,
        binding_map,
        fake_missing_bindings: false,
        special_constants_binding: Some(bt(0, special_reg)),
        immediates_target: None,
        dynamic_storage_buffer_offsets_targets: Default::default(),
        zero_initialize_workgroup_memory: true,
        restrict_indexing: true,
        sampler_heap_target: hlsl::SamplerHeapBindTargets { standard_samplers: bt(0, 0), comparison_samplers: bt(0, 2048) },
        sampler_buffer_binding_map,
        external_texture_binding_map: Default::default(),
        force_loop_bounding: true,
        task_dispatch_limits: None,
        mesh_shader_primitive_indices_clamp: true,
        ray_query_initialization_tracking: true,
    };
    let frag_ep = frag.and_then(|f| hlsl::FragmentEntryPoint::new(&module, f));
    let popts = hlsl::PipelineOptions { entry_point: Some((stage, ep.to_owned())) };
    let mut hlsl_src = String::new();
    let mut writer = hlsl::Writer::new(&mut hlsl_src, &opts, &popts);
    let mut refl = writer.write(&module, &info, frag_ep.as_ref()).ok()?;
    let hlsl_ep = refl.entry_point_names.pop()?.ok()?;
    fxc_compile(&hlsl_src, &hlsl_ep, target)
}

fn fxc_compile(src: &str, ep: &str, target: &str) -> Option<Vec<u8>> {
    use std::ffi::{CString, c_void};
    use std::sync::OnceLock;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};
    type D3DCompileFn = unsafe extern "system" fn(*const c_void, usize, *const u8, *const c_void, *mut c_void, *const u8, *const u8, u32, u32, *mut *mut c_void, *mut *mut c_void) -> i32;
    static FN: OnceLock<Option<D3DCompileFn>> = OnceLock::new();
    let compile = (*FN.get_or_init(|| unsafe {
        let lib = LoadLibraryA(c"d3dcompiler_47.dll".as_ptr().cast());
        if lib.is_null() { return None; }
        let p = GetProcAddress(lib, c"D3DCompile".as_ptr().cast())?;
        Some(std::mem::transmute::<_, D3DCompileFn>(p))
    }))?;
    let ep_c = CString::new(ep).ok()?;
    let tgt_c = CString::new(target).ok()?;
    let (mut code, mut err): (*mut c_void, *mut c_void) = (std::ptr::null_mut(), std::ptr::null_mut());
    // D3DCOMPILE_ENABLE_STRICTNESS (1 << 11) — wgpu-hal の FXC 呼び出しと同じ旗
    let hr = unsafe { compile(src.as_ptr().cast(), src.len(), std::ptr::null(), std::ptr::null(), std::ptr::null_mut(), ep_c.as_ptr().cast(), tgt_c.as_ptr().cast(), 1 << 11, 0, &mut code, &mut err) };
    // COM ID3DBlob の仮想関数表：[2]=Release, [3]=GetBufferPointer, [4]=GetBufferSize
    unsafe fn release(p: *mut c_void) {
        if p.is_null() { return; }
        unsafe {
            let vt = *(p as *const *const usize);
            let f: unsafe extern "system" fn(*mut c_void) -> u32 = std::mem::transmute(*vt.add(2));
            f(p);
        }
    }
    if !err.is_null() { unsafe { release(err); } }
    if hr < 0 || code.is_null() { unsafe { release(code); } return None; }
    let out = unsafe {
        let vt = *(code as *const *const usize);
        let ptr_fn: unsafe extern "system" fn(*mut c_void) -> *const u8 = std::mem::transmute(*vt.add(3));
        let len_fn: unsafe extern "system" fn(*mut c_void) -> usize = std::mem::transmute(*vt.add(4));
        let slice = std::slice::from_raw_parts(ptr_fn(code), len_fn(code)).to_vec();
        release(code);
        slice
    };
    Some(out)
}
