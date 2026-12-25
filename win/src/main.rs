//! 就活ボードの Windows 版（試作）。窓を開き、マウスとキーと日本語変換を受けて、ui と gfx へ渡す。
//!
//!   cargo run --release                          窓を開く
//!   cargo run --release -- --shot 出力.png [状態]   窓を開かずに画像へ書き出す（状態：list / scroll / todo / end / drag / search / ime）
//!   cargo run --release -- --bench               窓を開かずに、1コマを描く時間を測る
//!   cargo run --release -- --live                いちばん細かい画面いっぱいに開いて、出たコマの間隔を測って閉じる
//! 使う GPU は、環境変数 WIN_GPU=high / low で選べる。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod data;
mod field;
mod gfx;
mod glass;
mod text;
mod ui;

use gfx::{FORMAT, Gfx, Scene};
use std::sync::Arc;
use std::time::{Duration, Instant};
use text::Texts;
use ui::{Over, Ui};
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use winit::event::{ElementState, Ime, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{Key, ModifiersState, NamedKey};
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

struct Win { window: Arc<Window>, surface: wgpu::Surface<'static>, config: wgpu::SurfaceConfiguration, gfx: Gfx }

struct App {
    win: Option<Win>,
    ui: Ui,
    texts: Texts,
    scene: Scene,
    mods: ModifiersState,
    last: Option<Instant>,
    /// 前のコマのあと、何も動いていなかった
    idle: bool,
    click: (Instant, u32),
    live: Option<Live>,
    began: Instant,
}
struct Live { until: Option<Instant>, gaps: Vec<f32>, work: Vec<f32> }

impl App {
    fn redraw(&self) { if let Some(w) = &self.win { w.window.request_redraw(); } }

    fn draw(&mut self, el: &ActiveEventLoop) {
        let Some(win) = &mut self.win else { return };
        if win.config.width == 0 || win.config.height == 0 { return; }
        // 先に画面の順番を待つ。待ったあとに動きを進めると、出る直前の位置で描ける
        let frame = match win.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f) | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            wgpu::CurrentSurfaceTexture::Occluded | wgpu::CurrentSurfaceTexture::Timeout => return,
            _ => { win.surface.configure(&win.gfx.device, &win.config); win.window.request_redraw(); return; }
        };
        let now = Instant::now();
        let dt = self.last.map_or(0.0, |t| (now - t).as_secs_f32());
        // 止まっていた時間を動きに混ぜると、動き出しが飛ぶ。最初の1コマは短い時間として進める
        let mut busy = self.ui.step(if self.idle { 0.008 } else { dt.min(0.05) }, dt);
        if let Some(live) = &mut self.live {
            busy = true;
            let until = *live.until.get_or_insert(now + Duration::from_secs(9));
            // 開いた直後の1秒は、窓が出る動きと重なるので数えない
            if until.saturating_duration_since(now) < Duration::from_secs(8) { live.gaps.push(dt * 1000.0); }
            sweep(&mut self.ui, 9.0 - until.saturating_duration_since(now).as_secs_f32());
            if now >= until { report("画面に出たコマの間隔", &mut live.gaps); report("1コマの CPU の仕事", &mut live.work); el.exit(); }
        }
        self.ui.build(&mut self.texts, &mut self.scene);
        let size = (win.config.width, win.config.height);
        win.gfx.render(&frame.texture.create_view(&Default::default()), size, self.ui.s, &self.scene, &mut self.texts);
        win.window.pre_present_notify();
        win.gfx.queue.present(frame);
        if let Some(live) = &mut self.live { live.work.push(now.elapsed().as_secs_f32() * 1000.0); }
        if self.last.is_none() && self.live.is_none() { eprintln!("起動から最初の1枚まで {} ms / {}", self.began.elapsed().as_millis(), win.gfx.adapter); }

        if self.texts.len() > 4000 { self.texts.clear(); }
        // 止まっているあいだは描かない（電池と熱のため）
        self.last = Some(now);
        self.idle = !busy;
        if busy {
            win.window.request_redraw();
            el.set_control_flow(ControlFlow::Wait);
        } else {
            match self.ui.next() {
                Some(t) => el.set_control_flow(ControlFlow::WaitUntil(now + Duration::from_secs_f32(t + 0.002))),
                None => el.set_control_flow(ControlFlow::Wait),
            }
        }
    }

    fn edited(&mut self) {
        self.ui.find();
        self.ui.wake_caret();
        self.place_ime();
        self.redraw();
    }
    fn place_ime(&mut self) {
        let Some(win) = &self.win else { return };
        let (p, s) = self.ui.ime_area(&mut self.texts);
        win.window.set_ime_cursor_area(PhysicalPosition::new(p[0], p[1]), PhysicalSize::new(s[0], s[1]));
    }
    fn focus_changed(&mut self) {
        if let Some(win) = &self.win { win.window.set_ime_allowed(self.ui.focused); }
        self.place_ime();
    }

    fn key(&mut self, key: &Key, text: Option<&str>) {
        let (ctrl, shift) = (self.mods.control_key(), self.mods.shift_key());
        if ctrl && let Key::Character(c) = key && c.eq_ignore_ascii_case("f") {
            self.ui.search(true);
            self.focus_changed();
            return self.edited();
        }
        if !self.ui.focused {
            let page = self.ui.size.1 * 0.8;
            match key {
                Key::Named(NamedKey::ArrowDown) => self.ui.scroll_by(95.0 * self.ui.s),
                Key::Named(NamedKey::ArrowUp) => self.ui.scroll_by(-95.0 * self.ui.s),
                Key::Named(NamedKey::PageDown | NamedKey::Space) => self.ui.scroll_by(page),
                Key::Named(NamedKey::PageUp) => self.ui.scroll_by(-page),
                Key::Named(NamedKey::Home) => self.ui.scroll_end(false),
                Key::Named(NamedKey::End) => self.ui.scroll_end(true),
                Key::Character(c) if matches!(c.as_str(), "1" | "2") => self.ui.go(c.as_bytes()[0] as usize - 49),
                _ => return,
            }
            return self.redraw();
        }
        let f = &mut self.ui.field;
        // 変換中のキーは変換の側が使う
        if f.preedit.is_some() { return; }
        match key {
            Key::Named(NamedKey::ArrowLeft) => f.left(shift, ctrl),
            Key::Named(NamedKey::ArrowRight) => f.right(shift, ctrl),
            Key::Named(NamedKey::Home) => f.set(0, shift),
            Key::Named(NamedKey::End) => f.set(usize::MAX, shift),
            Key::Named(NamedKey::Backspace) => f.backspace(ctrl),
            Key::Named(NamedKey::Delete) => f.delete(ctrl),
            Key::Named(NamedKey::Escape) => { self.ui.search(false); self.focus_changed(); }
            Key::Named(NamedKey::Enter) => { self.ui.pick(0); self.focus_changed(); }
            Key::Character(c) if ctrl => match c.to_lowercase().as_str() {
                "a" => f.all(),
                "c" | "x" => {
                    if !f.selected().is_empty() && arboard::Clipboard::new().and_then(|mut b| b.set_text(f.selected())).is_ok() && c.eq_ignore_ascii_case("x") { f.insert(""); }
                }
                "v" => if let Ok(t) = arboard::Clipboard::new().and_then(|mut b| b.get_text()) { f.insert(&t); },
                _ => return,
            },
            _ => match text { Some(t) if !ctrl && t.chars().all(|c| !c.is_control()) => f.insert(t), _ => return },
        }
        self.edited();
    }
}

