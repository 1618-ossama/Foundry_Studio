//! The difference to UTC by the operating system's rules. The page cannot be asked: the webview in the
//! package brings its own time zone data, which is as old as the package's base.

use serde::Serialize;

/// Up to 2100.
const END: i64 = 4_102_444_800;
const DAY: i64 = 86_400;

#[derive(Serialize)]
pub(crate) struct Zone {
    /// Minutes east of UTC at the start of 1970.
    first: i64,
    /// `(since when in milliseconds, minutes from then on)`, in order.
    changes: Vec<(i64, i64)>,
}

fn offset(at: i64) -> i64 {
    let at = at as libc::time_t;
    // SAFETY: `tm` is plain data that localtime_r fills in; both pointers live through the call.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let known = !unsafe { libc::localtime_r(&at, &mut tm) }.is_null();
    if known {
        tm.tm_gmtoff / 60
    } else {
        0
    }
}

/// All of it at once, so that the page can format without asking again.
pub(crate) fn zone() -> Zone {
    let first = offset(0);
    let mut changes = Vec::new();
    let (mut at, mut now) = (0, first);
    while at < END {
        let next = at + DAY;
        let then = offset(next);
        if then != now {
            let (mut before, mut after) = (at, next);
            while after - before > 1 {
                let middle = (before + after) / 2;
                if offset(middle) == now {
                    before = middle;
                } else {
                    after = middle;
                }
            }
            changes.push((after * 1000, then));
            now = then;
        }
        at = next;
    }
    Zone { first, changes }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHILD: &str = "STUDIO_ZONE_CHILD";

    /// glibc reads `TZ` once in a process, so each zone gets a process of its own.
    fn under(tz: &str) -> serde_json::Value {
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "zone::tests::child", "--nocapture"])
            .env("TZ", tz)
            .env(CHILD, "1")
            .output()
            .unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        let line = text.lines().find_map(|l| l.split_once("zone=")).unwrap();
        serde_json::from_str(line.1).unwrap()
    }

    #[test]
    fn child() {
        if std::env::var_os(CHILD).is_some() {
            println!("\nzone={}", serde_json::to_string(&zone()).unwrap());
        }
    }

    #[test]
    fn follows_the_rules_of_the_system() {
        let seasons = under("CET-1CEST,M3.5.0,M10.5.0/3");
        assert_eq!(seasons["first"], 60);
        let changes = seasons["changes"].as_array().unwrap();
        // 29 March and 25 October 2026, both at 01:00 UTC.
        for change in [serde_json::json!([1_774_746_000_000_i64, 120]), serde_json::json!([1_792_890_000_000_i64, 60])] {
            assert!(changes.contains(&change), "{change}");
        }
        // By name, from /usr/share/zoneinfo.
        let india = under("Asia/Kolkata");
        assert_eq!(india["first"], 330);
        assert_eq!(india["changes"], serde_json::json!([]));
    }
}
