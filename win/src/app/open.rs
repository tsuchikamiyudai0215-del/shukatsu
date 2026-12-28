//! 窓を作る係。
use super::{App, ready};
use crate::css::Cursor;
use crate::desk;
use crate::gfx::{FORMAT, Gfx};
use crate::gpu::{Beat, adapter, beside, instance};
use std::sync::Arc;
use std::time::{Duration, Instant};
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
    beat: f32,
    /// その画面の合図と、前のコマを合図に合わせて始めたか
    sync: Option<Beat>,
    on_beat: bool,
    pub cursor: Cursor,
}
impl Win {
    /// 窓がほかの画面へ移ったら、その画面の速さに合わせる。移ったら true
    pub(super) fn tune(&mut self) -> bool {
        let m = self.window.current_monitor();
        if m.is_none() || m == self.monitor { return false; }
        self.beat = 1000.0 / m.as_ref().and_then(|m| m.refresh_rate_millihertz()).unwrap_or(60_000).max(30_000) as f32;
        self.monitor = m;
        self.sync = Beat::new(hwnd(&self.window));
        true
    }
    /// 前のコマを始めてから、次のコマに取りかかるまでの時間。合図の少し前までは窓からの知らせを受けておき、新しい位置で描く
    pub(super) fn soon(&self) -> Duration { Duration::from_secs_f32(self.beat * if self.sync.is_some() { 0.7 } else { 0.95 }) }
    /// 次のコマを始めてよいか。早すぎるなら false（soon がたってから、もう一度聞く）。
    /// GPU への頼み方だけに任せると、画面によっては順番を待たずに何倍も描いてしまう。時計だけで間をあけると、画面の替わり目とずれていき、20〜30回に1回コマが抜ける
    pub(super) fn turn(&mut self, last: Option<Instant>) -> bool {
        let Some(t) = last else { self.on_beat = false; return true };
        let gone = t.elapsed();
        // 止まっていて動き出した1コマ目は、替わり目の途中で始まる。その次は時計で待たず、すぐ来る合図に合わせる
        if gone < self.soon() && (self.on_beat || self.sync.is_none()) { return false; }
        self.on_beat = gone.as_secs_f32() < self.beat * 0.97 && self.sync.as_ref().is_some_and(Beat::wait);
        if !self.on_beat && gone < self.soon() { self.sync = None; return false; }
        true
    }
}

impl App {
    /// 窓がほかの GPU の画面へ移っていたら、その GPU を裏で準備する。終わったら起きて、替える
    pub(super) fn follow(&mut self) {
        let (Some(w), Some((_, _, was))) = (&self.win, &self.gpu) else { return };
        let near = beside(hwnd(&w.window));
        if near == *was || self.boot_gpu.is_some() { return; }
        self.boot_gpu = Some(ready(move || near, self.wake.clone()));
    }
    /// 準備のできた GPU に替える。同じ窓に2つの出し口は作れないので、前の出し口を片付けてから作る
    pub(super) fn swap(&mut self) {
        let Some(Ok((inst, ad, near, gfx))) = self.boot_gpu.as_ref().map(|r| r.try_recv()) else { return };
        self.boot_gpu = None;
        let Some(w) = &mut self.win else { return };
        let Ok(surface) = inst.create_surface(w.window.clone()) else { return };
        let _ = w.gfx.device.poll(wgpu::PollType::wait_indefinitely());
        w.surface = surface;
        w.gfx = gfx;
        w.surface.configure(&w.gfx.device, &w.config);
        self.gpu = Some((inst, ad, near));
        // 準備のあいだに、また別の画面へ移っていることがある
        self.follow();
    }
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
        bar(hwnd(&window));
        let size = window.inner_size();
        let s = window.scale_factor() as f32;
        // GPU の準備を待つあいだに、実サイズでの並べ直しと文字の組み立てを済ませておく
        self.core.owner(hwnd(&window));
        self.core.resize((size.width as f32 / s, size.height as f32 / s), s);
        self.core.page.borrow_mut().ready();