impl ApplicationHandler for App {
    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.win.is_some() { return; }
        let mut attrs = Window::default_attributes().with_title("就活（試作）").with_theme(Some(Theme::Dark)).with_visible(false)
            .with_inner_size(LogicalSize::new(1280.0, 820.0)).with_min_inner_size(LogicalSize::new(420.0, 480.0));
        if self.live.is_some() {
            let m = el.available_monitors().max_by_key(|m| m.size().width);
            attrs = attrs.with_fullscreen(Some(Fullscreen::Borderless(m)));
        }
        let window = Arc::new(el.create_window(attrs).expect("窓を開けません"));
        let inst = instance();
        let surface = inst.create_surface(window.clone()).expect("窓に描けません");
        let ad = adapter(&inst, Some(&surface));
        let gfx = Gfx::new(&ad);
        let size = window.inner_size();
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
        self.ui.resize((size.width as f32, size.height as f32), window.scale_factor() as f32);
        self.win = Some(Win { window, surface, config, gfx });
        // 1枚目を描いてから見せる。先に見せると、白い窓が一瞬出る
        self.draw(el);
        if let Some(w) = &self.win { w.window.set_visible(true); w.window.request_redraw(); }
    }

    fn new_events(&mut self, _: &ActiveEventLoop, cause: winit::event::StartCause) {
        if matches!(cause, winit::event::StartCause::ResumeTimeReached { .. }) { self.redraw(); }
    }

    fn window_event(&mut self, el: &ActiveEventLoop, _: WindowId, ev: WindowEvent) {
        match ev {
            WindowEvent::CloseRequested => el.exit(),
            WindowEvent::RedrawRequested => self.draw(el),
            WindowEvent::Resized(size) => {
                let Some(win) = &mut self.win else { return };
                if size.width == 0 || size.height == 0 { return; }
                win.config.width = size.width;
                win.config.height = size.height;
                win.surface.configure(&win.gfx.device, &win.config);
                self.ui.resize((size.width as f32, size.height as f32), self.ui.s);
                self.redraw();
            }
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                self.texts.clear();
                self.ui.resize(self.ui.size, scale_factor as f32);
                self.redraw();
            }
            WindowEvent::ModifiersChanged(m) => self.mods = m.state(),
            WindowEvent::KeyboardInput { event, .. } if event.state == ElementState::Pressed => self.key(&event.logical_key, event.text.as_deref()),
            WindowEvent::Ime(Ime::Preedit(t, at)) => {
                self.ui.field.preedit = (!t.is_empty()).then_some((t, at));
                self.ui.wake_caret();
                self.place_ime();
                self.redraw();
            }
            WindowEvent::Ime(Ime::Commit(t)) => {
                self.ui.field.preedit = None;
                self.ui.field.insert(&t);
                self.edited();
            }
            WindowEvent::MouseWheel { delta, .. } => {
                match delta {
                    MouseScrollDelta::LineDelta(_, y) => self.ui.wheel(y * 110.0 * self.ui.s, false),
                    MouseScrollDelta::PixelDelta(p) => self.ui.wheel(p.y as f32, true),
                }
                self.redraw();
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.ui.moved(position.x as f32, position.y as f32, &mut self.texts);
                // 文字用のカーソルは入力欄だけ。今のアプリの決まりと同じ
                if let Some(w) = &self.win { w.window.set_cursor(match self.ui.over() { Over::Text => CursorIcon::Text, Over::Button => CursorIcon::Pointer, Over::Nothing => CursorIcon::Default }); }
                self.redraw();
            }
            WindowEvent::CursorLeft { .. } => { self.ui.left(); self.redraw(); }
            WindowEvent::MouseInput { state, button: MouseButton::Left, .. } => {
                if state == ElementState::Pressed {
                    let n = if self.click.0.elapsed() < Duration::from_millis(400) { self.click.1 + 1 } else { 1 };
                    self.click = (Instant::now(), n);
                    self.ui.down(n, self.mods.shift_key(), &mut self.texts);
                    self.focus_changed();
                } else {
                    self.ui.up();
                    self.focus_changed();
                }
                self.redraw();
            }
            _ => {}
        }
    }
}

