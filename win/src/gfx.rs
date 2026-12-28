//! GPU に描く係。何をどこに置くかは知らず、渡された1画面分（Scene）を描くだけにする。
//!   gfx/scene.rs   渡してもらう1画面分の形
//!   gfx/setup.rs   GPU の準備（起動のときに1回）
//!   gfx/shader.rs  シェーダーの組み立て
//!   gfx/send.rs    四角・ガラス・画像の値を GPU へ渡す
//!   gfx/words.rs   文字と印を用意する
//!   gfx/back.rs    ガラスの後ろの絵を写して縮める
//!   gfx/keep.rs    前のコマの絵を使い回せるかの控え
//!   gfx/draw.rs    描く
//!   gfx/shot.rs    描いた絵をファイルに書き出す
mod back;
mod draw;
mod keep;
mod scene;
mod send;
mod setup;
mod shader;
mod shot;
mod words;

pub use scene::{Art, Glass, Pic, Scene, Shape, Step};

use crate::text::{Placed, Texts};
use back::Target;
use glyphon::{Buffer as Words, Cache, CustomGlyph, SwashCache, TextAtlas, TextRenderer, Viewport};
use keep::BgCache;
use resvg::usvg;
use std::collections::HashMap;
use wgpu::*;

/// 色を直線に直さずに混ぜる形式。CSS と同じ混ざり方になる
pub const FORMAT: TextureFormat = TextureFormat::Bgra8Unorm;

pub struct Gfx {
    pub device: Device,
    pub queue: Queue,
    pub adapter: String,
    shape: RenderPipeline,
    down: RenderPipeline,
    blit: RenderPipeline,
    glass: RenderPipeline,
    haze: RenderPipeline,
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
    /// 1画面分を描いて、out に出す
    pub fn render(&mut self, out: &TextureView, size: (u32, u32), scale: f32, scene: &Scene, texts: &mut Texts, art: &Art) {
        self.follow(art);
        self.load_pics(scene, art);
        let has_lens = scene.steps.iter().any(|s| matches!(s, Step::Lens { .. }));
        let front = scene.steps.iter().any(Step::wants_front);
        self.fit(size, front);
        self.send_globals(size, scale);
        // 光の向きだけが変わったコマは、四角・画像・文字を前のまま使う
        let meta = (size, art.era, texts.rev, self.pics.len());
        let fast_aim = scene.aim_only && !front && self.bg_cache.same_place(meta, scene.glasses.len());
        let packed = self.place_glasses(scene, size, front, fast_aim);
        self.send_glasses();
        if !fast_aim {
            self.send_shapes(scene, size, has_lens);
            self.send_pics(scene);
        }
        let done = if fast_aim { words::Done::default() } else { self.set_words(scene, texts, art, size) };

        let mut enc = self.device.create_command_encoder(&Default::default());
        if fast_aim || (packed && self.bg_cache.fits(meta, scene, &self.pic_scratch, &self.glass_scratch)) {
            self.redraw_glasses(&mut enc, out, size, scene);
        } else {
            self.draw_all(&mut enc, out, size, scene);
            if packed { self.bg_cache.keep(meta, scene, &self.pic_scratch, &self.glass_scratch); } else { self.bg_cache.drop_all(); }
        }
        self.queue.submit([enc.finish()]);
        self.tidy_words(done);
    }
}
