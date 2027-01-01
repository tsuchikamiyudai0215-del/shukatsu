//! 動かすファイルの一覧と、その読み込み。
//! ファイルは v2 のものをそのまま読む。書き写すと、計算や操作の決まりが2か所になってしまうため。
//! 差し替えるのは、ガラスのように Rust が自分で描くものだけ（win/js/ui）。
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::{Ctx, Module};

macro_rules! files { ($($n:literal)*) => { &[$(($n, include_str!(concat!("../../../v2/", $n)))),*] } }
const FILES: &[(&str, &str)] = files!(
    "js/api.js" "js/calendar.js" "js/e2ee.js" "js/folder.js" "js/format.js" "js/gas.js" "js/html.js" "js/logo.js" "js/main.js" "js/prefs.js" "js/qr.js" "js/state.js" "js/storage.js" "js/store.js"
    "js/app/actions.js" "js/app/cloud.js" "js/app/connect.js" "js/app/detail-sync.js" "js/app/events.js" "js/app/gate.js" "js/app/keyboard.js" "js/app/mods.js" "js/app/panes.js" "js/app/pull.js" "js/app/refresh.js" "js/app/render.js" "js/app/resume.js" "js/app/run.js" "js/app/shell.js" "js/app/splash.js" "js/app/startup.js" "js/app/tick.js"
    "js/local/backend.js" "js/local/companies.js" "js/local/db.js" "js/local/events.js" "js/local/folders.js" "js/local/records.js" "js/local/settings.js" "js/local/transfer.js"
    "js/logo/domain.js" "js/logo/find.js" "js/logo/save.js" "js/logo/show.js" "js/logo/state.js"
    "js/sync/account.js" "js/sync/endpoint.js" "js/sync/engine.js" "js/sync/link.js" "js/sync/login.js" "js/sync/merge.js" "js/sync/net.js" "js/sync/records.js" "js/sync/run.js" "js/sync/state.js" "js/sync/wire.js"
    "js/ui/dialog.js" "js/ui/editing.js" "js/ui/fieldfx.js" "js/ui/notice.js" "js/ui/popover.js" "js/ui/reel.js" "js/ui/reorder.js" "js/ui/select.js" "js/ui/sheet.js" "js/ui/stage.js"
    "js/views/add.js" "js/views/data.js" "js/views/detail.js" "js/views/fields.js" "js/views/ig.js" "js/views/list.js" "js/views/passport.js" "js/views/search.js"
    "js/views/data/ask.js" "js/views/data/calendar.js" "js/views/data/common.js" "js/views/data/link.js" "js/views/data/login.js" "js/views/data/paint.js" "js/views/data/parts.js" "js/views/data/place.js"
    "js/views/detail/common.js" "js/views/detail/company.js" "js/views/detail/events.js" "js/views/detail/mypage.js" "js/views/detail/paint.js" "js/views/detail/parts.js" "js/views/detail/route.js"
    "js/views/list/chips.js" "js/views/list/countdown.js" "js/views/list/filter.js" "js/views/list/lanes.js" "js/views/list/paint.js" "js/views/list/parts.js"
    "js/views/passport/paint.js" "js/views/passport/parts.js"
);
const OURS: &[(&str, &str)] = &[
    ("js/ui/glass.js", include_str!("../../js/ui/glass.js")),
    ("js/ui/liquid.js", include_str!("../../js/ui/liquid.js")),
    ("js/ui/glow.js", include_str!("../../js/ui/glow.js")),
    ("js/demo.js", include_str!("../../js/demo.js")),
    ("js/plan.js", include_str!("../../js/plan.js")),
    ("js/notify.js", include_str!("../../js/notify.js")),
];
pub(super) const DOMAIN: &str = include_str!("../../../v2/shared/domain.js");
pub(super) const INDEX: &str = include_str!("../../../v2/index.html");

pub(super) struct Bundle;
impl Resolver for Bundle {
    fn resolve<'js>(&mut self, _: &Ctx<'js>, base: &str, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<String> {
        if !name.starts_with('.') { return Ok(name.into()); }
        let mut at: Vec<&str> = base.split('/').collect();
        at.pop();
        for p in name.split('/') { match p { "." => {} ".." => { at.pop(); } p => at.push(p) } }
        Ok(at.join("/"))
    }
}
impl Loader for Bundle {
    fn load<'js>(&mut self, cx: &Ctx<'js>, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<Module<'js, Declared>> {
        let (_, src) = OURS.iter().chain(FILES).find(|f| f.0 == name).ok_or_else(|| rquickjs::Error::new_loading(name))?;
        Module::declare(cx.clone(), name, *src)
    }
}
