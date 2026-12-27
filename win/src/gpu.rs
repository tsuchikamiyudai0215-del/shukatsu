//! 描くのに使う GPU を探す係。
pub fn instance() -> wgpu::Instance {
    let mut d = wgpu::InstanceDescriptor::new_without_display_handle();
    d.backends = wgpu::Backends::DX12;
    wgpu::Instance::new(d)
}
pub fn adapter(inst: &wgpu::Instance, surface: Option<&wgpu::Surface>) -> wgpu::Adapter {
    let power = match std::env::var("WIN_GPU").as_deref() {
        Ok("high") => wgpu::PowerPreference::HighPerformance,
        // 一覧を描くだけなら内蔵の GPU で足りる。電池が長く持ち、画面へ渡す手間も少ない
        _ => wgpu::PowerPreference::LowPower,
    };
    pollster::block_on(inst.request_adapter(&wgpu::RequestAdapterOptions { power_preference: power, compatible_surface: surface, ..Default::default() }))
        .expect("DirectX 12 で使える GPU がありません")
}
