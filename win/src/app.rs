//! 窓のある、ふつうの使い方。始め方と、窓を出す・しまう・閉じるを受け持つ。
//! 窓を作るのは app/open.rs、1コマを出すのは app/frame.rs、マウスとキーを受けるのは app/input.rs。
mod frame;
mod input;
mod open;

use crate::core::Core;
use crate::desk::{self, Desk, Event};
use crate::gfx::{Gfx, Scene};
use crate::gpu;
use crate::net::Wake;
use crate::place::{folder, out, place};
use crate::store::{OpenError, Store};
use frame::{Aim, Live};
use open::Win;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};
use winit::dpi::{LogicalSize, PhysicalPosition};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};

/// 描けるようになった GPU と、それを選んだときに窓のあった画面の GPU
type Ready = (wgpu::Instance, wgpu::Adapter, Option<gpu::Kind>, Gfx);

pub struct App {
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
    /// 変換の途中の文字を欄に入れたあと。日本語入力の側から同じ文字がもう一度届いても入れない
    mute: bool,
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
    /// 描くのに使う GPU と、それを選んだときに窓のあった画面の GPU
    gpu: Option<(wgpu::Instance, wgpu::Adapter, Option<gpu::Kind>)>,
    /// 裏で進めている GPU の準備（起動のときと、窓がほかの GPU の画面へ移ったとき）
    boot_gpu: Option<Receiver<Ready>>,
    /// しまう前の窓の場所と大きさと、いっぱいに広げていたか。
    /// 大きさは、画面の倍率を抜いて覚える。窓はまず主な画面にできてから元の画面へ移り、そこで倍率が掛かるので、点の数のまま渡すと開き直すたびに倍になる
    seat: Option<(PhysicalPosition<i32>, LogicalSize<f64>, bool)>,
    /// 最小化されているか、しまってある。描かないが、通信の返事と時間の来た処理は受け取る
    hidden: bool,
    /// ほかの窓へ移った時刻
    away: Option<Instant>,
}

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
            if !w.window.is_minimized().unwrap_or(false) && let Ok(at) = w.window.outer_position() { self.seat = Some((at, w.window.inner_size().to_logical(w.window.scale_factor()), full)); }
        }
        (self.last, self.idle, self.ime, self.mute, self.redraw_sent) = (None, true, false, false, false);
        self.away = None;
        self.boot_gpu = None;
        self.hide(true, el);
        self.woken(el);
    }
    /// 窓を手前に出す。しまってあれば作り直す
    fn front(&mut self, el: &ActiveEventLoop) {
        if let Some(w) = &self.win { w.window.set_minimized(false); } else { self.hide(false, el); self.open(el); }
        if let Some(w) = &self.win { w.window.focus_window(); w.window.request_redraw(); }
    }
    fn resized(&mut self) {
        let Some(w) = &self.win else { return };
        self.core.resize((w.config.width as f32 / w.s, w.config.height as f32 / w.s), w.s);
        self.redraw();
    }
}

/// 裏で GPU を選んで、描く準備を済ませる。渡せるようになってから起こす
fn ready(near: impl FnOnce() -> Option<gpu::Kind> + Send + 'static, wake: Wake) -> Receiver<Ready> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let near = near();
        let inst = gpu::instance();
        let ad = gpu::adapter(&inst, None, near);
        let gfx = Gfx::new(&ad).expect("GPU を使えません");
        if tx.send((inst, ad, near, gfx)).is_ok() && let Some(f) = &*wake.lock().unwrap() { f(); }
    });
    rx
}

/// 窓を開いて始める。mode は、起動のときに付けた言葉（--demo・--live・--tray）
pub fn start(mode: Option<&str>, began: Instant) {
    let live = (mode == Some("--live")).then(Live::default);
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
    let boot_gpu = (!will_stow).then(|| ready(|| gpu::beside(0), Wake::default()));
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
    let mut app = App { aim: None, desk, stowed, seat: None, gpu: None, boot_gpu, shown: false, wake, hidden: false, away: None, win: None, core, scene: Scene::default(), last: None, idle: true, pace: 0.008, redraw_sent: false, click: (began, 0, (0.0, 0.0)), ime: false, mute: false, live, began };
    ev.run_app(&mut app).unwrap();
}
