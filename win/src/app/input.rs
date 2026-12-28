//! 窓からの知らせ（マウス・キー・日本語変換・大きさの変更）を受けて、core へ渡す係。
use super::App;
use super::frame::{Aim, settle};
use std::time::{Duration, Instant};
use winit::application::ApplicationHandler;
use winit::event::{ElementState, Ime, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::ActiveEventLoop;
use winit::keyboard::{Key, NamedKey};
use winit::window::WindowId;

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
            WindowEvent::Moved(_) => { if self.win.as_mut().is_some_and(|w| w.tune()) { self.follow(); } return; }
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
            WindowEvent::Ime(Ime::Enabled | Ime::Disabled) => { self.mute = false; return; }
            WindowEvent::Ime(Ime::Preedit(t, at)) => { if !t.is_empty() { self.mute = false; } self.core.compose(t, at) }
            WindowEvent::Ime(Ime::Commit(t)) => { self.core.compose(String::new(), None); if !std::mem::take(&mut self.mute) { self.core.insert(&t); } }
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
