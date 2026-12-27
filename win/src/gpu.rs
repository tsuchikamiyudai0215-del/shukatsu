//! 描くのに使う GPU を探す係。
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput};
use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTOPRIMARY, MonitorFromWindow};

/// GPU の種類（作った会社と型の番号）
pub type Kind = (u32, u32);

pub fn instance() -> wgpu::Instance {
    let mut d = wgpu::InstanceDescriptor::new_without_display_handle();
    d.backends = wgpu::Backends::DX12;
    wgpu::Instance::new(d)
}
/// 窓のある画面がつながっている GPU。窓がまだ無いとき（0）は、主な画面で見る。使う GPU を WIN_GPU で決めてあるときは見ない。
/// GPU が2つあるパソコンでは、画面ごとにつながっている先が違う。ほかの GPU で描くと、毎コマ窓1枚ぶんの絵を写し替えることになり、
/// その置き場がたまって、メモリを 200MB ほどよけいに使う
pub fn beside(hwnd: isize) -> Option<Kind> {
    if std::env::var_os("WIN_GPU").is_some() { return None; }
    unsafe { screen(hwnd)?.0.GetDesc1() }.ok().map(|d| (d.VendorId, d.DeviceId))
}
/// 窓のある画面と、それがつながっている GPU
fn screen(hwnd: isize) -> Option<(IDXGIAdapter1, IDXGIOutput)> {
    unsafe {
        let screen = MonitorFromWindow(hwnd as _, MONITOR_DEFAULTTOPRIMARY) as isize;
        let all: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
        for i in 0.. {
            let Ok(gpu) = all.EnumAdapters1(i) else { break };
            for j in 0.. {
                let Ok(out) = gpu.EnumOutputs(j) else { break };
                if out.GetDesc().is_ok_and(|d| d.Monitor.0 as isize == screen) { return Some((gpu, out)); }
            }
        }
    }
    None
}
/// 画面が次の絵に替わる合図
pub struct Beat(IDXGIOutput);
impl Beat {
    pub fn new(hwnd: isize) -> Option<Self> { screen(hwnd).map(|s| Self(s.1)) }
    /// 合図が来るまで待つ。画面が外されたときなどは false
    pub fn wait(&self) -> bool { unsafe { self.0.WaitForVBlank() }.is_ok() }
}
/// near は beside の答え。その GPU で描けなければ、電池が長く持つ方にする
pub fn adapter(inst: &wgpu::Instance, surface: Option<&wgpu::Surface>, near: Option<Kind>) -> wgpu::Adapter {
    if let Some(k) = near
        && let Some(ad) = pollster::block_on(inst.enumerate_adapters(wgpu::Backends::DX12)).into_iter().find(|a| { let i = a.get_info(); (i.vendor, i.device) == k }) { return ad; }
    let power = match std::env::var("WIN_GPU").as_deref() {
        Ok("high") => wgpu::PowerPreference::HighPerformance,
        // 一覧を描くだけなら内蔵の GPU で足りる。電池が長く持ち、画面へ渡す手間も少ない
        _ => wgpu::PowerPreference::LowPower,
    };
    pollster::block_on(inst.request_adapter(&wgpu::RequestAdapterOptions { power_preference: power, compatible_surface: surface, ..Default::default() }))
        .expect("DirectX 12 で使える GPU がありません")
}