/// 計測用の動き。一覧を上下に送りながら、タブのつまみも左右に動かす（いちばん重い組み合わせ）
fn sweep(ui: &mut Ui, t: f32) {
    ui.scroll_end(false);
    ui.scroll_by((1.0 - (t * 0.9).cos()) * 2200.0 * ui.s);
    ui.pose(0.5 + 0.5 * (t * 2.1).sin());
}
fn report(name: &str, v: &mut [f32]) {
    if v.is_empty() { return; }
    v.sort_by(f32::total_cmp);
    let at = |p: f32| v[((v.len() - 1) as f32 * p) as usize];
    eprintln!("{name}（ms）: 平均 {:.2} / 真ん中 {:.2} / 99% {:.2} / 最大 {:.2} / {} コマ", v.iter().sum::<f32>() / v.len() as f32, at(0.5), at(0.99), at(1.0), v.len());
}

fn main() {
    let began = Instant::now();
    let args: Vec<String> = std::env::args().collect();
    let mut texts = Texts::new();
    let (size, s) = ((2880u32, 1800u32), 2.0f32);
    let mut ui = Ui::new((size.0 as f32, size.1 as f32), s);
    let mut scene = Scene::default();
    match args.get(1).map(String::as_str) {
        Some("--shot") => {
            match args.get(3).map(String::as_str) {
                Some("drag") => { ui.build(&mut texts, &mut scene); ui.pose(0.5); ui.pose(0.52); }
                Some("scroll") => ui.scroll_by(520.0),
                Some("todo") => ui.scroll_by(1960.0),
                Some("end") => ui.scroll_end(true),
                Some("search") => ui.search(true),
                Some("ime") => {
                    ui.search(true);
                    ui.field.insert("テスト");
                    ui.find();
                    ui.field.preedit = Some(("ぎんこうをさがす".into(), Some((0, 12))));
                }
                _ => {}
            }
            for _ in 0..3 { ui.build(&mut texts, &mut scene); for _ in 0..90 { ui.step(0.01, 0.0); } }
            ui.wake_caret();
            let mut gfx = Gfx::new(&adapter(&instance(), None));
            let tex = gfx.offscreen(size);
            ui.build(&mut texts, &mut scene);
            gfx.render(&tex.create_view(&Default::default()), size, s, &scene, &mut texts);
            gfx.save(&tex, args.get(2).map_or("shot.png", |p| p));
        }
        Some("--bench") => {
            let mut gfx = Gfx::new(&adapter(&instance(), None));
            let tex = gfx.offscreen(size);
            let view = tex.create_view(&Default::default());
            let (mut cpu, mut all) = (Vec::new(), Vec::new());
            for i in 0..1200 {
                let t = Instant::now();
                sweep(&mut ui, i as f32 / 120.0);
                ui.step(1.0 / 120.0, 0.0);
                ui.build(&mut texts, &mut scene);
                gfx.render(&view, size, s, &scene, &mut texts);
                let c = t.elapsed();
                gfx.wait();
                if i >= 120 { cpu.push(c.as_secs_f32() * 1000.0); all.push(t.elapsed().as_secs_f32() * 1000.0); }
            }
            eprintln!("{} / {}×{}", gfx.adapter, size.0, size.1);
            report("CPU の仕事", &mut cpu);
            report("描き終わるまで（CPU＋GPU）", &mut all);
        }
        mode => {
            let live = (mode == Some("--live")).then(|| Live { until: None, gaps: Vec::new(), work: Vec::new() });
            let mut app = App { win: None, ui, texts, scene, mods: ModifiersState::empty(), last: None, idle: true, click: (began, 0), live, began };
            EventLoop::new().unwrap().run_app(&mut app).unwrap();
        }
    }
}