        // GPU を探すのは最初の1回だけ。開き直すたびに探すと、そのぶんのメモリが少しずつ残る
        // スリープやドライバーの更新で使えなくなっていたら、探し直す。前と違う GPU の画面に出るときも、その画面の GPU に替える
        let near = beside(hwnd(&window));
        let had = self.boot_gpu.take().and_then(|r| r.recv().ok()).map(|(inst, ad, was, gfx)| (inst, ad, was, Some(gfx)))
            .or_else(|| self.gpu.take().map(|(inst, ad, was)| (inst, ad, was, None)));
        let kept = had.and_then(|(inst, ad, was, gfx)| {
            let (ad, gfx) = if was == near { (ad, gfx) } else { (adapter(&inst, None, near), None) };
            let surface = inst.create_surface(window.clone()).ok()?;
            let gfx = match gfx { Some(g) => g, None => Gfx::new(&ad).ok()? };
            Some((inst, ad, surface, gfx))
        });
        let (inst, ad, surface, gfx) = kept.unwrap_or_else(|| {
            let inst = instance();
            let surface = inst.create_surface(window.clone()).expect("窓に描けません");
            let ad = adapter(&inst, Some(&surface), near);
            let gfx = Gfx::new(&ad).expect("GPU を使えません");
            (inst, ad, surface, gfx)
        });
        self.gpu = Some((inst, ad, near));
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
        let mut win = Win { window, surface, config, gfx, s, monitor: None, beat: 1.0 / 60.0, sync: None, on_beat: false, cursor: Cursor::Default };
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
    let i = image::load_from_memory(desk::MARK).ok()?.resize_exact(n, n, image::imageops::FilterType::Lanczos3).into_rgba8();
    winit::window::Icon::from_rgba(i.into_raw(), n, n).ok()
}
/// 窓の上の帯を画面の地と同じ黒にして、左の印と題名を出さない。帯と画面のあいだに境目が見えないようにする。
/// 題名そのものは空にしない。タスクバーと窓の切り替えで、名前が出なくなる
fn bar(h: isize) {
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_CAPTION_COLOR, DwmSetWindowAttribute};
    use windows_sys::Win32::UI::Controls::{SetWindowThemeAttribute, WTA_NONCLIENT, WTA_OPTIONS, WTNCA_NODRAWCAPTION, WTNCA_NODRAWICON, WTNCA_NOSYSMENU};
    let black = (crate::paint::PAGE[0] * 255.0).round() as u32 * 0x010101;
    let off = WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON | WTNCA_NOSYSMENU;
    let o = WTA_OPTIONS { dwFlags: off, dwMask: off };
    // SAFETY: 渡す値は呼び終わるまで生きていて、大きさも合っている。使えない Windows では、断られるだけで何も変わらない
    unsafe {
        DwmSetWindowAttribute(h as _, DWMWA_CAPTION_COLOR as u32, (&raw const black).cast(), size_of::<u32>() as u32);
        SetWindowThemeAttribute(h as _, WTA_NONCLIENT, (&raw const o).cast(), size_of::<WTA_OPTIONS>() as u32);
    }
}
/// 日本語入力の側の、変換の途中の文字を捨てさせる。欄にはもう入れてあるので、そのままだと、あとで確定したときにもう一度入る
pub(super) fn drop_composition(w: &Window) {
    use windows_sys::Win32::UI::Input::Ime::{CPS_CANCEL, ImmGetContext, ImmNotifyIME, ImmReleaseContext, NI_COMPOSITIONSTR};
    let h = hwnd(w) as _;
    unsafe {
        let c = ImmGetContext(h);
        if c.is_null() { return; }
        ImmNotifyIME(c, NI_COMPOSITIONSTR, CPS_CANCEL, 0);
        ImmReleaseContext(h, c);
    }
}
/// Windows の窓の番号
fn hwnd(w: &Window) -> isize {
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match w.window_handle().map(|h| h.as_raw()) { Ok(RawWindowHandle::Win32(h)) => h.hwnd.get(), _ => 0 }
}
