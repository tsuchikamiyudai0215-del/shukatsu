//! 締切や予定の通知。
use super::{Event, Place, Shared, write};
use crate::js::Note;
use std::sync::Arc;
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{NotificationSetting, ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};
use windows::core::{HSTRING, IInspectable, Interface};

/// 通知の差出人の名前と印を Windows に伝える。これが無いと通知が出ない
pub(super) fn register(p: &Place) {
    let icon = p.dir.join("icon.png");
    let png: &[u8] = include_bytes!("../../../v2/icons/icon-192.png");
    if std::fs::metadata(&icon).map_or(true, |m| m.len() != png.len() as u64) { let _ = std::fs::write(&icon, png); }
    let key = format!("Software\\Classes\\AppUserModelId\\{}", p.name);
    write(&key, "DisplayName", "就活");
    write(&key, "IconUri", &icon.to_string_lossy());
}
/// Windows の設定で通知が止めてあるか
pub(super) fn blocked(p: &Place) -> bool {
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&p.name)).and_then(|n| n.Setting()).is_ok_and(|s| s != NotificationSetting::Enabled)
}
fn escape(s: &str) -> String { s.chars().filter(|c| !c.is_control()).map(|c| match c { '&' => "&amp;".into(), '<' => "&lt;".into(), '>' => "&gt;".into(), '"' => "&quot;".into(), c => c.to_string() }).collect() }
fn letter(n: &Note) -> String {
    format!("<toast launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>", escape(&n.company), escape(&n.title), escape(&n.body))
}
pub(super) fn toast(shared: &Arc<Shared>, n: &Note) -> windows::core::Result<ToastNotification> {
    let x = XmlDocument::new()?;
    x.LoadXml(&HSTRING::from(letter(n)))?;
    let t = ToastNotification::CreateToastNotification(&x)?;
    // 同じ予定の通知は、前のものと入れ替える（名前は64字までなので、短いハッシュにする）
    let tag: String = crate::crypt::sha256(n.key.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    t.SetTag(&HSTRING::from(tag))?;
    let s = shared.clone();
    t.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, a| {
        let id = a.as_ref().and_then(|a| a.cast::<ToastActivatedEventArgs>().ok()).and_then(|a| a.Arguments().ok()).map(|h| h.to_string()).unwrap_or_default();
        s.tell(Event::Show(id));
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&shared.place.name))?.Show(&t)?;
    Ok(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 通知の文は_会社名に記号があっても壊れない() {
        let n = Note { key: "k".into(), company: "a\"b".into(), title: "A&B <株>\u{0}".into(), body: "明日 1/20(水) 12:00 まで".into() };
        let x = XmlDocument::new().unwrap();
        x.LoadXml(&HSTRING::from(letter(&n))).unwrap();
        assert_eq!(x.InnerText().unwrap().to_string(), "A&B <株>明日 1/20(水) 12:00 まで");
        assert_eq!(x.DocumentElement().unwrap().GetAttribute(&"launch".into()).unwrap().to_string(), "a\"b");
    }
}
