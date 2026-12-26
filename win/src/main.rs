//! 就活ボードの Windows 版（試作）。窓を開き、マウスとキーと日本語変換を受けて、core へ渡す。
//!
//!   cargo run --release                     窓を開く（データは %LOCALAPPDATA%\shukatsu-win。環境変数 SHUKATSU_DATA で変えられる）
//!   cargo run --release -- --tray           窓を出さずに、右下のアイコンだけで始める（「Windows と一緒に始める」で使う）
//!   cargo run --release -- --demo           作り物の会社で開く（何も保存しない）
//!   cargo run --release -- --run 手順…      窓を開かずに、作り物の画面を操作して書き出す（手順は fn act にある。- と書くと、1行ずつ受け取りながら動く）
//!   cargo run --release -- --bench          窓を開かずに、1コマを描く時間を測る
//!   cargo run --release -- --live           いちばん細かい画面いっぱいに開いて、出たコマの間隔を測って閉じる
//! 使う GPU は、環境変数 WIN_GPU=high / low で選べる。
//! 環境変数 SHUKATSU_DEV=http://localhost:8788/v2/ を付けると、手元（localhost）のサーバーとだけ通信する。
//! --demo と --run などの試しは、付けなくても手元としか通信しない。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod core;
mod crypt;
mod css;
mod desk;
mod field;
mod files;
mod gfx;
mod glass;
mod js;
mod layout;
mod net;
mod page;
mod paint;
mod picture;
mod store;
mod text;
mod tree;

