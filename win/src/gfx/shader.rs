//! シェーダーの組み立て。変換したものを一時フォルダに控えて、次の起動を速くする。
use super::{FORMAT, Pic, Shape};
use std::borrow::Cow;
use wgpu::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum LayoutKind { Shape, Pic, Glass }

/// 描き方（パイプライン）を1つずつ作る係。passthrough は、変換済みのものをそのまま渡せる GPU か
pub(super) struct Maker<'a> { pub device: &'a Device, pub passthrough: bool }
impl Maker<'_> {
    // FXC（d3dcompiler_47）による WGSL→DXBC 変換は起動のたびに 500〜800ms かかる。
    // 変換済みの DXBC を一時フォルダに控えて再利用し、失敗時だけ元の WGSL 経路へ落とす
    pub fn pipeline(&self, src: &str, kind: LayoutKind, layout: &PipelineLayout, vs: &str, fs: &str, blend: Option<BlendState>) -> RenderPipeline {
        let device = self.device;
        let attrs = vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4, 4 => Float32x4, 5 => Float32x4, 6 => Float32x4, 7 => Float32x4, 8 => Float32x4];
        let inst = vs == "vs";
        let few = kind == LayoutKind::Pic;
        let vb = [Some(VertexBufferLayout { array_stride: if few { size_of::<Pic>() } else { size_of::<Shape>() } as u64, step_mode: VertexStepMode::Instance, attributes: if few { &attrs[..4] } else { &attrs } })];
        let pair = self.passthrough.then(|| {
            let v = cached_dxbc(src, kind, naga::ShaderStage::Vertex, vs, Some(fs))?;
            let f = cached_dxbc(src, kind, naga::ShaderStage::Fragment, fs, None)?;
            let mk = |ep: &str, bytes: &[u8]| unsafe {
                device.create_shader_module_passthrough(ShaderModuleDescriptorPassthrough {
                    label: Some(ep),
                    entry_points: Cow::Borrowed(&[PassthroughShaderEntryPoint { name: Cow::Borrowed(ep), workgroup_size: (0, 0, 0) }]),
                    dxil: Some(Cow::Borrowed(bytes)),
                    ..Default::default()
                })
            };
            Some((mk(vs, &v), mk(fs, &f)))
        }).flatten();
        let (vm, fm) = match pair {
            Some(p) => p,
            None => {
                let m = device.create_shader_module(ShaderModuleDescriptor { label: Some(fs), source: ShaderSource::Wgsl(src.into()) });
                (m.clone(), m)
            }
        };
        device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(fs), layout: Some(layout),
            vertex: VertexState { module: &vm, entry_point: Some(vs), compilation_options: Default::default(), buffers: if inst { &vb } else { &[] } },
            primitive: PrimitiveState { topology: if vs != "full" { PrimitiveTopology::TriangleStrip } else { PrimitiveTopology::TriangleList }, ..Default::default() },
            depth_stencil: None, multisample: Default::default(),
            fragment: Some(FragmentState { module: &fm, entry_point: Some(fs), compilation_options: Default::default(),
                targets: &[Some(ColorTargetState { format: FORMAT, blend, write_mask: ColorWrites::ALL })] }),
            multiview_mask: None, cache: None,
        })
    }
}

