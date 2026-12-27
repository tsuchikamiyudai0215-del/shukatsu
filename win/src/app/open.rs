//! 窓を作る係。
use super::App;
use crate::css::Cursor;
use crate::desk;
use crate::gfx::{FORMAT, Gfx};
use crate::gpu::{adapter, instance};
use std::sync::Arc;
use winit::dpi::LogicalSize;
use winit::event_loop::ActiveEventLoop;
use winit::platform::windows::WindowAttributesExtWindows;
use winit::window::{Fullscreen, Theme, Window};

/// 開いている窓と、そこへ描くための一式
pub(super) struct Win {
    pub window: Arc<Window>,
    pub surface: wgpu::Surface<'static>,
    pub config: wgpu::SurfaceConfiguration,
    pub gfx: Gfx,
    /// 画面の倍率
    pub s: f32,
    /// 窓のある画面と、その画面が1コマに使う秒数
    monitor: Option<winit::monitor::MonitorHandle>,
    pub beat: f32,
    pub cursor: Cursor,
}
impl Win {
    /// 窓がほかの画面へ移ったら、その画面の速さに合わせる
    pub(super) fn tune(&mut self) {
        let m = self.window.current_monitor();
        if m.is_none() || m == self.monitor { return; }
        self.beat = 1000.0 / m.as_ref().and_then(|m| m.refresh_rate_millihertz()).unwrap_or(60_000).max(30_000) as f32;
        self.monitor = m;
    }
}

impl App {
    /// 窓を作って、1枚目を描いてから見せる
    pub(super) fn open(&mut self, el: &ActiveEventLoop) {
        let mut attrs = Window::default_attributes().with_title("就活").with_theme(Some(Theme::Dark)).with_visible(false).with_window_icon(badge(true)).with_taskbar_icon(badge(false))
            .with_inner_size(LogicalSize::new(1280.0, 820.0)).with_min_inner_size(LogicalSize::new(360.0, 480.0));
        if let Some((at, size, full)) = self.seat { attrs = attrs.with_position(at).with_inner_size(size).with_maximized(full); }
        if self.live.is_some() {
            let m = el.available_monitors().max_by_key(|m| m.size().width);
            attrs = attrs.with_fullscreen(Some(Fullscreen::Borderless(m)));
        }
        let window = Arc::new(el.create_window(attrs).expect("窓を開けません"));
        let size = window.inner_size();
        let s = window.scale_factor() as f32;
        // GPU の準備を待つあいだに、実サイズでの並べ直しと文字の組み立てを済ませておく
        self.core.owner(hwnd(&window));
        self.core.resize((size.width as f32 / s, size.height as f32 / s), s);
        self.core.page.borrow_mut().ready();

        // GPU を探すのは最初の1回だけ。開き直すたびに探すと、そのぶんのメモリが少しずつ残る
        // スリープやドライバーの更新で使えなくなっていたら、探し直す
        let kept = self.boot_gpu.take().and_then(|h| {
            let (inst, ad, gfx) = h.join().ok()?;
            let surface = inst.create_surface(window.clone()).ok()?;
            Some((inst, ad, surface, gfx))
        }).or_else(|| self.gpu.take().and_then(|(inst, ad)| {
            let surface = inst.create_surface(window.clone()).ok()?;
            let gfx = Gfx::new(&ad).ok()?;
            Some((inst, ad, surface, gfx))
        }));
        let (inst, ad, surface, gfx) = kept.unwrap_or_else(|| {
            let inst = instance();
            let surface = inst.create_surface(window.clone()).expect("窓に描けません");
            let ad = adapter(&inst, Some(&surface));
            let gfx = Gfx::new(&ad).expect("GPU を使えません");
            (inst, ad, surface, gfx)
        });
        self.gpu = Some((inst, ad));
        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT, format: FORMAT, width: size.width, height: size.height,
            present_mode: wgpu::PresentMode::Fifo, alpha_mode: wgpu::CompositeAlphaMode::Opaque, view_formats: vec![],
            desired_maximum_frame_latency: 2, color_space: wgpu::SurfaceColorSpace::Auto,
        };
        surface.configure(&gfx.device, &config);
        if self.live.is_some() {
            let hz = window.current_monitor().and_then(|m| m.refresh_rate_millihertz()).unwrap_or(0) as f32 / 1000.0;
            eprintln!("{} / {}×{} / 画面 {hz:.0}Hz / 倍率 {}", gfx.adapter, size.width, size.height, window.scale_factor());
        }
        let mut win = Win { window, surface, config, gfx, s, monitor: None, beat: 1.0 / 60.0, cursor: Cursor::Default };
        win.tune();
        self.win = Some(win);
        self.redraw_sent = false;
        // 1枚目を描いてから見せる。先に見せると、白い窓が一瞬出る
        self.draw(el);
        if let Some(w) = &self.win { w.window.set_visible(true); w.window.request_redraw(); self.redraw_sent = true; }
    }
}
/// 窓に出る小さい印と、タスクバーに出る大きい印。Windows に縮めさせると粗くなるので、使う大きさで渡す
fn badge(small: bool) -> Option<winit::window::Icon> {
    let n = desk::icon_side(small);
    let i = image::load_from_memory(include_bytes!("../../../v2/icons/icon-192.png")).ok()?.resize_exact(n, n, image::imageops::FilterType::Lanczos3).into_rgba8();
    winit::window::Icon::from_rgba(i.into_raw(), n, n).ok()
}
/// Windows の窓の番号
fn hwnd(w: &Window) -> isize {
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match w.window_handle().map(|h| h.as_raw()) { Ok(RawWindowHandle::Win32(h)) => h.hwnd.get(), _ => 0 }
}