use crate::core::{Core, Out};
use net::{Site, Wake};
use css::Cursor;
use desk::{Desk, Event};
use gfx::{FORMAT, Gfx, Scene};
use std::sync::Arc;
use std::time::{Duration, Instant};
use store::{OpenError, Store};
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use winit::event::{ElementState, Ime, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{Key, NamedKey};
use winit::platform::windows::WindowAttributesExtWindows;
use winit::window::{CursorIcon, Fullscreen, Theme, Window, WindowId};

fn instance() -> wgpu::Instance {
    let mut d = wgpu::InstanceDescriptor::new_without_display_handle();
    d.backends = wgpu::Backends::DX12;
    wgpu::Instance::new(d)
}
fn adapter(inst: &wgpu::Instance, surface: Option<&wgpu::Surface>) -> wgpu::Adapter {
    let power = match std::env::var("WIN_GPU").as_deref() {
        Ok("high") => wgpu::PowerPreference::HighPerformance,
        // 一覧を描くだけなら内蔵の GPU で足りる。電池が長く持ち、画面へ渡す手間も少ない
        _ => wgpu::PowerPreference::LowPower,
    };
    pollster::block_on(inst.request_adapter(&wgpu::RequestAdapterOptions { power_preference: power, compatible_surface: surface, ..Default::default() }))
        .expect("DirectX 12 で使える GPU がありません")
}

struct Win { window: Arc<Window>, surface: wgpu::Surface<'static>, config: wgpu::SurfaceConfiguration, gfx: Gfx, s: f32,
    /// 窓のある画面と、その画面が1コマに使う秒数
    monitor: Option<winit::monitor::MonitorHandle>, beat: f32, cursor: Cursor }
impl Win {
    /// 窓がほかの画面へ移ったら、その画面の速さに合わせる
    fn tune(&mut self) {
        let m = self.window.current_monitor();
        if m.is_none() || m == self.monitor { return; }
        self.beat = 1000.0 / m.as_ref().and_then(|m| m.refresh_rate_millihertz()).unwrap_or(60_000).max(30_000) as f32;
        self.monitor = m;
    }
}

enum Aim { At(f32, f32), Out }
fn settle(core: &mut Core, aim: &mut Option<Aim>) {
    match aim.take() { Some(Aim::At(x, y)) => core.moved(x, y), Some(Aim::Out) => core.left(), None => {} }
}

/// 動きを進める秒数。初めて出す画面は文字の準備で1〜2コマだけ遅れるので、待たせた時間をそのまま足すと動き出しが飛ぶ。ふだんの間隔で進める。
/// ずっと遅いパソコンでは間隔の方が追いつくので、スローモーションにはならない
fn even(pace: &mut f32, dt: f32) -> f32 {
    let dt = dt.min(0.05);
    let go = dt.min(*pace * 1.5);
    *pace += (dt - *pace) * 0.1;
    go
}

struct App {
    win: Option<Win>,
    core: Core,
    scene: Scene,
    last: Option<Instant>,
    /// 前のコマのあと、何も動いていなかった
    idle: bool,
    /// 動いているあいだの、ふだんのコマの間隔（秒）
    pace: f32,
    /// request_redraw() を発行済みで次の draw() 待ちか（1000Hz のマウス移動で連打しないため）
    redraw_sent: bool,
    click: (Instant, u32, (f32, f32)),
    ime: bool,
    live: Option<Live>,
    began: Instant,
    wake: Wake,
    /// まだ当てていないマウスの位置（窓の外へ出たら Out）。速いマウスは1秒に1000回知らせてくるので、最後の1つだけを1コマに1回当てる
    aim: Option<Aim>,
    /// 右下のアイコン。あれば、窓を閉じてもしまうだけにする。試しの画面では置かない
    desk: Option<Desk>,
    /// 窓を出さずに始める
    stowed: bool,
    /// 1枚目を見せたか（起動の速さを書き出すのは1回だけ）
    shown: bool,
    /// 描くのに使う GPU
    gpu: Option<(wgpu::Instance, wgpu::Adapter)>,
    /// 起動時に裏で進めている GPU の準備。最初の 1 回だけ受け取る
    boot_gpu: Option<std::thread::JoinHandle<(wgpu::Instance, wgpu::Adapter, Gfx)>>,
    /// しまう前の窓の場所と大きさと、いっぱいに広げていたか
    seat: Option<(PhysicalPosition<i32>, PhysicalSize<u32>, bool)>,
    /// 最小化されているか、しまってある。描かないが、通信の返事と時間の来た処理は受け取る
    hidden: bool,
    /// ほかの窓へ移った時刻
    away: Option<Instant>,
}
struct Live { until: Option<Instant>, gaps: Vec<f32>, work: Vec<f32> }

impl App {
    /// 時間が来たか、裏の係から返事が来た
    fn woken(&mut self, el: &ActiveEventLoop) {
        for e in self.desk.as_ref().map(Desk::take).unwrap_or_default() {
            match e {
                Event::Open => self.front(el),
                Event::Show(id) => { self.front(el); self.core.show(&id); }
                Event::Quiet(on) => self.core.set_quiet(on),
                Event::Quit => return el.exit(),
            }
        }
        if !self.hidden { return self.redraw(); }
        self.core.step(0.0, 0.0);
        self.tell();
        let next = self.core.sleep(false).map_or(3600.0, |t| t.clamp(0.02, 3600.0));
        el.set_control_flow(ControlFlow::WaitUntil(Instant::now() + Duration::from_secs_f32(next)));
    }
    /// 最小化した・戻した。今のアプリでタブを隠したときと同じ知らせを出す（隠すときに送り、戻ったら取りに行く）
    fn hide(&mut self, on: bool, el: &ActiveEventLoop) {
        if self.hidden == on { return; }
        self.hidden = on;
        self.core.visible(!on);
        if on { self.woken(el); }
    }
    /// 締切などの通知を出す
    fn tell(&mut self) { for n in self.core.notes.drain(..) { if let Some(d) = &mut self.desk { d.notify(&n); } } }
    /// 窓を片付けて、右下のアイコンだけにする。GPU の場所も返すので、メモリをあまり使わない
    fn stow(&mut self, el: &ActiveEventLoop) {
        if let Some(w) = self.win.take() {
            // 描き終わるのを待ってから手放す。途中だと、GPU の場所がすぐには返らない
            let _ = w.gfx.device.poll(wgpu::PollType::wait_indefinitely());
            let full = w.window.is_maximized();
            if !w.window.is_minimized().unwrap_or(false) && let Ok(at) = w.window.outer_position() { self.seat = Some((at, w.window.inner_size(), full)); }
        }
        (self.last, self.idle, self.ime, self.redraw_sent) = (None, true, false, false);
        self.away = None;
        self.hide(true, el);
        self.woken(el);
    }
    /// 窓を手前に出す。しまってあれば作り直す
    fn front(&mut self, el: &ActiveEventLoop) {
        if let Some(w) = &self.win { w.window.set_minimized(false); } else { self.hide(false, el); self.open(el); }
        if let Some(w) = &self.win { w.window.focus_window(); w.window.request_redraw(); }
    }
    fn redraw(&mut self) { if let Some(w) = &self.win { self.redraw_sent = true; w.window.request_redraw(); } }
    /// マウス移動など高頻度の通知用。すでに request_redraw 済みか次コマ前なら連打せず時刻待ちにする
    fn pace_redraw(&mut self, el: &ActiveEventLoop) {
        if self.redraw_sent { return; }
        let Some(win) = &self.win else { return };
        let soon = Duration::from_secs_f32(win.beat * 0.95);
        if self.live.is_none() && let Some(t) = self.last && t.elapsed() < soon {
            el.set_control_flow(ControlFlow::WaitUntil(t + soon));
            return;
        }
        self.redraw_sent = true;
        win.window.request_redraw();
    }

    fn draw(&mut self, el: &ActiveEventLoop) {
        let Some(win) = &mut self.win else { return };
        if win.config.width == 0 || win.config.height == 0 { return; }
        // 小さい窓では画面の順番待ちが効かず、出せる数の何倍も描いてしまうことがある。前のコマから画面の1回分がたつのを自分でも待つ
        let soon = Duration::from_secs_f32(win.beat * 0.95);
        if self.live.is_none() && let Some(t) = self.last && t.elapsed() < soon {
            self.redraw_sent = false;
            return el.set_control_flow(ControlFlow::WaitUntil(t + soon));
        }
        self.redraw_sent = false;
        // 先に画面の順番を待つ。待ったあとに動きを進めると、出る直前の位置で描ける
        let frame = match win.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            wgpu::CurrentSurfaceTexture::Occluded | wgpu::CurrentSurfaceTexture::Timeout => return,
            _ => { win.surface.configure(&win.gfx.device, &win.config); self.redraw_sent = true; win.window.request_redraw(); return; }
        };
        // 描けると決まってから当てる。窓が隠れているときは順番待ちが無いので、先に当てると知らせの数だけ仕事をしてしまう
        settle(&mut self.core, &mut self.aim);
        let now = Instant::now();
        let dt = self.last.map_or(0.0, |t| (now - t).as_secs_f32());
        if let Some(live) = &mut self.live {
            let until = *live.until.get_or_insert(now + Duration::from_secs(9));
            // 開いた直後の1秒は、窓が出る動きと重なるので数えない
            if until.saturating_duration_since(now) < Duration::from_secs(8) { live.gaps.push(dt * 1000.0); }
            sweep(&mut self.core, 9.0 - until.saturating_duration_since(now).as_secs_f32());
            if now >= until { report("画面に出たコマの間隔", &mut live.gaps); report("1コマの CPU の仕事", &mut live.work); el.exit(); }
        }
        // 止まっていた時間を動きに混ぜると、動き出しが飛ぶ。最初の1コマは短い時間として進める
        let busy = self.core.step(if self.idle { 0.008 } else { even(&mut self.pace, dt) }, dt) || self.live.is_some();
        let size = (win.config.width, win.config.height);
        {
            let p = &mut *self.core.page.borrow_mut();
            p.paint(&mut self.scene);
            win.gfx.render(&frame.texture.create_view(&Default::default()), size, win.s, &self.scene, &mut p.texts, &p.art);
        }
        win.window.pre_present_notify();
        win.gfx.queue.present(frame);
        if let Some(live) = &mut self.live { live.work.push(now.elapsed().as_secs_f32() * 1000.0); }
        if !std::mem::replace(&mut self.shown, true) && self.live.is_none() { eprintln!("起動から最初の1枚まで {} ms / {}", self.began.elapsed().as_millis(), win.gfx.adapter); }

        // 止まっているあいだは描かない（電池と熱のため）
        self.last = Some(now);
        self.idle = !busy;
        if busy {
            if self.live.is_some() || now.elapsed() >= soon {
                self.redraw_sent = true;
                win.window.request_redraw();
                el.set_control_flow(ControlFlow::Wait);
            } else {
                el.set_control_flow(ControlFlow::WaitUntil(now + soon));
            }
        } else {
            match self.core.sleep(true) {
                Some(t) => el.set_control_flow(ControlFlow::WaitUntil(now + Duration::from_secs_f32(t.min(3600.0) + 0.002))),
                None => el.set_control_flow(ControlFlow::Wait),
            }
        }
        self.tell();
        self.after();
    }
    /// 操作のあとに、カーソルの形と変換の窓の場所を合わせる
    fn after(&mut self) {
        let Some(win) = &mut self.win else { return };
        let cur = self.core.page.borrow().cursor();
        if cur != win.cursor {
            win.cursor = cur;
            win.window.set_cursor(match cur {
                Cursor::Text => CursorIcon::Text, Cursor::Pointer => CursorIcon::Pointer, Cursor::Grab => CursorIcon::Grab, Cursor::Grabbing => CursorIcon::Grabbing, Cursor::Default => CursorIcon::Default,
            });
        }
        let area = self.core.ime_area();
        if area.is_some() != self.ime { self.ime = area.is_some(); win.window.set_ime_allowed(self.ime); }
        if let Some((p, s)) = area { win.window.set_ime_cursor_area(PhysicalPosition::new(p[0], p[1]), PhysicalSize::new(s[0], s[1])); }
    }
    fn resized(&mut self) {
        let Some(w) = &self.win else { return };
        self.core.resize((w.config.width as f32 / w.s, w.config.height as f32 / w.s), w.s);
        self.redraw();
    }
}
/// Windows の窓の番号
fn hwnd(w: &Window) -> isize {
    use winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match w.window_handle().map(|h| h.as_raw()) { Ok(RawWindowHandle::Win32(h)) => h.hwnd.get(), _ => 0 }
}
/// winit のキーの名前を、画面のコードが使う名前に直す
fn key_name(k: &Key) -> Option<String> {
    Some(match k {
        Key::Character(c) => c.to_string(),
        Key::Named(n) => match n {
            NamedKey::Space => " ".into(),
            NamedKey::Enter | NamedKey::Escape | NamedKey::Tab | NamedKey::Backspace | NamedKey::Delete | NamedKey::ArrowUp | NamedKey::ArrowDown | NamedKey::ArrowLeft | NamedKey::ArrowRight
                | NamedKey::Home | NamedKey::End | NamedKey::PageUp | NamedKey::PageDown => format!("{n:?}"),
            _ => return None,
        },
        _ => return None,
    })
}

