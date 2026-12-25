//! 作り物の会社。速さと見た目を試すためのもので、本物のデータは読まない。
//! 状態の判断は2段目で domain.js に任せるので、ここでは決め打ちの状態を並べるだけにする。
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum St { Todo, Fixed, Wait, End }

pub struct Company {
    pub name: String,
    pub term: usize,
    pub stage: &'static str,
    pub st: St,
    /// 締切（または予定）までの日数と、日本時間の分
    pub days: i64,
    pub minutes: i64,
}
impl Company {
    /// 面接は、締切とは別に「予定」にも出る
    pub fn event(&self) -> bool { self.st == St::Todo && self.stage == "面接" }
    pub fn at(&self) -> i64 { (today() + self.days) * 86400 + self.minutes * 60 }
}

const HEADS: [&str; 20] = ["サンプル商事", "テスト銀行", "ダミー電機", "モック通信", "架空航空", "仮置きシステムズ", "見本製薬", "例題不動産",
    "試作自動車", "下書き出版", "練習食品", "もしも保険", "ひながた建設", "つくりもの鉄道", "おためし証券", "見本市ホールディングス",
    "Example Works", "Placeholder 化学", "仮想エネルギー", "空想デザイン"];
const TAILS: [&str; 3] = ["", "東日本", "テクノロジーズ"];
const STAGES: [&str; 3] = ["ES", "テスト", "面接"];

pub fn companies() -> Vec<Company> {
    (0..60).map(|i| Company {
        name: format!("{}{}", HEADS[i % 20], TAILS[i / 20]),
        term: usize::from(i == 18),
        stage: match i { 12 => "面接", 13 => "ES", 14 => "面接", _ => STAGES[i % 3] },
        st: match i { 12 | 52 => St::Fixed, 13 | 53..=55 => St::Wait, 14 | 56..=59 => St::End, _ => St::Todo },
        days: 1 + i as i64 * 2,
        minutes: (10 + i as i64 % 9) * 60 + (i as i64 % 2) * 30,
    }).collect()
}

/// 日本時間の秒
pub fn now() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64) + 9 * 3600 }
pub fn today() -> i64 { now().div_euclid(86400) }
/// 「12/26(土)」の形
pub fn day_label(day: i64) -> String {
    // 3月始まりの年で数えると、うるう日が年の最後に来て式が短くなる
    let z = day + 719_468;
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let m = (5 * doy + 2) / 153;
    let w = ["木", "金", "土", "日", "月", "火", "水"][day.rem_euclid(7) as usize];
    format!("{}/{}({w})", if m < 10 { m + 3 } else { m - 9 }, doy - (153 * m + 2) / 5 + 1)
}
pub fn time_label(minutes: i64) -> String { format!("{}:{:02}", minutes / 60, minutes % 60) }

#[cfg(test)]
mod tests {
    #[test]
    fn 日付と曜日が合う() {
        assert_eq!(super::day_label(0), "1/1(木)");
        assert_eq!(super::day_label(20_813), "12/26(土)");
        assert_eq!(super::day_label(19_782), "2/29(木)");
    }
}
