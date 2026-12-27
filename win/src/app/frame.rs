//! 1コマを出す係。画面の順番に合わせて動きを進め、描いて、次にいつ起きるかを決める。
use super::App;
use crate::bench::{report, sweep};
use crate::core::Core;
use crate::css::Cursor;
use std::time::{Duration, Instant};
use winit::dpi::{PhysicalPosition, PhysicalSize};
use winit::event_loop::{ActiveEventLoop, ControlFlow};
use winit::window::CursorIcon;

/// 出たコマの間隔を測るときの控え（--live）
#[derive(Default)]
pub(super) struct Live { until: Option<Instant>, gaps: Vec<f32>, work: Vec<f32> }
/// まだ当てていないマウスの位置
pub(super) enum Aim { At(f32, f32), Out }
pub(super) fn settle(core: &mut Core, aim: &mut Option<Aim>) {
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

impl App {
    pub(super) fn redraw(&mut self) { if let Some(w) = &self.win { self.redraw_sent = true; w.window.request_redraw(); } }
    /// マウス移動など高頻度の通知用。すでに request_redraw 済みか次コマ前なら連打せず時刻待ちにする
    pub(super) fn pace_redraw(&mut self, el: &ActiveEventLoop) {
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

    pub(super) fn draw(&mut self, el: &ActiveEventLoop) {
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
    pub(super) fn after(&mut self) {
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