impl App {
    /// 窓を作って、1枚目を描いてから見せる
    fn open(&mut self, el: &ActiveEventLoop) {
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
    let i = image::load_from_memory(include_bytes!("../../v2/icons/icon-192.png")).ok()?.resize_exact(n, n, image::imageops::FilterType::Lanczos3).into_rgba8();
    winit::window::Icon::from_rgba(i.into_raw(), n, n).ok()
}

impl ApplicationHandler for App {
    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.win.is_some() { return; }
        if self.stowed { self.stowed = false; self.stow(el); } else if !self.hidden { self.open(el); }
    }

    fn new_events(&mut self, el: &ActiveEventLoop, cause: winit::event::StartCause) {
        if matches!(cause, winit::event::StartCause::ResumeTimeReached { .. }) { self.woken(el); }
    }
    fn user_event(&mut self, el: &ActiveEventLoop, _: ()) { self.woken(el); }
    fn exiting(&mut self, _: &ActiveEventLoop) {
        // 送り終わるのを待つあいだ、止まった窓を見せない
        if let Some(w) = &self.win { w.window.set_visible(false); }
        self.core.close();
        *self.wake.lock().unwrap() = None;
        // 右下のアイコンを片付ける
        self.desk = None;
    }

    fn window_event(&mut self, el: &ActiveEventLoop, _: WindowId, ev: WindowEvent) {
        let s = self.win.as_ref().map_or(1.0, |w| w.s);
        // 押す・回すなどの前に、覚えておいた位置を当てる。順番が変わると、違う所を押したことになる
        if !matches!(ev, WindowEvent::CursorMoved { .. } | WindowEvent::CursorLeft { .. } | WindowEvent::RedrawRequested) { settle(&mut self.core, &mut self.aim); }
        match ev {
            WindowEvent::CloseRequested => return if self.desk.is_some() { self.stow(el) } else { el.exit() },
            WindowEvent::RedrawRequested => return self.draw(el),
            WindowEvent::Resized(size) => {
                let Some(win) = &mut self.win else { return };
                if size.width == 0 || size.height == 0 { return self.hide(true, el); }
                (win.config.width, win.config.height) = (size.width, size.height);
                win.surface.configure(&win.gfx.device, &win.config);
                self.hide(false, el);
                return self.resized();
            }
            WindowEvent::Moved(_) => { if let Some(w) = &mut self.win { w.tune(); } return; }
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                if let Some(w) = &mut self.win { w.s = scale_factor as f32; }
                return self.resized();
            }
            WindowEvent::Focused(false) => { self.away.get_or_insert_with(Instant::now); return; }
            // しばらくほかの窓を使ってから戻ったら、ほかの端末の変更を取りに行く
            WindowEvent::Focused(true) => if self.away.take().is_some_and(|t| t.elapsed() > Duration::from_secs(30)) && !self.hidden { self.core.visible(false); self.core.visible(true); },
            WindowEvent::ModifiersChanged(m) => { let m = m.state(); self.core.keys(m.control_key(), m.shift_key(), m.alt_key()); }
            WindowEvent::KeyboardInput { event, .. } => match key_name(&event.logical_key) {
                Some(k) => self.core.key(event.state == ElementState::Pressed, &k, event.text.as_deref(), event.repeat),
                None => return,
            },
            WindowEvent::Ime(Ime::Preedit(t, at)) => self.core.compose(t, at),
            WindowEvent::Ime(Ime::Commit(t)) => { self.core.compose(String::new(), None); self.core.insert(&t); }
            WindowEvent::MouseWheel { delta, .. } => match delta {
                MouseScrollDelta::LineDelta(x, y) => self.core.wheel(-x * 110.0, -y * 110.0, false),
                MouseScrollDelta::PixelDelta(p) => self.core.wheel(-p.x as f32 / s, -p.y as f32 / s, true),
            },
            WindowEvent::CursorMoved { position, .. } => { self.aim = Some(Aim::At(position.x as f32 / s, position.y as f32 / s)); return self.pace_redraw(el); }
            WindowEvent::CursorLeft { .. } => { self.aim = Some(Aim::Out); return self.pace_redraw(el); }
            WindowEvent::MouseInput { state, button: MouseButton::Left, .. } => {
                if state == ElementState::Pressed {
                    let at = self.core.page.borrow().mouse;
                    let near = (at.0 - self.click.2.0).abs() + (at.1 - self.click.2.1).abs() < 6.0;
                    let n = if near && self.click.0.elapsed() < Duration::from_millis(400) { self.click.1 + 1 } else { 1 };
                    self.click = (Instant::now(), n, at);
                    self.core.press(n);
                } else { self.core.release(); }
            }
            _ => return,
        }
        self.after();
        self.redraw();
    }
}