/// WGSL を naga→FXC で DXBC に変換し、一時フォルダに控えて使い回す
fn cached_dxbc(src: &str, kind: LayoutKind, stage: naga::ShaderStage, ep: &str, frag: Option<&str>) -> Option<Vec<u8>> {
    let tag = match kind { LayoutKind::Shape => "s", LayoutKind::Pic => "p", LayoutKind::Glass => "g" };
    let st = match stage { naga::ShaderStage::Vertex => "vs_5_1", naga::ShaderStage::Fragment => "ps_5_1", _ => return None };
    let mut key_in = format!("dxbc-v1|{tag}|{st}|{ep}|{}|", frag.unwrap_or(""));
    key_in.push_str(src);
    let name: String = crate::crypt::sha256(key_in.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join("shukatsu-win-dxbc");
    let path = dir.join(format!("{name}.dxbc"));
    if let Ok(b) = std::fs::read(&path) && b.len() >= 32 && &b[..4] == b"DXBC" { return Some(b); }

    let bytes = compile_wgsl_to_dxbc(src, kind, stage, ep, frag, st)?;
    if std::fs::create_dir_all(&dir).is_ok() {
        let tmp = dir.join(format!("{name}.{}.tmp", std::process::id()));
        if std::fs::write(&tmp, &bytes).is_ok() { let _ = std::fs::rename(tmp, &path); }
    }
    Some(bytes)
}

fn compile_wgsl_to_dxbc(src: &str, kind: LayoutKind, stage: naga::ShaderStage, ep: &str, frag: Option<&str>, target: &str) -> Option<Vec<u8>> {
    use naga::back::hlsl;
    let module = naga::front::wgsl::parse_str(src).ok()?;
    let info = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&module).ok()?;
    let mut binding_map = hlsl::BindingMap::default();
    let mut sampler_buffer_binding_map = hlsl::SamplerIndexBufferBindingMap::default();
    let bt = |space, register| hlsl::BindTarget { space, register, binding_array_size: None, dynamic_storage_buffer_offsets_index: None, restrict_indexing: false };
    binding_map.insert(naga::ResourceBinding { group: 0, binding: 0 }, bt(0, 0));
    if matches!(kind, LayoutKind::Pic | LayoutKind::Glass) {
        binding_map.insert(naga::ResourceBinding { group: 1, binding: 0 }, bt(0, 0));
        binding_map.insert(naga::ResourceBinding { group: 1, binding: 1 }, bt(0, 1));
        binding_map.insert(naga::ResourceBinding { group: 1, binding: 2 }, bt(255, 0));
        sampler_buffer_binding_map.insert(hlsl::SamplerIndexBufferKey { group: 1 }, bt(0, 2));
    }
    let special_reg = if kind == LayoutKind::Glass {
        binding_map.insert(naga::ResourceBinding { group: 2, binding: 0 }, hlsl::BindTarget { restrict_indexing: true, ..bt(0, 1) });
        2
    } else { 1 };
    let opts = hlsl::Options {
        shader_model: hlsl::ShaderModel::V5_1,
        binding_map,
        fake_missing_bindings: false,
        special_constants_binding: Some(bt(0, special_reg)),
        immediates_target: None,
        dynamic_storage_buffer_offsets_targets: Default::default(),
        zero_initialize_workgroup_memory: true,
        restrict_indexing: true,
        sampler_heap_target: hlsl::SamplerHeapBindTargets { standard_samplers: bt(0, 0), comparison_samplers: bt(0, 2048) },
        sampler_buffer_binding_map,
        external_texture_binding_map: Default::default(),
        force_loop_bounding: true,
        task_dispatch_limits: None,
        mesh_shader_primitive_indices_clamp: true,
        ray_query_initialization_tracking: true,
    };
    let frag_ep = frag.and_then(|f| hlsl::FragmentEntryPoint::new(&module, f));
    let popts = hlsl::PipelineOptions { entry_point: Some((stage, ep.to_owned())) };
    let mut hlsl_src = String::new();
    let mut writer = hlsl::Writer::new(&mut hlsl_src, &opts, &popts);
    let mut refl = writer.write(&module, &info, frag_ep.as_ref()).ok()?;
    let hlsl_ep = refl.entry_point_names.pop()?.ok()?;
    fxc_compile(&hlsl_src, &hlsl_ep, target)
}

fn fxc_compile(src: &str, ep: &str, target: &str) -> Option<Vec<u8>> {
    use std::ffi::{CString, c_void};
    use std::sync::OnceLock;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};
    type D3DCompileFn = unsafe extern "system" fn(*const c_void, usize, *const u8, *const c_void, *mut c_void, *const u8, *const u8, u32, u32, *mut *mut c_void, *mut *mut c_void) -> i32;
    static FN: OnceLock<Option<D3DCompileFn>> = OnceLock::new();
    let compile = (*FN.get_or_init(|| unsafe {
        let lib = LoadLibraryA(c"d3dcompiler_47.dll".as_ptr().cast());
        if lib.is_null() { return None; }
        let p = GetProcAddress(lib, c"D3DCompile".as_ptr().cast())?;
        Some(std::mem::transmute::<_, D3DCompileFn>(p))
    }))?;
    let ep_c = CString::new(ep).ok()?;
    let tgt_c = CString::new(target).ok()?;
    let (mut code, mut err): (*mut c_void, *mut c_void) = (std::ptr::null_mut(), std::ptr::null_mut());
    // D3DCOMPILE_ENABLE_STRICTNESS (1 << 11) — wgpu-hal の FXC 呼び出しと同じ旗
    let hr = unsafe { compile(src.as_ptr().cast(), src.len(), std::ptr::null(), std::ptr::null(), std::ptr::null_mut(), ep_c.as_ptr().cast(), tgt_c.as_ptr().cast(), 1 << 11, 0, &mut code, &mut err) };
    // COM ID3DBlob の仮想関数表：[2]=Release, [3]=GetBufferPointer, [4]=GetBufferSize
    unsafe fn release(p: *mut c_void) {
        if p.is_null() { return; }
        unsafe {
            let vt = *(p as *const *const usize);
            let f: unsafe extern "system" fn(*mut c_void) -> u32 = std::mem::transmute(*vt.add(2));
            f(p);
        }
    }
    if !err.is_null() { unsafe { release(err); } }
    if hr < 0 || code.is_null() { unsafe { release(code); } return None; }
    let out = unsafe {
        let vt = *(code as *const *const usize);
        let ptr_fn: unsafe extern "system" fn(*mut c_void) -> *const u8 = std::mem::transmute(*vt.add(3));
        let len_fn: unsafe extern "system" fn(*mut c_void) -> usize = std::mem::transmute(*vt.add(4));
        let slice = std::slice::from_raw_parts(ptr_fn(code), len_fn(code)).to_vec();
        release(code);
        slice
    };
    Some(out)
}
