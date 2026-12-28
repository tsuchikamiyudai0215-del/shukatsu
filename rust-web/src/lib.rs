//! 一覧の画面を、ブラウザの中で Rust に描かせる試し。
//! 並べる・動かす・描くのは Windows 版（win/src）の写し。文字だけは、Apple のフォントを使うためにブラウザに描かせる。
//! 画面のコード（v2/js）はブラウザがそのまま動かすので、ここには JS を動かす係が要らない。
#![allow(dead_code, unused_imports, unused_variables)]
mod css;
mod field;
mod gfx;
mod glass;
mod layout;
mod page;
mod paint;
mod text;
mod tree;

/// 画面のコードが、並べた結果や窓について聞いてくる相手（win/src/js.rs と同じ形）
mod js {
    pub trait Host {
        fn commit(&mut self, json: &str);
        fn rect(&mut self, id: u32) -> [f64; 14];
        fn scroll(&mut self, id: u32, x: f64, y: f64, smooth: bool);
        fn reveal(&mut self, id: u32, smooth: bool);
        fn hit(&mut self, x: f64, y: f64) -> u32;
        fn size(&self) -> [f64; 3];
        fn select(&mut self, id: u32, from: usize, to: usize);
        fn picture(&mut self, url: String, i: image::RgbaImage);
    }
}
mod picture {
    use resvg::{tiny_skia, usvg};
    pub fn raster(t: &usvg::Tree, w: u32, h: u32) -> Option<image::RgbaImage> {
        let mut map = tiny_skia::Pixmap::new(w, h)?;
        resvg::render(t, tiny_skia::Transform::from_scale(w as f32 / t.size().width(), h as f32 / t.size().height()), &mut map.as_mut());
        image::RgbaImage::from_raw(w, h, map.pixels().iter().flat_map(|p| { let c = p.demultiply(); [c.red(), c.green(), c.blue(), c.alpha()] }).collect())
    }
}

use gfx::{FORMAT, Gfx, Scene};
use js::Host;
use page::Page;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = __panic)]
    fn tell(s: &str);
}
fn bad(e: impl std::fmt::Display) -> JsValue { JsValue::from_str(&e.to_string()) }

#[wasm_bindgen]
pub struct Board { page: Page, gfx: Gfx, surface: wgpu::Surface<'static>, config: wgpu::SurfaceConfiguration, scene: Scene }

#[wasm_bindgen]
impl Board {
    /// w・h は CSS の px、s は画面の倍率。safe は、時計や下の線をよける幅（上, 右, 下, 左）
    pub async fn open(canvas: web_sys::OffscreenCanvas, w: f32, h: f32, s: f32, safe: Vec<f32>) -> Result<Board, JsValue> {
        std::panic::set_hook(Box::new(|i| tell(&i.to_string())));
        let mut d = wgpu::InstanceDescriptor::new_without_display_handle();
        d.backends = wgpu::Backends::GL;
        let inst = wgpu::Instance::new(d);
        let surface = inst.create_surface(wgpu::SurfaceTarget::OffscreenCanvas(canvas)).map_err(bad)?;
        let ad = inst.request_adapter(&wgpu::RequestAdapterOptions { compatible_surface: Some(&surface), ..Default::default() }).await.map_err(bad)?;
        let gfx = Gfx::new(&ad).await.map_err(bad)?;
        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT, format: FORMAT, width: (w * s).round() as u32, height: (h * s).round() as u32,
            present_mode: wgpu::PresentMode::Fifo, alpha_mode: wgpu::CompositeAlphaMode::Opaque, view_formats: vec![],
            desired_maximum_frame_latency: 2, color_space: wgpu::SurfaceColorSpace::Auto,
        };
        surface.configure(&gfx.device, &config);
        text::scale(s);
        Ok(Board { page: Page::new((w, h), s, &safe), gfx, surface, config, scene: Scene::default() })
    }
    pub fn adapter(&self) -> String { self.gfx.adapter.clone() }
    pub fn resize(&mut self, w: f32, h: f32, s: f32) {
        (self.config.width, self.config.height) = ((w * s).round() as u32, (h * s).round() as u32);
        self.surface.configure(&self.gfx.device, &self.config);
        text::scale(s);
        self.page.resize((w, h), s);
    }

    // ---------- 画面のコードから ----------
    pub fn commit(&mut self, json: &str) { self.page.commit(json) }
    pub fn rect(&mut self, id: u32) -> Vec<f64> { self.page.rect(id).to_vec() }
    pub fn scroll(&mut self, id: u32, x: f64, y: f64, smooth: bool) { Host::scroll(&mut self.page, id, x, y, smooth) }
    pub fn reveal(&mut self, id: u32, smooth: bool) { self.page.reveal(id, smooth) }
    pub fn hit(&mut self, x: f64, y: f64) -> u32 { self.page.hit(x, y) }
    pub fn select(&mut self, id: u32, a: usize, b: usize) { self.page.select(id, a, b) }

    // ---------- 指 ----------
    pub fn hover(&mut self, x: f32, y: f32) -> u32 { self.page.hover(Some((x, y))) }
    pub fn leave(&mut self) { self.page.hover(None); }
    pub fn down(&mut self, id: u32) { self.page.tree.keyboard = false; self.page.down(id) }
    pub fn drag(&mut self) { self.page.drag() }
    /// つまみを引いて選んだときは、その項目。無ければ 0
    pub fn up(&mut self) -> u32 { self.page.up().unwrap_or(0) }
    /// 選ばれた印が付いてから、つまみの行き先を決める
    pub fn settle(&mut self) { self.page.ready(); self.page.settle_later = true; }
    /// 押した所と離した所の、両方を含むいちばん内側の要素
    pub fn common(&self, a: u32, b: u32) -> u32 { let up = self.page.tree.chain(b); self.page.tree.chain(a).into_iter().find(|n| up.contains(n)).unwrap_or(0) }
    pub fn wheel(&mut self, id: u32, dx: f32, dy: f32) { self.page.wheel(id, [dx, dy], false) }
    /// iPhone のスクロールの位置に、そのまま合わせる
    pub fn follow(&mut self, y: f32) { self.page.follow(y) }
    /// 中身の高さ, いまの位置, 後ろの一覧を止めているか
    pub fn whole(&mut self) -> Vec<f32> { self.page.whole().to_vec() }

    // ---------- 1コマ ----------
    pub fn step(&mut self, dt: f32, real: f32) -> bool { self.page.step(dt, real) }
    pub fn rolled(&mut self) -> Vec<u32> { std::mem::take(&mut self.page.rolled) }
    pub fn ended(&mut self) -> String { let l = std::mem::take(&mut self.page.ended); if l.is_empty() { String::new() } else { serde_json::json!(l).to_string() } }
    pub fn draw(&mut self) -> bool {
        let f = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            _ => { self.surface.configure(&self.gfx.device, &self.config); return false; }
        };
        let p = &mut self.page;
        p.paint(&mut self.scene);
        self.gfx.render(&f.texture.create_view(&Default::default()), (self.config.width, self.config.height), p.s, &self.scene, &mut p.texts, &p.art);
        self.gfx.queue.present(f);
        true
    }
}