/// 計測用の動き。一覧を上下に送りながら、タブのつまみも左右に動かす（いちばん重い組み合わせ）
fn sweep(core: &mut Core, t: f32) {
    use js::Host;
    let mut p = core.page.borrow_mut();
    p.scroll(0, -1.0, ((1.0 - (t * 0.9).cos()) * 2200.0) as f64, false);
    let bar = p.by_id("tabbar");
    p.pose(bar, 0.5 + 0.5 * (t * 2.1).sin());
    p.inside = true;
    p.mouse = (p.size.0 * (0.5 + 0.4 * (t * 1.3).sin()), p.size.1 * 0.5);
}
fn report(name: &str, v: &mut [f32]) {
    if v.is_empty() { return; }
    v.sort_by(f32::total_cmp);
    let at = |p: f32| v[((v.len() - 1) as f32 * p) as usize];
    eprintln!("{name}（ms）: 平均 {:.2} / 真ん中 {:.2} / 99% {:.2} / 最大 {:.2} / {} コマ", v.iter().sum::<f32>() / v.len() as f32, at(0.5), at(0.99), at(1.0), v.len());
}


/// 窓の無い画面。手順を1つずつ行う
struct Bench { core: Core, scene: Scene, gfx: Gfx, tex: wgpu::Texture, size: (u32, u32), s: f32 }
impl Bench {
    fn new(size: (u32, u32), s: f32, more: u32) -> Self {
        let gfx = Gfx::new(&adapter(&instance(), None)).expect("GPU を使えません");
        let tex = gfx.offscreen(size);
        // SHUKATSU_DATA を決めてあるときは、そこに保存しながら動かす（閉じて開き直しても残るかを確かめるため）
        let store = if std::env::var("SHUKATSU_DATA").is_ok_and(|p| !p.is_empty()) { Store::open(&folder()).expect("データを開けません") } else { Store::memory() };
        // 手元のサーバーとの同期を試すときは、作り物の会社を入れず、はじめて開いた所から始める
        let demo = (store.get("sk2_db").is_none() && std::env::var_os("SHUKATSU_DEV").is_none()).then_some(more);
        // 試しでは、ファイルを選ぶ窓を出さずに、手順の file= で決めた場所を使う
        let out = Out { files: files::Files::trial(), ..out(&Wake::default(), true) };
        Self { core: Core::new((size.0 as f32 / s, size.1 as f32 / s), s, store, demo, out), scene: Scene::default(), gfx, tex, size, s }
    }
    fn run(&mut self, ms: u64) {
        let t = Instant::now();
        let mut last = t;
        loop {
            let now = Instant::now();
            self.core.step((now - last).as_secs_f32().min(0.05), 0.0);
            last = now;
            if t.elapsed().as_millis() as u64 >= ms { break; }
            std::thread::sleep(Duration::from_millis(6));
        }
    }
    /// 決まった刻みで進める。何度やっても同じコマになる
    fn tick(&mut self, ms: u64) {
        for _ in 0..(ms * 120 / 1000).max(1) { self.core.step(1.0 / 120.0, 0.0); std::thread::sleep(Duration::from_millis(7)); }
    }
    fn draw(&mut self) {
        let p = &mut *self.core.page.borrow_mut();
        p.paint(&mut self.scene);
        self.gfx.render(&self.tex.create_view(&Default::default()), self.size, self.s, &self.scene, &mut p.texts, &p.art);
    }
    fn find(&self, sel: &str) -> (f32, f32) {
        use js::Host;
        let id: u32 = self.core.js.ask(&format!("(()=>{{const e=document.querySelector({sel:?});return e?e._id:0}})()")).parse().unwrap_or(0);
        if id == 0 { eprintln!("見つかりません：{sel}"); }
        let mut p = self.core.page.borrow_mut();
        p.reveal(id, false);
        // タブバーや固定のボタンの下に隠れているときは、本人がするのと同じように、押せる所まで送る
        for d in [0.0, 160.0, -320.0, 480.0] {
            if d != 0.0 { p.wheel(id, [0.0, d], true); p.resolve(); }
            let r = p.rect(id);
            let at = ((r[0] + r[2] * 0.5) as f32, (r[1] + r[3] * 0.5) as f32);
            let hit = p.hit(at.0 as f64, at.1 as f64);
            if id == 0 || p.tree.within(hit, id) { return at; }
        }
        eprintln!("ほかの物に隠れています：{sel}");
        let r = p.rect(id);
        ((r[0] + r[2] * 0.5) as f32, (r[1] + r[3] * 0.5) as f32)
    }
    /// 手順：click=選び方 / hover=選び方 / down=選び方 / up= / wheel=送る量 / type=文字 / key=キーの名前 / js=コード / wait=ミリ秒 / tap=選び方 / tick=ミリ秒 / trace=出力:ミリ秒 / shot=出力.png / until=式（本当になるまで待つ） / drag=選び方:引く量（横 または 横,縦） / seen=0か1（最小化・戻す） / file=場所（次のファイルの窓の答え） / notes=（出た通知を書き出す） / show=会社の id（通知を押した） / dump=出力.txt:選び方 / ask=式
    fn script(&mut self, steps: &[String]) {
        self.run(700);
        for st in steps { self.act(st); }
    }
    /// ほかのプログラムから1行ずつ手順を受け取る。待っているあいだも、窓を開いているときと同じように動き続ける
    fn listen(&mut self) {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || for l in std::io::stdin().lines().map_while(Result::ok) { if tx.send(l).is_err() { return; } });
        loop {
            match rx.try_recv() {
                Ok(l) => self.act(&l),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.run(8),
                Err(_) => return,
            }
        }
    }
    fn act(&mut self, st: &str) {
        let (k, v) = st.split_once('=').unwrap_or((st, ""));
        let v = v.replace("\\n", "\n");
        let v = v.as_str();
        match k {
            "click" | "hover" | "down" => {
                let (x, y) = self.find(v);
                self.core.moved(x, y);
                if k != "hover" { self.core.press(1); }
                if k == "click" { self.run(40); self.core.release(); }
                self.run(if k == "down" { 160 } else { 700 });
            }
            // 押して、待たずに離す。すべる途中のコマを撮るときに使う
            "tap" => {
                let (x, y) = self.find(v);
                self.core.moved(x, y);
                self.tick(30);
                self.core.press(1);
                self.tick(30);
                self.core.release();
            }
            "press" => self.core.press(1),
            "release" => self.core.release(),
            "tick" => self.tick(v.parse().unwrap_or(0)),
            "trace" => {
                // 1コマごとの文字の置き場所を書き出す。文字が揺れていないかを数字で調べるため
                let (file, ms) = v.rsplit_once(':').expect("trace=出力:ミリ秒");
                let mut out = String::new();
                for n in 0..ms.parse::<u32>().unwrap_or(500) * 120 / 1000 {
                    self.tick(9);
                    let p = &mut *self.core.page.borrow_mut();
                    p.paint(&mut self.scene);
                    for t in self.scene.texts.iter().filter(|t| t.icon.is_none()) {
                        let words: String = p.texts.labels[t.id].buf.lines.iter().map(|l| l.text()).collect();
                        out += &format!("{n}\t{words}\t{:.3}\t{:.3}\t{:.4}\t{:.3}\n", t.x, t.y, t.scale, t.color[3]);
                    }
                }
                std::fs::write(file, out).expect("書き出せません");
            }
            "move" => { let p: Vec<f32> = v.split(',').filter_map(|x| x.parse().ok()).collect(); self.core.moved(p[0], p[1]); self.run(60); }
            "up" => { self.core.release(); self.run(500); }
            "wheel" => { self.core.wheel(0.0, v.parse().unwrap_or(0.0), false); self.run(700); }
            "type" => { self.core.insert(v); self.run(300); }
            "ime" => { self.core.compose(v.into(), Some((0, v.len()))); self.run(60); }
            // Control+ を頭に付けると、押しながらになる
            "key" => { let (ctrl, v) = v.strip_prefix("Control+").map_or((false, v), |k| (true, k)); self.core.keys(ctrl, false, false); self.core.key(true, v, None, false); self.core.key(false, v, None, false); self.core.keys(false, false, false); self.run(500); }
            "js" => { self.core.js.eval(v, "手順"); self.run(600); }
            // 式が本当になるまで待つ。30秒たってもならなければ、そう書き出して先へ進む
            "until" => {
                let t = Instant::now();
                while self.core.js.ask(&format!("String(!!({v}))")) != "true" {
                    if t.elapsed().as_secs() >= 30 { println!("来ない：{v}"); break; }
                    self.run(10);
                }
            }
            // つまんで右へ引く
            "drag" => {
                let (sel, by) = v.rsplit_once(':').expect("drag=選び方:引く量");
                let (dx, dy) = by.split_once(',').unwrap_or((by, "0"));
                let ((x, y), dx, dy) = (self.find(sel), dx.parse::<f32>().unwrap_or(0.0), dy.parse::<f32>().unwrap_or(0.0));
                self.core.moved(x, y);
                self.core.press(1);
                for i in 1..=20 { self.core.moved(x + dx * i as f32 / 20.0, y + dy * i as f32 / 20.0); self.run(16); }
                self.core.release();
                self.run(700);
            }
            // 出た通知を書き出す（1つを1行）
            "notes" => println!("{}", serde_json::json!(self.core.notes.drain(..).map(|n| [n.key, n.company, n.title, n.body]).collect::<Vec<_>>())),
            // 通知を押したことにする
            "show" => { self.core.show(v); self.run(700); }
            // 次に開くファイルの窓で、この場所を選んだことにする
            "file" => self.core.answer(v.into()),
            // 最小化した（0）・戻した（1）
            "seen" => { self.core.visible(v == "1"); self.run(300); }
            "wait" => self.run(v.parse().unwrap_or(0)),
            "ask" => println!("{}", self.core.js.ask(v)),
            "shot" => { self.draw(); self.gfx.save(&self.tex, v); }
            "steps" => { self.draw(); for s in &self.scene.steps { println!("{}", match s { gfx::Step::Draw { shapes, pics, texts } => format!("四角 {} 画像 {} 文字 {}", shapes.len(), pics.len(), texts.len()), gfx::Step::Glass(r) => format!("ガラス {}", r.len()), gfx::Step::Lens { .. } => "つまみ".into() }); } }
            "dump" => {
                let (file, sels) = v.rsplit_once(':').unwrap_or((v, "#app"));
                let mut out = String::new();
                let p = self.core.page.borrow();
                for s in sels.split(',') {
                    let id: u32 = self.core.js.ask(&format!("(()=>{{const e=document.querySelector({s:?});return e?e._id:0}})()")).parse().unwrap_or(0);
                    p.dump(id, "", &mut out);
                }
                std::fs::write(file, out).expect("書き出せません");
            }
            _ => eprintln!("知らない手順：{st}"),
        }
        for e in self.core.js.errors.borrow_mut().drain(..) { eprintln!("画面のコードの失敗：{e}"); }
    }
}

