//! ネットにつながった・切れたの知らせ。
use super::{Post, Reply};
use std::ptr::{null, null_mut};
use std::sync::{Mutex, OnceLock};

/// ネットにつながった・切れたの知らせを受ける。Windows への申し込みは1回だけで、知らせる相手だけを入れ替える
pub(super) fn watch(post: Post) {
    use windows_sys::Win32::NetworkManagement::IpHelper::NotifyNetworkConnectivityHintChange;
    use windows_sys::Win32::Networking::WinSock::*;
    static TO: Mutex<Option<Post>> = Mutex::new(None);
    static ONCE: OnceLock<()> = OnceLock::new();
    unsafe extern "system" fn told(_: *const core::ffi::c_void, h: NL_NETWORK_CONNECTIVITY_HINT) {
        let on = h.ConnectivityLevel != NetworkConnectivityLevelHintNone && h.ConnectivityLevel != NetworkConnectivityLevelHintLocalAccess;
        if let Ok(t) = TO.lock() && let Some(p) = &*t { p.send(Reply::Online(on)); }
    }
    if let Ok(mut t) = TO.lock() { *t = Some(post); }
    ONCE.get_or_init(|| {
        let mut h = null_mut();
        // SAFETY: told は終わるまでずっとある関数で、渡す目印も無い
        unsafe { NotifyNetworkConnectivityHintChange(Some(told), null(), false, &mut h); }
    });
}