/// 外とのつながり方。trial は、作り物のデータを動かす試し
fn out(wake: &Wake, trial: bool) -> Out {
    let dev = std::env::var("SHUKATSU_DEV").ok().filter(|u| !u.is_empty());
    let own = std::env::var("SHUKATSU_DATA").is_ok_and(|p| !p.is_empty());
    // 手元のサーバーの試しで、本物のデータを開いたり送ったりしない
    assert!(dev.is_none() || own || trial, "SHUKATSU_DEV を使うときは、SHUKATSU_DATA で試し用の置き場所も決めてください");
    let site = match dev { Some(u) => Site::dev(&u).expect("SHUKATSU_DEV は http://localhost:〜 の形です"), None if trial => Site::dev("http://localhost:8788/v2/").unwrap(), None => Site::real() };
    Out { site, wake: wake.clone(), cache: (own || !trial).then(|| folder().join("pictures")), files: Default::default() }
}
/// 右下のアイコンや通知の名前。試しのものが本物と混ざらないように、置き場所が違えば名前も分ける
fn place() -> desk::Place {
    let dir = folder();
    let own = std::env::var("SHUKATSU_DATA").is_ok_and(|p| !p.is_empty());
    let mark: String = if own { crypt::sha256(dir.to_string_lossy().as_bytes()).iter().take(4).map(|b| format!("{b:02x}")).collect() } else { String::new() };
    desk::Place { name: if own { format!("shukatsu-win-trial-{mark}") } else { "shukatsu-win".into() }, dir }
}
/// 本物のデータの置き場所
fn folder() -> std::path::PathBuf {
    if let Ok(p) = std::env::var("SHUKATSU_DATA") && !p.is_empty() { return p.into(); }
    std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into())).join("shukatsu-win")
}

fn main() {
    let began = Instant::now();
    let args: Vec<String> = std::env::args().collect();
    let size = |d: (u32, u32), s: f32| {
        // 環境変数 WIN_SIZE=幅x高さx倍率 で、書き出す画面の大きさを変える
        let v: Vec<f32> = std::env::var("WIN_SIZE").unwrap_or_default().split('x').filter_map(|x| x.parse().ok()).collect();
        if v.len() == 3 { (((v[0] * v[2]) as u32, (v[1] * v[2]) as u32), v[2]) } else { (d, s) }
    };
    match args.get(1).map(String::as_str) {
        Some("--run") => {
            let (z, s) = size((2880, 1800), 2.0);
            // @ファイル と書くと、1行に1つずつ書いた手順を読む（長い手順は、コマンドの行に入りきらない）
            let steps: Vec<String> = args[2..].iter().flat_map(|a| match a.strip_prefix('@') {
                Some(f) => std::fs::read_to_string(f).expect("手順を読めません").lines().map(str::to_owned).collect(),
                None => vec![a.clone()],
            }).collect();
            let mut b = Bench::new(z, s, 0);
            if args.get(2).map(String::as_str) == Some("-") { b.run(700); b.listen(); } else { b.script(&steps); }
            b.core.close();
        }
        Some("--bench") => {
            let (z, s) = size((2880, 1800), 2.0);
            let mut b = Bench::new(z, s, 43);
            b.run(1200);
            let (mut cpu, mut all, mut moved) = (Vec::new(), Vec::new(), Vec::new());
            for i in 0..1200 {
                let t = Instant::now();
                sweep(&mut b.core, i as f32 / 120.0);
                b.core.step(1.0 / 120.0, 0.0);
                let m = t.elapsed();
                b.draw();
                let c = t.elapsed();
                b.gfx.wait();
                if i >= 120 { moved.push(m.as_secs_f32() * 1000.0); cpu.push(c.as_secs_f32() * 1000.0); all.push(t.elapsed().as_secs_f32() * 1000.0); }
            }
            eprintln!("{} / {}×{}", b.gfx.adapter, z.0, z.1);
            report("うち、動きと並べ直し", &mut moved);
            report("CPU の仕事", &mut cpu);
            report("描き終わるまで（CPU＋GPU）", &mut all);
        }
        mode => {
            let live = (mode == Some("--live")).then(|| Live { until: None, gaps: Vec::new(), work: Vec::new() });
            let demo = if live.is_some() { Some(43) } else { (mode == Some("--demo")).then_some(0) };
            let store = if demo.is_some() { Store::memory() } else {
                match Store::open(&folder()) {
                    Ok(s) => s,
                    // 同じデータを2つの窓で書くと、あとの方が前の変更を消してしまう。先に開いた窓に任せる
                    Err(OpenError::Running) => { if !desk::call(&place()) { eprintln!("もう開いています。"); } return; }
                    Err(OpenError::Io(e)) => panic!("データを開けません：{e}"),
                }
            };
            // --tray（窓を出さずに始める）以外では、JS と窓を用意する裏で GPU の準備も同時に進める
            let will_stow = demo.is_none() && mode == Some(desk::STOWED);
            let boot_gpu = (!will_stow).then(|| std::thread::spawn(|| {
                let inst = instance();
                let ad = adapter(&inst, None);
                let gfx = Gfx::new(&ad).expect("GPU を使えません");
                (inst, ad, gfx)
            }));
            let wake = Wake::default();
            let core = Core::new((1280.0, 820.0), 1.0, store, demo, out(&wake, demo.is_some()));
            let ev = EventLoop::new().unwrap();
            // 休んでいるあいだに通信の返事が来たら、起きて受け取る
            let proxy = ev.create_proxy();
            *wake.lock().unwrap() = Some(Box::new(move || { let _ = proxy.send_event(()); }));
            let desk = if demo.is_some() { None } else { Desk::new(wake.clone(), place(), core.quiet()) };
            // 組み立て途中の試し用（debug）で開いても、始まる方を書き換えない
            if desk.is_some() && !cfg!(debug_assertions) { desk::keep_autostart(&place()); }
            let stowed = desk.is_some() && mode == Some(desk::STOWED);
            let mut app = App { aim: None, desk, stowed, seat: None, gpu: None, boot_gpu, shown: false, wake, hidden: false, away: None, win: None, core, scene: Scene::default(), last: None, idle: true, pace: 0.008, redraw_sent: false, click: (began, 0, (0.0, 0.0)), ime: false, live, began };
            ev.run_app(&mut app).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::even;
    #[test]
    fn 少しだけ遅れても動きは飛ばず_ずっと遅ければ追いつく() {
        let mut pace = 0.006;
        let two = even(&mut pace, 0.04) + even(&mut pace, 0.03);
        assert!(two < 0.025, "{two}");
        let mut pace = 0.006;
        for _ in 0..40 { even(&mut pace, 0.03); }
        assert!((even(&mut pace, 0.03) - 0.03).abs() < 1e-4);
    }
}
